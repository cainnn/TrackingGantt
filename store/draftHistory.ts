import { combineReducers, createAction, type Middleware, type UnknownAction } from '@reduxjs/toolkit'
import auth, {logout, setCredentials} from './slices/authSlice'
import project from './slices/projectSlice'
import tasks from './slices/tasksSlice'
import projectLines from './slices/projectLinesSlice'
import versions from './slices/versionsSlice'
import type { Task, Dependency, ProjectLine, PlanningStatus, TaskCustomField, PlanBaseline } from '../types'
import { settingsEqual, type ProjectSettings } from '../lib/projectSettings'
import { baselinesEqual } from '../lib/planBaseline'
import { customFieldsEqual } from '../lib/taskCustomFields'
import { buildSaveDiff, hasAnyDiff, mergeSavedRecords } from '../lib/clientSave'
import { toDateTimeStr } from '../lib/clientTime'
import { normalizePlanningStatus } from '../lib/planningStatus'
import { earliestTaskStart } from '../lib/projectStart'
import { getNewScheduleConflicts, type ScheduleConflict } from '../lib/scheduleConflicts'
import { draftCalibrationLinks } from '../lib/statusCalibration'
import { isHourlyProject } from '../lib/projectPrecision'
import { progressDate } from '../lib/projectProgress'

export interface DraftSnapshot {
  planBaseline?: PlanBaseline | null
  tasks: Task[]
  dependencies: Dependency[]
  statusDate: string | null
  projectSettings?: ProjectSettings | null
  progressMode?: import('../types').ProgressMode
  planningStatus?: PlanningStatus
  customFields?: TaskCustomField[]
  lines: ProjectLine[]
  descriptions: Record<string, string>
}
export interface DraftStep { before: DraftSnapshot; after: DraftSnapshot; label: string; directTaskIds?: string[] }
export interface PendingScheduleEdit extends DraftStep { conflicts: ScheduleConflict[]; selectedIds: string[] }
interface DraftHistory {
  projectId: string | null
  baseline: DraftSnapshot | null
  past: DraftStep[]
  future: DraftStep[]
  saving: boolean
  uncertain: boolean
  submitted: DraftSnapshot | null
  duringSave: DraftStep[]
  pendingScheduleEdit: PendingScheduleEdit | null
}
const empty: DraftHistory = {
  projectId: null, baseline: null, past: [], future: [], saving: false,
  uncertain: false, submitted: null, duringSave: [], pendingScheduleEdit: null,
}
export const initializeDraft = createAction<{ projectId: string; baseline: DraftSnapshot }>('draft/initialize')
export const undoDraft = createAction('draft/undo')
export const redoDraft = createAction('draft/redo')
export const beginDraftSave = createAction('draft/beginSave')
export const failDraftSave = createAction('draft/failSave')
export const cancelDraftSave = createAction('draft/cancelSave')
export type ProgressUpdate = { taskId: string; previous: number; percent: number }
export const beginProgressUpdate = createAction('draft/beginProgressUpdate')
export const finishProgressUpdate = createAction<{ projectId: string; progress?: ProgressUpdate }>('draft/finishProgressUpdate')
export const reconcileDraft = createAction<{ baseline: DraftSnapshot; current: DraftSnapshot }>('draft/reconcile')
export const finishDraftSave = createAction<DraftSnapshot>('draft/finishSave')
export const resetDraft = createAction<DraftSnapshot>('draft/reset')
export const labelDraftStep = createAction<string | { label: string; directTaskIds: string[] }>('draft/label')
export const flushDraftStep = createAction('draft/flush')
export const resolveScheduleConflict = createAction<'cancel' | 'keep'>('draft/resolveScheduleConflict')
const recordStep = createAction<Pick<DraftStep, 'before' | 'label' | 'directTaskIds'> & { selectedIdsBefore: string[] }>('draft/record')
const combined = combineReducers({ auth, project, tasks, projectLines, versions, draft: (s: DraftHistory = empty) => s })
export type DraftRootState = ReturnType<typeof combined>

