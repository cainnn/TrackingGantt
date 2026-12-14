import { isHourlyProject } from '../../../../lib/projectPrecision'
import { hasProjectAccess } from '@/lib/projectAccess'
import { NextRequest, NextResponse } from 'next/server'
import pool from '@/lib/db'
import { getAuthUser, requireProjectWrite } from '@/lib/middleware'
import { success, failure } from '@/lib/result'
import { diffSnapshots, type SnapshotTask } from '@/lib/versionDiff'
import { normalizePlanningStatus } from '@/lib/planningStatus'
import { lockAndCheckPlan, planRevisionHeaders, PlanSaveConflict } from '@/lib/server/planRevision'

type Params = { params: Promise<{ projectId: string }> }

// GET /api/versions/[projectId]
// ?list=1  → 返回所有版本列表（不含 snapshot 大字段）
export async function GET(req: NextRequest, { params }: Params) {
  const auth = await getAuthUser(req)
  if (!auth.ok) return NextResponse.json(auth, { status: auth.code ?? 401 })
  const { projectId } = await params

  if (!(await hasProjectAccess(projectId, auth.value)))
    return NextResponse.json(failure('Not found', 404), { status: 404 })

  const listAll = req.nextUrl.searchParams.get('list')
  const detailId = req.nextUrl.searchParams.get('id')

  // 获取单个版本详情（含 snapshot）
  if (detailId) {
    const res = await pool.query(
      `SELECT id, version_number, name, description, status_date, snapshot, created_by, created_at
       FROM project_versions
       WHERE id = $1 AND project_id = $2`,
      [detailId, projectId],
    )
    if (!res.rows.length) return NextResponse.json(failure('Not found', 404), { status: 404 })
    return NextResponse.json(success(res.rows[0]))
  }

  if (listAll) {
    const res = await pool.query(
      `SELECT v.id, v.version_number, v.name, v.description, v.status_date,
              v.created_by, v.created_at, v.changes, v.is_autosave,
              (SELECT count(*)::int FROM jsonb_array_elements(v.snapshot->'tasks')) AS task_count
       FROM project_versions v
       WHERE v.project_id = $1
       ORDER BY v.version_number DESC`,
      [projectId],
    )
    return NextResponse.json(success(res.rows))
  }

  return NextResponse.json(success(null))
}

