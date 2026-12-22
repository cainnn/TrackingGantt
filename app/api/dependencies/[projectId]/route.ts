import { isHourlyProject, invalidScheduleField } from '../../../../lib/projectPrecision'
import { hasProjectAccess } from '@/lib/projectAccess'
import { isUuid } from '@/lib/projectAccessPolicy'
import { addLifecycle } from '@/lib/taskLifecycle'
import { NextRequest, NextResponse } from 'next/server'
import type { PoolClient } from 'pg'
import pool from '@/lib/db'
import { getAuthUser, requireProjectWrite } from '@/lib/middleware'
import { success, failure } from '@/lib/result'
import { wouldCreateCycle, cascadeDependencies, updateSummaryTasksDates, snapTasksToDayLevel } from '@/lib/scheduling'
import { planDependencyRemoval } from '@/lib/dependencyRemoval'
import type { Task, Dependency } from '@/types'
import { toDateStr } from '@/lib/scheduling'
import { lockAndCheckPlan, planRevisionHeaders, PlanSaveConflict } from '@/lib/server/planRevision'

type Params = { params: Promise<{ projectId: string }> }

const DEP_TYPE_LABEL = ['SS', 'SF', 'FS', 'FF']

async function fetchTaskInfo(client: PoolClient, taskIds: string[]): Promise<Map<string, { task_code: string; name: string }>> {
  if (taskIds.length === 0) return new Map()
  const ph = taskIds.map((_, i) => `$${i + 1}`).join(',')
  const r = await client.query(
    `SELECT id, task_code, name FROM tasks WHERE id IN (${ph})`,
    taskIds,
  )
  const m = new Map<string, { task_code: string; name: string }>()
  for (const row of r.rows) m.set(row.id, { task_code: row.task_code, name: row.name })
  return m
}

async function logDepLifecycle(
  client: PoolClient,
  opts: {
    taskId: string; taskCode: string; projectId: string; userId: string
    event_type: string; description: string; reason?: unknown
  },
) {
  await addLifecycle(client, { ...opts, field_name: 'dependency' })
}

