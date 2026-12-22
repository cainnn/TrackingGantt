import { createHash } from 'node:crypto'
import type { PoolClient } from 'pg'
import type { JwtPayload } from '../auth'
import { formatMinDuration, toDateTimeStr } from '../clientTime'
import { projectAccessModeSql } from '../projectAccess'
import { projectAccessSql } from '../projectAccessPolicy'
import { isHourlyProject } from '../projectPrecision'
import { assignedNames, BOARD_STAGES, storedStage, withStage, type TaskMeta } from '../projectWorkspace'
import {
  buildStatusProposal, canRecordStatus, statusDateLabel, validateStatusRequest,
  type StatusProposal, type StatusRequest, type StatusSource, type StatusSnapshot, type StatusVersionInfo,
} from '../statusVersion'
import { addLifecycleBatch, type LifecycleInput } from '../taskLifecycle'
import { readPlanState } from './planRevision'
import { persistCalibration } from './statusCalibration'
import { withResourceNames } from './taskResourceAssignments'

export class StatusVersionError extends Error {
  constructor(message: string, readonly code: number) { super(message) }
}

const versionFields = `id, version_number AS number, status_date AS "statusDate",
  author_name AS author, created_at AS "savedAt", note, summary`

/** Check the actual grant again in the transaction. Never accept a project,
 * team, stage, author, or task snapshot supplied by the browser. */
export async function statusProject(client: PoolClient, id: string, auth: JwtPayload, review: boolean, writing: boolean) {
  const access = projectAccessSql(auth, 2)
  const mode = projectAccessModeSql(auth, access.values.length + 2)
  const project = (await client.query(`SELECT p.user_id, p.time_granularity, ${mode.sql}
    FROM projects p WHERE p.id = $1 AND (${access.sql}) ${writing ? 'FOR UPDATE OF p' : ''}`,
  [id, ...access.values, ...mode.values])).rows[0]
  if (!project) throw new StatusVersionError('项目不存在或无权访问', 404)
  if (review && !canRecordStatus({ ...auth, id: auth.userId }, project)) {
    throw new StatusVersionError('仅有编辑权限的项目经理、项目所有者和管理员可核对进度', 403)
  }
  return {hourly:isHourlyProject(project.time_granularity),project}
}

export async function readStatusVersions(client: PoolClient, id: string, versionId: string | null) {
  if (!versionId) {
    return (await client.query(`SELECT ${versionFields} FROM project_status_versions WHERE project_id = $1
      ORDER BY status_date DESC, version_number DESC`, [id])).rows
  }
  const version = (await client.query(`SELECT ${versionFields}, snapshot FROM project_status_versions
    WHERE project_id = $1 AND id = $2`, [id, versionId])).rows[0]
  if (!version) throw new StatusVersionError('找不到该状态日期版本', 404)
  return version
}

export async function prepareStatus(client: PoolClient, id: string, hourly: boolean, writing = false) {
  const plan = await readPlanState(client, id)
  const workspace = (await client.query(`SELECT revision, task_meta, resources FROM project_workspace
    WHERE project_id = $1 ${writing ? 'FOR UPDATE' : ''}`, [id])).rows[0]
  const taskMeta: Record<string, TaskMeta> = workspace?.task_meta ?? {}
  const names = await withResourceNames(client, id, taskMeta)
  const latest = (await client.query(`SELECT id, version_number FROM project_status_versions
    WHERE project_id = $1 ORDER BY version_number DESC LIMIT 1`, [id])).rows[0]
  const source: StatusSource = {
    plan, hourly, ...(plan.projectSettings?.workloadMode === 'estimate' && { workspace: { taskMeta: names, resources: workspace?.resources ?? [] } }),
    stages: {}, assignees: {}, workspaceRevision: workspace?.revision ?? 0, latestId: latest?.id ?? null,
  }
  const manualStages: StatusSource['stages'] = {}
  let separateStages = false
  for (const task of plan.tasks) {
    const entry = taskMeta[task.id]
    const manual = storedStage(entry, 'manual')
    if (manual && Object.hasOwn(BOARD_STAGES, manual)) manualStages[task.id] = manual
    if (entry?.manualStage !== undefined) separateStages = true
    const stage = entry?.stage
    if (stage && Object.hasOwn(BOARD_STAGES, stage)) source.stages[task.id] = stage
    source.assignees![task.id] = assignedNames(task, names[task.id])
  }
  if (separateStages) source.manualStages = manualStages
  return { source, taskMeta, names, resources: workspace?.resources ?? [], number: (latest?.version_number ?? 0) + 1 }
}

