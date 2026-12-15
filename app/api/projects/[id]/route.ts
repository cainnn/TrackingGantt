import { allowed, deniedBenefit } from '@/lib/server/benefits'
import { isDeepStrictEqual } from 'node:util'
import { publicProject } from '@/lib/server/scopedProject'
import { invalidScheduleField } from '@/lib/projectPrecision'
import { getAccessibleProject, projectAccessModeSql } from '@/lib/projectAccess'
import { confirmedProjectPlan, lockManagedProject, projectAdminApi } from '@/lib/server/projectManagement'
import { body as readBody, InputError } from '@/lib/server/teamApi'
import { canRecordStatus } from '@/lib/statusVersion'
import { SettingsError, validateProjectSettings, projectSettings } from '@/lib/projectSettings'
import { isUuid, projectAccessSql } from '@/lib/projectAccessPolicy'
import { NextRequest, NextResponse } from 'next/server'
import pool from '@/lib/db'
import { getAuthUser, requireProjectWrite, requireAdministrator } from '@/lib/middleware'
import { success, failure } from '@/lib/result'
import { isPlanningStatus } from '@/lib/planningStatus'
import { normalizeCustomFields, CustomFieldError, customFieldsEqual } from '@/lib/taskCustomFields'
import { lockAndCheckPlan, readPlanState, planRevisionHeaders, PlanSaveConflict, PLAN_REVISION_HEADER } from '@/lib/server/planRevision'
import { makePlanBaseline, makeCurrentPlanBaseline, baselinesEqual } from '@/lib/planBaseline'
import type { PlanBaseline } from '@/types'

type Params = { params: Promise<{ id: string }> }

export async function GET(req: NextRequest, { params }: Params) {
  const auth = await getAuthUser(req)
  if (!auth.ok) return NextResponse.json(auth, { status: auth.code ?? 401 })
  const { id } = await params

  const result = await getAccessibleProject(id, auth.value, 'scoped')
  if (result.rows.length === 0) {
    return NextResponse.json(failure('Project not found', 404), { status: 404 })
  }
  return NextResponse.json(success(publicProject(result.rows[0],auth.value)))
}