export async function POST(req: NextRequest, { params }: Params) {
  try {
    const auth = await getAuthUser(req)
    if (!auth.ok) return NextResponse.json(auth, { status: auth.code ?? 401 })
    const writeBlock = await requireProjectWrite(auth,(await params).projectId); if (writeBlock) return writeBlock
    const { projectId } = await params

    if (!(await hasProjectAccess(projectId, auth.value)))
      return NextResponse.json(failure('Not found', 404), { status: 404 })

    let body: { id?: string; from_task_id?: string; to_task_id?: string; type?: number; lag?: number; active?: boolean; _reason?: unknown }
    try {
      body = await req.json()
    } catch {
      return NextResponse.json(failure('Invalid JSON body', 400), { status: 400 })
    }
    const { id, from_task_id, to_task_id, type = 2, lag = 0, active = true } = body
    const submittedPlan = req.headers.get('x-gantt-confirmed-save') === '1'
    if (!from_task_id || !to_task_id)
      return NextResponse.json(failure('from_task_id and to_task_id required', 400), { status: 400 })
    if (from_task_id === to_task_id)
      return NextResponse.json(failure('任务不能依赖自身', 400), { status: 400 })

    if (!isUuid(from_task_id) || !isUuid(to_task_id))
      return NextResponse.json(failure('无效的任务 ID', 400), { status: 400 })
    const clientId = isUuid(id) ? id : null
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      await lockAndCheckPlan(client, projectId, req.headers)
      if (clientId) {
        const existing = await client.query('SELECT * FROM dependencies WHERE id = $1', [clientId])
        const saved = existing.rows[0]
        if (saved) {
          if (saved.project_id !== projectId || saved.from_task_id !== from_task_id || saved.to_task_id !== to_task_id) {
            await client.query('ROLLBACK')
            return NextResponse.json(failure('依赖 ID 已被使用，请重新加载项目', 409), { status: 409 })
          }
          const headers = await planRevisionHeaders(client, projectId, req.headers)
          await client.query('COMMIT')
          return NextResponse.json(success({ dependency: saved, updatedTask: null, updatedTasks: [] }), { status: 201, headers })
        }
      }
      const precisionError = invalidScheduleField({ lag })
      if (precisionError) {
        await client.query('ROLLBACK')
        return NextResponse.json(failure(precisionError, 400), { status: 400 })
      }
      const endpoints = await client.query(
        'SELECT id FROM tasks WHERE project_id = $1 AND id IN ($2, $3) AND is_deleted = false',
        [projectId, from_task_id, to_task_id],
      )
      if (endpoints.rows.length !== 2) {
        await client.query('ROLLBACK')
        return NextResponse.json(failure('依赖任务必须属于当前项目', 400), { status: 400 })
      }

      const summaryCheck = await client.query(
        `SELECT DISTINCT parent_id FROM tasks
         WHERE project_id = $1 AND parent_id IN ($2, $3) AND is_deleted = false`,
        [projectId, from_task_id, to_task_id]
      )
      const summaryIds = new Set(summaryCheck.rows.map((r: { parent_id: string }) => r.parent_id))
      if (summaryIds.has(from_task_id)) {
        await client.query('ROLLBACK')
        return NextResponse.json(failure('摘要任务不能作为依赖的前置任务', 400), { status: 400 })
      }
      if (summaryIds.has(to_task_id)) {
        await client.query('ROLLBACK')
        return NextResponse.json(failure('摘要任务不能作为依赖的后继任务', 400), { status: 400 })
      }

      const existingDeps = await client.query(
        `SELECT from_task_id, to_task_id FROM dependencies WHERE project_id = $1`,
        [projectId]
      )
      if (wouldCreateCycle(from_task_id, to_task_id, existingDeps.rows)) {
        await client.query('ROLLBACK')
        return NextResponse.json(failure('创建该依赖会产生循环依赖', 400), { status: 400 })
      }
      const r = await client.query(
        `INSERT INTO dependencies (id, project_id, from_task_id, to_task_id, type, lag, active)
         VALUES (COALESCE($1, gen_random_uuid()),$2,$3,$4,$5,$6,$7) RETURNING *`,
        [clientId, projectId, from_task_id, to_task_id, type, Number(lag) || 0, active],
      )
      // Confirmed saves include the intended manual/automatic task modes.
      // Reconnecting a deleted path must not switch a manual successor to auto.
      if (!submittedPlan) {
        await client.query(
          `UPDATE tasks SET auto_schedule = true, updated_at = NOW()
           WHERE id = $1 AND project_id = $2 AND auto_schedule = false`,
          [to_task_id, projectId]
        )
      }

      // 写依赖 lifecycle
      const taskInfo = await fetchTaskInfo(client, [from_task_id, to_task_id])
      const fromI = taskInfo.get(from_task_id)
      const toI = taskInfo.get(to_task_id)
      if (fromI && toI) {
        const typeLabel = DEP_TYPE_LABEL[type] ?? 'FS'
        const lagStr = Number(lag) ? ` (lag=${lag}d)` : ''
        await logDepLifecycle(client, {
          taskId: to_task_id, taskCode: toI.task_code, projectId,
          userId: auth.value.userId, event_type: 'dep_added', reason: body._reason,
          description: `添加${typeLabel}依赖：「${fromI.name}」(${fromI.task_code}) → 「${toI.name}」(${toI.task_code})${lagStr}`,
        })
      }

      const cascadedIds = submittedPlan ? [] : await cascadeDependencies(client, projectId)
      const summaryUpdated = submittedPlan ? [] : await updateSummaryTasksDates(client, projectId)
      const snappedIds = submittedPlan ? [] : await snapTasksToDayLevel(client, projectId)

      const allUpdatedIds = [...new Set([...cascadedIds, ...summaryUpdated.map(s => s.id), ...snappedIds])]
      let updatedTasks: Record<string, unknown>[] = []
      if (allUpdatedIds.length > 0) {
        const ph = allUpdatedIds.map((_, i) => `$${i + 2}`).join(',')
        const rows = await client.query(
          `SELECT * FROM tasks WHERE project_id = $1 AND id IN (${ph})`,
          [projectId, ...allUpdatedIds]
        )
        updatedTasks = rows.rows as Record<string, unknown>[]
      }
      const headers = await planRevisionHeaders(client, projectId, req.headers)
      await client.query('COMMIT')
      return NextResponse.json(success({
        dependency: r.rows[0],
        updatedTask: updatedTasks[0] ?? null,
        updatedTasks,
      }), { status: 201, headers })
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {})
      throw err
    } finally {
      client.release()
    }
  } catch (err) {
    if (err instanceof PlanSaveConflict) return NextResponse.json(failure(err.message, 409), { status: 409 })
    console.error('POST /api/dependencies:', err)
    const msg = err instanceof Error ? err.message : 'Internal server error'
    return NextResponse.json(failure(msg, 500), { status: 500 })
  }
}

