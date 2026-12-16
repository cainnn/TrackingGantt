'use client'
import { isContributor } from '@/lib/projectRights'
import { useBenefit } from '@/lib/client/useBenefit'
import { useScheduleOptions } from '@/lib/client/useScheduleOptions'

import dynamic from 'next/dynamic'
import { toast } from 'sonner'
import GanttLinks from './GanttLinks'
import type { GanttExportSource } from '@/lib/ganttExport'
import GanttExportDialog from './GanttExportDialog'
import TimelineZoom from './TimelineZoom'
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState, useMemo } from 'react'
import { createPortal } from 'react-dom'
import { useStore } from 'react-redux'
import type { RootState } from '@/store'
import { undoDraft, redoDraft, beginDraftSave, finishDraftSave, failDraftSave, cancelDraftSave, reconcileDraft, snapshotDraft, draftsEqual, resetDraft, labelDraftStep, flushDraftStep, linesEqual, hasDraftChanges } from '@/store/draftHistory'
import { useAppDispatch, useAppSelector } from '@/store/hooks'
import {
  copyTasks, addTasks, deleteTasks, updateTasks, addDependency, removeDependency,
  setSelectedIds, setTasks,
  markDirty, clearComparison, clearDiffFilter,
} from '@/store/slices/tasksSlice'
import { setStatusDate } from '@/store/slices/projectSlice'
import { customFieldsEqual, CUSTOM_FIELD_TYPES, taskCustomFields } from '@/lib/taskCustomFields'
import GanttDisplaySettings from './GanttDisplaySettings'
import GanttViewMenu from './GanttViewMenu'
import type { GanttViewOptions } from '@/lib/ganttView'
import TaskDateFilterControls from './TaskDateFilterControls'
import type { TaskDateFilter } from '@/lib/taskDateFilter'
import ToolbarActionMenu from './ToolbarActionMenu'
import ToolbarMoreTools from './ToolbarMoreTools'
import ChartBaselineButton from './ChartBaselineButton'
import CriticalPathButton from './CriticalPathButton'
import type { ScheduleAnalysis } from '@/lib/scheduleAnalysis'
import './ganttToolbar.css'
import './ganttLinks.css'
import './ganttView.css'
import { normalizePlanningStatus } from '@/lib/planningStatus'
import { setVersions } from '@/store/slices/versionsSlice'
import type { Task, TaskCustomField } from '@/types'
import EditTaskModal from './EditTaskModal'
import WorkspaceIcon from '../WorkspaceIcon'
import TaskCustomFieldsPanel from './TaskCustomFieldsPanel'
import BulkEditPanel from './BulkEditPanel'
import TaskRepairPanel from './TaskRepairPanel'
import SaveConflictDialog from './SaveConflictDialog'
import SaveStartAlignmentDialog from './SaveStartAlignmentDialog'
import ScheduleIssuesPanel from './ScheduleIssuesPanel'
import { canRecordStatus } from '@/lib/statusVersion'
import PlanBaselinePanel from './PlanBaselinePanel'
import { baselinesEqual } from '@/lib/planBaseline'
import { authFetch, authFetchHeaders } from '@/lib/client/authFetch'
import { toDateTimeStr } from '@/lib/clientTime'
import { scheduleDurationMinutes } from '@/lib/clientTaskEdit'
import YmdDateInput from '@/components/YmdDateInput'
import { buildImportDraft } from '@/lib/client/importDraft'
import type { ParseResult } from '@/lib/importPlan'
import { setProjectLines } from '@/store/slices/projectLinesSlice'
import type { IndicatorsConfig } from './GanttChart'
import TaskBaselineSummary from './TaskBaselineSummary'
import { diffSnapshots, type SnapshotTask } from '@/lib/versionDiff'
import { settingsEqual, settingsSummary } from '@/lib/projectSettings'
import { runFullCascade } from '@/lib/clientScheduling'
import { buildSaveDiff, type SaveBaseline } from '@/lib/clientSave'
import { findPlanSaveConflicts, findPlanSaveMismatches } from '@/lib/planSaveVerification'
import { findPlanScheduleConflicts } from '@/lib/planScheduleValidation'
import { planUnlinkedTaskStarts } from '@/lib/unlinkedTaskSchedule'
import { getNowYmdHm, getTodayYmd } from '@/lib/statusDatePolicy'
import { newRootTask } from '@/lib/newRootTask'
import { uuid } from '@/lib/uuid'
import { buildTaskCopies } from '@/lib/clientTaskCopy'
import type { Dependency } from '@/types'
import { taskBranchIds } from '@/lib/taskTree'

// ── Flat tree order ───────────────────────────────────────────────────────
const ImportWizard = dynamic(() => import('@/components/ProjectImport/ImportWizard'), {ssr:false})

function getFlatOrder(tasks: Task[]): Task[] {
  const kids: Record<string, Task[]> = {}
  tasks.forEach(t => {
    const k = t.parent_id ?? '__root__'
    if (!kids[k]) kids[k] = []
    kids[k].push(t)
  })
  const result: Task[] = []
  function walk(pid: string | null) {
    ;(kids[pid ?? '__root__'] ?? [])
      .sort((a, b) => a.order_index - b.order_index)
      .forEach(t => { result.push(t); walk(t.id) })
  }
  walk(null)
  return result
}

// ── Icon components ───────────────────────────────────────────────────────
const Ic = ({ children, title, label, onClick, disabled, active, variant = 'default' }: {
  children: React.ReactNode
  title?: string
  label?: string
  onClick?: () => void
  disabled?: boolean
  active?: boolean
  variant?: 'default' | 'green' | 'blue'
}) => {
  const base = 'inline-flex items-center justify-center rounded border text-[13px] font-medium transition-colors select-none'
  const size = 'w-8 h-8'
  const colors = {
    default: disabled ? 'border-gray-200 text-gray-300 cursor-not-allowed bg-white'
           : active   ? 'border-blue-400 bg-blue-50 text-blue-600'
                      : 'border-gray-300 text-gray-600 hover:bg-gray-50 hover:border-gray-400 cursor-pointer bg-white',
    green:   'border-green-400 text-green-600 hover:bg-green-50 cursor-pointer bg-white',
    blue:    disabled ? 'border-blue-200 text-blue-300 cursor-not-allowed bg-white'
                     : 'border-blue-400 text-blue-600 hover:bg-blue-50 cursor-pointer bg-white',
  }
  return (
    <button className={`${base} ${size} ${colors[variant]}`}
            type="button" aria-label={label ?? title} title={title} onClick={!disabled ? onClick : undefined} disabled={disabled}>
      {children}
    </button>
  )
}

// ── Labeled icon button (for CREATE / EDIT) ───────────────────────────────
const LabelIc = ({ icon, label, title, onClick, disabled, variant = 'default' }: {
  icon: React.ReactNode; label: string; title?: string
  onClick?: () => void; disabled?: boolean
  variant?: 'green' | 'blue' | 'default'
}) => {
  const base = 'inline-flex items-center gap-1.5 px-2.5 h-8 rounded border text-[13px] font-medium transition-colors select-none'
  const colors = {
    green:   'border-green-400 text-green-600 hover:bg-green-50 bg-white',
    blue:    disabled ? 'border-blue-200 text-blue-300 cursor-not-allowed bg-white'
                      : 'border-blue-400 text-blue-600 hover:bg-blue-50 bg-white cursor-pointer',
    default: disabled ? 'border-gray-200 text-gray-300 cursor-not-allowed bg-white'
                      : 'border-gray-300 text-gray-600 hover:bg-gray-50 bg-white cursor-pointer',
  }
  return (
    <button className={`${base} ${colors[variant]} whitespace-nowrap`} title={title ?? label} aria-label={label}
            onClick={!disabled ? onClick : undefined} disabled={disabled}>
      {icon}
      <span>{label}</span>
    </button>
  )
}

// ── SVG icons ─────────────────────────────────────────────────────────────
const IcoPlus    = () => <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2"><path d="M8 3v10M3 8h10"/></svg>
const IcoPencil  = () => <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M11 2l3 3-8 8H3v-3L11 2z"/></svg>
const IcoUndo    = () => <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round"><path d="m5 2-3.5 3.5L5 9M2 5.5h8a4 4 0 0 1 0 8H7" /></svg>
const IcoRedo    = () => <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round"><path d="m11 2 3.5 3.5L11 9m3-3.5H6a4 4 0 0 0 0 8h3" /></svg>
const IcoRefresh = () => <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M14 8a6 6 0 0 0-10-4.5M2 8a6 6 0 0 1 10 4.5" strokeLinecap="round"/><path d="M14 2v4h-4M2 14v-4h4" strokeLinecap="round" strokeLinejoin="round"/></svg>
const IcoCollapseAll = () => <svg aria-hidden="true" viewBox="0 0 16 16" width="14" height="16" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round"><path d="m4 2 4 4 4-4M4 14l4-4 4 4"/></svg>
const IcoExpandAll = () => <svg aria-hidden="true" viewBox="0 0 16 16" width="14" height="16" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round"><path d="m4 6 4-4 4 4M4 10l4 4 4-4"/></svg>
const IcoDelete = () => <svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M2 4h12M6 4V2h4v2M4 4l1 10h6l1-10M7 7v4M9 7v4"/></svg>

const BaselineComparisonPanel = dynamic(() => import('./BaselineComparisonPanel'), { ssr:false })
const VersionPanel = dynamic(() => import('./VersionPanel'), { ssr:false })
const ProjectLinesPanel = dynamic(() => import('./ProjectLinesPanel'), { ssr:false })
const StatusVersionDialog = dynamic(() => import('./StatusVersionDialog'), { ssr: false })

// ── Props ─────────────────────────────────────────────────────────────────
interface GanttToolbarProps {
  progressHost: HTMLDivElement | null
  historyHost: HTMLDivElement | null
  getChartRows: () => readonly string[]
  onListFields: () => void
  projectId: string
  initialBaseline: SaveBaseline
  secondaryView?: boolean
  onNewStagesSaved?: () => void
  displayStatusDate?: string | null
  filterControls?: React.ReactNode
  onZoomChange: (width: number) => void
  readOnly?: boolean
  shared?: boolean
  isMinute?: boolean  // 项目精度：true=分钟级，false=天级
  colW: number
  onExpandAll: () => void
  onCascadeSort: (column: 'start' | 'end' | 'duration' | null) => void
  onCollapseAll: () => void
  onFocusTask: (id?: string) => void
  onTimelineNavigate?: (kind: 'all' | 'selection' | 'status') => void
  viewControls?: (saveRequest: number) => React.ReactNode
  remotePlan?: SaveBaseline | null
  dateFilter: TaskDateFilter | null
  today: string
  onDateFilterChange: (value: TaskDateFilter | null) => void
  onToggleAI?: () => void
  onAutoAI?: (msg: string) => void
  showBaseline?: boolean
  onShowBaseline?: (enabled: boolean) => void
  overdue?: { enabled: boolean; active: boolean; reference: string; count: number; toggle: () => void }
  showCriticalPath?: boolean
  criticalAnalysis?: ScheduleAnalysis | null
  onToggleCriticalPath?: () => void
  impactOpen?: boolean
  onToggleImpact?: () => void
  traceOpen?: boolean
  onToggleTrace?: () => void
  onDrivingPath?: () => void
  onAllPredecessors?: () => void
  indicators?: IndicatorsConfig
  appearance: GanttViewOptions
  onAppearanceChange: (next: GanttViewOptions) => void
  onIndicatorsChange?: (next: IndicatorsConfig) => void
  onDiscardChanges?: () => void
}

