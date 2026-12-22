export interface User {
  viewProjectId?: string | null
  teamId?: string
  teamName?: string
  teamRole?: string
  subscription?: import('../lib/subscription').SubscriptionSummary
  id: string
  username: string
  displayName?: string | null
  email: string
  role: 'administrator' | 'admin' | 'view'
  created_at: string
}

export type TimeGranularity = 'day' | 'hour'
export type ProgressMode = 'auto' | 'manual'
export type PlanningStatus = 'draft' | 'stable'

export interface PlanBaseline {
  id: string
  sourceVersionId: string | null
  sourceKind?: 'version' | 'current'
  sourceRevision?: string
  sourceVersionName: string
  sourceCreatedAt: string
  reason: string
  tasks: Pick<Task, 'id' | 'name' | 'start_date' | 'end_date' | 'duration' | 'is_milestone'>[]
}

export type TaskCustomFieldType = 'text' | 'number' | 'money' | 'date' | 'select'
export interface TaskCustomField {
  id: string
  name: string
  type: TaskCustomFieldType
  unit?: string
  options?: string[]
  archived?: boolean
}
// Decimal values are strings so monetary amounts never lose precision.
export type TaskCustomValues = Record<string, string>

export interface Project {
  assigned_task_count?: number
  project_access?: 'view'|'edit'
  project_right?: import('../lib/projectRights').ProjectRight | null
  can_manage_people?: boolean
  is_project_manager?: boolean
  health_status?: import('../lib/projectWorkspace').ProjectHealth
  id: string
  user_id: string
  name: string
  start_date: string | null
  end_date: string | null
  status_date: string | null
  time_granularity?: TimeGranularity  // 'day' 或 'hour'，创建时固定
  project_settings?: import('../lib/projectSettings').ProjectSettings | null
  progress_mode?: ProgressMode
  planning_status?: PlanningStatus
  custom_fields?: TaskCustomField[]
  plan_baseline?: PlanBaseline | null
  created_at: string
  progress?: number
  estimated_end_date?: string | null
}

export interface Task {
  /** Transient workflow and resource matches, applied only by a confirmed save. */
  imported?: import('../lib/importPlan').ImportDetails
  /** Draft creation hint, committed to project_workspace when this task is inserted. */
  initialPriority?: import('../lib/projectWorkspace').TaskPriority
  initialStage?: import('../lib/projectWorkspace').BoardStage
  id: string
  project_id: string
  parent_id: string | null
  task_code: string
  name: string
  assignee: string | null
  start_date: string | null
  end_date: string | null
  duration: number | null
  duration_unit: string
  percent_done: number
  is_milestone: boolean
  note: string | null
  custom_fields?: TaskCustomField[]
  custom_values?: TaskCustomValues
  order_index: number
  is_deleted: boolean
  deleted_at: string | null
  auto_schedule?: boolean  // 默认 true：根据前置依赖自动调整开始时间
  constraint_type?: string | null  // 限制类型: asap | alap | startnoearlierthan | finishnolaterthan | null
  constraint_date?: string | null
  deadline?: string | null    // 截止日期：计划结束日期超过此日期时需要提示
  status?: string | null      // 状态: notstarted | started | completed | late
  rollup?: boolean
  inactive?: boolean
  project_boundary?: string | null  // ask | honor | ignore
  baseline_end_date?: string | null // 旧版兼容字段；进度判断使用项目固定 plan_baseline
  original_start_date?: string | null  // 任务首次成为摘要任务前的原始日期，恢复用
  original_end_date?: string | null
  created_at: string
  updated_at: string
}

export interface TaskLifecycleEvent {
  id: string
  task_id: string
  task_code: string
  event_type: string
  field_name: string | null
  old_value: string | null
  new_value: string | null
  description: string
  reason?: string | null
  created_by_name: string | null
  created_at: string
}

export interface Dependency {
  id: string
  project_id: string
  from_task_id: string
  to_task_id: string
  type: number
  lag: number
  active?: boolean
  /** Server-maintained dates and link settings accepted during a calibration. */
  retained_schedule?: string | null
}

export interface CreateTaskInput {
  name: string
  parent_id?: string | null
  start_date?: string | null
  end_date?: string | null
  duration?: number | null
  duration_unit?: string
  percent_done?: number
  is_milestone?: boolean
  note?: string | null
  custom_fields?: TaskCustomField[]
  custom_values?: TaskCustomValues
  order_index?: number
}

export interface UpdateTaskInput extends Partial<CreateTaskInput> {
  id: string
}

export interface VersionDiffItem {
  task_id?: string
  task_code: string
  task_name: string
  type: 'added' | 'removed' | 'changed'
  changes?: { field: string; old: string; new: string }[]
}

export interface VersionChanges {
  diffs: VersionDiffItem[]
  stats: { added: number; removed: number; changed: number }
}

export interface ProjectVersion {
  id: string
  project_id: string
  version_number: number
  name: string
  description: string | null
  status_date: string | null
  created_by: string | null
  created_at: string
  task_count?: number
  changes?: VersionChanges | null
  is_autosave?: boolean
}

export interface ProjectLine {
  id: string
  project_id: string
  name: string
  line_date: string
  color: string
  visible: boolean
}