const fields = { start_date: '开始日期', end_date: '完成日期', duration: '工期', percent_done: '填报进度（%）' } as const

/** Keep the same lifecycle and retrospective audit trails as direct task edits. */
async function applyStatus(client: PoolClient, id: string, userId: string, source: StatusSource,
  taskMeta: Record<string, TaskMeta>, request: StatusRequest, proposal: StatusProposal, number: number) {
  const updates = []
  const events: LifecycleInput[] = []
  const audit: LifecycleInput[] = []
  const previous = new Map(source.plan.tasks.map(t => [t.id, t]))
  let stageChanged = false
  const label = '状态日期 ' + statusDateLabel(request.statusDate, source.hourly) + ' · V' + number
  for (const [i, task] of proposal.tasks.entries()) {
    const record = proposal.records[i]
    const before = previous.get(task.id)!
    if (record.moved || before.percent_done !== task.percent_done) {
      updates.push({ id: task.id, start_date: task.start_date, end_date: task.end_date, duration: task.duration, percent_done: task.percent_done })
    }
    const check = record.check
    const entry = taskMeta[task.id]
    const updateStage = storedStage(entry, request.progressMode) !== record.stage ||
      (request.progressMode === 'manual' && entry?.manualStage !== undefined)
    if ((check || (record.driver && source.stages[task.id])) && updateStage) {
      taskMeta[task.id] = withStage(entry, record.stage, request.progressMode)
      stageChanged = true
    }
    const comment = check?.note || request.note
    const change = check ? check.completed ? (request.progressMode === 'auto' ? '按状态日期完成' : '确认完成') : '剩余 ' + check.remaining + (source.hourly ? ' 小时' : ' 天') :
      record.driver ? '前置任务调整 · ' + record.driver.predecessors.join('、') : '关联排期调整'
    for (const key of Object.keys(fields) as (keyof typeof fields)[]) {
      const display = (value: string | number | null | undefined) => value == null ? null :
        key === 'start_date' || key === 'end_date' ? toDateTimeStr(String(value)) : String(value)
      const oldValue = display(before[key]), newValue = display(task[key])
      if (oldValue === newValue) continue
      const caption = (v: string | null) => v == null ? '—' : key === 'duration' ? formatMinDuration(Number(v)) : v
      const event: LifecycleInput = {
        taskId: task.id, taskCode: task.task_code || task.id.slice(0, 8), projectId: id, userId,
        event_type: 'updated', field_name: key, old_value: oldValue, new_value: newValue,
        description: label + ' · ' + task.name + ' · ' + fields[key] + ' ' + caption(oldValue) + ' → ' + caption(newValue),
        reason: [change, comment].filter(Boolean).join(' · '),
      }
      events.push(event)
      if (record.beforeEnd && (record.beforeEnd <= (source.plan.statusDate ?? '') ||
        statusDateLabel(record.beforeEnd, source.hourly) <= statusDateLabel(request.statusDate, source.hourly))) {
        audit.push(event)
      }
    }
  }
  if (updates.length) {
    const result = await client.query(`UPDATE tasks t SET start_date = x.start_date, end_date = x.end_date,
      duration = x.duration, percent_done = x.percent_done, updated_at = NOW()
      FROM jsonb_to_recordset($2::jsonb) AS x(id uuid, start_date timestamp, end_date timestamp, duration integer, percent_done integer)
      WHERE t.project_id = $1 AND t.id = x.id AND NOT t.is_deleted`, [id, JSON.stringify(updates)])
    if (result.rowCount !== updates.length) throw new StatusVersionError('任务已变更，请重新核对', 409)
    await persistCalibration(client, id, source.plan.tasks, proposal.tasks, source.plan.dependencies)
  }
  if (stageChanged) {
    await client.query(`INSERT INTO project_workspace(project_id, revision, task_meta) VALUES ($1, 1, $2::jsonb)
      ON CONFLICT(project_id) DO UPDATE SET task_meta = EXCLUDED.task_meta, revision = project_workspace.revision + 1,
      updated_at = NOW()`, [id, JSON.stringify(taskMeta)])
  }
  for (let i = 0; i < events.length; i += 500) await addLifecycleBatch(client, events.slice(i, i + 500))
  if (audit.length) {
    await client.query(`INSERT INTO task_change_log
      (project_id, task_id, status_date_at_change, field, old_value, new_value, reason, changed_by)
      SELECT $1, x."taskId", $2, x.field_name, x.old_value, x.new_value, x.reason, $3
      FROM jsonb_to_recordset($4::jsonb) AS x("taskId" uuid, field_name text, old_value text, new_value text, reason text)`,
    [id, request.statusDate, userId, JSON.stringify(audit)])
  }
  await client.query('UPDATE projects SET status_date = $2, progress_mode = $3 WHERE id = $1',
    [id, request.statusDate, request.progressMode])
}