export function snapshotDraft(state: DraftRootState): DraftSnapshot {
  return {
    tasks: state.tasks.tasks, dependencies: state.tasks.dependencies,
    statusDate: toDateTimeStr(state.project.currentProject?.status_date ?? null),
    projectSettings: state.project.currentProject?.project_settings ?? null,
    progressMode: state.project.currentProject?.progress_mode ?? 'auto',
    planningStatus: normalizePlanningStatus(state.project.currentProject?.planning_status),
    customFields: state.project.currentProject?.custom_fields ?? [],
    planBaseline: state.project.currentProject?.plan_baseline ?? null,
    lines: state.projectLines.lines, descriptions: state.tasks.editDescriptions,
  }
}
export function linesEqual(a: ProjectLine[], b: ProjectLine[]): boolean {
  const normalized = (lines: ProjectLine[]) => lines.map(l => ({
    id: l.id, name: l.name, line_date: l.line_date.slice(0, 10), color: l.color, visible: l.visible,
  })).sort((x, y) => x.id.localeCompare(y.id))
  return JSON.stringify(normalized(a)) === JSON.stringify(normalized(b))
}
export function draftsEqual(a: DraftSnapshot, b: DraftSnapshot): boolean {
  return toDateTimeStr(a.statusDate) === toDateTimeStr(b.statusDate)
    && settingsEqual(a.projectSettings, b.projectSettings)
    && (a.progressMode ?? 'auto') === (b.progressMode ?? 'auto')
    && normalizePlanningStatus(a.planningStatus) === normalizePlanningStatus(b.planningStatus)
    && customFieldsEqual(a.customFields, b.customFields)
    && baselinesEqual(a.planBaseline, b.planBaseline)
    && linesEqual(a.lines, b.lines)
    && !hasAnyDiff(buildSaveDiff(a.tasks, a.dependencies, b.tasks, b.dependencies))
}
export function hasDraftChanges(state: DraftRootState): boolean {
  return !!state.draft.baseline && !draftsEqual(state.draft.baseline, snapshotDraft(state))
}
function restore(state: DraftRootState, value: DraftSnapshot): DraftRootState {
  const base = state.draft.baseline ?? value
  const diff = buildSaveDiff(base.tasks, base.dependencies, value.tasks, value.dependencies)
  const dirtyIds = [...new Set([...diff.tasksToAdd, ...diff.tasksToUpdate].map(t => t.id).concat(diff.tasksToDelete))]
  return {
    ...state,
    tasks: { ...state.tasks, tasks: value.tasks, dependencies: value.dependencies,
      dirtyIds, editDescriptions: value.descriptions,
      selectedIds: state.tasks.selectedIds.filter(id => value.tasks.some(t => t.id === id && !t.is_deleted)),
    },
    projectLines: { ...state.projectLines, lines: value.lines },
    project: { ...state.project,
      currentProject: state.project.currentProject ? { ...state.project.currentProject, project_settings: value.projectSettings ?? null, plan_baseline: value.planBaseline ?? null, status_date: value.statusDate, progress_mode: value.progressMode ?? 'auto', planning_status: normalizePlanningStatus(value.planningStatus), custom_fields: value.customFields ?? [] } : null,
      projects: state.project.projects.map(p => p.id === state.draft.projectId ? { ...p, project_settings: value.projectSettings ?? null, plan_baseline: value.planBaseline ?? null, status_date: value.statusDate, progress_mode: value.progressMode ?? 'auto', planning_status: normalizePlanningStatus(value.planningStatus), custom_fields: value.customFields ?? [] } : p),
    },
  }
}
function rebase(saved: DraftSnapshot, submitted: DraftSnapshot, current: DraftSnapshot): DraftSnapshot {
  return {
    tasks: mergeSavedRecords(saved.tasks, submitted.tasks, current.tasks),
    dependencies: mergeSavedRecords(saved.dependencies, submitted.dependencies, current.dependencies),
    lines: mergeSavedRecords(saved.lines, submitted.lines, current.lines),
    customFields: mergeSavedRecords(saved.customFields ?? [], submitted.customFields ?? [], current.customFields ?? []),
    projectSettings: settingsEqual(current.projectSettings, submitted.projectSettings) ? saved.projectSettings : current.projectSettings,
    planBaseline: baselinesEqual(current.planBaseline, submitted.planBaseline) ? saved.planBaseline : current.planBaseline,
    statusDate: toDateTimeStr(current.statusDate) === toDateTimeStr(submitted.statusDate) ? saved.statusDate : current.statusDate,
    progressMode: (current.progressMode ?? 'auto') === (submitted.progressMode ?? 'auto') ? saved.progressMode : current.progressMode,
    planningStatus: normalizePlanningStatus(current.planningStatus) === normalizePlanningStatus(submitted.planningStatus)
      ? normalizePlanningStatus(saved.planningStatus) : normalizePlanningStatus(current.planningStatus),
    descriptions: Object.fromEntries(Object.entries(current.descriptions).filter(([id, text]) => submitted.descriptions[id] !== text)),
  }
}
function reduceDraftState(state: DraftRootState | undefined, action: UnknownAction): DraftRootState {
  let next = combined(state, action)
  if (action.type === 'tasks/clearTasks' || action.type === 'auth/logout') return { ...next, draft: empty }
  if (initializeDraft.match(action)) {
    const baseline = action.payload.baseline
    const current = snapshotDraft(next)
    return { ...next, draft: { ...empty, projectId: action.payload.projectId, baseline,
      past: draftsEqual(baseline, current) ? [] : [{ before: baseline, after: current, label: '自动排程' }],
    } }
  }
  const history = next.draft
  if (!history.baseline) return next
  if (beginProgressUpdate.match(action)) return { ...next, draft: { ...history, saving: true } }
  if (finishProgressUpdate.match(action)) {
    if (history.projectId !== action.payload.projectId || history.submitted) return next
    const { progress } = action.payload
    if (!progress) return { ...next, draft: { ...history, saving: false } }
    // A board/list action commits just one field. Preserve edits to other
    // fields and ensure undoing them cannot roll back the server's progress.
    const { taskId, previous, percent } = progress
    const apply = (snap: DraftSnapshot): DraftSnapshot => ({
      ...snap, tasks: snap.tasks.map(t => t.id === taskId && (t.percent_done ?? 0) === previous
        ? { ...t, percent_done: percent } : t),
    })
    const step = <T extends DraftStep>(s: T): T => ({ ...s, before: apply(s.before), after: apply(s.after) })
    const current = apply(snapshotDraft(next))
    next = { ...next, draft: { ...history, saving: false, baseline: apply(history.baseline),
      past: history.past.map(step), future: history.future.map(step),
      pendingScheduleEdit: history.pendingScheduleEdit && step(history.pendingScheduleEdit),
    } }
    return restore(next, current)
  }
  if (resolveScheduleConflict.match(action)) {
    const pending = history.pendingScheduleEdit
    if (!pending) return next
    if (action.payload === 'cancel' || next.auth.user?.role === 'view' || next.tasks.viewSnapshot) {
      return { ...next, draft: { ...history, pendingScheduleEdit: null } }
    }
    const { conflicts: _conflicts, selectedIds, ...step } = pending
    next = restore(next, step.after)
    return { ...next, tasks: { ...next.tasks, selectedIds: selectedIds.filter(id => step.after.tasks.some(t => t.id === id && !t.is_deleted)) },
      draft: { ...history, pendingScheduleEdit: null, past: [...history.past, step].slice(-100), future: [],
        duringSave: history.submitted ? [...history.duringSave, step] : history.duringSave } }
  }
  if (recordStep.match(action)) {
    const after = snapshotDraft(next)
    if (draftsEqual(action.payload.before, after)) return next
    const { selectedIdsBefore, ...description } = action.payload
    // Bind the warning to this edit so cancel, undo and redo restore both
    // the dates and the exact dependency conditions that were reviewed.
    const { before, directTaskIds } = description
    if (directTaskIds?.length && after.progressMode === 'auto' && after.statusDate) {
      const cutoff = progressDate(after.statusDate, isHourlyProject(next.project.currentProject?.time_granularity))
      const links = draftCalibrationLinks(before, after, directTaskIds, cutoff)
      if (links !== after.dependencies) {
        after.dependencies = links
        next = { ...next, tasks: { ...next.tasks, dependencies: after.dependencies } }
      }
    }
    const step = { ...description, after }
    const conflicts = getNewScheduleConflicts(step.before, after)
    if (conflicts.length) {
      const selectedIds = next.tasks.selectedIds
      next = restore(next, step.before)
      return { ...next, tasks: { ...next.tasks, selectedIds: selectedIdsBefore },
        draft: { ...history, pendingScheduleEdit: { ...step, conflicts, selectedIds } } }
    }
    return { ...next, draft: { ...history, past: [...history.past, step].slice(-100), future: [],
      duringSave: history.submitted ? [...history.duringSave, step] : history.duringSave,
    } }
  }
  if (undoDraft.match(action) || redoDraft.match(action)) {
    if (history.saving || history.uncertain || history.pendingScheduleEdit || next.tasks.viewSnapshot) return next
    const undo = undoDraft.match(action)
    const step = (undo ? history.past : history.future).at(-1)
    if (!step) return next
    next = restore(next, undo ? step.before : step.after)
    return { ...next, draft: { ...history,
      past: undo ? history.past.slice(0, -1) : [...history.past, step],
      future: undo ? [...history.future, step] : history.future.slice(0, -1),
    } }
  }
  if (beginDraftSave.match(action) && !history.pendingScheduleEdit) return { ...next, draft: { ...history,
    saving: true, submitted: snapshotDraft(next), duringSave: [], future: [],
  } }
  if (failDraftSave.match(action)) return { ...next, draft: { ...history, saving: false, uncertain: true } }
  // A preflight rejection has issued no writes. Keep any earlier uncertainty,
  // but do not disable undo just because the current validation failed.
  if (cancelDraftSave.match(action)) return { ...next, draft: { ...history, saving: false, submitted: null, duringSave: [] } }
  if (reconcileDraft.match(action)) {
    if (history.saving || history.pendingScheduleEdit || next.tasks.viewSnapshot || next.auth.user?.role === 'view') return next
    const { baseline, current } = action.payload
    const past = draftsEqual(baseline, current) ? [] : [{ before: baseline, after: current, label: '核对后台变更' }]
    next = { ...next, draft: { ...empty, projectId: history.projectId, baseline, past } }
    return restore(next, current)
  }
  if (finishDraftSave.match(action)) {
    const saved = action.payload
    const submitted = history.submitted ?? snapshotDraft(next)
    const current = rebase(saved, submitted, snapshotDraft(next))
    const past = history.duringSave.map(step => ({ ...step,
      before: rebase(saved, submitted, step.before), after: rebase(saved, submitted, step.after),
    })).filter(step => !draftsEqual(step.before, step.after)).slice(-100)
    const pending = history.pendingScheduleEdit
    const pendingScheduleEdit = pending ? { ...pending,
      before: rebase(saved, submitted, pending.before), after: rebase(saved, submitted, pending.after),
    } : null
    next = { ...next, draft: { ...empty, projectId: history.projectId, baseline: saved, past, pendingScheduleEdit } }
    return restore(next, current)
  }
  if (resetDraft.match(action)) {
    next = { ...next, draft: { ...empty, projectId: history.projectId, baseline: action.payload } }
    return restore(next, action.payload)
  }
  return next
}

