import { createSlice, type PayloadAction } from '@reduxjs/toolkit'
import type { Task, Dependency, ProjectLine, PlanningStatus, TaskCustomField, PlanBaseline } from '@/types'
import { deletionAnchor, planTaskDeletion } from '../../lib/taskDeletion'
import type { StatusSnapshot } from '../../lib/statusVersion'
import { uuid } from '../../lib/uuid'

interface Comparison {
  tasks: Task[]
  versionName: string
}

interface DiffFilter {
  versionName: string
  taskCodes: string[]  // task_codes of changed tasks
}

interface ViewSnapshot {
  statusReview?: Pick<StatusSnapshot, 'workspace' | 'records'> & { progress: number }
  statusDate?: string | null
  planBaseline?: PlanBaseline | null
  tasks: Task[]
  dependencies: Dependency[]
  versionId: string
  versionName: string
  lines?: ProjectLine[]
  projectSettings?: import('../../lib/projectSettings').ProjectSettings | null
  progressMode?: import('../../types').ProgressMode
  planningStatus?: PlanningStatus
  customFields?: TaskCustomField[]
}

interface TasksState {
  tasks: Task[]
  dependencies: Dependency[]
  clipboard: Task[]
  clipboardDeps: Dependency[]
  comparison: Comparison | null
  viewSnapshot: ViewSnapshot | null
  diffFilter: DiffFilter | null
  dirtyIds: string[]
  editDescriptions: Record<string, string>
  selectedIds: string[]
  loading: boolean
  error: string | null
}

const initialState: TasksState = {
  tasks: [],
  dependencies: [],
  clipboard: [],
  clipboardDeps: [],
  comparison: null,
  viewSnapshot: null,
  diffFilter: null,
  dirtyIds: [],
  editDescriptions: {},
  selectedIds: [],
  loading: false,
  error: null,
}

const tasksSlice = createSlice({
  name: 'tasks',
  initialState,
  reducers: {
    setTasks(state, action: PayloadAction<{ tasks: Task[]; dependencies: Dependency[] }>) {
      state.tasks = action.payload.tasks
      state.dependencies = action.payload.dependencies
      state.dirtyIds = []
    },
    rebaseSavedState(state, action: PayloadAction<{
      tasks: Task[]
      dependencies: Dependency[]
      dirtyIds: string[]
    }>) {
      state.tasks = action.payload.tasks
      state.dependencies = action.payload.dependencies
      state.dirtyIds = action.payload.dirtyIds
      const pending = new Set(action.payload.dirtyIds)
      for (const id of Object.keys(state.editDescriptions)) {
        if (!pending.has(id)) delete state.editDescriptions[id]
      }
    },
    addTasks(state, action: PayloadAction<Task[]>) {
      state.tasks.push(...action.payload)
    },
    updateTasks(state, action: PayloadAction<Task[]>) {
      for (const updated of action.payload) {
        const idx = state.tasks.findIndex(t => t.id === updated.id)
        if (idx !== -1) state.tasks[idx] = updated
      }
    },
    deleteTasks: {
      prepare(ids: string[], options: { isMinute?: boolean; deletionDate?: string; includeDescendants?: boolean } = {}) {
        return { payload: { ids, includeDescendants: options.includeDescendants, isMinute: options.isMinute, deletionDate: options.deletionDate ?? deletionAnchor(options.isMinute),
          operationId: uuid() } }
      },
      reducer(state, action: PayloadAction<{ ids: string[]; includeDescendants?: boolean; isMinute?: boolean; deletionDate: string; operationId: string }>) {
        const plan = planTaskDeletion(state.tasks, state.dependencies, action.payload.ids, action.payload)
        state.tasks = plan.tasks
        state.dependencies = plan.dependencies
        state.selectedIds = state.selectedIds.filter(id => !plan.deletedIds.has(id))
        state.dirtyIds = [...new Set([...state.dirtyIds.filter(id => !plan.deletedIds.has(id)), ...plan.updatedTasks.map(t => t.id)])]
      },
    },
    copyTasks(state, action: PayloadAction<string[]>) {
      const ids = new Set(action.payload)
      let grew = true
      while (grew) {
        grew = false
        for (const task of state.tasks) {
          if (!task.is_deleted && task.parent_id && ids.has(task.parent_id) && !ids.has(task.id)) {
            ids.add(task.id)
            grew = true
          }
        }
      }
      state.clipboard = state.tasks.filter(t => ids.has(t.id))
      // Keep boundary links in the clipboard too; paste reconnects eligible
      // external predecessors that still exist in the destination project.
      state.clipboardDeps = state.dependencies.filter(
        d => ids.has(d.from_task_id) || ids.has(d.to_task_id)
      )
    },
    clearClipboard(state) {
      state.clipboard = []
      state.clipboardDeps = []
    },
    setSelectedIds(state, action: PayloadAction<string[]>) {
      state.selectedIds = action.payload
    },
    setLoading(state, action: PayloadAction<boolean>) {
      state.loading = action.payload
    },
    setError(state, action: PayloadAction<string | null>) {
      state.error = action.payload
    },
    addDependency(state, action: PayloadAction<Dependency>) {
      state.dependencies.push(action.payload)
    },
    removeDependency(state, action: PayloadAction<string>) {
      state.dependencies = state.dependencies.filter(d => d.id !== action.payload)
    },
    updateDependency(state, action: PayloadAction<{ id: string; type?: number; lag?: number; active?: boolean }>) {
      const idx = state.dependencies.findIndex(d => d.id === action.payload.id)
      if (idx !== -1) {
        if (action.payload.type   !== undefined) state.dependencies[idx].type   = action.payload.type
        if (action.payload.lag    !== undefined) state.dependencies[idx].lag    = action.payload.lag
        if (action.payload.active !== undefined) state.dependencies[idx].active = action.payload.active
      }
    },
    markDirty(state, action: PayloadAction<string[]>) {
      for (const id of action.payload) {
        if (!state.dirtyIds.includes(id)) state.dirtyIds.push(id)
      }
    },
    clearDirty(state) {
      state.dirtyIds = []
      state.editDescriptions = {}
    },
    setEditDescription(state, action: PayloadAction<{ taskId: string; description: string }>) {
      state.editDescriptions[action.payload.taskId] = action.payload.description
    },
    setComparison(state, action: PayloadAction<Comparison>) {
      state.comparison = action.payload
    },
    clearComparison(state) {
      state.comparison = null
    },
    setViewSnapshot(state, action: PayloadAction<ViewSnapshot>) {
      state.viewSnapshot = action.payload
    },
    clearViewSnapshot(state) {
      state.viewSnapshot = null
    },
    setDiffFilter(state, action: PayloadAction<DiffFilter>) {
      state.diffFilter = action.payload
    },
    clearDiffFilter(state) {
      state.diffFilter = null
    },
    clearTasks(state) {
      state.tasks = []
      state.dependencies = []
      state.clipboard = []
      state.clipboardDeps = []
      state.comparison = null
      state.viewSnapshot = null
      state.diffFilter = null
      state.dirtyIds = []
      state.editDescriptions = {}
      state.selectedIds = []
    },
  },
})

export const {
  setTasks, rebaseSavedState, addTasks, updateTasks, deleteTasks,
  copyTasks, clearClipboard, setSelectedIds,
  markDirty, clearDirty, setEditDescription,
  setComparison, clearComparison,
  setViewSnapshot, clearViewSnapshot,
  setDiffFilter, clearDiffFilter,
  setLoading, setError, clearTasks,
  addDependency, removeDependency, updateDependency,
} = tasksSlice.actions
export default tasksSlice.reducer
