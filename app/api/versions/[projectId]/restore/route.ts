import { hasProjectAccess, projectAccessModeSql } from '@/lib/projectAccess'
import { lockPlan } from '@/lib/server/planRevision'
import { settingsEqual } from '@/lib/projectSettings'
import { canRecordStatus } from '@/lib/statusVersion'
import { NextRequest, NextResponse } from 'next/server'
import type { PoolClient } from 'pg'
import pool from '@/lib/db'
import { getAuthUser, requireProjectWrite } from '@/lib/middleware'
import { success, failure } from '@/lib/result'
import { normalizePlanningStatus } from '@/lib/planningStatus'
import { isViewerAssignmentError, viewerAssignmentError } from '@/lib/projectViewer'
import type { TaskCustomField, TaskCustomValues } from '@/types'

type Params = { params: Promise<{ projectId: string }> }

type SnapshotTask = {
  id: string
  parent_id?: string | null
  task_code?: string | null
  name: string
  assignee?: string | null
  start_date?: string | null
  end_date?: string | null
  original_start_date?: string | null
  original_end_date?: string | null
  duration?: number | null
  duration_unit?: string | null
  percent_done?: number | null
  is_milestone?: boolean | null
  auto_schedule?: boolean | null
  constraint_type?: string | null
  constraint_date?: string | null
  deadline?: string | null
  status?: string | null
  note?: string | null
  custom_values?: TaskCustomValues
  custom_fields?: TaskCustomField[] | null
  order_index?: number | null
  rollup?: boolean | null
  inactive?: boolean | null
  project_boundary?: string | null
  baseline_end_date?: string | null
}

type SnapshotDependency = {
  id: string
  from_task_id: string
  to_task_id: string
  type?: number | null
  lag?: number | null
  active?: boolean | null
}

function asTaskArray(value: unknown): SnapshotTask[] {
  return Array.isArray(value) ? value.filter((t): t is SnapshotTask => !!t && typeof t === 'object' && typeof (t as SnapshotTask).id === 'string') : []
}

function asDependencyArray(value: unknown): SnapshotDependency[] {
  return Array.isArray(value) ? value.filter((d): d is SnapshotDependency => !!d && typeof d === 'object' && typeof (d as SnapshotDependency).id === 'string') : []
}

async function upsertTaskShell(client: PoolClient, projectId: string, task: SnapshotTask) {
  await client.query(
    `INSERT INTO tasks
       (id, project_id, parent_id, task_code, name, assignee, start_date, end_date,
        original_start_date, original_end_date, duration, duration_unit, percent_done,
        is_milestone, auto_schedule, constraint_type, constraint_date, deadline, status,
        note, order_index, rollup, inactive, project_boundary, baseline_end_date,
        is_deleted, deleted_at, custom_values, custom_fields)
     VALUES
       ($1,$2,NULL,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,false,NULL,$25::jsonb,$27::jsonb)
     ON CONFLICT (id) DO UPDATE SET
       task_code = EXCLUDED.task_code,
       name = EXCLUDED.name,
       assignee = EXCLUDED.assignee,
       start_date = EXCLUDED.start_date,
       end_date = EXCLUDED.end_date,
       original_start_date = EXCLUDED.original_start_date,
       original_end_date = EXCLUDED.original_end_date,
       duration = EXCLUDED.duration,
       duration_unit = EXCLUDED.duration_unit,
       percent_done = EXCLUDED.percent_done,
       is_milestone = EXCLUDED.is_milestone,
       auto_schedule = EXCLUDED.auto_schedule,
       constraint_type = EXCLUDED.constraint_type,
       constraint_date = EXCLUDED.constraint_date,
       deadline = EXCLUDED.deadline,
       status = EXCLUDED.status,
       note = EXCLUDED.note,
       order_index = EXCLUDED.order_index,
       rollup = EXCLUDED.rollup,
       inactive = EXCLUDED.inactive,
       project_boundary = EXCLUDED.project_boundary,
       baseline_end_date = EXCLUDED.baseline_end_date,
       custom_values = CASE WHEN $26 THEN EXCLUDED.custom_values ELSE tasks.custom_values END,
       custom_fields = CASE WHEN $28 THEN EXCLUDED.custom_fields ELSE tasks.custom_fields END,
       is_deleted = false,
       deleted_at = NULL,
       updated_at = NOW()`,
    [
      task.id, projectId, task.task_code ?? null, task.name, task.assignee ?? null,
      task.start_date ?? null, task.end_date ?? null,
      task.original_start_date ?? null, task.original_end_date ?? null,
      task.duration ?? null, task.duration_unit ?? 'minute', task.percent_done ?? 0,
      task.is_milestone ?? false, task.auto_schedule ?? true,
      task.constraint_type ?? 'asap', task.constraint_date ?? null, task.deadline ?? null,
      task.status ?? null, task.note ?? null, task.order_index ?? 0,
      task.rollup ?? false, task.inactive ?? false, task.project_boundary ?? 'ask',
      task.baseline_end_date ?? null,
      JSON.stringify(task.custom_values ?? {}), Object.hasOwn(task, 'custom_values'),
      task.custom_fields == null ? null : JSON.stringify(task.custom_fields), Object.hasOwn(task, 'custom_fields'),
    ],
  )
}