// POST /api/versions/[projectId] — 创建快照
// body: { name?, description?, status_date?, tasks?, dependencies? }
export async function POST(req: NextRequest, { params }: Params) {
  const auth = await getAuthUser(req)
  if (!auth.ok) return NextResponse.json(auth, { status: auth.code ?? 401 })
  const writeBlock = await requireProjectWrite(auth,(await params).projectId); if (writeBlock) return writeBlock
  const { projectId } = await params

  if (!(await hasProjectAccess(projectId, auth.value)))
    return NextResponse.json(failure('Not found', 404), { status: 404 })

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await lockAndCheckPlan(client, projectId, req.headers)

    const body = await req.json().catch(() => ({}))
    const isAutosave: boolean = body.is_autosave === true
    const description: string | null = body.description ?? null
    const projectRes = await client.query(
      'SELECT time_granularity, project_settings, progress_mode, status_date, planning_status, custom_fields, plan_baseline FROM projects WHERE id = $1',
      [projectId],
    )
    const isMinuteProject = isHourlyProject(projectRes.rows[0]?.time_granularity)
    // Keep ordinary saves out of the per-cutoff upsert. The inactive cutoff
    // still travels with the snapshot so restoring it can recover both modes.
    const ordinary = projectRes.rows[0]?.progress_mode === 'manual'
    const statusDate: string | null = isAutosave || ordinary ? null : body.status_date ?? null

    const lastRes = await client.query(
      `SELECT id, version_number, name, description, status_date, snapshot, changes, created_by, created_at FROM project_versions
       WHERE project_id = $1 ORDER BY version_number DESC LIMIT 1`,
      [projectId],
    )
    const lastVersion = lastRes.rows[0] ?? null

    // 确认变更流程必须使用服务端最终落库状态。
    // 前端提交任务后，服务端可能会触发依赖级联、摘要任务重算和天级归整；
    // 如果继续用前端传入的旧 tasks/dependencies，版本快照会和数据库当前任务不一致。
    const useDatabaseSnapshot = body.use_database_snapshot === true
    const includeSnapshot = body.include_snapshot === true

    // 快照数据：确认变更用数据库最终状态；兼容旧调用在未指定时仍可使用请求体。
    let snapshotTasks, snapshotDeps
    if (!useDatabaseSnapshot && Array.isArray(body.tasks) && Array.isArray(body.dependencies)) {
      snapshotTasks = body.tasks.filter((t: Record<string, unknown>) => !t.is_deleted)
      snapshotDeps = body.dependencies
    } else {
      const [tRes, dRes] = await Promise.all([
        client.query('SELECT * FROM tasks WHERE project_id = $1 AND is_deleted = false ORDER BY order_index', [projectId]),
        client.query(
          `SELECT d.* FROM dependencies d
           JOIN tasks ft ON ft.id = d.from_task_id AND ft.is_deleted = false
           JOIN tasks tt ON tt.id = d.to_task_id AND tt.is_deleted = false
           WHERE d.project_id = $1`, [projectId]),
      ])
      snapshotTasks = tRes.rows
      snapshotDeps = dRes.rows
    }

    const linesResult = await client.query('SELECT id, project_id, name, line_date, color, visible FROM project_lines WHERE project_id = $1 ORDER BY line_date', [projectId])
    const snapshot = { tasks: snapshotTasks, dependencies: snapshotDeps, lines: linesResult.rows,
      ...(ordinary && { tracking_status_date: projectRes.rows[0]?.status_date ?? null }),
      project_settings: projectRes.rows[0]?.project_settings ?? null,
      progress_mode: projectRes.rows[0]?.progress_mode, planning_status: normalizePlanningStatus(projectRes.rows[0]?.planning_status), custom_fields: projectRes.rows[0]?.custom_fields ?? [], plan_baseline: projectRes.rows[0]?.plan_baseline ?? null }

    // A retry after a lost confirmation can reuse the last undated snapshot.
    if (!statusDate && body.retry_snapshot === true && useDatabaseSnapshot && !isAutosave &&
        lastVersion && !lastVersion.status_date && lastVersion.created_by === auth.value.userId) {
      const same = await client.query('SELECT snapshot = $2::jsonb AS matches FROM project_versions WHERE id=$1',
        [lastVersion.id, JSON.stringify(snapshot)])
      if (same.rows[0]?.matches) {
        const headers = await planRevisionHeaders(client, projectId, req.headers)
        await client.query('COMMIT')
        return NextResponse.json(success({ ...lastVersion, snapshot: includeSnapshot ? snapshot : undefined, task_count: snapshotTasks.length }), { headers })
      }
    }

    // 计算与上一版本的差异
    let changes = null
    const reasonMap: Record<string, string> =
      body.reasons && typeof body.reasons === 'object' ? body.reasons : {}
    if (lastVersion) {
      const prevTasks: SnapshotTask[] = lastVersion.snapshot?.tasks ?? []
      const diffs = diffSnapshots(prevTasks, snapshotTasks, { isMinute: isMinuteProject, progressMode:snapshot.progress_mode, customFields: snapshot.custom_fields,
        previousSettings: lastVersion.snapshot?.project_settings, settings: snapshot.project_settings }).map(d => {
        const r = reasonMap[d.task_code]
        return r ? { ...d, reason: r } : d
      })
      changes = {
        diffs,
        stats: {
          added: diffs.filter(d => d.type === 'added').length,
          removed: diffs.filter(d => d.type === 'removed').length,
          changed: diffs.filter(d => d.type === 'changed').length,
        },
      }
    }

    // 同一状态日期只保留一个版本 → 如果已有则替换
    let row
    if (statusDate) {
      const existRes = await client.query(
        `SELECT id, version_number FROM project_versions
         WHERE project_id = $1 AND status_date = $2`,
        [projectId, statusDate],
      )
      if (existRes.rows.length > 0) {
        const existId = existRes.rows[0].id
        const existVN = existRes.rows[0].version_number
        const updRes = await client.query(
          `UPDATE project_versions
           SET snapshot = $1, changes = $2, name = $3, description = $4, created_by = $5, created_at = CURRENT_TIMESTAMP
           WHERE id = $6
           RETURNING id, version_number, name, description, status_date, created_by, created_at`,
          [JSON.stringify(snapshot), changes ? JSON.stringify(changes) : null,
           statusDate, description, auth.value.userId, existId],
        )
        row = updRes.rows[0]
        row.version_number = existVN
      } else {
        const maxRes = await client.query(
          'SELECT COALESCE(MAX(version_number), 0) AS mx FROM project_versions WHERE project_id = $1',
          [projectId],
        )
        const nextVersion = (maxRes.rows[0].mx as number) + 1
        const insRes = await client.query(
          `INSERT INTO project_versions (project_id, version_number, name, description, snapshot, changes, status_date, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           RETURNING id, version_number, name, description, status_date, created_by, created_at`,
          [projectId, nextVersion, statusDate, description, JSON.stringify(snapshot),
           changes ? JSON.stringify(changes) : null, statusDate, auth.value.userId],
        )
        row = insRes.rows[0]
      }
    } else {
      const maxRes = await client.query(
        'SELECT COALESCE(MAX(version_number), 0) AS mx FROM project_versions WHERE project_id = $1',
        [projectId],
      )
      const nextVersion = (maxRes.rows[0].mx as number) + 1
      const finalName = isAutosave ? '自动保存' : (body.name || `快照 #${nextVersion}`)
      const insRes = await client.query(
        `INSERT INTO project_versions (project_id, version_number, name, description, snapshot, changes, status_date, is_autosave, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING id, version_number, name, description, status_date, is_autosave, created_by, created_at`,
        [projectId, nextVersion, finalName, description, JSON.stringify(snapshot),
         changes ? JSON.stringify(changes) : null, null, isAutosave, auth.value.userId],
      )
      row = insRes.rows[0]
    }

    const headers = await planRevisionHeaders(client, projectId, req.headers)
    await client.query('COMMIT')

    return NextResponse.json(success({
      ...row,
      task_count: snapshotTasks.length,
      changes,
      ...(includeSnapshot ? { snapshot } : {}),
    }), { status: 201, headers })
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    if (err instanceof PlanSaveConflict) return NextResponse.json(failure(err.message, 409), { status: 409 })
    console.error('POST /api/versions:', err)
    return NextResponse.json(failure('Save failed', 500), { status: 500 })
  } finally {
    client.release()
  }
}

