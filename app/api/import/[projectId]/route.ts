import { allowed, deniedBenefit } from '@/lib/server/benefits'
import {isViewerAssignmentError,viewerAssignmentError} from '@/lib/projectViewer'
import { isHourlyProject, invalidScheduleField } from '../../../../lib/projectPrecision'
import { getAccessibleProject } from '@/lib/projectAccess'
import { lockPlan } from '@/lib/server/planRevision'
import { validReportedPercent } from '@/lib/projectProgress'
import { NextRequest, NextResponse } from 'next/server'
import { randomUUID } from 'crypto'
import { PoolClient } from 'pg'
import pool from '@/lib/db'
import { getAuthUser, requireProjectWrite } from '@/lib/middleware'
import { success, failure } from '@/lib/result'
import {
  cascadeDependencies,
  updateSummaryTasksDates,
} from '@/lib/scheduling'
import { diffSnapshots, type SnapshotTask } from '@/lib/versionDiff'
import { normalizePlanningStatus } from '@/lib/planningStatus'
import { CustomFieldError, mergeImportedCustomFields, normalizeCustomFields, mergeTaskAttributes } from '@/lib/taskCustomFields'
import type { TaskCustomField, TaskCustomValues } from '@/types'

type Params = { params: Promise<{ projectId: string }> }

/** 归一化为 ISO datetime 'YYYY-MM-DDTHH:mm:ss'，保留分钟级时间 */
function toDateStr(v: unknown): string | null {
  if (!v) return null
  const s = String(v).trim()
  if (!s) return null
  const m = s.match(/^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/)
  if (m) {
    const hh = m[2] ?? '00', mm = m[3] ?? '00', ss = m[4] ?? '00'
    return `${m[1]}T${hh}:${mm}:${ss}`
  }
  const d = new Date(s)
  if (!isNaN(d.getTime())) {
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}` +
           `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  }
  return null
}

interface ImportTask {
  custom_fields?: TaskCustomField[]
  custom_values?: TaskCustomValues
  task_code: string
  level: number
  parent_task_code: string
  name: string
  assignee: string | null
  start_date: string | null
  end_date: string | null
  duration: number | null
  is_milestone: boolean
  auto_schedule: boolean
  note: string | null
  percent_done?: number | null
  constraint_type?: string | null
  constraint_date?: string | null
  rollup?: boolean
  inactive?: boolean
  project_boundary?: string | null
  status?: string | null
  deadline?: string | null
  baseline_end_date?: string | null
}

interface ImportDep {
  from_task_code: string
  to_task_code: string
  type: number
  lag: number
  active?: boolean
}

/** 允许的最大日期跨度（天） */
const MAX_DATE_SPAN_DAYS = 3650

/**
 * 服务端校验导入数据，返回错误消息数组。空数组表示通过。
 */