export async function PUT(req: NextRequest, { params }: Params) {
  const auth = await getAuthUser(req)
  if (!auth.ok) return NextResponse.json(auth, { status: auth.code ?? 401 })
  const writeBlock = await requireProjectWrite(auth,(await params).projectId); if (writeBlock) return writeBlock
  const { projectId } = await params

  if (!(await hasProjectAccess(projectId, auth.value)))
    return NextResponse.json(failure('Not found', 404), { status: 404 })

  const { id, type, lag, active, _reason } = await req.json()
  if (!id) return NextResponse.json(failure('id required', 400), { status: 400 })

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await lockAndCheckPlan(client, projectId, req.headers)

    // 查询旧值用于 lifecycle
    const oldRes = await client.query(
      `SELECT * FROM dependencies WHERE id = $1 AND project_id = $2`,
      [id, projectId],
    )
    const old = oldRes.rows[0]
    if (!old) {
      await client.query('ROLLBACK')
      return NextResponse.json(failure('Not found', 404), { status: 404 })
    }

    const precisionError = invalidScheduleField({ lag }, old)
    if (precisionError) {
      await client.query('ROLLBACK')
      return NextResponse.json(failure(precisionError, 400), { status: 400 })
    }
    const r = await client.query(
      `UPDATE dependencies
       SET type = COALESCE($1, type),
           lag  = COALESCE($2, lag),
           active = COALESCE($5, active),
           retained_schedule = CASE WHEN (type,lag,active) IS DISTINCT FROM
             (COALESCE($1,type),COALESCE($2,lag),COALESCE($5,active)) THEN NULL ELSE retained_schedule END
       WHERE id = $3 AND project_id = $4 RETURNING *`,
      [type ?? null, lag ?? null, id, projectId, active ?? null]
    )
    const cur = r.rows[0]

    // 依赖 lifecycle
    const taskInfo = await fetchTaskInfo(client, [old.from_task_id, old.to_task_id])
    const fromI = taskInfo.get(old.from_task_id)
    const toI = taskInfo.get(old.to_task_id)
    if (fromI && toI) {
      const oldType = DEP_TYPE_LABEL[old.type] ?? 'FS'
      const newType = DEP_TYPE_LABEL[cur.type] ?? 'FS'
      const oldLag = old.lag ?? 0
      const newLag = cur.lag ?? 0
      const oldAct = old.active ?? true
      const newAct = cur.active ?? true
      const parts: string[] = []
      if (oldType !== newType) parts.push(`类型 ${oldType}→${newType}`)
      if (oldLag !== newLag) parts.push(`lag ${oldLag}d→${newLag}d`)
      if (oldAct !== newAct) parts.push(newAct ? '启用' : '禁用')
      if (parts.length > 0) {
        await logDepLifecycle(client, {
          taskId: old.to_task_id, taskCode: toI.task_code, projectId,
          userId: auth.value.userId, event_type: 'dep_updated', reason: _reason,
          description: `修改依赖「${fromI.name}」(${fromI.task_code}) → 「${toI.name}」(${toI.task_code})：${parts.join('，')}`,
        })
      }
    }

    const submittedPlan = req.headers.get('x-gantt-confirmed-save') === '1'
    const cascadedIds = submittedPlan ? [] : await cascadeDependencies(client, projectId)
    const summaryUpdated = submittedPlan ? [] : await updateSummaryTasksDates(client, projectId)
    const snappedIds = submittedPlan ? [] : await snapTasksToDayLevel(client, projectId)

    const allUpdatedIds = [...new Set([...cascadedIds, ...summaryUpdated.map(s => s.id), ...snappedIds])]
    let updatedTasks: Record<string, unknown>[] = []
    if (allUpdatedIds.length > 0) {
      const ph = allUpdatedIds.map((_, i) => `$${i + 2}`).join(',')
      const rows = await client.query(
        `SELECT * FROM tasks WHERE project_id = $1 AND id IN (${ph})`,
        [projectId, ...allUpdatedIds]
      )
      updatedTasks = rows.rows as Record<string, unknown>[]
    }

    const headers = await planRevisionHeaders(client, projectId, req.headers)
    await client.query('COMMIT')
    return NextResponse.json(success({
      dependency: cur,
      updatedTasks,
    }), { headers })
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    if (err instanceof PlanSaveConflict) return NextResponse.json(failure(err.message, 409), { status: 409 })
    console.error('PUT /api/dependencies:', err)
    const msg = err instanceof Error ? err.message : 'Internal server error'
    return NextResponse.json(failure(msg, 500), { status: 500 })
  } finally {
    client.release()
  }
}