// PUT /api/versions/[projectId] — 更新版本元数据
// body: { id, name?, description? }
export async function PUT(req: NextRequest, { params }: Params) {
  const auth = await getAuthUser(req)
  if (!auth.ok) return NextResponse.json(auth, { status: auth.code ?? 401 })
  const writeBlock = await requireProjectWrite(auth,(await params).projectId); if (writeBlock) return writeBlock
  const { projectId } = await params

  if (!(await hasProjectAccess(projectId, auth.value)))
    return NextResponse.json(failure('Not found', 404), { status: 404 })

  const { id, name, description } = await req.json()
  if (!id) return NextResponse.json(failure('id required', 400), { status: 400 })

  const r = await pool.query(
    `UPDATE project_versions
     SET name        = COALESCE($1, name),
         description = COALESCE($2, description)
     WHERE id = $3 AND project_id = $4
     RETURNING id, version_number, name, description, status_date, created_by, created_at`,
    [name ?? null, description ?? null, id, projectId],
  )
  if (!r.rows[0]) return NextResponse.json(failure('Not found', 404), { status: 404 })
  return NextResponse.json(success(r.rows[0]))
}

// DELETE /api/versions/[projectId] — 删除版本
// body: { id }
export async function DELETE(req: NextRequest, { params }: Params) {
  const auth = await getAuthUser(req)
  if (!auth.ok) return NextResponse.json(auth, { status: auth.code ?? 401 })
  const writeBlock = await requireProjectWrite(auth,(await params).projectId); if (writeBlock) return writeBlock
  const { projectId } = await params

  if (!(await hasProjectAccess(projectId, auth.value)))
    return NextResponse.json(failure('Not found', 404), { status: 404 })

  const { id } = await req.json()
  if (!id) return NextResponse.json(failure('id required', 400), { status: 400 })

  await pool.query('DELETE FROM project_versions WHERE id = $1 AND project_id = $2', [id, projectId])
  return NextResponse.json(success({ deleted: id }))
}