function validateImportTasks(
  tasks: ImportTask[],
  deps: ImportDep[],
): string[] {
  const errors: string[] = []
  const codeSet = new Set(tasks.map(t => t.task_code))

  // 1. 循环父引用检测
  const parentMap = new Map<string, string>()
  for (const t of tasks) {
    // 自引用
    if (t.parent_task_code === t.task_code) {
      errors.push(`任务「${t.name}」(${t.task_code}) 的父任务指向自己`)
      continue
    }
    if (t.parent_task_code && codeSet.has(t.parent_task_code)) {
      parentMap.set(t.task_code, t.parent_task_code)
    }
  }
  {
    const visited = new Set<string>()
    const inStack = new Set<string>()
    const findCycle = (code: string): boolean => {
      if (inStack.has(code)) return true
      if (visited.has(code)) return false
      visited.add(code)
      inStack.add(code)
      const p = parentMap.get(code)
      if (p && findCycle(p)) {
        errors.push(`父任务循环引用涉及任务 ${code}`)
        return true
      }
      inStack.delete(code)
      return false
    }
    for (const code of parentMap.keys()) {
      if (!visited.has(code) && findCycle(code)) break
    }
  }

  // 2. 依赖循环检测
  {
    const adj = new Map<string, string[]>()
    for (const d of deps) {
      if (!codeSet.has(d.from_task_code) || !codeSet.has(d.to_task_code)) continue
      if (d.from_task_code === d.to_task_code) {
        errors.push(`任务 ${d.from_task_code} 依赖指向自身`)
        continue
      }
      if (!adj.has(d.from_task_code)) adj.set(d.from_task_code, [])
      adj.get(d.from_task_code)!.push(d.to_task_code)
    }
    const visited = new Set<string>()
    const inStack = new Set<string>()
    const findCycle = (code: string): boolean => {
      if (inStack.has(code)) return true
      if (visited.has(code)) return false
      visited.add(code)
      inStack.add(code)
      for (const next of adj.get(code) ?? []) {
        if (findCycle(next)) {
          errors.push(`依赖循环引用涉及任务 ${code}`)
          return true
        }
      }
      inStack.delete(code)
      return false
    }
    for (const code of adj.keys()) {
      if (!visited.has(code) && findCycle(code)) break
    }
  }

  // 3. 日期校验
  let globalMin: string | null = null
  let globalMax: string | null = null
  // 支持 YYYY-MM-DD 或 YYYY-MM-DDTHH:mm:ss（分钟级合并后 toDateStr 已统一带时间）
  const validDate = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?)?$/

  for (const t of tasks) {
    if (t.start_date && !validDate.test(t.start_date)) {
      errors.push(`任务「${t.name}」(${t.task_code}) 开始日期格式无效：${t.start_date}`)
    }
    if (t.end_date && !validDate.test(t.end_date)) {
      errors.push(`任务「${t.name}」(${t.task_code}) 结束日期格式无效：${t.end_date}`)
    }
    if (t.start_date && t.end_date && validDate.test(t.start_date) && validDate.test(t.end_date) && t.start_date > t.end_date) {
      errors.push(`任务「${t.name}」(${t.task_code}) 开始日期 ${t.start_date} 晚于结束日期 ${t.end_date}`)
    }
    if (t.start_date && validDate.test(t.start_date)) {
      if (!globalMin || t.start_date < globalMin) globalMin = t.start_date
    }
    if (t.end_date && validDate.test(t.end_date)) {
      if (!globalMax || t.end_date > globalMax) globalMax = t.end_date
    }
  }

  if (globalMin && globalMax) {
    const span = Math.round(
      (new Date(globalMin + 'T00:00:00').getTime() - new Date(globalMax + 'T00:00:00').getTime()) / -86_400_000
    )
    if (span > MAX_DATE_SPAN_DAYS) {
      errors.push(`日期跨度 ${span} 天（${globalMin} ~ ${globalMax}）超过上限 ${MAX_DATE_SPAN_DAYS} 天`)
    }
  }

  return errors
}