export default function GanttToolbar({
  progressHost,
  historyHost,
  getChartRows,
  onListFields,
  projectId,
  initialBaseline,
  readOnly,
  shared,
  isMinute = false,
  displayStatusDate, filterControls, onZoomChange, secondaryView, onNewStagesSaved,
  colW,
  onExpandAll, onCollapseAll, onCascadeSort,
  onFocusTask,
  dateFilter, today, onDateFilterChange,
  onToggleAI,
  onAutoAI,
  showBaseline, onShowBaseline, overdue, showCriticalPath,
  criticalAnalysis,
  onToggleCriticalPath,
  indicators,
  appearance, onAppearanceChange,
  onIndicatorsChange,
  onDiscardChanges,
  onTimelineNavigate, viewControls, remotePlan, impactOpen, onToggleImpact, traceOpen, onToggleTrace, onDrivingPath, onAllPredecessors,
}: GanttToolbarProps) {
  const scheduleOptions = useScheduleOptions()
  const dispatch = useAppDispatch()
  const reduxStore = useStore<RootState>()
  const { selectedIds, clipboard, clipboardDeps, tasks, dependencies, dirtyIds, viewSnapshot, diffFilter, comparison } = useAppSelector(s => s.tasks)
  const currentProject = useAppSelector(s => s.project.currentProject)
  const history = useAppSelector(s => s.draft)
  const draftChanged = useAppSelector(hasDraftChanges)
  const projectLines = useAppSelector(s => s.projectLines.lines)
  const { versions } = useAppSelector(s => s.versions)
  const formatStatusDate = useCallback((value?: string | Date | null) => {
    const dt = toDateTimeStr(value ?? null)
    if (!dt) return ''
    return isMinute ? dt.slice(0, 16).replace('T', ' ') : dt.slice(0, 10)
  }, [isMinute])
  const normalizeStatusDate = useCallback((value: string | null) => {
    if (!value) return null
    const normalized = isMinute
      ? toDateTimeStr(value)?.slice(0, 16)
      : value.slice(0, 10)
    return normalized ?? null
  }, [isMinute])

  const [attributeViewTask, setAttributeViewTask] = useState<Task | null>(null)
  const hasSelection = selectedIds.length > 0


  const allowBulkEdit=useBenefit('bulkEdit')
  const allowCascade=useBenefit('cascadeSort')
  const [bulkEditOpen, setBulkEditOpen] = useState(false)
  const [taskRepairOpen, setTaskRepairOpen] = useState(false)
  const [scheduleIssuesOpen, setScheduleIssuesOpen] = useState(false)
  const [exportSource, setExportSource] = useState<GanttExportSource | null>(null)
  const user = useAppSelector(s => s.auth.user)
  const [statusOpen, setStatusOpen] = useState(false)
  const returnToStatus = useRef(false)
  const restrictedTasks=currentProject?.project_right==='limited'
  const statusAllowed = !!user && !!currentProject && !shared && !viewSnapshot && !restrictedTasks
  const canSaveStatus = statusAllowed && !readOnly && canRecordStatus(user, currentProject)
  const openStatus = () => { dispatch(flushDraftStep()); setStatusOpen(true) }
  const [baselinePanelOpen, setBaselinePanelOpen] = useState(false)
  const [compareOpen, setCompareOpen] = useState(false)
  const [versionOpen, setVersionOpen] = useState(false)
  const [linesOpen, setLinesOpen] = useState(false)
  useEffect(() => {
    if (secondaryView || viewSnapshot) { setCompareOpen(false); setVersionOpen(false); setLinesOpen(false) }
  }, [secondaryView, viewSnapshot])
  const [openFieldEditor, setOpenFieldEditor] = useState(false)
  const toolbar = useRef<HTMLDivElement>(null)
  const [toolbarMode, setToolbarMode] = useState<'wide' | 'compact' | 'phone'>('wide')
  const compact = toolbarMode !== 'wide'
  useLayoutEffect(() => {
    const bar = toolbar.current
    if (!bar || secondaryView) return
    const measure = () => setToolbarMode(bar.clientWidth < 450 ? 'phone' : bar.clientWidth < 752 ? 'compact' : 'wide')
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(bar)
    return () => observer.disconnect()
  }, [secondaryView])
  const [editModalOpen, setEditModalOpen] = useState(false)
  // ── 变更检测（纯本地，不依赖 API）──────────────────────────────────
  // 基线：首次加载任务时捕获快照，作为"上次入库状态"。所有编辑只改 Redux，
  // "保存版本"时与基线 diff 出增删改，批量落库后基线重置为当前状态。
  // Board edits commit reported progress independently. Use the shared
  // baseline so those updates never become unsaved plan changes.
  const baselineTasks = history.baseline?.tasks ?? initialBaseline.tasks
  const baseline: SnapshotTask[] = baselineTasks
  const [baselineDeps, setBaselineDeps] = useState<Dependency[]>(() => initialBaseline.dependencies.map(d => ({ ...d })))
  // 状态日期同样进入"待确认"流程：捕获原始值，确认变更时落库，放弃更改时回滚。
  const [baselineStatusDate, setBaselineStatusDate] = useState<string | null>(initialBaseline.statusDate)
  const [baselineProgressMode, setBaselineProgressMode] = useState(initialBaseline.progressMode ?? 'auto')
  const progressMode = (viewSnapshot ? viewSnapshot.progressMode : currentProject?.progress_mode) ?? 'auto'
  const ordinary = progressMode === 'manual' && !viewSnapshot
  const baselineSettings = history.baseline ? history.baseline.projectSettings : initialBaseline.projectSettings
  const activeSettings = viewSnapshot ? viewSnapshot.projectSettings : currentProject?.project_settings
  const settingsChanged = !settingsEqual(activeSettings, baselineSettings)
  const progressModeChanged = progressMode !== baselineProgressMode
  const [baselinePlanningStatus, setBaselinePlanningStatus] = useState(() => normalizePlanningStatus(initialBaseline.planningStatus))
  const [baselineCustomFields, setBaselineCustomFields] = useState(initialBaseline.customFields ?? [])
  const [savedPlanBaseline, setSavedPlanBaseline] = useState(initialBaseline.planBaseline ?? null)
  const planBaselineChanged = !baselinesEqual(savedPlanBaseline, currentProject?.plan_baseline)
  const [customFieldsReason, setCustomFieldsReason] = useState('')
  const customFields = currentProject?.custom_fields ?? []
  const customFieldsChanged = !customFieldsEqual(baselineCustomFields, customFields)
  const [baselineLines, setBaselineLines] = useState(initialBaseline.lines ?? [])
  const attemptedLineIds = useRef(new Set<string>())
  const [saveIncomplete, setSaveIncomplete] = useState(false)
  const attemptedSaveIds = useRef({ taskIds: new Set<string>(), dependencyIds: new Set<string>() })
  const saveAttempts = useRef<SaveBaseline[]>([])
  const [saveConflict, setSaveConflict] = useState<{ baseline: SaveBaseline; persisted: SaveBaseline; attempts: SaveBaseline[] } | null>(null)
  const [reconcileBusy, setReconcileBusy] = useState(false)
  const [reconcileError, setReconcileError] = useState('')
  const [continueAfterReview, setContinueAfterReview] = useState(false)
  const [startAlignment, setStartAlignment] = useState<{
    source: ReturnType<typeof snapshotDraft>; proposal: ReturnType<typeof planUnlinkedTaskStarts>; error?: string
  } | null>(null)

  // changeDiffs: 当前任务 vs 基线
  const changeDiffs = React.useMemo(() => {
    return diffSnapshots(baseline, tasks.filter(t => !t.is_deleted), {
      isMinute, progressMode, customFields: currentProject?.custom_fields, previousSettings: baselineSettings, settings: activeSettings,
    })
  }, [baseline, tasks, isMinute, progressMode, currentProject?.custom_fields, baselineSettings, activeSettings])

  // 依赖变更检测：添加/删除/修改 lag/type/active（任务字段 diff 不包含依赖）
  const DEP_TYPE_LABEL = ['SS', 'SF', 'FS', 'FF']
  interface DepChangeItem {
    id: string
    type: 'added' | 'removed' | 'updated'
    fromCode: string; fromName: string
    toCode: string; toName: string
    depTypeLabel: string
    changes?: { field: string; old: string; new: string }[]
  }
  const depDiff = React.useMemo(() => {
    const baseMap = new Map(baselineDeps.map(d => [d.id, d]))
    const curMap = new Map(dependencies.map(d => [d.id, d]))
    // 用 baselineTasks + 当前 tasks 联合查询任务名/编码（删除的任务也能找到）
    const taskInfoMap = new Map<string, { code: string; name: string }>()
    for (const t of baselineTasks) taskInfoMap.set(t.id, { code: t.task_code, name: t.name })
    for (const t of tasks) taskInfoMap.set(t.id, { code: t.task_code, name: t.name })
    const lookup = (id: string) => taskInfoMap.get(id) ?? { code: '?', name: '(未知任务)' }
    const fmtLag = (lag: number | null | undefined) => (
      isMinute ? `${(lag ?? 0) / 60}h` : `${Math.round((lag ?? 0) / 1440)}d`
    )

    const items: DepChangeItem[] = []
    for (const [id, cur] of curMap) {
      const old = baseMap.get(id)
      const fi = lookup(cur.from_task_id), ti = lookup(cur.to_task_id)
      const tLabel = DEP_TYPE_LABEL[cur.type ?? 2] ?? 'FS'
      if (!old) {
        items.push({
          id, type: 'added',
          fromCode: fi.code, fromName: fi.name,
          toCode: ti.code, toName: ti.name,
          depTypeLabel: tLabel,
        })
        continue
      }
      const changes: { field: string; old: string; new: string }[] = []
      if ((old.type ?? null) !== (cur.type ?? null))
        changes.push({ field: '类型', old: DEP_TYPE_LABEL[old.type ?? 2] ?? 'FS', new: tLabel })
      if ((old.lag ?? 0) !== (cur.lag ?? 0))
        changes.push({ field: '延迟', old: fmtLag(old.lag), new: fmtLag(cur.lag) })
      if ((old.active ?? true) !== (cur.active ?? true))
        changes.push({ field: '状态', old: (old.active ?? true) ? '启用' : '禁用', new: (cur.active ?? true) ? '启用' : '禁用' })
      if (old.from_task_id !== cur.from_task_id || old.to_task_id !== cur.to_task_id) {
        const ofI = lookup(old.from_task_id), otI = lookup(old.to_task_id)
        changes.push({ field: '端点', old: `${ofI.code}→${otI.code}`, new: `${fi.code}→${ti.code}` })
      }
      if (changes.length > 0) {
        items.push({
          id, type: 'updated',
          fromCode: fi.code, fromName: fi.name,
          toCode: ti.code, toName: ti.name,
          depTypeLabel: tLabel,
          changes,
        })
      }
    }
    for (const [id, old] of baseMap) {
      if (curMap.has(id)) continue
      const fi = lookup(old.from_task_id), ti = lookup(old.to_task_id)
      items.push({
        id, type: 'removed',
        fromCode: fi.code, fromName: fi.name,
        toCode: ti.code, toName: ti.name,
        depTypeLabel: DEP_TYPE_LABEL[old.type ?? 2] ?? 'FS',
      })
    }
    const added = items.filter(i => i.type === 'added').length
    const updated = items.filter(i => i.type === 'updated').length
    const removed = items.filter(i => i.type === 'removed').length
    return { items, added, updated, removed, total: items.length }
  }, [baselineDeps, dependencies, baselineTasks, tasks, isMinute])

  const statusDateChanged = toDateTimeStr(currentProject?.status_date ?? null) !== baselineStatusDate
  const linesChanged = !linesEqual(baselineLines, projectLines)
  const lineDiffs = useMemo(() => {
    const old = new Map(baselineLines.map(line => [line.id, line]))
    const current = new Map(projectLines.map(line => [line.id, line]))
    return [...new Set([...old.keys(), ...current.keys()])].flatMap(id => {
      const before = old.get(id), after = current.get(id)
      return before && after && linesEqual([before], [after]) ? [] : [{ id, before, after }]
    })
  }, [baselineLines, projectLines])
  const hasChanges = draftChanged || saveIncomplete

  // 变更审核弹窗状态
  const [reviewOpen, setReviewOpen] = useState(false)
  // 每个变更项的原因（key = task_code）
  const [reasons, setReasons] = useState<Record<string, string>>({})
  const [dependencyReasons, setDependencyReasons] = useState<Record<string, string>>({})

  // 区分主动/被动变更：
  // - 添加/删除 → 主动
  // - 添加/删除 → 主动
  // - 仅顺序（order_index）变化 → 被动，自动填「由于 {主动项} 调整引发」
  // - 字段变更且该任务存在上游依赖（from→to 链中的 from 也在变更集里） → 被动
  // - 字段变更但任务不在 dirtyIds 中（非用户显式编辑） → 被动，自动填「由其他任务调整引发」
  // - 其余字段变更 → 主动
  // - 特例：全部都是顺序变化 → 位移最大的那项视为主动
  const { primaryCodes, passiveReasonMap } = React.useMemo(() => {
    const idByCode = new Map<string, string>()
    const codeById = new Map<string, string>()
    for (const t of tasks) {
      idByCode.set(t.task_code, t.id)
      codeById.set(t.id, t.task_code)
    }

    // dirtyIds 中的 task_code 集合——用户显式编辑过的任务
    const dirtyCodeSet = new Set<string>()
    for (const id of dirtyIds) {
      const code = codeById.get(id)
      if (code) dirtyCodeSet.add(code)
    }

    const addedRemoved = new Set<string>()
    const fieldChangedCodes = new Set<string>()
    const orderOnly: { code: string; delta: number }[] = []
    for (const d of changeDiffs) {
      if (d.type !== 'changed') { addedRemoved.add(d.task_code); continue }
      const fields = (d.changes ?? []).map(c => c.field)
      if (fields.length && fields.every(field => field === '完成比例')) continue
      const isOrderOnly = fields.length > 0 && fields.every(f => f === '顺序')
      if (isOrderOnly) {
        const c = d.changes![0]
        orderOnly.push({ code: d.task_code, delta: Math.abs((Number(c.new) || 0) - (Number(c.old) || 0)) })
      } else {
        fieldChangedCodes.add(d.task_code)
      }
    }

    // 依赖级联：沿依赖链向上追溯源头——只有无变更前置的节点才是主动
    const changedPredsOf = (code: string): string[] => {
      const id = idByCode.get(code)
      if (!id) return []
      return dependencies
        .filter(dep => dep.to_task_id === id)
        .map(dep => codeById.get(dep.from_task_id))
        .filter((c): c is string => !!c && fieldChangedCodes.has(c))
    }
    const cascadeReason: Record<string, string> = {}
    for (const code of fieldChangedCodes) {
      if (changedPredsOf(code).length === 0) continue
      const roots = new Set<string>()
      const visited = new Set<string>()
      const stack = [code]
      while (stack.length) {
        const cur = stack.pop()!
        if (visited.has(cur)) continue
        visited.add(cur)
        const preds = changedPredsOf(cur)
        if (cur !== code && preds.length === 0) {
          roots.add(cur)
        } else {
          for (const p of preds) stack.push(p)
        }
      }
      if (roots.size > 0) {
        cascadeReason[code] = `由 ${Array.from(roots).join(', ')} 调整引发`
      }
    }

    // 非 dirtyIds 中的字段变更 → 被动（用户未显式编辑，属于间接影响）
    const indirectReason: Record<string, string> = {}
    for (const code of fieldChangedCodes) {
      if (cascadeReason[code]) continue          // 已由依赖链标记
      if (dirtyCodeSet.has(code)) continue        // 用户显式编辑过
      // 找出用户显式编辑的 task_code 作为归因来源
      const dirtyCodes = Array.from(dirtyCodeSet).filter(c => fieldChangedCodes.has(c) || addedRemoved.has(c))
      indirectReason[code] = dirtyCodes.length > 0
        ? `由 ${dirtyCodes.join(', ')} 的调整引发`
        : '由其他任务调整引发'
    }

    const primary = new Set<string>()
    for (const c of addedRemoved) primary.add(c)
    for (const c of fieldChangedCodes) {
      if (!cascadeReason[c] && !indirectReason[c]) primary.add(c)
    }

    const passive: Record<string, string> = { ...cascadeReason, ...indirectReason }
    if (primary.size === 0 && orderOnly.length > 0) {
      orderOnly.sort((a, b) => b.delta - a.delta)
      primary.add(orderOnly[0].code)
      for (const { code } of orderOnly.slice(1)) passive[code] = `由于 ${orderOnly[0].code} 的调整引发`
    } else {
      const label = Array.from(primary).join(', ')
      for (const { code } of orderOnly) {
        if (!primary.has(code)) passive[code] = `由于 ${label} 的调整引发`
      }
    }
    // Reparenting and custom attributes are explicit edits, never dependency cascades.
    for (const diff of changeDiffs) if (diff.changes?.some(c => c.field === '父任务' || c.field.startsWith('属性：'))) {
      primary.add(diff.task_code)
      delete passive[diff.task_code]
    }
    return { primaryCodes: primary, passiveReasonMap: passive }
  }, [changeDiffs, tasks, dependencies, dirtyIds])

  const manualReasonCodes = React.useMemo(() => {
    const currentByCode = new Map(tasks.map(t => [t.task_code, t]))
    const baselineByCode = new Map(baselineTasks.map(t => [t.task_code, t]))
    const codes = new Set<string>()
    for (const d of changeDiffs) {
      const current = currentByCode.get(d.task_code)
      const old = baselineByCode.get(d.task_code)
      if (current?.auto_schedule === false || (d.type === 'removed' && old?.auto_schedule === false)) {
        codes.add(d.task_code)
      }
    }
    return codes
  }, [changeDiffs, tasks, baselineTasks])

  const requiredReasonCodes = React.useMemo(() => {
    const codes = new Set(primaryCodes)
    for (const code of manualReasonCodes) codes.add(code)
    return codes
  }, [primaryCodes, manualReasonCodes])

  const openReview = useCallback(() => {
    setReasons({})
    setDependencyReasons({})
    setCustomFieldsReason('')
    setReviewOpen(true)
  }, [])
  // Opening a project only reads versions; the first version is created by confirmation.
  useEffect(() => {
    if(restrictedTasks){dispatch(setVersions([]));return}
    let cancelled = false
    authFetch(`/api/versions/${projectId}?list=1`).then(r => r.json()).then(d => {
      if (!cancelled && d.ok && Array.isArray(d.value)) dispatch(setVersions(d.value))
    }).catch(() => {})
    return () => { cancelled = true }
  }, [projectId, dispatch,restrictedTasks])

  const fileInputRef = useRef<HTMLInputElement>(null)
  const mppFileInputRef = useRef<HTMLInputElement>(null)
  const [importRequest, setImportRequest] = useState<{file?:File} | null>(null)
  const selectableFields = useMemo(() => {
    if (!importRequest) return []
    const values = new Map<string,TaskCustomField>()
    for (const t of tasks) for (const f of taskCustomFields(t,currentProject?.custom_fields)) values.set(f.id,f)
    for (const f of currentProject?.custom_fields ?? []) values.set(f.id,f)
    return [...values.values()]
  },[importRequest,tasks,currentProject?.custom_fields])
  const openFile = (e:React.ChangeEvent<HTMLInputElement>) => {
    const file=e.target.files?.[0]
    e.target.value=''
    if (file) setImportRequest({file})
  }
  function applyParsedImport(parsed:ParseResult, mode:'merge'|'replace', source:string, mapped?:string[]) {
    if (!currentProject || currentProject.id!==projectId || readOnly || shared || viewSnapshot) throw new Error('当前会话不能导入项目')
    const next=buildImportDraft(currentProject,tasks,dependencies,parsed,mode,mapped)
    dispatch(labelDraftStep(source + (mode==='merge' ? ' 合并导入' : ' 替换导入')))
    dispatch(setTasks({tasks:next.tasks,dependencies:next.dependencies}))
    dispatch(markDirty(next.changed))
    dispatch(setSelectedIds([]))
    if (parsed.statusDate) dispatch(setStatusDate({ projectId, statusDate:parsed.statusDate }))
    if (parsed.projectLines) dispatch(setProjectLines(parsed.projectLines.map(l=>({...l,id:uuid(),project_id:projectId}))))
    dispatch(flushDraftStep())
    if (!reduxStore.getState().draft.pendingScheduleEdit) toast.success('已导入 '+parsed.tasks.length+' 个任务到草稿。点击「保存」后写入项目。')
  }

  // ── Navigate prev/next task ───────────────────────────────────────────
  const flatOrder = getFlatOrder(tasks)
  const selectedIdx = hasSelection
    ? flatOrder.findIndex(t => t.id === selectedIds[0])
    : -1

  const handlePrev = useCallback(() => {
    if (selectedIdx <= 0) return
    dispatch(setSelectedIds([flatOrder[selectedIdx - 1].id]))
  }, [dispatch, flatOrder, selectedIdx])

  const handleNext = useCallback(() => {
    if (selectedIdx < 0 || selectedIdx >= flatOrder.length - 1) return
    dispatch(setSelectedIds([flatOrder[selectedIdx + 1].id]))
  }, [dispatch, flatOrder, selectedIdx])

  // ── Create task（本地，保存版本时入库）────────────────────────────────
  const handleAddTask = useCallback(() => {
    const anchor = currentProject?.progress_mode === 'manual' ? (isMinute ? getNowYmdHm() : getTodayYmd()) : currentProject?.status_date ?? null
    const newTask = newRootTask(projectId, tasks, anchor, !!isMinute, 'New Task', activeSettings)
    dispatch(addTasks([newTask]))
    dispatch(markDirty([newTask.id]))
    dispatch(setSelectedIds([newTask.id]))
  }, [activeSettings, dispatch, projectId, tasks, currentProject, isMinute])

  // ── Delete（本地）────────────────────────────────────────────────────────
  const handleDeleteTasks = useCallback(() => {
    if (!hasSelection || readOnly) return
    const ids = taskBranchIds(tasks, selectedIds)
    if (!ids.size || !confirm(`确定删除 ${ids.size} 个任务（包含所有层级的子任务）？`)) return
    dispatch(labelDraftStep({ label: '删除任务及子任务', directTaskIds: [...ids] }))
    dispatch(deleteTasks([...ids], scheduleOptions))
  }, [scheduleOptions, dispatch, selectedIds, hasSelection, tasks, isMinute, readOnly])

  const selectedParent = selectedIds.length === 1 && tasks.some(t => !t.is_deleted && t.parent_id === selectedIds[0])
  const handleDeleteParentOnly = useCallback(() => {
    if (readOnly || selectedIds.length !== 1) return
    const parent = tasks.find(t => t.id === selectedIds[0] && !t.is_deleted)
    if (!parent || !tasks.some(t => !t.is_deleted && t.parent_id === parent.id)) return
    if (!confirm(`仅删除父任务「${parent.name}」？全部子任务将保留并提升一层，可整步撤销。`)) return
    dispatch(labelDraftStep({ label: '仅删除父任务，保留子任务', directTaskIds: [parent.id] }))
    dispatch(deleteTasks([parent.id], { ...scheduleOptions, includeDescendants: false }))
  }, [scheduleOptions, dispatch, selectedIds, tasks, isMinute, readOnly])

  // ── Promote (升级) ────────────────────────────────────────────────────
  const handlePromote = useCallback(async () => {
    if (!hasSelection) return
    const selectedSet = new Set(selectedIds)
    const toPromote = tasks.filter(t =>
      selectedSet.has(t.id) && t.parent_id !== null && !selectedSet.has(t.parent_id ?? '')
    )
    if (toPromote.length === 0) return
    // 按原父级分组
    const groups = new Map<string, Task[]>()
    toPromote.forEach(t => {
      if (!groups.has(t.parent_id!)) groups.set(t.parent_id!, [])
      groups.get(t.parent_id!)!.push(t)
    })
    const allUpdates: Array<{ id: string; parent_id: string | null; order_index: number }> = []
    const alreadyShifted = new Set<string>()
    for (const [parentId, group] of groups) {
      const parent = tasks.find(t => t.id === parentId)!
      const grandparentId = parent.parent_id
      const sortedGroup = [...group].sort((a, b) => a.order_index - b.order_index)
      // 祖父级下后续兄弟后移，为提升的任务腾位
      tasks.filter(t =>
        t.parent_id === grandparentId && t.order_index > parent.order_index &&
        !selectedSet.has(t.id) && !alreadyShifted.has(t.id)
      ).forEach(t => {
        alreadyShifted.add(t.id)
        allUpdates.push({ id: t.id, parent_id: t.parent_id, order_index: t.order_index + sortedGroup.length })
      })
      // 将选中任务提升到父级同层
      sortedGroup.forEach((task, i) => {
        allUpdates.push({ id: task.id, parent_id: grandparentId, order_index: parent.order_index + 1 + i })
      })
      // 紧凑旧父级下剩余子任务的 order_index
      const promotedIds = new Set(sortedGroup.map(t => t.id))
      const remaining = tasks
        .filter(t => t.parent_id === parentId && !promotedIds.has(t.id))
        .sort((a, b) => a.order_index - b.order_index)
      remaining.forEach((t, i) => {
        if (t.order_index !== i && !alreadyShifted.has(t.id)) {
          allUpdates.push({ id: t.id, parent_id: t.parent_id, order_index: i })
        }
      })
    }


    // 升级时删除被升级任务与旧父任务之间的依赖关系（本地）
    const promotedIds = new Set(toPromote.map(t => t.id))
    const oldParentIdsForDeps = new Set(toPromote.map(t => t.parent_id!))
    const depsToRemove = dependencies.filter(d =>
      (promotedIds.has(d.from_task_id) && oldParentIdsForDeps.has(d.to_task_id)) ||
      (promotedIds.has(d.to_task_id) && oldParentIdsForDeps.has(d.from_task_id))
    )
    for (const dep of depsToRemove) dispatch(removeDependency(dep.id))

    const movedTasks = allUpdates.map(u => ({ ...tasks.find(t => t.id === u.id)!, ...u }))
    dispatch(updateTasks(movedTasks))
    // 乐观更新：旧父任务日期收缩（或恢复为普通任务）
    const oldParentIds = new Set(toPromote.map(t => t.parent_id!))
    const parentUpdates: Task[] = []
    for (const pid of oldParentIds) {
      const parent = tasks.find(t => t.id === pid)
      if (!parent) continue
      const promotedIds = new Set(toPromote.filter(t => t.parent_id === pid).map(t => t.id))
      const remainKids = tasks.filter(t => t.parent_id === pid && !promotedIds.has(t.id))
      if (remainKids.length === 0) {
        // 无子任务了，恢复为普通任务（保持原日期）
        continue
      }
      const starts = remainKids.map(k => k.start_date).filter(Boolean) as string[]
      const ends = remainKids.map(k => k.end_date).filter(Boolean) as string[]
      if (starts.length > 0 && ends.length > 0) {
        const minStart = starts.sort()[0]
        const maxEnd = ends.sort().reverse()[0]
        const dur = scheduleDurationMinutes(minStart, maxEnd, isMinute)
        parentUpdates.push({ ...parent, start_date: minStart, end_date: maxEnd, duration: dur })
      }
    }
    if (parentUpdates.length > 0) dispatch(updateTasks(parentUpdates))

    dispatch(markDirty([...allUpdates.map(u => u.id), ...parentUpdates.map(t => t.id)]))
  }, [dispatch, projectId, tasks, selectedIds, hasSelection, dependencies, isMinute])

  // ── Demote (降级) ─────────────────────────────────────────────────────
  const handleDemote = useCallback(async () => {
    if (!hasSelection) return
    const selectedSet = new Set(selectedIds)
    const flatOrder = getFlatOrder(tasks)
    const toDemote = flatOrder.filter(t => selectedSet.has(t.id) && !selectedSet.has(t.parent_id ?? ''))
    if (toDemote.length === 0) return
    // 按父级分组，每组找各自的 anchor
    const groupsByParent = new Map<string, Task[]>()
    for (const t of toDemote) {
      const key = t.parent_id ?? '__root__'
      if (!groupsByParent.has(key)) groupsByParent.set(key, [])
      groupsByParent.get(key)!.push(t)
    }
    const allUpdates: Array<{ id: string; parent_id: string | null; order_index: number }> = []
    for (const [parentKey, group] of groupsByParent) {
      const parentId = parentKey === '__root__' ? null : parentKey
      const sortedGroup = [...group].sort((a, b) => a.order_index - b.order_index)
      const firstInGroup = sortedGroup[0]
      // 找同级中在选中任务前面的最近兄弟作为锚点
      const anchor = tasks
        .filter(t => (t.parent_id ?? null) === parentId && t.order_index < firstInGroup.order_index && !selectedSet.has(t.id))
        .sort((a, b) => b.order_index - a.order_index)[0]
      if (!anchor) continue // 该组无法降级（没有前面的兄弟）
      const existingChildren = tasks.filter(t => t.parent_id === anchor.id)
      const startOrder = existingChildren.length > 0
        ? Math.max(...existingChildren.map(t => t.order_index)) + 1 : 0
      sortedGroup.forEach((task, i) => {
        allUpdates.push({ id: task.id, parent_id: anchor.id, order_index: startOrder + i })
      })
    }
    if (allUpdates.length === 0) return


    // 降级时：删除被降级任务与新父任务之间的依赖（本地）
    const demotedIds = new Set(allUpdates.map(u => u.id))
    const newParentIds = new Set(allUpdates.map(u => u.parent_id).filter(Boolean) as string[])
    const depsToRemove = dependencies.filter(d =>
      (demotedIds.has(d.from_task_id) && newParentIds.has(d.to_task_id)) ||
      (demotedIds.has(d.to_task_id) && newParentIds.has(d.from_task_id)) ||
      newParentIds.has(d.from_task_id) || newParentIds.has(d.to_task_id)
    )
    for (const dep of depsToRemove) dispatch(removeDependency(dep.id))

    // 乐观更新：降级的任务 + 新父任务日期
    const movedTasks = allUpdates.map(u => ({ ...tasks.find(t => t.id === u.id)!, ...u }))
    dispatch(updateTasks(movedTasks))
    // 立即计算受影响父任务的日期范围
    const affectedParentIds = new Set(allUpdates.map(u => u.parent_id).filter(Boolean) as string[])
    const parentUpdates: Task[] = []
    for (const pid of affectedParentIds) {
      const parent = tasks.find(t => t.id === pid)
      if (!parent) continue
      // 合并现有子任务 + 新增的子任务
      const existingKids = tasks.filter(t => t.parent_id === pid)
      const newKids = movedTasks.filter(t => t.parent_id === pid)
      const allKids = [...existingKids.filter(ek => !newKids.some(nk => nk.id === ek.id)), ...newKids]
      if (allKids.length === 0) continue
      const starts = allKids.map(k => k.start_date).filter(Boolean) as string[]
      const ends = allKids.map(k => k.end_date).filter(Boolean) as string[]
      if (starts.length === 0 || ends.length === 0) continue
      const minStart = starts.sort()[0]
      const maxEnd = ends.sort().reverse()[0]
      const dur = scheduleDurationMinutes(minStart, maxEnd, isMinute)
      parentUpdates.push({ ...parent, start_date: minStart, end_date: maxEnd, duration: dur })
    }
    if (parentUpdates.length > 0) dispatch(updateTasks(parentUpdates))

    dispatch(markDirty([...allUpdates.map(u => u.id), ...parentUpdates.map(t => t.id)]))
  }, [dispatch, projectId, tasks, selectedIds, hasSelection, dependencies, isMinute])

  // ── Copy / Paste ──────────────────────────────────────────────────────
  const handleCopy = useCallback(() => {
    if (!hasSelection) return
    dispatch(copyTasks(selectedIds))
  }, [dispatch, selectedIds, hasSelection])

  const handlePaste = useCallback(() => {
    if (clipboard.length === 0 || readOnly) return
    const target = getFlatOrder(tasks).filter(t => selectedIds.includes(t.id)).at(-1)
    const result = buildTaskCopies(tasks, dependencies, clipboard.map(t => t.id), target?.id ?? null, 'after', {
      tasks: clipboard, dependencies: clipboardDeps,
    })
    if (!result.tasksToAdd.length) return
    dispatch(labelDraftStep({ label: '粘贴任务', directTaskIds: result.tasksToAdd.map(t => t.id) }))
    dispatch(updateTasks(result.tasksToUpdate))
    dispatch(addTasks(result.tasksToAdd))
    result.dependenciesToAdd.forEach(d => dispatch(addDependency(d)))
    const updated = new Map(result.tasksToUpdate.map(t => [t.id, t]))
    const nextTasks = [...tasks.map(t => updated.get(t.id) ?? t), ...result.tasksToAdd]
    const cascaded = runFullCascade(nextTasks, [...dependencies, ...result.dependenciesToAdd], scheduleOptions)
    if (cascaded.length) dispatch(updateTasks(cascaded))
    dispatch(markDirty([...result.tasksToAdd, ...result.tasksToUpdate, ...cascaded].map(t => t.id)))
    dispatch(setSelectedIds(result.tasksToAdd.map(t => t.id)))
    requestAnimationFrame(() => onFocusTask(result.tasksToAdd[0].id))
    if (result.skippedDependencies?.length) alert(`任务已复制，${result.skippedDependencies.length} 条依赖无法保留：\n${[...new Set(result.skippedDependencies.map(w => w.reason))].join('\n')}`)
  }, [scheduleOptions, dispatch, tasks, dependencies, clipboard, clipboardDeps, selectedIds, isMinute, readOnly, onFocusTask])

  // ── Status date: free movement + separate confirm button ────────
  const [statusDateSaving, setStatusDateSaving] = useState(false)
  const readPersistedState = useCallback(async (): Promise<SaveBaseline> => {
    const response = await authFetch(`/api/tasks/${projectId}?save_state=1`, { cache: 'no-store' })
    const data = await response.json()
    if (!response.ok || !data.ok || !Array.isArray(data.value?.tasks) || !Array.isArray(data.value?.dependencies)
        || !Array.isArray(data.value?.lines) || !/^[a-f0-9]{64}$/.test(data.value?.revision ?? '')) {
      throw new Error('无法读取后台最新计划，请稍后重试；当前修改仍保留')
    }
    return data.value
  }, [projectId])

  const rememberPlan = useCallback((latest: SaveBaseline) => {
    setBaselineDeps(latest.dependencies)
    setBaselineStatusDate(latest.statusDate)
    setBaselineProgressMode(latest.progressMode ?? 'auto')
    setBaselinePlanningStatus(normalizePlanningStatus(latest.planningStatus))
    setBaselineCustomFields(latest.customFields ?? [])
    setSavedPlanBaseline(latest.planBaseline ?? null)
    setBaselineLines(latest.lines ?? [])
    attemptedSaveIds.current = { taskIds: new Set(), dependencyIds: new Set() }
    attemptedLineIds.current.clear()
    saveAttempts.current = []
    setSaveIncomplete(false)
  }, [])

  const handleApplyReconciliation = useCallback(async (plan: SaveBaseline, reviewed: SaveBaseline, continueSaving = false) => {
    if (!saveConflict || reconcileBusy || readOnly || viewSnapshot) return
    setReconcileBusy(true)
    setReconcileError('')
    try {
      const latest = await readPersistedState()
      if (latest.revision !== saveConflict.persisted.revision) {
        setSaveConflict({ ...saveConflict, persisted: latest })
        setReconcileError('核对期间后台再次更新，已重新加载差异，请重新确认选择。')
        return
      }
      const current = snapshotDraft(reduxStore.getState())
      if (!draftsEqual(current, { ...reviewed, lines: reviewed.lines ?? [], descriptions: current.descriptions })) {
        setReconcileError('核对期间本地草稿发生变化，请查看更新后的差异再应用。')
        return
      }
      dispatch(reconcileDraft({ baseline: { ...latest, lines: latest.lines ?? [], descriptions: {} },
        current: { ...plan, lines: plan.lines ?? [], descriptions: current.descriptions } }))
      rememberPlan(latest)
      setSaveConflict(null)
      setReviewOpen(false)
      if (findPlanScheduleConflicts(plan.tasks, plan.dependencies, plan.projectSettings).length) setScheduleIssuesOpen(true)
      else if (continueSaving) setContinueAfterReview(true)
    } catch (error) {
      setReconcileError(error instanceof Error ? error.message : '无法核对最新后台内容，请重试；当前草稿仍保留。')
    } finally { setReconcileBusy(false) }
  }, [saveConflict, reconcileBusy, readOnly, viewSnapshot, readPersistedState, reduxStore, dispatch, rememberPlan])

  // 状态日期仅改 Redux，用户通过顶部工具栏保存时才入库。
  // 允许任意日期时间以便预览进展；确认保存时创建版本快照，
  // 点"放弃更改"则回到基线值。这样状态日期与任务/依赖一致，都受 dirty 状态约束。
  const handleStatusDatePick = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const val = normalizeStatusDate(e.target.value || null)
    dispatch(labelDraftStep('修改状态日期'))
    dispatch(setStatusDate({ projectId, statusDate: val }))
  }, [dispatch, projectId, normalizeStatusDate])

  // 确认保存并创建版本快照。
  const handleConfirmChanges = useCallback(async () => {
    dispatch(flushDraftStep())
    if (reduxStore.getState().draft.pendingScheduleEdit) return
    const sd = toDateTimeStr(currentProject?.status_date ?? null)
    if (readOnly || statusDateSaving || !hasChanges) return

    if (findPlanScheduleConflicts(reduxStore.getState().tasks.tasks, reduxStore.getState().tasks.dependencies, reduxStore.getState().project.currentProject?.project_settings).length) {
      setReviewOpen(false); setScheduleIssuesOpen(true); return
    }
    setStatusDateSaving(true)
    dispatch(beginDraftSave())
    let submittedLines = reduxStore.getState().projectLines.lines
    // Freeze this attempt before the first await. Later edits stay in Redux.
    const submitted = reduxStore.getState().tasks
    const submittedTasks = submitted.tasks
    let submittedDeps = submitted.dependencies
    const submittedSettings = reduxStore.getState().project.currentProject?.project_settings ?? null
    const submittedProgressMode = reduxStore.getState().project.currentProject?.progress_mode ?? 'auto'
    let submittedPlanningStatus = normalizePlanningStatus(reduxStore.getState().project.currentProject?.planning_status)
    let submittedCustomFields = reduxStore.getState().project.currentProject?.custom_fields ?? []
    let submittedPlanBaseline = reduxStore.getState().project.currentProject?.plan_baseline ?? null
    const saveHeaders = authFetchHeaders(true)
    saveHeaders.set('x-gantt-confirmed-save', '1')
    let revision: string | undefined
    let writesStarted = false
    const saveFetch = async (input: string, init: RequestInit = {}) => {
      const headers = new Headers(saveHeaders)
      if (!revision) throw new Error('保存缺少后台版本校验信息，请重试')
      headers.set('x-gantt-plan-revision', revision)
      writesStarted = true
      const response = await authFetch(input, { ...init, headers })
      if (response.status === 409) {
        const data = await response.clone().json().catch(() => null)
        throw new Error(data?.error ?? '后台计划已更新，当前修改仍保留，请核对后再提交')
      }
      if (response.ok) {
        const nextRevision = response.headers.get('x-gantt-plan-revision')
        if (!nextRevision) throw new Error('后台未返回保存校验信息，请重试核对保存结果')
        revision = nextRevision
      }
      return response
    }
    const saveWarnings: Array<{ taskName: string; message: string }> = []
    try {
      // Read a complete, consistent database snapshot before checking the draft.
      // An older page must not overwrite another session's changes or turn its
      // unseen additions into deletions.
      const persisted = await readPersistedState()
      revision = persisted.revision
      const saveBaseTasks = persisted.tasks
      const saveBaseDeps = persisted.dependencies
      const saveBaseStatusDate = persisted.statusDate
      const saveBasePlanningStatus = normalizePlanningStatus(persisted.planningStatus)
      const saveBaseCustomFields = persisted.customFields ?? []
      const saveBaseLines = persisted.lines ?? []

      const finalTasks = submittedTasks
      const expectedPlan: SaveBaseline = { tasks: finalTasks, dependencies: submittedDeps, lines: submittedLines,
        projectSettings: submittedSettings, statusDate: sd, progressMode: submittedProgressMode, planningStatus: submittedPlanningStatus, customFields: submittedCustomFields, planBaseline: submittedPlanBaseline }
      const original: SaveBaseline = { tasks: baselineTasks, dependencies: baselineDeps, lines: baselineLines,
        projectSettings: baselineSettings, statusDate: baselineStatusDate, progressMode: baselineProgressMode, planningStatus: baselinePlanningStatus, customFields: baselineCustomFields, planBaseline: savedPlanBaseline }
      const conflicts = findPlanSaveConflicts(original, persisted, expectedPlan, saveAttempts.current)
      if (conflicts.length) {
        // Even disjoint remote edits need an explicit merge confirmation before
        // this attempt writes. Known partial writes from our own retries are allowed.
        dispatch(cancelDraftSave())
        setReviewOpen(false)
        setReconcileError('')
        setSaveConflict({ baseline: original, persisted, attempts: [...saveAttempts.current] })
        return
      }
      const scheduleConflicts = findPlanScheduleConflicts(finalTasks, submittedDeps, submittedSettings)
      if (scheduleConflicts.length) throw new Error(`排期校验未通过，尚未写入本次修改：\n${scheduleConflicts.slice(0, 8).join('\n')}`)
      saveAttempts.current.push(expectedPlan)

      // Freeze the selected historical baseline before this save can replace a same-date version.
      if (!baselinesEqual(persisted.planBaseline, submittedPlanBaseline)) {
        const r = await saveFetch(`/api/projects/${projectId}`, { method: 'PUT', body: JSON.stringify({ plan_baseline: submittedPlanBaseline }) })
        const result = await r.json()
        if (!r.ok || !result.ok) throw new Error(result.error ?? '固定基线保存失败')
      }

      if (!settingsEqual(persisted.projectSettings, submittedSettings)) {
        const r = await saveFetch(`/api/projects/${projectId}`, { method: 'PUT', body: JSON.stringify({ project_settings: submittedSettings }) })
        const result = await r.json()
        if (!r.ok || !result.ok) throw new Error(result.error ?? '项目设置保存失败')
      }

      // Definitions must exist before tasks reference them, after validation.
      if (!customFieldsEqual(saveBaseCustomFields, submittedCustomFields)) {
        const r = await saveFetch(`/api/projects/${projectId}`, { method: 'PUT',
          body: JSON.stringify({ custom_fields: submittedCustomFields }) })
        const result = await r.json()
        if (!r.ok || !result.ok) throw new Error(result.error ?? '保存任务属性配置失败')
      }

      const reasonMap: Record<string, string> = {}
      for (const d of changeDiffs) {
        if (requiredReasonCodes.has(d.task_code)) {
          const r = (reasons[d.task_code] ?? '').trim()
          if (r) reasonMap[d.task_code] = r
        } else if (passiveReasonMap[d.task_code]) {
          reasonMap[d.task_code] = passiveReasonMap[d.task_code]
        }
      }
      const reasonByTaskId = Object.fromEntries(
        [...baselineTasks, ...submittedTasks].map(t => [t.id, reasonMap[t.task_code] ?? null]),
      )

      // 2. 与基线 diff，生成批量操作
      const diff = buildSaveDiff(saveBaseTasks, saveBaseDeps, finalTasks, submittedDeps)
      const normalizedTasks = new Map([...diff.tasksToAdd, ...diff.tasksToUpdate].map(t => [t.id, t]))
      expectedPlan.tasks = expectedPlan.tasks.map(t => normalizedTasks.get(t.id) ?? t)
      for (const id of [...diff.tasksToAdd.map(t => t.id), ...diff.tasksToUpdate.map(t => t.id), ...diff.tasksToDelete]) {
        attemptedSaveIds.current.taskIds.add(id)
      }
      for (const id of [...diff.depsToAdd.map(d => d.id), ...diff.depsToUpdate.map(d => d.id), ...diff.depsToDelete]) {
        attemptedSaveIds.current.dependencyIds.add(id)
      }
      // 删除依赖必须先于删除任务，避免外键级联删除丢失审计
      for (const depId of diff.depsToDelete) {
        const r = await saveFetch(`/api/dependencies/${projectId}`, {
          method: 'DELETE', headers: saveHeaders,
          body: JSON.stringify({ id: depId, _reason: dependencyReasons[depId]?.trim() }),
        })
        if (!r.ok) throw new Error(`删除依赖失败 (${r.status})`)
      }
      // 新增任务（连同 client id / task_code）
      if (diff.tasksToAdd.length > 0) {
        // A lost create reply can leave the temporary root shells committed.
        // Record that known intermediate shape so a retry remains conflict-safe.
        const shells = new Set(diff.tasksToAdd.map(t => t.id))
        saveAttempts.current.push({ ...expectedPlan, tasks: expectedPlan.tasks.map(t => shells.has(t.id) ? { ...t, parent_id: null } : t) })
        const r = await saveFetch(`/api/tasks/${projectId}`, {
          method: 'POST', headers: saveHeaders,
          // Create IDs first, then apply all new/existing parent changes in one
          // PUT graph. An intermediate old hierarchy can otherwise look cyclic
          // and cause a valid new parent edge to be "repaired" away.
          body: JSON.stringify(diff.tasksToAdd.map(t => ({ ...t, parent_id: null, _reason: reasonByTaskId[t.id] }))),
        })
        const result = await r.json()
        if (!r.ok || !result.ok || !Array.isArray(result.value)) throw new Error(result.error ?? `新增任务失败 (${r.status})`)
        if (Array.isArray(result.warnings)) saveWarnings.push(...result.warnings)
        const assignedCodes = new Map<string, string>(result.value.map((t: Task) => [t.id, t.task_code]))
        expectedPlan.tasks = expectedPlan.tasks.map(t => assignedCodes.has(t.id) ? { ...t, task_code: assignedCodes.get(t.id)! } : t)
        // The recovery read may precede an earlier request's commit. An
        // idempotent POST can then return that request's older values.
        diff.tasksToUpdate.push(...buildSaveDiff(result.value, [], diff.tasksToAdd, []).tasksToUpdate)
      }
      // 更新任务
      if (diff.tasksToUpdate.length > 0) {
        const payload = diff.tasksToUpdate.map(t => ({
          id: t.id, name: t.name, start_date: t.start_date, end_date: t.end_date,
          duration: t.duration, duration_unit: t.duration_unit, percent_done: t.percent_done, parent_id: t.parent_id,
          order_index: t.order_index, is_milestone: t.is_milestone, auto_schedule: t.auto_schedule,
          assignee: t.assignee, note: t.note, custom_fields: t.custom_fields, custom_values: t.custom_values,
          constraint_type: t.constraint_type, constraint_date: t.constraint_date,
          status: t.status, deadline: t.deadline,
          rollup: t.rollup, inactive: t.inactive, project_boundary: t.project_boundary,
          baseline_end_date: t.baseline_end_date, task_code: t.task_code,
          imported:t.imported, _reason: reasonByTaskId[t.id],
        }))
        const r = await saveFetch(`/api/tasks/${projectId}`, {
          method: 'PUT', headers: saveHeaders,
          body: JSON.stringify(payload),
        })
        const result = await r.json()
        if (!r.ok || !result.ok) throw new Error(result.error ?? `更新任务失败 (${r.status})`)
        if (Array.isArray(result.warnings)) saveWarnings.push(...result.warnings)
        if (Array.isArray(result.warnings)) {
          const repaired = new Map<string, string | null>(result.warnings.map((w: { taskId: string; parentId: string | null }) => [w.taskId, w.parentId]))
          expectedPlan.tasks = expectedPlan.tasks.map(t => repaired.has(t.id) ? { ...t, parent_id: repaired.get(t.id)! } : t)
        }
      }
      // 删除任务
      if (diff.tasksToDelete.length > 0) {
        const r = await saveFetch(`/api/tasks/${projectId}`, {
          method: 'DELETE', headers: saveHeaders,
          body: JSON.stringify({ ids: diff.tasksToDelete, reasons: reasonByTaskId }),
        })
        if (!r.ok) throw new Error(`删除任务失败 (${r.status})`)
      }
      // 新增依赖
      for (const dep of diff.depsToAdd) {
        const r = await saveFetch(`/api/dependencies/${projectId}`, {
          method: 'POST', headers: saveHeaders,
          body: JSON.stringify({
            id: dep.id, from_task_id: dep.from_task_id, to_task_id: dep.to_task_id,
            type: dep.type, lag: dep.lag, active: dep.active ?? true,
            _reason: dependencyReasons[dep.id]?.trim(),
          }),
        })
        const result = await r.json()
        if (!r.ok || !result.ok || !result.value?.dependency) throw new Error(result.error ?? `新增依赖失败 (${r.status})`)
        diff.depsToUpdate.push(...buildSaveDiff([], [result.value.dependency], [], [dep]).depsToUpdate)
      }
      // 更新依赖
      for (const dep of diff.depsToUpdate) {
        const r = await saveFetch(`/api/dependencies/${projectId}`, {
          method: 'PUT', headers: saveHeaders,
          body: JSON.stringify({ id: dep.id, type: dep.type, lag: dep.lag, active: dep.active ?? true, _reason: dependencyReasons[dep.id]?.trim() }),
        })
        if (!r.ok) throw new Error(`更新依赖失败 (${r.status})`)
      }

      // 2.5 状态日期若有变更，先把它持久化到 projects 表
      //     （版本快照只写 project_versions.status_date，不会同步 projects.status_date）
      if (sd !== saveBaseStatusDate || submittedPlanningStatus !== saveBasePlanningStatus || submittedProgressMode !== (persisted.progressMode ?? 'auto')) {
        const r = await saveFetch(`/api/projects/${projectId}`, {
          method: 'PUT',
          headers: saveHeaders,
          body: JSON.stringify({ status_date: sd, progress_mode: submittedProgressMode, planning_status: submittedPlanningStatus }),
        })
        if (!r.ok) throw new Error(`保存项目状态失败 (${r.status})`)
      }

      // Project lines use client IDs so a lost reply can be retried safely.
      for (const line of saveBaseLines) {
        if (submittedLines.some(l => l.id === line.id)) continue
        attemptedLineIds.current.add(line.id)
        const r = await saveFetch(`/api/project-lines/${projectId}`, {
          method: 'DELETE', headers: saveHeaders, body: JSON.stringify({ id: line.id }),
        })
        if (!r.ok) throw new Error(`删除项目线失败 (${r.status})`)
      }
      const savedLineMap = new Map(submittedLines.map(l => [l.id, l]))
      for (const line of submittedLines) {
        const old = saveBaseLines.find(l => l.id === line.id)
        if (old && linesEqual([old], [line])) continue
        attemptedLineIds.current.add(line.id)
        const r = await saveFetch(`/api/project-lines/${projectId}`, {
          method: old ? 'PUT' : 'POST', headers: saveHeaders, body: JSON.stringify(line),
        })
        const d = await r.json()
        if (!r.ok || !d.ok || !d.value?.id) throw new Error(d.error ?? `保存项目线失败 (${r.status})`)
        savedLineMap.set(line.id, d.value)
      }
      const savedLines = [...savedLineMap.values()]

      const snapshotRes = await saveFetch(`/api/versions/${projectId}`, {
        method: 'POST', headers: saveHeaders,
        body: JSON.stringify({ use_database_snapshot: true, include_snapshot: true, retry_snapshot: saveIncomplete, status_date: submittedProgressMode === 'manual' ? null : sd, reasons: reasonMap,
          ...(customFieldsChanged ? { description: `任务属性配置变更：${submittedCustomFields.map(f => `${f.name}（${CUSTOM_FIELD_TYPES[f.type]}${f.archived ? '，停用' : ''}）`).join('、')}${customFieldsReason.trim() ? '。原因：' + customFieldsReason.trim() : ''}` } : {}),
        }),
      })
      const snapshotData = await snapshotRes.json()
      if (!snapshotRes.ok || !snapshotData.ok) throw new Error(snapshotData.error ?? `版本保存失败 (${snapshotRes.status})`)
      const snapshot = snapshotData.value?.snapshot
      if (!Array.isArray(snapshot?.tasks) || !Array.isArray(snapshot?.dependencies)) throw new Error('版本响应缺少保存结果，请重试')
      const confirmed = await readPersistedState()
      const mismatches = findPlanSaveMismatches(expectedPlan, confirmed)
      if (confirmed.revision !== revision || mismatches.length) {
        throw new Error(`后台保存结果核对未通过，当前修改仍保留：\n${mismatches.slice(0, 8).join('\n') || '保存期间后台计划再次发生变化'}`)
      }
      const savedDeps = confirmed.dependencies
      const confirmedLines = confirmed.lines ?? savedLines
      const savedPlanningStatus = normalizePlanningStatus(confirmed.planningStatus)
      // Both save modes create an undo boundary while retaining later local edits.
      dispatch(finishDraftSave({ ...confirmed, planningStatus: savedPlanningStatus, lines: confirmedLines, descriptions: {} }))
      if (submittedTasks.some(t => t.initialStage || t.initialPriority || t.imported)) onNewStagesSaved?.()
      setBaselineProgressMode(confirmed.progressMode ?? 'auto')
      setBaselinePlanningStatus(savedPlanningStatus)
      setBaselineCustomFields(confirmed.customFields ?? [])
      setSavedPlanBaseline(confirmed.planBaseline ?? null)
      setBaselineLines(confirmedLines)
      attemptedLineIds.current.clear()
      setReviewOpen(false)
      setBaselineDeps(savedDeps.map(d => ({ ...d })))
      setBaselineStatusDate(confirmed.statusDate)
      if (returnToStatus.current) {
        returnToStatus.current = false
        setStatusOpen(true)
      }
      if (saveWarnings.length) alert(`所有任务修改已保存。以下无效父级关联已修正，并记入任务历史：\n${saveWarnings.map(w => `${w.taskName}：${w.message}`).join('\n')}`)
      setSaveIncomplete(false)
      attemptedSaveIds.current = { taskIds: new Set(), dependencyIds: new Set() }
      saveAttempts.current = []

      authFetch(`/api/versions/${projectId}?list=1`)
        .then(r => r.json())
        .then(d => { if (d.ok && Array.isArray(d.value)) dispatch(setVersions(d.value)) })
        .catch(() => {})
    } catch (err) {
      dispatch(writesStarted ? failDraftSave() : cancelDraftSave())
      setSaveIncomplete(writesStarted || history.uncertain)
      console.error('计划保存失败:', err)
      alert(`保存失败：${err instanceof Error ? err.message : String(err)}。请重试，系统会核对已保存的内容。`)
    } finally {
      setStatusDateSaving(false)
    }
  }, [currentProject, statusDateSaving, dispatch, projectId, tasks, dependencies,
      changeDiffs, versions, reasons, dependencyReasons, hasChanges, requiredReasonCodes, passiveReasonMap,
      onNewStagesSaved, baselineTasks, baselineDeps, baselineStatusDate, baselineProgressMode, baselineSettings, baselinePlanningStatus, saveIncomplete, readPersistedState, reduxStore,
      baselineLines, baselineCustomFields, savedPlanBaseline, customFieldsChanged, customFieldsReason, readOnly, history.uncertain])

  const requestSave = useCallback((preserveReasons = false) => {
    dispatch(flushDraftStep())
    const state = reduxStore.getState()
    if (readOnly || state.tasks.viewSnapshot || state.draft.saving || state.draft.pendingScheduleEdit || statusDateSaving) return
    if (findPlanScheduleConflicts(state.tasks.tasks, state.tasks.dependencies, state.project.currentProject?.project_settings).length) {
      setScheduleIssuesOpen(true); return
    }
    const source = snapshotDraft(state)
    const proposal = planUnlinkedTaskStarts(source.tasks, source.dependencies, scheduleOptions)
    if (proposal.updatedTasks.length) {
      if (!preserveReasons) { setReasons({}); setDependencyReasons({}); setCustomFieldsReason('') }
      setStartAlignment({ source, proposal }); return
    }
    if (preserveReasons) setReviewOpen(true)
    else openReview()
  }, [scheduleOptions, dispatch, reduxStore, readOnly, statusDateSaving, isMinute, openReview])

  useEffect(() => {
    if (!startAlignment && !reviewOpen && !statusDateSaving && !continueAfterReview && !saveConflict) {
      returnToStatus.current = false
    }
  }, [startAlignment, reviewOpen, statusDateSaving, continueAfterReview, saveConflict])

  const confirmStartAlignment = useCallback(() => {
    if (!startAlignment || readOnly || reduxStore.getState().draft.saving) return
    const current = snapshotDraft(reduxStore.getState())
    if (!draftsEqual(current, startAlignment.source) || startAlignment.proposal.anchor.slice(0, 10) !== getTodayYmd()) {
      const proposal = planUnlinkedTaskStarts(current.tasks, current.dependencies, scheduleOptions)
      if (proposal.updatedTasks.length) setStartAlignment({ source: current, proposal, error: '草稿或当天日期已变化，已重新计算，请核对新的调整结果。' })
      else { setStartAlignment(null); setContinueAfterReview(true) }
      return
    }
    dispatch(labelDraftStep({ label: '保存前对齐无前置任务', directTaskIds: startAlignment.proposal.directTaskIds }))
    dispatch(updateTasks(startAlignment.proposal.updatedTasks))
    dispatch(markDirty(startAlignment.proposal.directTaskIds))
    setStartAlignment(null)
    setContinueAfterReview(true)
  }, [scheduleOptions, startAlignment, readOnly, reduxStore, isMinute, dispatch])

  useEffect(() => {
    if (!continueAfterReview || statusDateSaving) return
    setContinueAfterReview(false)
    requestSave(true)
  }, [continueAfterReview, statusDateSaving, requestSave])

  // ── 放弃更改：恢复到进入页面后捕获的基线，所有未确认编辑都丢弃 ──
  const handleRefresh = useCallback(async () => {
    if (readOnly || history.saving || statusDateSaving || (!hasChanges && !history.uncertain)) return
    setStatusDateSaving(true)
    try {
      const persisted = saveIncomplete || history.uncertain ? await readPersistedState() : null
      const restoredTasks = (persisted?.tasks ?? baselineTasks).map(t => ({ ...t }))
      const restoredDeps = (persisted?.dependencies ?? baselineDeps).map(d => ({ ...d }))
      const restoredStatusDate = persisted ? persisted.statusDate : baselineStatusDate
      const restoredPlanningStatus = persisted ? normalizePlanningStatus(persisted.planningStatus) : baselinePlanningStatus
      const restoredProgressMode = persisted ? persisted.progressMode ?? 'auto' : baselineProgressMode
      setBaselineProgressMode(restoredProgressMode)
      setBaselinePlanningStatus(restoredPlanningStatus)
      const restoredCustomFields = persisted?.customFields ?? baselineCustomFields
      setBaselineCustomFields(restoredCustomFields)
      const restoredPlanBaseline = persisted ? persisted.planBaseline ?? null : savedPlanBaseline
      setSavedPlanBaseline(restoredPlanBaseline)
      if (persisted) {
        setBaselineDeps(restoredDeps)
        setBaselineStatusDate(restoredStatusDate)
      }
      const restoredLines = persisted?.lines ?? baselineLines
      setBaselineLines(restoredLines)
      dispatch(resetDraft({ projectSettings: persisted ? persisted.projectSettings : baselineSettings, tasks: restoredTasks, dependencies: restoredDeps, statusDate: restoredStatusDate, progressMode: restoredProgressMode, planningStatus: restoredPlanningStatus, customFields: restoredCustomFields, planBaseline: restoredPlanBaseline, lines: restoredLines, descriptions: {} }))
      attemptedLineIds.current.clear()
      dispatch(clearComparison())
      dispatch(clearDiffFilter())
      onDiscardChanges?.()
      setReviewOpen(false)
      setReasons({})
      setSaveIncomplete(false)
      attemptedSaveIds.current = { taskIds: new Set(), dependencyIds: new Set() }
      saveAttempts.current = []
    } catch (err) {
      alert(`放弃更改失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setStatusDateSaving(false)
    }
  }, [history.saving, baselineTasks, baselineDeps, baselineStatusDate, baselineProgressMode, baselineSettings, baselinePlanningStatus, dispatch, projectId, onDiscardChanges,
      statusDateSaving, saveIncomplete, readPersistedState, baselineLines, baselineCustomFields, savedPlanBaseline, history.uncertain, hasChanges, readOnly])

  // ── Keyboard shortcuts ────────────────────────────────────────────────
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || readOnly) return
      const save = !e.altKey && !e.shiftKey && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's'
      if (save) e.preventDefault()
      if ((document.activeElement as HTMLElement)?.closest('input, textarea, select, [contenteditable=true], [role=dialog]')) return
      if (save) {
        if (!e.repeat && hasChanges && !history.saving && !document.querySelector('[role=dialog],[data-plan-busy=true],[aria-modal=true]')) requestSave()
        return
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); dispatch(e.shiftKey ? redoDraft() : undoDraft()); return }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); dispatch(redoDraft()); return }
      if (!secondaryView && (e.ctrlKey || e.metaKey) && e.key === 'c' && !(document.activeElement as HTMLElement)?.closest('[data-gantt-grid]')) handleCopy()
      if (!secondaryView && (e.ctrlKey || e.metaKey) && e.key === 'v' && !(document.activeElement as HTMLElement)?.closest('[data-gantt-grid]')) handlePaste()
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [dispatch, handleCopy, handlePaste, readOnly, secondaryView, hasChanges, history.saving, requestSave])

  const sep = <span className="toolbar-divider" aria-hidden="true" />
  const statusVersionButton = statusAllowed && (
    <button type="button" className="toolbar-status-version" data-action="status-versions"
      disabled={history.saving} aria-label="状态日期版本" aria-haspopup="dialog" onClick={openStatus}
      title={canSaveStatus ? '状态日期版本 · 核对到期任务，保存或查看版本' : '查看状态日期版本'}>
      <WorkspaceIcon name="history" size={18} /><span>状态日期版本</span>
    </button>
  )

  const fixed = viewSnapshot ? viewSnapshot.planBaseline : currentProject?.plan_baseline
  const comparing = !!(comparison || fixed) && (!!showBaseline || !!diffFilter)
  const baselineContent = (close: () => void) => <>
    {onShowBaseline && <label className="chart-baseline-visibility" data-keep-open>
      <input type="checkbox" checked={comparing} disabled={!(comparison || fixed) || !!diffFilter}
        onChange={e => onShowBaseline(e.target.checked)} />
      <span>在图上显示基线<small>{diffFilter ? '正在查看版本差异，退出对比后可切换' :
        comparison ? `对比版本 · ${comparison.versionName}` : fixed ? fixed.sourceVersionName :
        viewSnapshot ? '该历史版本未设基线' : '先设定基线，即可对照任务条'}</small></span>
    </label>}
    {!viewSnapshot && <button type="button" className="chart-baseline-detail" onClick={() => {
      close()
      setCompareOpen(true)
    }}>任务基线</button>}
    {!viewSnapshot && <PlanBaselinePanel projectId={projectId} versions={versions} readOnly={readOnly} onApplied={() => {
      onShowBaseline?.(true)
      close()
    }} />}
  </>
  const criticalPathButton = onToggleCriticalPath && <CriticalPathButton
    active={!!showCriticalPath} analysis={criticalAnalysis} onToggle={onToggleCriticalPath} />
  const overdueButton = overdue && <button type="button" aria-label="逾期任务" className="gantt-overdue-toggle w-8"
    aria-pressed={overdue.active} disabled={!overdue.enabled}
    title={overdue.enabled ? `${overdue.active ? '取消高亮' : '高亮'}逾期任务 · ${overdue.count} 项\n${overdue.reference} 之前应完成且仍未完成的任务` : '逾期任务 · Advanced'}
    onClick={overdue.toggle}>
    <svg aria-hidden="true" viewBox="0 0 18 18" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round">
      <path d="M10 16H3a1.5 1.5 0 0 1-1.5-1.5V4A1.5 1.5 0 0 1 3 2.5h11A1.5 1.5 0 0 1 15.5 4v1M5 1v3m7-3v3M2 7h9m-9 4h6m7-3v5m0 2.5v.5"/>
    </svg>
    {compact && <span>逾期任务 {overdue.enabled ? overdue.count : '· Advanced'}</span>}
    {overdue.active && !compact && <span>{overdue.count}</span>}
  </button>
  const taskCommands = (
    <>
      {!readOnly && (
        <>
          <Ic title="编辑任务" disabled={selectedIds.length !== 1}
            onClick={() => selectedIds.length === 1 && setEditModalOpen(true)}><IcoPencil /></Ic>
          <Ic title="删除选中任务" disabled={!hasSelection} onClick={handleDeleteTasks}><IcoDelete /></Ic>

          {sep}
        </>
      )}

      <ToolbarActionMenu label="任务操作" icon={
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <rect x="1.5" y="1.5" width="13" height="13" rx="2"/><path d="m4.8 8 2.1 2.1 4.5-4.5"/>
        </svg>
      } actions={[
        ...(!readOnly ? [
          { label: allowBulkEdit?'批量修改任务':'批量修改任务 · Advanced', disabled: !hasSelection || !allowBulkEdit, onSelect: () => setBulkEditOpen(true) },
          { label: '复制选中任务', disabled: !hasSelection, shortcut: 'Ctrl/Cmd+C', divider: true, onSelect: handleCopy },
          { label: '粘贴任务', disabled: clipboard.length === 0, shortcut: 'Ctrl/Cmd+V', onSelect: handlePaste },
          { label: '提升任务层级', disabled: !hasSelection, divider: true, onSelect: handlePromote },
          { label: '降为子任务', disabled: !hasSelection, onSelect: handleDemote },
        ] : []),
        { label: '定位到选中任务', disabled: !hasSelection, onSelect: () => onFocusTask() },
        ...(!readOnly ? [{ label: '仅删除父任务（保留子任务）', disabled: !selectedParent, danger: true, divider: true, onSelect: handleDeleteParentOnly }] : []),
      ]} />

      {overdueButton}
      {!compact && <>
        {criticalPathButton}
        {!shared && !restrictedTasks && onShowBaseline && <ChartBaselineButton active={comparing} content={baselineContent}/>}
        <Ic title="排程检查" onClick={() => setScheduleIssuesOpen(true)}>
          <svg aria-hidden="true" viewBox="0 0 18 18" width="17" height="17" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 4V2H3v13h4M5.5 5h3M5.5 8H7m6.5 5.5 3 3m-2-6A3.5 3.5 0 1 1 7.5 10.5a3.5 3.5 0 0 1 7 0"/>
          </svg>
        </Ic>
      </>}
      {sep}
      <div role="group" aria-label="任务层级" className="inline-flex items-center gap-1.5">
        <LabelIc title="全部展开" label="展开全部" icon={<IcoExpandAll />} onClick={onExpandAll} />
        <LabelIc title="全部折叠" label="收起全部" icon={<IcoCollapseAll />} onClick={onCollapseAll} />
      </div>

      {sep}

      <ToolbarActionMenu label="级联排序" icon={
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4 2v12m-3-3 3 3 3-3M9 3h2M9 7h4m-4 4h6"/>
        </svg>
      } actions={!allowCascade ? [
        {label:'级联排序 · Advanced',disabled:true,onSelect:()=>{}},
      ] : [
        {label:'按开始时间升序',onSelect:()=>onCascadeSort('start')},
        {label:'按完成时间升序',onSelect:()=>onCascadeSort('end')},
        {label:'按工期升序',onSelect:()=>onCascadeSort('duration')},
        {label:'恢复任务顺序',onSelect:()=>onCascadeSort(null)},
      ]}/>
    </>
  )
  const fieldButton = (
    <button type="button" data-guide-attributes className="chart-field-button"
      title={selectedIds.length===1?'查看所选任务的自定义字段':'在列表中选择任务和管理自定义字段'} onClick={()=>{
        if(selectedIds.length!==1) onListFields()
        else if(readOnly) setAttributeViewTask((viewSnapshot?.tasks??tasks).find(t=>t.id===selectedIds[0])??null)
        else setOpenFieldEditor(true)
      }} aria-label="自定义字段">
      <WorkspaceIcon name="fields" size={16}/>
      <span>自定义字段</span>
    </button>
  )
  const exportButton = !shared && currentProject && (
    <button type="button" className="chart-export-button" title="导出" aria-label="导出" aria-haspopup="dialog"
      onClick={() => setExportSource({
        name: viewSnapshot ? currentProject.name + ' · ' + viewSnapshot.versionName : currentProject.name,
        tasks: viewSnapshot?.tasks ?? tasks, dependencies: viewSnapshot?.dependencies ?? dependencies,
        chartRows: getChartRows(), date: displayStatusDate === undefined ? currentProject.status_date : displayStatusDate,
        lines: viewSnapshot ? viewSnapshot.lines ?? [] : projectLines,
        fields: viewSnapshot ? viewSnapshot.customFields ?? [] : currentProject.custom_fields,
        baseline: viewSnapshot ? viewSnapshot.planBaseline : currentProject.plan_baseline,
        start: viewSnapshot ? null : currentProject.start_date, end: viewSnapshot ? null : currentProject.end_date,
        settings: activeSettings, mode: progressMode, hourly: isMinute, frozenProgress: viewSnapshot?.statusReview?.records,
      })}>
      <WorkspaceIcon name="export" size={16} /><span>导出</span>
    </button>
  )
  const fitAll = (
    <button type="button" title="显示全部" aria-label="显示全部" className="chart-fit-button" onClick={() => onTimelineNavigate?.('all')}>
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
        <path d="M1 3v10M15 3v10M4 8h8m-6-2-2 2 2 2m4-4 2 2-2 2"/>
      </svg>
      <span>显示全部</span>
    </button>
  )
  const timelineZoom = <TimelineZoom width={colW} onChange={onZoomChange} />
  const aiButton = onToggleAI && (
    <LabelIc
      icon={
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5">
          <path d="M9.813 15.904L9 18.75l-.813-2.846a4.5 4.5 0 00-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 003.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 003.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 00-3.09 3.09z" strokeLinecap="round" strokeLinejoin="round"/>
          <path d="M18.259 8.715L18 9.75l-.259-1.035a3.375 3.375 0 00-2.455-2.456L14.25 6l1.036-.259a3.375 3.375 0 002.455-2.456L18 2.25l.259 1.035a3.375 3.375 0 002.455 2.456L21.75 6l-1.036.259a3.375 3.375 0 00-2.455 2.456z" strokeLinecap="round" strokeLinejoin="round"/>
        </svg>
      }
      label="AI"
      variant="blue"
      onClick={onToggleAI}
    />
  )

  return (
    <>
      {exportSource && <GanttExportDialog source={exportSource} dirty={hasChanges} historical={!!viewSnapshot}
        allowProjectFiles={!readOnly && !shared} close={() => setExportSource(null)} />}
      {statusOpen && statusAllowed && <StatusVersionDialog projectId={projectId} projectName={currentProject.name}
        initialDate={toDateTimeStr(displayStatusDate ?? currentProject.status_date) ?? (isMinute ? getNowYmdHm() : getTodayYmd())}
        mode={progressMode} canSave={canSaveStatus} saveIncomplete={saveIncomplete}
        onSaved={plan => { rememberPlan(plan); onNewStagesSaved?.() }}
        reviewDraft={() => { setStatusOpen(false); returnToStatus.current = true; requestSave() }}
        close={() => setStatusOpen(false)} />}
      {remotePlan && <div role="status" data-remote-plan-notice className="flex items-center gap-3 border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-800">
        <span>{viewSnapshot ? '后台计划有更新，退出历史查看后同步。' : '后台计划有更新，当前编辑和草稿已保留。完成编辑后可保存合并，或先核对更新。'}</span>
        {!readOnly && <button type="button" disabled={history.saving || reconcileBusy} className="shrink-0 text-blue-600 disabled:opacity-40" onClick={() => {
          setReviewOpen(false); setReconcileError('')
          setSaveConflict({ baseline: { tasks: baselineTasks, dependencies: baselineDeps, lines: baselineLines,
            projectSettings: baselineSettings, statusDate: baselineStatusDate, progressMode: baselineProgressMode, planningStatus: baselinePlanningStatus, customFields: baselineCustomFields, planBaseline: savedPlanBaseline },
            persisted: remotePlan, attempts: [...saveAttempts.current] })
        }}>核对后台更新</button>}
      </div>}
      <div ref={toolbar} data-secondary-toolbar={secondaryView || undefined}
        data-plan-busy={statusOpen || compareOpen || versionOpen || linesOpen || exportSource || importRequest || statusDateSaving || reviewOpen || editModalOpen || openFieldEditor || bulkEditOpen || !!saveConflict ? 'true' : undefined}
        className="gantt-workspace-toolbar relative z-20 border-b border-gray-200 bg-white">
        {!secondaryView && <div data-toolbar-row="tasks" role="group" aria-label="甘特图工具" className="gantt-tool-row" data-compact={compact || undefined}>

          {readOnly && (
            <span className="text-[11px] text-orange-600 bg-orange-50 border border-orange-200 rounded px-2 py-1 font-medium whitespace-nowrap">
              {!viewSnapshot && user?.role!=='view' && isContributor(currentProject?.project_right)
                ? progressMode==='auto'?'本人任务可校正工期':'本人任务可报进度'
                : currentProject?.project_right&&user?.role!=='view'?'排期只读':'只读模式'}
            </span>
          )}

          {!readOnly && (
            <>
              <Ic title={`撤销${history.past.at(-1) ? '：' + history.past.at(-1)!.label : ''} (Ctrl+Z)`} disabled={!history.past.length || history.saving || history.uncertain} onClick={() => dispatch(undoDraft())}><IcoUndo /></Ic>
              <Ic title="重做 (Ctrl+Shift+Z / Ctrl+Y)" disabled={!history.future.length || history.saving || history.uncertain} onClick={() => dispatch(redoDraft())}><IcoRedo /></Ic>
              {sep}
              <Ic title="创建任务" label="新建任务" onClick={handleAddTask}><IcoPlus /></Ic>
            </>
          )}
          {compact ? criticalPathButton : taskCommands}
          <span className="gantt-toolbar-spacer" />
          {!compact && aiButton}
          {!compact && <>{fieldButton}{sep}</>}
          {filterControls ?? <TaskDateFilterControls value={dateFilter} today={today} onChange={onDateFilterChange} />}

          {sep}
          {compact && <>{timelineZoom}{sep}</>}
          <GanttDisplaySettings
            indicators={indicators} onIndicatorsChange={onIndicatorsChange}
            viewControls={viewControls} />
          <ToolbarMoreTools>
            {compact && <div className="compact-task-commands">
              {taskCommands}
              {fieldButton}
              {fitAll}
              {toolbarMode === 'phone' && exportButton}
              {aiButton}
            </div>}
            {selectedIds.length > 0 && <div className="flex items-center gap-2 rounded bg-blue-50 px-2 py-1.5 text-xs">
              <span className="whitespace-nowrap text-blue-700">已选 {selectedIds.length} 个任务</span>
              <button className="text-blue-600 hover:underline" onClick={() => dispatch(setSelectedIds([]))}>清除选择</button>
            </div>}
            <button type="button" disabled={!hasSelection} onClick={() => onTimelineNavigate?.('selection')}>适配所选</button>
            <button type="button" onClick={() => setScheduleIssuesOpen(true)}>排程检查</button>
            {canSaveStatus && <button type="button" title="历史版本" disabled={history.saving || history.uncertain}
              onClick={() => setVersionOpen(true)}>历史版本</button>}
            {!readOnly && !shared && !viewSnapshot && <button type="button" title="项目线管理" aria-expanded={linesOpen}
              onClick={() => setLinesOpen(v => !v)}>项目线管理</button>}
            {statusAllowed && <button type="button" data-action="status-versions-menu" disabled={history.saving}
              onClick={openStatus}>状态日期版本</button>}
            {!shared && !restrictedTasks && <>
              <button type="button" data-keep-open aria-expanded={baselinePanelOpen}
                onClick={() => setBaselinePanelOpen(v => !v)} title="设定或更换项目的固定基线">基线设置</button>
              {baselinePanelOpen && <div data-keep-open>{baselineContent(() => setBaselinePanelOpen(false))}</div>}
            </>}
            <details className="workspace-analysis-menu">
              <summary>排程与分析 <span aria-hidden="true">⌄</span></summary>
              <div className="workspace-analysis-options">
                {onToggleTrace && <button type="button" aria-expanded={traceOpen} aria-controls="dependency-trace-panel"
                  onClick={onToggleTrace} title="Dependency Tracer：查看并逐级跟踪当前任务的前置与后续依赖">依赖跟踪</button>}
                {onAllPredecessors && <button type="button" title="查看所有层级的有效前置任务，包括直接和间接前置"
                  disabled={selectedIds.length !== 1} onClick={onAllPredecessors}>所有前置任务</button>}
                {onDrivingPath && <button type="button" title="Get Driving Path：追溯驱动选中任务日期的前置链"
                  disabled={selectedIds.length !== 1} onClick={onDrivingPath}>驱动路径</button>}
                {!readOnly && !viewSnapshot && <button type="button" data-action="repair-schedule" disabled={history.saving || history.uncertain || activeSettings?.autoSchedule === false}
                  title={activeSettings?.autoSchedule === false ? '请先在项目设置中开启自动调度' : '优先按有效前置依赖修复；没有有效前置的历史开始日期保持不变'} onClick={() => setTaskRepairOpen(true)}>修复排程</button>}
                {onToggleImpact && <button type="button" aria-expanded={impactOpen} aria-controls="schedule-impact-panel"
                  onClick={onToggleImpact} title="按顺序查看任务和依赖修改及固定基线偏差">变更跟踪</button>}
              </div>
            </details>
            {!readOnly && !shared && <>
              <ToolbarActionMenu label="导入" actions={[
                { label: '从文件导入…', onSelect: () => setImportRequest({}) },
                { label: '导入 Excel', onSelect: () => fileInputRef.current?.click() },
                { label: '导入 MS Project (.mpp)', onSelect: () => mppFileInputRef.current?.click() },
              ]} />
            </>}
            {history.uncertain && <span className="text-xs text-amber-700">上次保存结果待核对，请重试保存或放弃全部更改</span>}
          </ToolbarMoreTools>
          {sep}
          {!compact && <>{fitAll}{timelineZoom}{sep}</>}
          {!shared && currentProject?.id === projectId && <>
            {toolbarMode !== 'phone' && <>{exportButton}{sep}</>}
            <GanttLinks key={projectId} projectId={projectId} readOnly={!!readOnly} historical={!!viewSnapshot} dirty={hasChanges} />
            {sep}
          </>}
          <GanttViewMenu value={appearance} onChange={onAppearanceChange} canAdd={!readOnly && !viewSnapshot} />
        </div>}
        {!readOnly && !shared && <>
          <input ref={fileInputRef} type="file" accept=".xlsx,.xls,.csv" className="hidden" onChange={openFile} />
          <input ref={mppFileInputRef} type="file" accept=".mpp" className="hidden" onChange={openFile} />
          {importRequest && currentProject && <ImportWizard current={currentProject} initialFile={importRequest.file}
            existingFields={selectableFields} taskCodes={tasks.filter(t=>!t.is_deleted).map(t=>t.task_code)}
            onClose={()=>setImportRequest(null)} onApply={applyParsedImport}/>}
        </>}
      </div>

      {/* The toolbar owns the draft and renders its controls beside the project views. */}
      {historyHost && createPortal(statusVersionButton, historyHost)}
      {!viewSnapshot && !secondaryView && !shared && !restrictedTasks && <>
        {compareOpen && <BaselineComparisonPanel projectId={projectId} versions={versions} tasks={tasks}
          isMinute={!!isMinute} readOnly={readOnly} onClose={() => setCompareOpen(false)}
          onLocate={id => { setCompareOpen(false); dispatch(setSelectedIds([id])); onExpandAll(); onFocusTask(id) }}
          onShowChart={() => {
            dispatch(clearDiffFilter()); dispatch(clearComparison())
            onShowBaseline?.(true); setCompareOpen(false)
          }}/>}
        {versionOpen && canSaveStatus && <VersionPanel projectId={projectId} open onClose={() => setVersionOpen(false)}
          onShowChart={v => onShowBaseline?.(v)} readOnly={history.saving || history.uncertain}/>}
        {linesOpen && !readOnly && <ProjectLinesPanel projectId={projectId} onClose={() => setLinesOpen(false)}
          readOnly={history.saving || history.uncertain}/>}
      </>}
      {progressHost && (!secondaryView || hasChanges || history.uncertain) && createPortal(
        <div data-toolbar-row="progress" role="group" aria-label="进度与保存">
          {!secondaryView && ordinary && <button type="button" className="toolbar-status-link" data-action="jump-today"
            title="定位到今天，任务进度由实际填报决定" aria-label="定位到今天"
            onClick={() => onTimelineNavigate?.('status')}><span>今天</span> {getTodayYmd()}</button>}
          {!secondaryView && !ordinary && <>
            <button type="button" className="toolbar-status-link" title="定位到状态日期" aria-label="定位到状态日期" disabled={!displayStatusDate}
              onClick={() => onTimelineNavigate?.('status')}><span>状态日期</span></button>
            {viewSnapshot ? <span data-history-status-date className="text-xs text-amber-800">
              {formatStatusDate(displayStatusDate ?? versions.find(v => v.id === viewSnapshot.versionId)?.status_date) || '未设置'}
            </span> : <YmdDateInput
              ariaLabel="状态日期"
              value={displayStatusDate ?? currentProject?.status_date ?? ''}
              onChange={handleStatusDatePick} includeTime={isMinute}
            />}
          </>}
          {!readOnly && (
            <div className="toolbar-save-actions">
              <button type="button" data-action="save-plan" aria-keyshortcuts="Control+S Meta+S"
                aria-label={statusDateSaving ? '保存中' : '保存'}
                disabled={statusDateSaving || history.saving || !hasChanges}
                title={hasChanges ? '查看变更并保存版本 (Ctrl / ⌘ + S)' : '没有变更，无需保存'}
                onClick={() => requestSave()}>
                <svg aria-hidden="true" viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M3 8l3 3 7-7" strokeLinecap="round" strokeLinejoin="round"/>
                </svg>
                <span>{statusDateSaving ? '保存中...' : '保存'}</span>
              </button>
              {(hasChanges || history.uncertain) && (
                <button type="button" onClick={handleRefresh} aria-label="放弃全部更改"
                  disabled={statusDateSaving || history.saving} title="放弃全部未保存的更改，回到最近一次保存状态">
                  <IcoRefresh />
                  <span className="sr-only">放弃全部更改</span>
                </button>
              )}
            </div>
          )}

          {!historyHost && !secondaryView && statusVersionButton}

          {/* Diff filter indicator */}
          {diffFilter && (
            <span className="toolbar-diff-filter inline-flex items-center h-8 rounded border border-purple-300 bg-purple-50 text-[12px] font-medium">
              <span className="inline-flex items-center gap-1.5 px-2.5 h-full text-purple-600">
                <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M2 3h12M4 8h8M6 13h4" strokeLinecap="round"/>
                </svg>
                <span className="truncate" title={diffFilter.versionName}>差异: {diffFilter.versionName}</span>
                <span className="text-purple-400 text-[10px]">({diffFilter.taskCodes.length})</span>
              </span>
              <button
                onClick={() => { dispatch(clearDiffFilter()); dispatch(clearComparison()) }}
                title="取消差异筛选"
                className="inline-flex items-center px-1.5 h-full text-purple-400 hover:text-purple-600 hover:bg-purple-100 rounded-r border-l border-purple-200 cursor-pointer">
                ×
              </button>
            </span>
          )}
        </div>, progressHost)}

      {attributeViewTask && <TaskCustomFieldsPanel task={attributeViewTask} fields={taskCustomFields(attributeViewTask, viewSnapshot?.customFields ?? currentProject?.custom_fields)} onClose={() => setAttributeViewTask(null)} />}
      {bulkEditOpen && allowBulkEdit && !readOnly && <BulkEditPanel onClose={() => setBulkEditOpen(false)} />}
      {taskRepairOpen && !readOnly && <TaskRepairPanel tasks={getFlatOrder(tasks.filter(task => !task.is_deleted))} onClose={() => setTaskRepairOpen(false)} />}
      {scheduleIssuesOpen && <ScheduleIssuesPanel tasks={viewSnapshot?.tasks ?? tasks} dependencies={viewSnapshot?.dependencies ?? dependencies} projectFinish={viewSnapshot ? null : currentProject?.end_date}
        isMinute={isMinute}
        onRepair={activeSettings?.autoSchedule !== false && !readOnly && !viewSnapshot && !history.saving && !history.uncertain ? () => { setScheduleIssuesOpen(false); setTaskRepairOpen(true) } : undefined}
        onClose={() => setScheduleIssuesOpen(false)}
        onLocate={id => { dispatch(setSelectedIds([id])); onExpandAll(); onFocusTask(id); setScheduleIssuesOpen(false) }}
        onEdit={!readOnly && !history.saving ? id => { dispatch(setSelectedIds([id])); setScheduleIssuesOpen(false); setEditModalOpen(true) } : undefined}
        onUndo={!readOnly && history.past.length > 0 && !history.saving && !history.uncertain ? () => dispatch(undoDraft()) : undefined} />}
      {/* Edit Task Modal */}
      {(editModalOpen || openFieldEditor) && selectedIds.length === 1 && (
        <EditTaskModal
          taskId={selectedIds[0]}
          projectId={projectId}
          key={selectedIds[0]}
          focusFields={openFieldEditor}
          onClose={() => { setEditModalOpen(false); setOpenFieldEditor(false) }}
        />
      )}

      {/* Review Changes Dialog */}
      {reviewOpen && (
        <div role="dialog" aria-modal="true" aria-label="变更审核" className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/40">
          <div className="bg-white rounded-lg shadow-xl w-[560px] max-h-[80vh] flex flex-col">
            {/* Header */}
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-gray-200">
              <h3 className="text-[15px] font-semibold text-gray-900">
                变更审核
                <span className="ml-2 text-xs font-normal text-gray-500">
                  {ordinary ? '普通模式 · 按实际进度保存' : (isMinute ? '状态时间 ' : '状态日期 ') + formatStatusDate(currentProject?.status_date)}
                </span>
              </h3>
              <button onClick={() => setReviewOpen(false)} className="text-gray-400 hover:text-gray-600 text-lg leading-none cursor-pointer">×</button>
            </div>

            {/* Stats bar */}
            <div className="flex gap-4 px-5 py-2.5 bg-gray-50 border-b border-gray-100 text-xs">
              {(() => {
                const added = changeDiffs.filter(d => d.type === 'added').length
                const removed = changeDiffs.filter(d => d.type === 'removed').length
                const changed = changeDiffs.filter(d => d.type === 'changed').length
                return (
                  <>
                    {added > 0 && <span className="text-green-600">+ 新增 {added}</span>}
                    {changed > 0 && <span className="text-blue-600">~ 修改 {changed}</span>}
                    {removed > 0 && <span className="text-red-600">- 删除 {removed}</span>}
                    {depDiff.total > 0 && (
                      <span className="text-purple-600">
                        依赖 {depDiff.added > 0 ? `+${depDiff.added} ` : ''}{depDiff.updated > 0 ? `~${depDiff.updated} ` : ''}{depDiff.removed > 0 ? `-${depDiff.removed}` : ''}
                      </span>
                    )}
                    {linesChanged && <span className="text-blue-600">项目线 {lineDiffs.length}</span>}
                    {settingsChanged && <span>项目设置</span>}
                    {progressModeChanged && <span>进度模式</span>}
                    {statusDateChanged && <span className="text-orange-600">状态日期</span>}
                    <span className="text-gray-400 ml-auto">共 {changeDiffs.length + depDiff.total + lineDiffs.length + Number(settingsChanged) + Number(progressModeChanged) + Number(statusDateChanged) + Number(customFieldsChanged) + Number(planBaselineChanged)} 项变更</span>
                  </>
                )
              })()}
            </div>

            {/* Diff list */}
            <div className="flex-1 overflow-y-auto px-5 py-3 space-y-2 min-h-0">
              <div className="text-xs text-gray-500">
                确认后将保存任务、依赖和排程，并记录版本。变更原因可选填。
              </div>
              {planBaselineChanged && <div className="rounded border border-blue-200 bg-blue-50 p-3 text-sm">固定基线：{savedPlanBaseline?.sourceVersionName ?? '未设置'} → {currentProject?.plan_baseline?.sourceVersionName}<br />原因：{currentProject?.plan_baseline?.reason}</div>}
              {customFieldsChanged && <div className="space-y-2 rounded border border-blue-200 bg-blue-50 p-3 text-sm">
                <div className="font-medium">任务属性配置变更</div>
                {customFields.filter(f => !customFieldsEqual([f], baselineCustomFields.filter(b => b.id === f.id))).map(f => {
                  const old = baselineCustomFields.find(b => b.id === f.id)
                  return <div key={f.id}>{old ? `${old.name} → ` : '新增：'}{f.name}（{CUSTOM_FIELD_TYPES[f.type]}{f.unit ? `，${f.unit}` : ''}{f.archived ? '，停用' : ''}）{f.options ? `：${f.options.join('、')}` : ''}</div>
                })}
                <input aria-label="属性配置变更原因" value={customFieldsReason} onChange={e => setCustomFieldsReason(e.target.value)} placeholder="配置变更原因（选填）" className="w-full rounded border px-2 py-1.5" />
              </div>}
              {settingsChanged && <div className="rounded border border-blue-200 bg-blue-50 p-3 text-sm">
                <strong>项目设置</strong>
                <p>原设置　{settingsSummary(baselineSettings)}</p>
                <p>新设置　{settingsSummary(activeSettings)}</p>
              </div>}
              {progressModeChanged && <p>{ordinary ? '切换到普通模式，使用已填报的实际进度。未填报的任务为 0%，原状态日期将保留。' : '切换到状态日期模式，按状态日期自动计算。已填报的进度将保留。'}</p>}
              {statusDateChanged && <div className="rounded border border-orange-200 bg-orange-50 p-3 text-sm">
                    {isMinute ? '状态时间' : '状态日期'}：
                    <span className="font-medium text-gray-800">
                      {formatStatusDate(baselineStatusDate) || '(空)'}
                    </span>
                    {' → '}
                    <span className="font-medium text-blue-700">
                      {formatStatusDate(currentProject?.status_date) || '(空)'}
                    </span>
                  </div>}
              {lineDiffs.map(({ id, before, after }) => <div key={id} className="rounded border border-blue-200 bg-blue-50 p-3 text-sm space-y-1">
                <div className="font-medium">{before ? after ? '修改' : '删除' : '新增'}项目线：{after?.name ?? before?.name}</div>
                {before && <div className="text-gray-500">原值：{before.name} · {before.line_date.slice(0, 10)} · {before.color} · {before.visible ? '显示' : '隐藏'}</div>}
                {after && <div>新值：{after.name} · {after.line_date.slice(0, 10)} · {after.color} · {after.visible ? '显示' : '隐藏'}</div>}
              </div>)}
              {changeDiffs.length === 0 && depDiff.total === 0 && !linesChanged && !settingsChanged && !progressModeChanged && !statusDateChanged && !customFieldsChanged && !planBaselineChanged && (
                  <div className="text-center text-gray-400 py-8 text-sm">{saveIncomplete ? '上次保存未完成，请再次确认以完成保存' : '没有检测到变更'}</div>
              )}
              {changeDiffs.map((d, i) => (
                <div key={`task-${i}`} className={`rounded border px-3 py-2 text-[13px] ${
                  d.type === 'added' ? 'border-green-200 bg-green-50'
                  : d.type === 'removed' ? 'border-red-200 bg-red-50'
                  : 'border-blue-200 bg-blue-50'
                }`}>
                  <div className="flex items-center gap-2">
                    <span className={`inline-block px-1.5 py-0.5 rounded text-[11px] font-medium ${
                      d.type === 'added' ? 'bg-green-200 text-green-800'
                      : d.type === 'removed' ? 'bg-red-200 text-red-800'
                      : 'bg-blue-200 text-blue-800'
                    }`}>
                      {d.type === 'added' ? '新增' : d.type === 'removed' ? '删除' : '修改'}
                    </span>
                    <span className="text-gray-500 text-xs">{d.task_code}</span>
                    <span className="font-medium text-gray-800">{d.task_name}</span>
                  </div>
                  {d.changes && d.changes.length > 0 && (
                    <div className="mt-1.5 space-y-0.5 pl-2 border-l-2 border-blue-200">
                      {d.changes.map((c, j) => (
                        <div key={j} className="text-xs text-gray-600">
                          <span className="text-gray-400">{c.field}:</span>{' '}
                          <span className="line-through text-red-500/70">{c.old}</span>
                          {' → '}
                          <span className="text-green-700">{c.new}</span>
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="mt-2 space-y-2">
                    {d.task_id && <p className="break-all text-[10px] text-gray-500">UID：{d.task_id}</p>}
                    <TaskBaselineSummary task={d.type === 'removed' ? undefined : tasks.find(t => d.task_id ? t.id === d.task_id : t.task_code === d.task_code)} baseline={currentProject?.plan_baseline} isMinute={isMinute} />
                    {requiredReasonCodes.has(d.task_code) ? (
                      <textarea
                        aria-label={`任务 ${d.task_code} 的变更原因`}

                        value={reasons[d.task_code] ?? ''}
                        onChange={e => setReasons(prev => ({ ...prev, [d.task_code]: e.target.value }))}
                        placeholder="变更原因（选填）"
                        rows={2}
                        className="w-full text-xs px-2 py-1 rounded border border-gray-300 resize-y bg-white focus:outline-none focus:border-blue-400"
                      />
                    ) : (
                      <div className="text-xs text-gray-500 italic px-2 py-1 rounded border border-dashed border-gray-200 bg-gray-50">
                        {passiveReasonMap[d.task_code] ?? '被动变更'}
                      </div>
                    )}
                  </div>
                </div>
              ))}
              {depDiff.items.map(item => (
                <div key={`dep-${item.id}`} className={`rounded border px-3 py-2 text-[13px] ${
                  item.type === 'added' ? 'border-green-200 bg-green-50'
                  : item.type === 'removed' ? 'border-red-200 bg-red-50'
                  : 'border-blue-200 bg-blue-50'
                }`}>
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className={`inline-block px-1.5 py-0.5 rounded text-[11px] font-medium ${
                      item.type === 'added' ? 'bg-green-200 text-green-800'
                      : item.type === 'removed' ? 'bg-red-200 text-red-800'
                      : 'bg-blue-200 text-blue-800'
                    }`}>
                      依赖{item.type === 'added' ? '新增' : item.type === 'removed' ? '删除' : '修改'}
                    </span>
                    <span className="inline-block px-1.5 py-0.5 rounded text-[11px] font-mono bg-gray-100 text-gray-600 border border-gray-200">
                      {item.depTypeLabel}
                    </span>
                    <span className="text-gray-700">
                      <span className="text-gray-400 text-xs">{item.fromCode}</span>{' '}
                      <span className="font-medium">{item.fromName}</span>
                      <span className="mx-1.5 text-gray-400">→</span>
                      <span className="text-gray-400 text-xs">{item.toCode}</span>{' '}
                      <span className="font-medium">{item.toName}</span>
                    </span>
                  </div>
                  {item.changes && item.changes.length > 0 && (
                    <div className="mt-1.5 space-y-0.5 pl-2 border-l-2 border-blue-200">
                      {item.changes.map((c, j) => (
                        <div key={j} className="text-xs text-gray-600">
                          <span className="text-gray-400">{c.field}:</span>{' '}
                          <span className="line-through text-red-500/70">{c.old}</span>
                          {' → '}
                          <span className="text-green-700">{c.new}</span>
                        </div>
                      ))}
                    </div>
                  )}
                  <textarea
                    aria-label={`${item.fromName} 到 ${item.toName} 的依赖变更原因`}
                    value={dependencyReasons[item.id] ?? ''}
                    onChange={e => setDependencyReasons(prev => ({ ...prev, [item.id]: e.target.value }))}

                    placeholder="依赖变更原因（选填）"
                    rows={2}
                    className="mt-2 w-full text-xs px-2 py-1 rounded border border-gray-300 resize-y bg-white focus:outline-none focus:border-blue-400"
                  />
                </div>
              ))}
            </div>

            {/* Actions */}
            <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-gray-200 bg-gray-50">
              <button
                onClick={() => setReviewOpen(false)}
                className="px-4 py-2 text-sm text-gray-600 bg-white border border-gray-300 rounded hover:bg-gray-50 cursor-pointer"
              >
                取消
              </button>
              <button
                onClick={() => { setReviewOpen(false); handleConfirmChanges() }}
                disabled={statusDateSaving || !hasChanges}
                className="px-4 py-2 text-sm text-white bg-green-600 rounded hover:bg-green-700 disabled:bg-gray-300 disabled:cursor-not-allowed cursor-pointer"
              >
                {statusDateSaving ? '保存中...' : '确认并保存'}
              </button>
            </div>
          </div>
        </div>
      )}
      {saveConflict && <SaveConflictDialog key={saveConflict.persisted.revision}
        baseline={saveConflict.baseline} persisted={saveConflict.persisted} attempts={saveConflict.attempts}
        current={snapshotDraft(reduxStore.getState())} busy={reconcileBusy} error={reconcileError}
        onClose={() => setSaveConflict(null)} onApply={handleApplyReconciliation} />}
      {startAlignment && <SaveStartAlignmentDialog before={startAlignment.source.tasks} proposal={startAlignment.proposal}
        isMinute={isMinute} error={startAlignment.error} onCancel={() => setStartAlignment(null)} onConfirm={confirmStartAlignment} />}
    </>
  )
}