export async function PUT(req: NextRequest, { params }: Params) {
  const auth = await getAuthUser(req)
  if (!auth.ok) return NextResponse.json(auth, { status: auth.code ?? 401 })
  const writeBlock = await requireProjectWrite(auth,(await params).id); if (writeBlock) return writeBlock
  const { id } = await params

  const body = await req.json()
  const { name, start_date, end_date, status_date, planning_status } = body as {
    name?: string
    start_date?: string | null
    end_date?: string | null
    status_date?: string | null
    planning_status?: unknown
  }
  if (Object.hasOwn(body, 'progress_mode') && !['auto','manual'].includes(body.progress_mode)) {
    return NextResponse.json(failure('请选择有效的进度模式', 400), { status: 400 })
  }
  if (Object.hasOwn(body, 'name')) {
    const denied = requireAdministrator(auth); if (denied) return denied
  }
  if (Object.hasOwn(body, 'planning_status') && !isPlanningStatus(planning_status)) {
    return NextResponse.json(failure('计划状态必须是草稿态或稳定态', 400), { status: 400 })
  }

  if (!isUuid(id)) return NextResponse.json(failure('Project not found', 404), { status: 404 })
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await lockAndCheckPlan(client, id, req.headers, true)
    const access = projectAccessSql(auth.value, 2)
    const mode = projectAccessModeSql(auth.value, access.values.length + 2)
    const existing = await client.query(`SELECT p.*, ${mode.sql} FROM projects p WHERE p.id = $1 AND (${access.sql}) FOR UPDATE OF p`, [id, ...access.values, ...mode.values])
    if (!existing.rows.length) {
      await client.query('ROLLBACK')
      return NextResponse.json(failure('Project not found', 404), { status: 404 })
    }
    if (existing.rows[0].project_right==='editor' && ['project_settings','progress_mode','planning_status','plan_baseline'].some(k=>Object.hasOwn(body,k))) {
      await client.query('ROLLBACK')
      return NextResponse.json(failure('项目设置需项目管理员修改',403),{status:403})
    }
    const changeSettings = Object.hasOwn(body, 'project_settings')
    if (changeSettings) {
      if (auth.value.shareProjectId || !canRecordStatus({ ...auth.value, id: auth.value.userId }, existing.rows[0])) {
        await client.query('ROLLBACK')
        return NextResponse.json(failure('仅项目所有者、项目经理及管理员可修改项目设置', 403), { status: 403 })
      }
      if (!req.headers.get('x-gantt-plan-revision')) {
        await client.query('ROLLBACK')
        return NextResponse.json(failure('修改项目设置需要最新的计划版本，请刷新后重试', 428), { status: 428 })
      }
    }
    const settings = changeSettings && body.project_settings !== null ? validateProjectSettings(body.project_settings) : null
    const precisionError = invalidScheduleField({ start_date, end_date, status_date }, existing.rows[0])
    if (precisionError) {
      await client.query('ROLLBACK')
      return NextResponse.json(failure(precisionError, 400), { status: 400 })
    }
    const fields = Object.hasOwn(body, 'custom_fields') ? normalizeCustomFields(body.custom_fields, existing.rows[0].custom_fields ?? []) : null
    if (fields && !allowed(auth.value,'customFields') && !customFieldsEqual(fields,existing.rows[0].custom_fields??[])) {
      await client.query('ROLLBACK')
      return deniedBenefit('customFields')
    }
    if (changeSettings) {
      const before=projectSettings(existing.rows[0].project_settings), after=projectSettings(settings)
      if (!allowed(auth.value,'exceptions') && !isDeepStrictEqual(before.calendar.exceptions,after.calendar.exceptions)) {
        await client.query('ROLLBACK')
        return deniedBenefit('exceptions')
      }
      const required=before.autoBudget!==after.autoBudget?'budget':before.resourceCalendar!==after.resourceCalendar
        ?'personalCalendar':before.workloadMode!==after.workloadMode?'workload':null
      if (required && !allowed(auth.value,required)) {
        await client.query('ROLLBACK')
        return deniedBenefit(required)
      }
    }
    let baseline: PlanBaseline | null = existing.rows[0].plan_baseline ?? null
    if (Object.hasOwn(body, 'plan_baseline')) {
      if (!req.headers.get('x-gantt-plan-revision')) {
        await client.query('ROLLBACK')
        return NextResponse.json(failure('设定固定基线需要最新计划版本，请重新读取计划后重试', 428), { status: 428 })
      }
      const requested = body.plan_baseline
      const currentSource = requested?.sourceKind === 'current'
      if (!requested || !isUuid(requested.id) || (currentSource
        ? requested.sourceVersionId !== null || !/^[a-f0-9]{64}$/.test(requested.sourceRevision ?? '')
          || typeof requested.sourceCreatedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00$/.test(requested.sourceCreatedAt)
        : !isUuid(requested.sourceVersionId) || (requested.sourceKind != null && requested.sourceKind !== 'version'))
        || typeof requested.reason !== 'string' || !requested.reason.trim() || requested.reason.length > 1000
        || !Array.isArray(requested.tasks) || requested.tasks.some((t: { id?: unknown } | null) => !t || typeof t.id !== 'string')) {
        await client.query('ROLLBACK')
        return NextResponse.json(failure('请选择有效的已保存计划或历史版本，并填写基线设定原因（最多 1000 字）', 400), { status: 400 })
      }
      if (!baselinesEqual(baseline, requested)) {
        if (currentSource) {
          const source = await readPlanState(client, id)
          if (source.revision !== requested.sourceRevision) {
            await client.query('ROLLBACK')
            return NextResponse.json(failure('基线来源计划已变化，请重新从当前已保存计划设定基线', 409), { status: 409 })
          }
          baseline = makeCurrentPlanBaseline(source.tasks, source.revision, requested.id, requested.reason, requested.sourceCreatedAt)
        } else {
          const source = await client.query('SELECT id, name, created_at, snapshot FROM project_versions WHERE id = $1 AND project_id = $2 FOR SHARE', [requested.sourceVersionId, id])
          if (!source.rows.length) {
            await client.query('ROLLBACK')
            return NextResponse.json(failure('基线来源版本已删除或不属于本项目，请重新选择', 409), { status: 409 })
          }
          baseline = makePlanBaseline(source.rows[0], requested.id, requested.reason)
        }
        if (!baselinesEqual(baseline, requested)) {
          await client.query('ROLLBACK')
          return NextResponse.json(failure('基线来源内容已更新或与所选计划不一致，请重新选择后保存', 409), { status: 409 })
        }
        const duplicate = await client.query('SELECT 1 FROM project_baseline_history WHERE project_id = $1 AND baseline_id = $2', [id, baseline.id])
        if (duplicate.rows.length) {
          await client.query('ROLLBACK')
          return NextResponse.json(failure('该基线变更已保存过，请重新选择版本建立新基线', 409), { status: 409 })
        }
        await client.query(`INSERT INTO project_baseline_history (project_id, baseline_id, previous_baseline, baseline, created_by)
          VALUES ($1, $2, $3::jsonb, $4::jsonb, $5)`, [id, baseline.id, JSON.stringify(existing.rows[0].plan_baseline ?? null), JSON.stringify(baseline), auth.value.userId])
      }
    }
    const result = await client.query(
      `UPDATE projects p
       SET name = COALESCE($1, name),
           start_date = COALESCE($2, start_date),
           end_date = COALESCE($3, end_date),
           status_date = CASE WHEN $4::boolean THEN $5::timestamp ELSE status_date END,
           progress_mode = COALESCE($10, progress_mode),
           planning_status = COALESCE($7, planning_status),
           custom_fields = COALESCE($8::jsonb, custom_fields),
           project_settings = CASE WHEN $11 THEN $12::jsonb ELSE project_settings END,
           plan_baseline = $9::jsonb
       WHERE p.id = $6
       RETURNING *`,
      [name ?? null, start_date ?? null, end_date ?? null,
       Object.hasOwn(body, 'status_date'), status_date ?? null, id, planning_status ?? null, fields ? JSON.stringify(fields) : null, JSON.stringify(baseline), body.progress_mode ?? null, changeSettings, settings ? JSON.stringify(settings) : null]
    )
    const headers = await planRevisionHeaders(client, id, req.headers)
    await client.query('COMMIT')
    const {project_right,project_access,is_project_manager}=existing.rows[0]
    return NextResponse.json(success(publicProject({...result.rows[0],project_right,project_access,is_project_manager},auth.value)), { headers })
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    if (err instanceof PlanSaveConflict) return NextResponse.json(failure(err.message, 409), { status: 409 })
    if (err instanceof CustomFieldError || err instanceof SettingsError) return NextResponse.json(failure(err.message, 400), { status: 400 })
    console.error('Update project failed:', err)
    return NextResponse.json(failure('保存项目失败，请重试', 500), { status: 500 })
  } finally { client.release() }
}

export async function DELETE(req: NextRequest, { params }: Params) {
  return projectAdminApi(req, async (db, user) => {
    const project = await lockManagedProject(db, user.teamId, (await params).id)
    if (req.headers.has(PLAN_REVISION_HEADER)) {
      await confirmedProjectPlan(db, req, project, (await readBody(req)).projectName)
    } else {
      // Only the legacy empty DELETE (no body or {}) is used for bulk removal.
      // A lost revision header must never downgrade a named confirmation to that path.
      const payload = (await req.text()).trim()
      if (payload && !/^\{\s*\}$/.test(payload)) throw new InputError('请先核对最新保存的项目计划', 428)
    }
    await db.query('DELETE FROM projects WHERE id=$1', [project.id])
    return { deleted: true }
  })
}