// Full replace: delete all existing, insert from Excel
async function importReplace(
  client: PoolClient,
  projectId: string,
  importTasks: ImportTask[],
  importDeps: ImportDep[],
) {
  await client.query('DELETE FROM dependencies WHERE project_id = $1', [projectId])
  await client.query('DELETE FROM task_lifecycle WHERE task_id IN (SELECT id FROM tasks WHERE project_id = $1)', [projectId])
  await client.query('DELETE FROM tasks WHERE project_id = $1', [projectId])

  const codeToId = new Map<string, string>()
  importTasks.forEach(t => codeToId.set(t.task_code, randomUUID()))

  for (let i = 0; i < importTasks.length; i++) {
    const t = importTasks[i]
    const id = codeToId.get(t.task_code)!
    const rawParentId = t.parent_task_code ? (codeToId.get(t.parent_task_code) ?? null) : null
    // 防止自引用：parent_id 不能等于自身 id
    const parentId = rawParentId === id ? null : rawParentId
    await client.query(
      `INSERT INTO tasks (id, project_id, parent_id, task_code, name, assignee,
       start_date, end_date, duration, is_milestone, auto_schedule, note, order_index,
       is_deleted, percent_done, duration_unit,
       constraint_type, constraint_date, rollup, inactive, project_boundary,
       status, deadline, baseline_end_date, custom_values, custom_fields)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,false,$14,'minute',
               $15,$16,$17,$18,$19,$20,$21,$22,$23::jsonb,$24::jsonb)`,
      [id, projectId, parentId, t.task_code, t.name, t.assignee,
       t.start_date, t.end_date, t.duration, t.is_milestone,
       t.auto_schedule, t.note, i,
       t.percent_done ?? 0,
       t.constraint_type ?? 'asap', toDateStr(t.constraint_date),
       t.rollup ?? false, t.inactive ?? false, t.project_boundary ?? 'ask',
       t.status ?? null, toDateStr(t.deadline), toDateStr(t.baseline_end_date), JSON.stringify(t.custom_values ?? {}), JSON.stringify(t.custom_fields ?? [])]
    )
  }

  for (const dep of importDeps) {
    const fromId = codeToId.get(dep.from_task_code)
    const toId = codeToId.get(dep.to_task_code)
    if (!fromId || !toId) continue
    await client.query(
      `INSERT INTO dependencies (project_id, from_task_id, to_task_id, type, lag, active)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [projectId, fromId, toId, dep.type, dep.lag, dep.active !== false]
    )
  }
}

// Merge: update existing tasks (by task_code), insert new ones, add new deps
async function importMerge(
  client: PoolClient,
  projectId: string,
  importTasks: ImportTask[],
  importDeps: ImportDep[],
) {
  // Load existing tasks and build code->id map
  const existingRes = await client.query(
    'SELECT id, task_code, order_index FROM tasks WHERE project_id = $1 AND is_deleted = false ORDER BY order_index',
    [projectId]
  )
  const existingCodeToId = new Map<string, string>()
  let maxOrder = 0
  for (const row of existingRes.rows) {
    existingCodeToId.set(row.task_code, row.id)
    if (row.order_index > maxOrder) maxOrder = row.order_index
  }

  // Combined code->id map (existing + new)
  const codeToId = new Map(existingCodeToId)

  // Separate tasks into update vs insert
  const toUpdate: (ImportTask & { id: string })[] = []
  const toInsert: ImportTask[] = []
  for (const t of importTasks) {
    const existingId = existingCodeToId.get(t.task_code)
    if (existingId) {
      toUpdate.push({ ...t, id: existingId })
    } else {
      const newId = randomUUID()
      codeToId.set(t.task_code, newId)
      toInsert.push(t)
    }
  }

  // Update existing tasks
  for (const t of toUpdate) {
    const rawParentId = t.parent_task_code ? (codeToId.get(t.parent_task_code) ?? null) : null
    const parentId = rawParentId === t.id ? null : rawParentId
    await client.query(
      `UPDATE tasks SET parent_id=$1, name=$2, assignee=$3, start_date=$4, end_date=$5,
       duration=$6, is_milestone=$7, auto_schedule=$8, note=$9,
       percent_done=COALESCE($12, percent_done),
       constraint_type=COALESCE($13, constraint_type),
       constraint_date=$14,
       rollup=COALESCE($15, rollup),
       inactive=COALESCE($16, inactive),
       project_boundary=COALESCE($17, project_boundary),
       status=COALESCE($18, status),
       deadline=$19,
       baseline_end_date=$20, custom_values=$21::jsonb, custom_fields=$22::jsonb
       WHERE id=$10 AND project_id=$11`,
      [parentId, t.name, t.assignee, t.start_date, t.end_date,
       t.duration, t.is_milestone, t.auto_schedule, t.note, t.id, projectId,
       t.percent_done ?? null,
       t.constraint_type ?? null, toDateStr(t.constraint_date),
       t.rollup ?? null, t.inactive ?? null, t.project_boundary ?? null,
       t.status ?? null, toDateStr(t.deadline), toDateStr(t.baseline_end_date), JSON.stringify(t.custom_values ?? {}), JSON.stringify(t.custom_fields ?? [])]
    )
  }

  // Insert new tasks
  let orderIdx = maxOrder + 1
  for (const t of toInsert) {
    const id = codeToId.get(t.task_code)!
    const rawParentId = t.parent_task_code ? (codeToId.get(t.parent_task_code) ?? null) : null
    const parentId = rawParentId === id ? null : rawParentId
    await client.query(
      `INSERT INTO tasks (id, project_id, parent_id, task_code, name, assignee,
       start_date, end_date, duration, is_milestone, auto_schedule, note, order_index,
       is_deleted, percent_done, duration_unit,
       constraint_type, constraint_date, rollup, inactive, project_boundary,
       status, deadline, baseline_end_date, custom_values, custom_fields)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,false,$14,'minute',
               $15,$16,$17,$18,$19,$20,$21,$22,$23::jsonb,$24::jsonb)`,
      [id, projectId, parentId, t.task_code, t.name, t.assignee,
       t.start_date, t.end_date, t.duration, t.is_milestone,
       t.auto_schedule, t.note, orderIdx++,
       t.percent_done ?? 0,
       t.constraint_type ?? 'asap', toDateStr(t.constraint_date),
       t.rollup ?? false, t.inactive ?? false, t.project_boundary ?? 'ask',
       t.status ?? null, toDateStr(t.deadline), toDateStr(t.baseline_end_date), JSON.stringify(t.custom_values ?? {}), JSON.stringify(t.custom_fields ?? [])]
    )
  }

  // Process dependencies: for each imported dep, upsert
  for (const dep of importDeps) {
    const fromId = codeToId.get(dep.from_task_code)
    const toId = codeToId.get(dep.to_task_code)
    if (!fromId || !toId) continue
    // Check if dep already exists
    const existing = await client.query(
      'SELECT id FROM dependencies WHERE project_id=$1 AND from_task_id=$2 AND to_task_id=$3',
      [projectId, fromId, toId]
    )
    if (existing.rows.length > 0) {
      await client.query(
        'UPDATE dependencies SET type=$1, lag=$2, active=$3 WHERE id=$4',
        [dep.type, dep.lag, dep.active !== false, existing.rows[0].id]
      )
    } else {
      await client.query(
        `INSERT INTO dependencies (project_id, from_task_id, to_task_id, type, lag, active)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [projectId, fromId, toId, dep.type, dep.lag, dep.active !== false]
      )
    }
  }

  return { updated: toUpdate.length, inserted: toInsert.length }
}