export async function POST(req: NextRequest, { params }: Params) {
  const auth = await getAuthUser(req)
  if (!auth.ok) return NextResponse.json(auth, { status: auth.code ?? 401 })
  const writeBlock = await requireProjectWrite(auth,(await params).projectId); if (writeBlock) return writeBlock
  const { projectId } = await params

  if (!(await hasProjectAccess(projectId, auth.value))) {
    return NextResponse.json(failure('Not found', 404), { status: 404 })
  }

  const body = await req.json().catch(() => ({}))
  const versionId = typeof body.id === 'string' ? body.id : ''
  if (!versionId) return NextResponse.json(failure('id required', 400), { status: 400 })

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await lockPlan(client, projectId)
    if (!(await client.query('SELECT id FROM projects WHERE id=$1 AND archived_at IS NULL FOR UPDATE', [projectId])).rowCount) {
      await client.query('ROLLBACK')
      return NextResponse.json(failure('项目已归档或删除，版本恢复已停止', 409), { status: 409 })
    }

    const versionRes = await client.query(
      `SELECT id, version_number, name, status_date, snapshot
       FROM project_versions
       WHERE id = $1 AND project_id = $2 AND is_autosave = false`,
      [versionId, projectId],
    )
    if (!versionRes.rows.length) {
      await client.query('ROLLBACK')
      return NextResponse.json(failure('Version not found', 404), { status: 404 })
    }

    const version = versionRes.rows[0]
    // Old snapshots did not capture settings. Keep the current calendar when restoring one.
    const restoreSettings = Object.hasOwn(version.snapshot ?? {}, 'project_settings')
    const settings = version.snapshot?.project_settings ?? null
    if (restoreSettings) {
      const mode = projectAccessModeSql(auth.value, 2)
      const { rows: [project] } = await client.query(
        `SELECT p.user_id, p.project_settings, ${mode.sql} FROM projects p WHERE p.id = $1 FOR UPDATE OF p`, [projectId, ...mode.values])
      if (!settingsEqual(project.project_settings, settings) &&
        (auth.value.shareProjectId || !canRecordStatus({ ...auth.value, id: auth.value.userId }, project))) {
        await client.query('ROLLBACK')
        return NextResponse.json(failure('版本包含不同的项目设置，请联系项目所有者、项目经理或管理员恢复', 403), { status: 403 })
      }
    }
    const cutoff = version.snapshot?.tracking_status_date ?? version.status_date ?? null
    const tasks = asTaskArray(version.snapshot?.tasks)
    const dependencies = asDependencyArray(version.snapshot?.dependencies)
    if (tasks.length === 0) {
      await client.query('ROLLBACK')
      return NextResponse.json(failure('Version snapshot has no tasks', 400), { status: 400 })
    }

    for (const task of tasks) await upsertTaskShell(client, projectId, task)

    for (const task of tasks) {
      await client.query(
        `UPDATE tasks
         SET parent_id = $1, updated_at = NOW()
         WHERE id = $2 AND project_id = $3`,
        [task.parent_id ?? null, task.id, projectId],
      )
    }

    const taskIds = tasks.map(t => t.id)
    await client.query(
      `UPDATE tasks
       SET is_deleted = true, deleted_at = NOW(), updated_at = NOW()
       WHERE project_id = $1 AND id <> ALL($2::uuid[])`,
      [projectId, taskIds],
    )

    await client.query('DELETE FROM dependencies WHERE project_id = $1', [projectId])
    for (const dep of dependencies) {
      await client.query(
        `INSERT INTO dependencies (id, project_id, from_task_id, to_task_id, type, lag, active)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (id) DO UPDATE SET
           from_task_id = EXCLUDED.from_task_id,
           to_task_id = EXCLUDED.to_task_id,
           type = EXCLUDED.type,
           lag = EXCLUDED.lag,
           active = EXCLUDED.active,
           updated_at = NOW()`,
        [dep.id, projectId, dep.from_task_id, dep.to_task_id, dep.type ?? 2, dep.lag ?? 0, dep.active ?? true],
      )
    }

    // Old versions predate project-line snapshots. Preserve their current lines.
    if (Array.isArray(version.snapshot?.lines)) {
      await client.query('DELETE FROM project_lines WHERE project_id = $1', [projectId])
      for (const line of version.snapshot.lines) {
        await client.query(
          `INSERT INTO project_lines (id, project_id, name, line_date, color, visible)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [line.id, projectId, line.name, line.line_date, line.color, line.visible ?? true],
        )
      }
    }
    await client.query(
      `DELETE FROM project_versions
       WHERE project_id = $1 AND version_number > $2`,
      [projectId, version.version_number],
    )

    await client.query(
      `UPDATE projects
       SET project_settings = CASE WHEN $6 THEN $7::jsonb ELSE project_settings END, progress_mode = $5, status_date = $1, planning_status = $3, custom_fields = COALESCE($4::jsonb, custom_fields), updated_at = NOW()
       WHERE id = $2`,
      [cutoff, projectId, normalizePlanningStatus(version.snapshot?.planning_status), Array.isArray(version.snapshot?.custom_fields) ? JSON.stringify(version.snapshot.custom_fields) : null, version.snapshot?.progress_mode ?? 'auto', restoreSettings, settings ? JSON.stringify(settings) : null],
    )

    const [tasksRes, depsRes] = await Promise.all([
      client.query('SELECT * FROM tasks WHERE project_id = $1 AND is_deleted = false ORDER BY order_index', [projectId]),
      client.query(
        `SELECT d.* FROM dependencies d
         JOIN tasks ft ON ft.id = d.from_task_id AND ft.is_deleted = false
         JOIN tasks tt ON tt.id = d.to_task_id AND tt.is_deleted = false
         WHERE d.project_id = $1`,
        [projectId],
      ),
    ])

    await client.query('COMMIT')

    return NextResponse.json(success({
      restored_version: {
        id: version.id,
        version_number: version.version_number,
        name: version.name,
        status_date: version.status_date,
      },
      snapshot: {
        tasks: tasksRes.rows,
        dependencies: depsRes.rows,
        progress_mode: version.snapshot?.progress_mode ?? 'auto', planning_status: normalizePlanningStatus(version.snapshot?.planning_status),
      },
      deleted_later_versions: true,
    }))
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    if(isViewerAssignmentError(err))return NextResponse.json(failure(viewerAssignmentError,409),{status:409})
    console.error('POST /api/versions/[projectId]/restore:', err)
    return NextResponse.json(failure('Restore failed', 500), { status: 500 })
  } finally {
    client.release()
  }
}