/** Caller holds both the shared plan lock and the project row lock. */
export async function saveStatusVersion(client: PoolClient, id: string, auth: JwtPayload, hourly: boolean, body: unknown, revision: string) {
  const request = validateStatusRequest(body, hourly)
  const hash = createHash('sha256').update(JSON.stringify({ revision, request })).digest('hex')
  // Check retries before checking the revisions advanced by the first attempt.
  const previous = (await client.query(`SELECT ${versionFields}, created_by, request_hash
    FROM project_status_versions WHERE project_id = $1 AND id = $2`, [id, request.id])).rows[0]
  if (previous) {
    const { created_by, request_hash, ...version } = previous
    if (created_by !== auth.userId || request_hash !== hash) throw new StatusVersionError('版本标识已使用，请重新核对', 409)
    return { version: version as StatusVersionInfo, plan: await readPlanState(client, id), replay: true }
  }
  const { source, taskMeta, names, resources, number } = await prepareStatus(client, id, hourly, true)
  if (revision !== source.plan.revision || request.workspaceRevision !== source.workspaceRevision || request.latestId !== source.latestId) {
    throw new StatusVersionError('计划、看板或状态日期版本已更新。为避免覆盖他人更改，请重新读取并核对。', 409)
  }
  const proposal = buildStatusProposal(source, request)
  await applyStatus(client, id, auth.userId, source, taskMeta, request, proposal, number)
  const plan = await readPlanState(client, id)
  const snapshot: StatusSnapshot = {
    tasks: plan.tasks, dependencies: plan.dependencies, records: proposal.records, planBaseline: plan.planBaseline,
    projectSettings: plan.projectSettings, customFields: plan.customFields, lines: plan.lines, planningStatus: plan.planningStatus,
    workspace: { resources, taskMeta: Object.fromEntries(proposal.records.map(r => [
      r.taskId, { ...names[r.taskId], stage: r.stage, ...(r.driver?.waiting && { waitingFor: r.driver.predecessors }) },
    ])) },
  }
  const version = (await client.query<StatusVersionInfo>(`INSERT INTO project_status_versions
    (id, project_id, version_number, status_date, created_by, author_name, note, request_hash, summary, snapshot)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb) RETURNING ${versionFields}`,
  [request.id, id, number, request.statusDate, auth.userId, auth.username, request.note, hash,
    JSON.stringify(proposal.summary), JSON.stringify(snapshot)])).rows[0]
  return { version, plan, replay: false }
}