export function rootReducer(state: DraftRootState | undefined, action: UnknownAction): DraftRootState {
  // A different account, workspace or share session starts with an empty plan,
  // directory, version list and draft history. A subscription refresh does not.
  if (logout.match(action) || (setCredentials.match(action) && (
    action.payload.user.id !== state?.auth.user?.id ||
    action.payload.user.teamId !== state?.auth.user?.teamId ||
    (!action.payload.user.teamId && action.payload.token !== state?.auth.token)
  ))) return combined(undefined, action)
  const next = reduceDraftState(state, action)
  const current = next.project.currentProject
  if (!current) return next
  const start = earliestTaskStart(next.tasks.tasks.filter(task => task.project_id === current.id))
  if (current.start_date === start) return next
  return { ...next, project: { ...next.project,
    currentProject: { ...current, start_date: start },
    projects: next.project.projects.map(p => p.id === current.id ? { ...p, start_date: start } : p),
  } }
}

// A user event may dispatch several synchronous updates (task, dependencies,
// cascade and reason). Capture the event as one step, never a network request.
// Explicit save/reset/undo actions flush the event before crossing a boundary.
const mutations = new Set([
  'tasks/setTasks', 'tasks/addTasks', 'tasks/updateTasks', 'tasks/deleteTasks',
  'tasks/addDependency', 'tasks/removeDependency', 'tasks/updateDependency',
  'project/setStatusDate', 'project/setPlanningStatus', 'project/setProgressMode', 'project/setProjectSettings', 'project/setCustomFields', 'project/setPlanBaseline', 'projectLines/setProjectLines', 'projectLines/addProjectLine',
  'projectLines/updateProjectLine', 'projectLines/removeProjectLine',
])
export const createDraftMiddleware = (): Middleware<{}, DraftRootState> => api => {
  let before: DraftSnapshot | null = null
  let label = '编辑任务'
  let directTaskIds: string[] | undefined
  let selectedIdsBefore: string[] = []
  const flush = () => {
    const snapshot = before
    before = null
    const description = { label, directTaskIds }
    label = '编辑任务'
    directTaskIds = undefined
    if (snapshot) api.dispatch(recordStep({ before: snapshot, ...description, selectedIdsBefore }))
  }
  return next => action => {
    const typed = action as UnknownAction
    const state = api.getState()
    if (state.draft.pendingScheduleEdit && (mutations.has(typed.type) || ['tasks/markDirty', 'tasks/setEditDescription', 'tasks/setViewSnapshot'].includes(typed.type))) return action
    if (mutations.has(typed.type) && state.draft.baseline && (state.auth.user?.role === 'view' || state.tasks.viewSnapshot)) return action
    if (labelDraftStep.match(typed)) {
      flush()
      label = typeof typed.payload === 'string' ? typed.payload : typed.payload.label
      directTaskIds = typeof typed.payload === 'string' ? undefined : [...new Set(typed.payload.directTaskIds)]
      // A labelled no-op must not lend its attribution to the next user event.
      queueMicrotask(flush)
      return next(action)
    }
    if (typed.type.startsWith('draft/') && typed.type !== recordStep.type || typed.type === 'tasks/clearTasks') flush()
    if (mutations.has(typed.type) && api.getState().draft.baseline && !before) {
      if (api.getState().draft.pendingScheduleEdit) return action
      before = snapshotDraft(api.getState())
      selectedIdsBefore = api.getState().tasks.selectedIds
      queueMicrotask(flush)
    }
    return next(action)
  }
}