export async function DELETE(req: NextRequest, { params }: Params) {
  const auth = await getAuthUser(req)
  if (!auth.ok) return NextResponse.json(auth, { status: auth.code ?? 401 })
  const writeBlock = await requireProjectWrite(auth,(await params).projectId); if (writeBlock) return writeBlock
  const { projectId } = await params

  if (!(await hasProjectAccess(projectId, auth.value)))
    return NextResponse.json(failure('Not found', 404), { status: 404 })

  const { id, _reason } = await req.json()
  if (!id) return NextResponse.json(failure('id required', 400), { status: 400 })

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await lockAndCheckPlan(client, projectId, req.headers)
    // 取出旧依赖用于 lifecycle，并在级联前删除
    const oldRes = await client.query(
      `SELECT * FROM dependencies WHERE id = $1 AND project_id = $2`,
      [id, projectId],
    )
    const old = oldRes.rows[0]
    if (!old) {
      const headers = await planRevisionHeaders(client, projectId, req.headers)
      await client.query('COMMIT')
      return NextResponse.json(success({ deleted: id }), { headers })
    }
    await client.query(
      'DELETE FROM dependencies WHERE id = $1 AND project_id = $2',
      [id, projectId],
    )

    const taskInfo = await fetchTaskInfo(client, [old.from_task_id, old.to_task_id])
    const fromI = taskInfo.get(old.from_task_id)
    const toI = taskInfo.get(old.to_task_id)
    if (fromI && toI) {
      const typeLabel = DEP_TYPE_LABEL[old.type] ?? 'FS'
      await logDepLifecycle(client, {
        taskId: old.to_task_id, taskCode: toI.task_code, projectId,
        userId: auth.value.userId, event_type: 'dep_removed', reason: _reason,
        description: `删除${typeLabel}依赖：「${fromI.name}」(${fromI.task_code}) → 「${toI.name}」(${toI.task_code})`,
      })
    }

    // Confirmed saves contain the exact client preview. Direct API deletions use
    // the same planner, inside this transaction and revision lock.
    const submittedPlan = req.headers.get('x-gantt-confirmed-save') === '1'
    const allUpdatedIds: string[] = []
    if (!submittedPlan) {
      const taskRows = await client.query('SELECT * FROM tasks WHERE project_id = $1 AND is_deleted = false', [projectId])
      const depRows = await client.query('SELECT * FROM dependencies WHERE project_id = $1', [projectId])
      const projectRows = await client.query('SELECT time_granularity FROM projects WHERE id = $1', [projectId])
      const tasks: Task[] = taskRows.rows.map(t => ({ ...t,
        start_date: toDateStr(t.start_date), end_date: toDateStr(t.end_date), constraint_date: toDateStr(t.constraint_date),
        original_start_date: toDateStr(t.original_start_date), original_end_date: toDateStr(t.original_end_date),
      }))
      const plan = planDependencyRemoval(tasks, [...depRows.rows, old] as Dependency[], [id], {
        isMinute: isHourlyProject(projectRows.rows[0]?.time_granularity),
      })
      for (const task of plan.updatedTasks) {
        await client.query(`UPDATE tasks SET start_date = $1, end_date = $2, duration = $3,
          original_start_date = $4, original_end_date = $5, updated_at = NOW()
          WHERE id = $6 AND project_id = $7`, [task.start_date, task.end_date, task.duration,
          task.original_start_date, task.original_end_date, task.id, projectId])
        allUpdatedIds.push(task.id)
      }
    }
    let updatedTasks: Record<string, unknown>[] = []
    if (allUpdatedIds.length > 0) {
      const ph = allUpdatedIds.map((_, i) => `$${i + 2}`).join(',')
      const rows = await client.query(
        `SELECT * FROM tasks WHERE project_id = $1 AND id IN (${ph})`,
        [projectId, ...allUpdatedIds]
      )
      updatedTasks = rows.rows as Record<string, unknown>[]
    }

    const headers = await planRevisionHeaders(client, projectId, req.headers)
    await client.query('COMMIT')
    return NextResponse.json(success({ deleted: id, updatedTasks }), { headers })
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    if (err instanceof PlanSaveConflict) return NextResponse.json(failure(err.message, 409), { status: 409 })
    console.error('DELETE /api/dependencies:', err)
    const msg = err instanceof Error ? err.message : 'Internal server error'
    return NextResponse.json(failure(msg, 500), { status: 500 })
  } finally {
    client.release()
  }
}