export async function POST(req: NextRequest, { params }: Params) {
  const auth = await getAuthUser(req)
  if (!auth.ok) return NextResponse.json(auth, { status: auth.code ?? 401 })
  const writeBlock = await requireProjectWrite(auth,(await params).projectId); if (writeBlock) return writeBlock
  const { projectId } = await params

  const owned = await getAccessibleProject(projectId, auth.value)
  if (owned.rows.length === 0) {
    return NextResponse.json(failure('Project not found', 404), { status: 404 })
  }

  let body: {
    tasks: ImportTask[];
    dependencies: ImportDep[];
    mode?: 'replace' | 'merge';
    custom_fields?: TaskCustomField[];
    status_date?: string | null;
    project_lines?: Array<{ name: string; line_date: string; color: string; visible: boolean }>;
  }
  try {
    body = await req.json()
  } catch {
    return NextResponse.json(failure('Invalid JSON', 400), { status: 400 })
  }

  const { tasks: rawTasks, dependencies: importDeps = [], mode = 'replace', status_date, project_lines } = body ?? {}
  if (!Array.isArray(rawTasks) || rawTasks.length === 0 || rawTasks.some(t => !t || typeof t.task_code !== 'string') || !Array.isArray(importDeps) || importDeps.some(d => !d)) {
    return NextResponse.json(failure('导入任务或依赖关系格式无效', 400), { status: 400 })
  }
  if (rawTasks.some(t => t.percent_done != null && !validReportedPercent(t.percent_done))) {
    return NextResponse.json(failure('完成比例须为 0 到 100 的整数', 400), {status: 400})
  }
  // Sanitize dates on all tasks
  const importTasks = (rawTasks as ImportTask[]).map(t => ({
    ...t,
    start_date: toDateStr(t.start_date),
    end_date: toDateStr(t.end_date),
  }))
  if (!Array.isArray(importTasks) || importTasks.length === 0) {
    return NextResponse.json(failure('No tasks to import', 400), { status: 400 })
  }

  if (!allowed(auth.value,'customFields') && (body.custom_fields?.length ||
    importTasks.some(t=>t.custom_fields?.length || Object.keys(t.custom_values??{}).length)))return deniedBenefit('customFields')
  const codes = importTasks.map(t => t.task_code)
  const uniqueCodes = new Set(codes)
  if (uniqueCodes.size !== codes.length) {
    return NextResponse.json(failure('Duplicate task codes found', 400), { status: 400 })
  }

  // ── 数据完整性校验：阻止会导致渲染崩溃的数据 ──
  const validationErrors = validateImportTasks(importTasks, importDeps)
  const statusError = invalidScheduleField({ status_date }, owned.rows[0])
  if (statusError) validationErrors.push(`状态日期：${statusError}`)
  for (const task of importTasks) {
    const error = invalidScheduleField({ ...task })
    if (error) validationErrors.push(`任务「${task.name}」：${error}`)
  }
  for (const dep of importDeps) {
    const error = invalidScheduleField({ lag: dep.lag })
    if (error) validationErrors.push(`依赖 ${dep.from_task_code} → ${dep.to_task_code}：${error}`)
  }
  if (validationErrors.length > 0) {
    return NextResponse.json(
      failure('导入数据校验失败：\n' + validationErrors.join('\n'), 400),
      { status: 400 },
    )
  }

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await lockPlan(client, projectId)

    const project = await client.query('SELECT custom_fields FROM projects WHERE id=$1 AND archived_at IS NULL FOR UPDATE', [projectId])
    if (!project.rowCount) {
      await client.query('ROLLBACK')
      return NextResponse.json(failure('项目已归档或删除，导入已停止', 409), { status: 409 })
    }
    const oldFields = normalizeCustomFields(project.rows[0]?.custom_fields ?? [])
    const { fields, idMap } = mergeImportedCustomFields(oldFields, normalizeCustomFields(body.custom_fields ?? []))
    const previous = await client.query('SELECT task_code, custom_values, custom_fields FROM tasks WHERE project_id=$1 AND is_deleted=false', [projectId])
    const previousByCode = new Map<string, { custom_values: TaskCustomValues; custom_fields?: TaskCustomField[] }>(previous.rows.map(t => [t.task_code, t]))
    const legacyImport = importTasks.some(t => !t.custom_fields)
    for (const task of importTasks) {
      const raw = task.custom_values ?? {}
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new CustomFieldError('任务属性值须为键值对象')
      const remapped = Object.fromEntries(Object.entries(raw).map(([id, value]) => [idMap.get(id) ?? id, value]))
      Object.assign(task, mergeTaskAttributes(
        { ...task, custom_values: task.custom_fields ? raw : remapped }, previousByCode.get(task.task_code), fields,
      ))
    }
    if (body.custom_fields && legacyImport) await client.query('UPDATE projects SET custom_fields=$1::jsonb WHERE id=$2', [JSON.stringify(fields), projectId])

    let message: string
    if (mode === 'merge') {
      const { updated, inserted } = await importMerge(client, projectId, importTasks, importDeps)
      message = `合并导入完成：更新 ${updated} 个任务，新增 ${inserted} 个任务，处理 ${importDeps.length} 个依赖关系`
    } else {
      await importReplace(client, projectId, importTasks, importDeps)
      message = `成功替换导入 ${importTasks.length} 个任务和 ${importDeps.length} 个依赖关系`
    }

    // Optionally update status_date
    if (status_date !== undefined) {
      await client.query('UPDATE projects SET status_date = $1 WHERE id = $2', [status_date, projectId])
    }

    // Optionally import project lines (replace all)
    if (project_lines && project_lines.length > 0) {
      await client.query('DELETE FROM project_lines WHERE project_id = $1', [projectId])
      for (const pl of project_lines) {
        await client.query(
          `INSERT INTO project_lines (project_id, name, line_date, color, visible)
           VALUES ($1, $2, $3, $4, $5)`,
          [projectId, pl.name, pl.line_date, pl.color, pl.visible !== false],
        )
      }
    }

    // ── 依赖级联 + 摘要任务日期更新 ─────────────────────────────────
    await cascadeDependencies(client, projectId)
    await updateSummaryTasksDates(client, projectId)

    // ── 读取最终数据 ─────────────────────────────────────────────────
    const tasksRes = await client.query(
      'SELECT * FROM tasks WHERE project_id = $1 AND is_deleted = false ORDER BY order_index',
      [projectId]
    )
    const depsRes = await client.query(
      `SELECT d.* FROM dependencies d
       JOIN tasks ft ON ft.id = d.from_task_id AND ft.is_deleted = false
       JOIN tasks tt ON tt.id = d.to_task_id   AND tt.is_deleted = false
       WHERE d.project_id = $1`,
      [projectId]
    )

    // Fetch updated project for status_date
    const updatedProj = await client.query('SELECT status_date, time_granularity, project_settings, progress_mode, planning_status, custom_fields FROM projects WHERE id = $1', [projectId])
    const updatedStatusDate = updatedProj.rows[0]?.status_date
      ? toDateStr(updatedProj.rows[0].status_date) : null
    const isMinuteProject = isHourlyProject(updatedProj.rows[0]?.time_granularity)

    // Fetch project lines
    const plRes = await client.query(
      'SELECT id, project_id, name, line_date, color, visible FROM project_lines WHERE project_id = $1 ORDER BY line_date',
      [projectId],
    )

    // ── 创建版本快照 ─────────────────────────────────────────────────
    const snapshotTasks = tasksRes.rows
    const snapshotDeps = depsRes.rows
    const snapshot = { tasks: snapshotTasks, dependencies: snapshotDeps, lines: plRes.rows, project_settings: updatedProj.rows[0]?.project_settings ?? null, progress_mode: updatedProj.rows[0]?.progress_mode, planning_status: normalizePlanningStatus(updatedProj.rows[0]?.planning_status), custom_fields: updatedProj.rows[0]?.custom_fields ?? [] }

    const effectiveStatusDate = updatedStatusDate ?? null

    // 计算与上一版本的差异
    const lastRes = await client.query(
      `SELECT id, version_number, status_date, snapshot FROM project_versions
       WHERE project_id = $1 ORDER BY version_number DESC LIMIT 1`,
      [projectId],
    )
    const lastVersion = lastRes.rows[0] ?? null
    let changes = null
    if (lastVersion) {
      const prevTasks: SnapshotTask[] = lastVersion.snapshot?.tasks ?? []
      const diffs = diffSnapshots(prevTasks, snapshotTasks, { isMinute: isMinuteProject, customFields: updatedProj.rows[0]?.custom_fields ?? [],
        previousSettings: lastVersion.snapshot?.project_settings, settings: snapshot.project_settings })
      changes = {
        diffs,
        stats: {
          added: diffs.filter((d: { type: string }) => d.type === 'added').length,
          removed: diffs.filter((d: { type: string }) => d.type === 'removed').length,
          changed: diffs.filter((d: { type: string }) => d.type === 'changed').length,
        },
      }
    }

    const maxRes = await client.query(
      'SELECT COALESCE(MAX(version_number), 0) AS mx FROM project_versions WHERE project_id = $1',
      [projectId],
    )
    const nextVersion = (maxRes.rows[0].mx as number) + 1
    const versionName = `导入 #${nextVersion}`

    const insRes = await client.query(
      `INSERT INTO project_versions (project_id, version_number, name, description, snapshot, changes, status_date, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id, version_number, name, status_date, created_at`,
      [projectId, nextVersion, versionName, `Excel ${mode === 'merge' ? '合并' : '替换'}导入`,
       JSON.stringify(snapshot), changes ? JSON.stringify(changes) : null,
       effectiveStatusDate, auth.value.userId],
    )
    const versionInfo = { ...insRes.rows[0], task_count: snapshotTasks.length, changes }

    await client.query('COMMIT')
    return NextResponse.json(success({
      tasks: tasksRes.rows,
      dependencies: depsRes.rows,
      message,
      status_date: updatedStatusDate,
      project_lines: plRes.rows,
      custom_fields: updatedProj.rows[0]?.custom_fields ?? [],
      version: versionInfo,
    }))
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    if (err instanceof CustomFieldError) return NextResponse.json(failure(err.message, 400), { status: 400 })
    if(isViewerAssignmentError(err))return NextResponse.json(failure(viewerAssignmentError,409),{status:409})
    console.error('Import error:', err)
    return NextResponse.json(failure('Import failed: ' + (err instanceof Error ? err.message : 'Unknown error'), 500), { status: 500 })
  } finally {
    client.release()
  }
}
