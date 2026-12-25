'use client'
import TaskOwnerLabel from '../TaskOwnerLabel'
import { useBenefit } from '@/lib/client/useBenefit'
import { useScheduleOptions } from '@/lib/client/useScheduleOptions'

import { layoutTaskLabel, customBarInk, dateBadges, taskAvatars } from '@/lib/ganttLabels'
import TaskAvatars from './TaskAvatars'
import { CHART_ZOOM, DEFAULT_GANTT_VIEW, ganttRowSize, type GanttViewOptions } from '@/lib/ganttView'
import { civilDayNumber, civilOffset, workingDayAxis } from '@/lib/ganttDayAxis'
import { clampTimelineZoom, timelinePeriods, timelineScale } from '@/lib/timelineScale'
import { alignHour } from '@/lib/clientTime'
import React, { useRef, useState, useMemo, useCallback, useEffect } from 'react'
import { durationSettings } from '@/lib/projectSettings'
import { hasHourBoundary, hasHourTime } from '@/lib/projectPrecision'
import { isContributor } from '@/lib/projectRights'
import { canMovePersonalTask, canUseParent, type PersonalActions } from '@/lib/personalTaskPlacement'
import DurationInput from '../DurationInput'
import { convertEntry, durationEntry, enteredHours, ganttDurationLabel, type DurationEntry } from '@/lib/durationEntry'
import { calendarDay, durationValue, taskWorkMinutes } from '@/lib/workCalendar'
import { moveToWork } from '@/lib/effort'
import { planScheduleCollapse } from '@/lib/scheduleCollapse'
import DependencyLagDialog from './DependencyLagDialog'
import ReactDOM from 'react-dom'
import { useAppDispatch, useAppSelector } from '@/store/hooks'
import {
  copyTasks, setSelectedIds, setTasks, updateTasks, addTasks, deleteTasks,
  addDependency, removeDependency, updateDependency,
} from '@/store/slices/tasksSlice'
import { setStatusDate } from '@/store/slices/projectSlice'
import type { Task, Dependency } from '@/types'
import { taskBranchIds } from '@/lib/taskTree'
import { buildTaskOutline } from '@/lib/taskOutline'
import { planDependencyRemoval } from '@/lib/dependencyRemoval'
import { buildSaveDiff } from '@/lib/clientSave'
import EditTaskModal from './EditTaskModal'
import type {AllocationTarget} from './PeopleAllocationPicker'
import {assignedNames, type TaskMeta} from '@/lib/projectWorkspace'
import TaskContextMenu,{type TaskCommand} from './TaskContextMenu'
import TaskCustomFieldsPanel from './TaskCustomFieldsPanel'
import {taskCustomFields} from '@/lib/taskCustomFields'
import TaskColumnMenu from './TaskColumnMenu'
import WorkspaceIcon from '../WorkspaceIcon'
import DateCellEditor from './DateCellEditor'
import { formatDateDisplay, parseDateInput } from '@/lib/clientDateInput'
import DependencyTaskPicker from './DependencyTaskPicker'
import { markDirty, setEditDescription } from '@/store/slices/tasksSlice'
import { authFetch } from '@/lib/client/authFetch'
import {
  runFullCascade,
  cascadeTaskEdits,
  rollupSummaryTasks,
  snapTaskUpdatesToDayLevel,
  wouldCreateCycle,
} from '@/lib/clientScheduling'
import { computeTaskProgress, ganttProgressOverrides, progressDate } from '@/lib/projectProgress'
import { calibrationEdits } from '@/lib/statusCalibration'
import { buildTaskScheduleEdit, defaultTaskSchedule, hasPastStartDate, normalizeScheduleDate, scheduleDurationMinutes, resizeTaskSchedule } from '@/lib/clientTaskEdit'
import { addMinutesStr, parseLocal, toDateTimeStr } from '@/lib/clientTime'
import { uuid } from '@/lib/uuid'
import { buildTaskCopies } from '@/lib/clientTaskCopy'
import { buildTaskRowMove, taskMoveSelection } from '@/lib/clientTaskMove'
import { labelDraftStep } from '@/store/draftHistory'
import { buildBulkEdit } from '@/lib/clientBulkEdit'
import { taskDragStep } from '@/lib/workspaceFilters'
import { cascadeDragSuccessors } from '@/lib/clientDragScheduling'
import { applyGridFillDown, applyGridPaste, gridCellEditable, gridSelectionRect, serializeClipboardGrid } from '@/lib/clientGridEdit'
import { analyzeSchedule, formatSlack, type ScheduleAnalysis } from '@/lib/scheduleAnalysis'
import { CriticalPathIcon } from './CriticalPathButton'
import { taskScheduleVariance, formatBaselineDuration } from '@/lib/planBaseline'
import type { ChartViewState } from '@/lib/clientViewState'
import { taskMatchesDateRange, type TaskDateRange } from '@/lib/taskDateFilter'
import type { TraceHighlight } from '@/lib/dependencyTrace'
import { dependencyRoute, downstreamLookup, rangeIndices, routeIntersects, viewportRange } from '@/lib/ganttViewport'
import { useGanttViewport } from './useGanttViewport'
import { ganttDropTarget, ganttRowLayout, nextChildOrder } from '@/lib/ganttGroupRows'
import GroupAddRow, { type GroupEditor } from './GroupAddRow'

// ─── Layout constants ──────────────────────────────────────────────────────
const DEF_COLW = 28
const HDR_H1   = 24
const MARKER_H = 20
const MINUTE_TIMELINE_DAYS = 7
const WEEKDAY_CN = '日一二三四五六'

function useRowSize(mode: GanttViewOptions['mode']) {
  const [coarse, setCoarse] = useState(false)
  React.useLayoutEffect(() => {
    const pointer = window.matchMedia('(pointer: coarse)')
    const update = () => setCoarse(pointer.matches)
    update()
    pointer.addEventListener('change', update)
    return () => pointer.removeEventListener('change', update)
  }, [])
  return ganttRowSize(mode, coarse)
}

// ─── Left-panel columns ────────────────────────────────────────────────────
const COL_NUM    =  52
// Saved views exclude the former selection column. Keep their units stable
// on both load and save, including manually resized task names.
export const DEFAULT_TASK_NAME_WIDTH = 280
const FORMER_SELECTION_WIDTH = 32
const COL_NAME = DEFAULT_TASK_NAME_WIDTH + FORMER_SELECTION_WIDTH
const COL_PCT    =  48
const COL_DUR    =  88
const COL_START  =  88
const COL_END    =  88
const COL_PRED   =  72
const COL_SUCC   =  72
const COL_TASK_TYPE = 64
const COL_CTYPE  = 100
const COL_CDATE  =  88
const COL_DDATE  =  88
const COL_STATUS =  80
const MIN_NAME_W   = 60

// 限制类型 & 状态候选值
export { CONSTRAINT_TYPES, DEFAULT_CONSTRAINT_TYPE, CONSTRAINT_NEEDS_DATE } from './constants'
import { CONSTRAINT_TYPES, DEFAULT_CONSTRAINT_TYPE } from './constants'
import { computeTaskStatus, STATUS_META } from '@/lib/taskStatus'
// Optional column keys (编号 and 任务名称 are always shown)
export type OptionalCol = 'assigned' | 'pct' | 'duration' | 'start' | 'end' | 'pred' | 'succ' | 'lag' | 'taskType' | 'ctype' | 'cdate' | 'ddate' | 'status' | 'inactive' | 'slack' | 'freeSlack' | 'baselineStart' | 'baselineFinish' | 'baselineDuration'
export const OPTIONAL_COL_META: { key: OptionalCol; label: string; width: number }[] = [
  { key:'assigned', label:'分配', width:108 },
  { key: 'status',     label: '状态',     width: COL_STATUS },
  { key: 'pct',        label: '完成',     width: COL_PCT },
  { key: 'duration',   label: '持续时间', width: COL_DUR },
  { key: 'start',      label: '开始时间', width: COL_START },
  { key: 'end',        label: '完成时间', width: COL_END },
  { key: 'pred',       label: '前置',     width: COL_PRED },
  { key: 'succ',       label: '后继',     width: COL_SUCC },
  { key: 'lag',        label: '延迟',     width: 60 },
  { key: 'taskType',   label: '任务类型', width: COL_TASK_TYPE },
  { key: 'ctype',      label: '限制类型', width: COL_CTYPE },
  { key: 'cdate',      label: '限制日期', width: COL_CDATE },
  { key: 'ddate',      label: '截止日期', width: COL_DDATE },
  { key: 'inactive',   label: '无效',     width: 60 },
  { key: 'slack', label: '总时差', width: 100 },
  { key: 'freeSlack', label: '自由时差', width: 100 },
  { key: 'baselineStart', label: '基线开始偏差', width: 120 },
  { key: 'baselineFinish', label: '基线完成偏差', width: 120 },
  { key: 'baselineDuration', label: '基线工期偏差', width: 120 },
]
export const DEFAULT_VISIBLE_COLS: OptionalCol[] = []

// 指示器配置：在任务条上绘制附加标记
export interface IndicatorsConfig {
  deadlineDate: boolean   // 截止日期（红色虚线 + 旗子，超期时高亮）
  constraintDate: boolean // 限制日期（紫色菱形 + 短横线）
}
export const DEFAULT_INDICATORS: IndicatorsConfig = {
  deadlineDate: true,
  constraintDate: true,
}
export const INDICATOR_META: { key: keyof IndicatorsConfig; label: string }[] = [
  { key: 'deadlineDate',   label: '截止日期' },
  { key: 'constraintDate', label: '限制日期' },
]
export function taskGridWidth(columns: readonly string[]) {
  return COL_NUM + COL_NAME + OPTIONAL_COL_META.reduce((width, col) => width + (columns.includes(col.key) ? col.width : 0), 0)
}
const INIT_LEFT_W = taskGridWidth(DEFAULT_VISIBLE_COLS)

// ─── Date helpers ──────────────────────────────────────────────────────────
// 小时级时间轴：addDays/diffDays 现在内部走分钟精度；调用方传"天"（可小数）。
const sod      = (d: Date) => { const r=new Date(d); r.setHours(0,0,0,0); return r }
const addMins  = (d: Date, n: number) => { const r=new Date(d); r.setMinutes(r.getMinutes()+n); return r }
const diffMins = (a: Date, b: Date) => Math.round((b.getTime()-a.getTime())/60_000)
const addDays  = (d: Date, n: number) => addMins(d, Math.round(n * 1440))
const diffDays = (a: Date, b: Date) => diffMins(a, b) / 1440
const formatCompareDelta = (minutes: number, isMinute: boolean) => {
  if (minutes === 0) return ''
  const shown = isMinute ? Number((minutes / 60).toFixed(3)) : Math.round(minutes / 1440)
  if (shown === 0) return ''
  return `${shown > 0 ? '+' : ''}${shown}${isMinute ? 'h' : 'd'}`
}
const fmtDate  = (d: Date) => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`
const fmtDt    = (d: Date) => `${fmtDate(d)}T${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}:00`
const fmtWeek  = (d: Date) => d.toLocaleDateString('zh-CN', { year:'numeric', month:'2-digit', day:'2-digit' })
const SNAP_MIN = 60
const fmtStatusLineLabel = (value: string | null, isMinute: boolean) => {
  if (!value) return ''
  const d = new Date(value)
  if (isNaN(d.getTime())) return value
  return isMinute ? `${fmtDate(d)} ${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}` : fmtDate(d)
}

/** 把分钟数格式化为人类可读：
 *   - 小时级项目：'1天3小时' / '5小时15分钟' / '45分钟' / '0分钟'
 *   - 天级项目（dayOnly=true）：'1天' / '0天'（按 1440 分钟四舍五入到整天）
 */
function fmtMinDur(mins: number, opts?: { signed?: boolean; dayOnly?: boolean }): string {
  const sign = opts?.signed ? (mins > 0 ? '+' : mins < 0 ? '-' : '') : ''
  const abs = Math.abs(Math.round(mins))
  if (opts?.dayOnly) {
    const days = Math.round(abs / 1440)
    return `${sign}${days}天`
  }
  if (abs === 0) return '0小时'
  const d = Math.floor(abs / 1440)
  const h = Math.floor((abs % 1440) / 60)
  const m = abs % 60
  const parts: string[] = []
  if (d > 0) parts.push(`${d}天`)
  if (h > 0) parts.push(`${h}小时`)
  if (m > 0) parts.push(`${m}分钟`)
  return `${sign}${parts.join('')}`
}

// ─── Flat tree row ─────────────────────────────────────────────────────────
interface FlatRow { task: Task; level: number; hasChildren: boolean; expanded: boolean; contextOnly?: boolean }

/** 递归收集某任务的所有后代 ID（子、孙…） */
function getDescendantIds(taskId: string, tasks: Task[]): string[] {
  const result: string[] = []
  const visited = new Set<string>()
  function walk(pid: string) {
    tasks.forEach(t => {
      if (t.parent_id === pid && !visited.has(t.id)) {
        visited.add(t.id)
        result.push(t.id)
        walk(t.id)
      }
    })
  }
  walk(taskId)
  return result
}

// ─── Drag / connect state ──────────────────────────────────────────────────
type DragMode = 'move' | 'resize-left' | 'resize-right'
interface DragState {
  taskId: string; mode: DragMode
  startMouseX: number; origStart: Date; origEnd: Date
  dragging: boolean
}
type LinkEnd = 'start' | 'finish'
interface ConnectState {
  pointerId: number
  fromEnd: LinkEnd
  target: { taskId: string; end: LinkEnd } | null
  fromTaskId: string; fromX: number; fromY: number; curX: number; curY: number
}

// ─── Props ─────────────────────────────────────────────────────────────────
interface Props {
  onCollaborate?:(id:string)=>void
  personalActions?:PersonalActions
  onTaskColor?:(taskId:string,color:string|null)=>void
  assignmentMeta?:Record<string,TaskMeta>
  onAllocate?:(target:AllocationTarget)=>void
  projectId: string
  isMinute?: boolean  // 项目精度：true=小时级，false=天级
  statusDate?: string | null
  colW?: number
  taskPredicate?: (task: Task) => boolean
  workspaceFiltered?: boolean
  filterKey?: string
  dateRange?: TaskDateRange | null
  traceHighlight?: TraceHighlight | null
  expandAllSignal?: number
  collapseAllSignal?: number
  focusSignal?: number
  previewRef?: React.RefObject<import('./TaskDetailWorkspace').TaskPreview | null>
  overdue?: ReadonlySet<string>
  showCriticalPath?: boolean
  planAnalysis?: ScheduleAnalysis | null
  visibleCols?: OptionalCol[]
  onVisibleColsChange?: (cols: OptionalCol[]) => void
  indicators?: IndicatorsConfig
  appearance?: GanttViewOptions
  today?: string
  readOnly?: boolean
  showComparison?: boolean
  onStatusDatePreviewChange?: (statusDate: string | null) => void
  discardSignal?: number
  timelineRequest?: { kind: 'all' | 'selection' | 'status' | 'tasks'; taskIds?: string[]; id: number }
  onColWChange?: (width: number) => void
  viewRestore?: { state: ChartViewState; id: number }
  onCaptureReady?: (capture: (() => ChartViewState) | null) => void
  exportRowsRef?: React.RefObject<readonly string[]>
}

export default function GanttChart({
  projectId, assignmentMeta,onTaskColor,onCollaborate, personalActions, onAllocate,
  isMinute = false,
  statusDate,
  colW: colWProp,
  taskPredicate,
  workspaceFiltered = false,
  filterKey = '',
  dateRange = null,
  traceHighlight = null,
  expandAllSignal = 0,
  collapseAllSignal = 0,
  focusSignal = 0, previewRef,
  overdue: highlightedOverdue, showCriticalPath = false,
  planAnalysis,
  visibleCols = DEFAULT_VISIBLE_COLS,
  onVisibleColsChange,
  indicators = DEFAULT_INDICATORS,
  appearance = DEFAULT_GANTT_VIEW, today,
  readOnly = false,
  showComparison = true,
  onStatusDatePreviewChange,
  discardSignal = 0,
  timelineRequest, onColWChange, viewRestore, onCaptureReady, exportRowsRef,
}: Props) {
  const assignedLabel=useCallback((task:Task)=>task.imported?.assignments ? task.assignee ?? '' : assignedNames(task, assignmentMeta?.[task.id]).join('、'),[assignmentMeta])
  const dispatch    = useAppDispatch()
  const realTasks   = useAppSelector(s => s.tasks.tasks)
  const draftBusy = useAppSelector(s => s.draft.saving || s.draft.uncertain || !!s.draft.pendingScheduleEdit)
  const [groupEditor, setGroupEditor] = useState<GroupEditor | null>(null)
  const realDeps    = useAppSelector(s => s.tasks.dependencies)
  const viewSnapshot = useAppSelector(s => s.tasks.viewSnapshot)
  const tasks       = viewSnapshot?.tasks ?? realTasks
  const deps        = viewSnapshot?.dependencies ?? realDeps
  const clipboard=useAppSelector(s=>s.tasks.clipboard)
  const clipboardDeps=useAppSelector(s=>s.tasks.clipboardDeps)
  const selectedIds = useAppSelector(s => s.tasks.selectedIds)
  const comparison  = useAppSelector(s => s.tasks.comparison)
  const diffFilter  = useAppSelector(s => s.tasks.diffFilter)
  const currentProject = useAppSelector(s => s.project.currentProject)
  const liveProjectLines = useAppSelector(s => s.projectLines.lines)
  const projectLines = viewSnapshot?.lines ?? liveProjectLines
  const versions       = useAppSelector(s => s.versions.versions)

  // ── 当期延期原因（task_code → reason） ─────────────────────────────────
  // 取"本期"那个版本的 changes.diffs[i].reason —— 即与主视图对应的版本：
  // 浏览历史时（viewSnapshot），当期 = 被浏览的版本本身；
  // 否则 = 最近一次非自动保存的状态日期版本。
  const filledReasonByCode = useMemo(() => {
    const m = new Map<string, string>()
    if (viewSnapshot?.statusReview) {
      const reasons = new Map(viewSnapshot.statusReview.records.map(r => [r.taskId, r.check?.note]))
      for (const task of viewSnapshot.tasks) {
        const reason = reasons.get(task.id)
        if (reason) m.set(task.task_code, reason)
      }
      return m
    }
    const snapshotsDesc = versions.filter(v => !v.is_autosave && v.status_date)
    const current = viewSnapshot
      ? snapshotsDesc.find(v => v.id === viewSnapshot.versionId)
      : snapshotsDesc[0]
    const diffs = current?.changes?.diffs
    if (!Array.isArray(diffs)) return m
    for (const d of diffs as Array<{ task_code: string; reason?: string }>) {
      if (d.reason && d.reason.trim()) m.set(d.task_code, d.reason.trim())
    }
    return m
  }, [versions, viewSnapshot])

  // 点击状态列时显示填报原因的 popover
  const [reasonPopup, setReasonPopup] = useState<{ x: number; y: number; reason: string; taskName: string } | null>(null)
  const [statusDateDrag, setStatusDateDrag] = useState<{ startX: number; originX: number; dragging: boolean } | null>(null)
  const [previewStatusDate, setPreviewStatusDate] = useState<string | null>(null)
  const scheduleOptions = useScheduleOptions()
  const activeSettings = viewSnapshot ? viewSnapshot.projectSettings : currentProject?.project_settings
  const scheduleEnabled = activeSettings?.autoSchedule !== false
  const personal = isContributor(currentProject?.project_right)
  const durationConfig = useMemo(() => durationSettings(activeSettings, personal), [activeSettings, personal])
  const editConfig = useMemo(() => durationSettings(activeSettings, true), [activeSettings])
  const durationText = useCallback((task: Task) => durationValue(task, durationConfig), [durationConfig])
  const durationLabel = useCallback((task: Task) => task.duration == null ? '' :
    ganttDurationLabel(taskWorkMinutes(task,durationConfig.calendar),durationConfig),[durationConfig])
  const durationKey = useCallback((task: Task) => task.duration == null ? '' : String(taskWorkMinutes(task, durationConfig.calendar)), [durationConfig])
  const progressMode = (viewSnapshot ? viewSnapshot.progressMode : currentProject?.progress_mode) ?? 'auto'
  const todayMarker = progressMode === 'manual' && !viewSnapshot
  const effectiveChartStatusDate = toDateTimeStr(todayMarker ? statusDate : previewStatusDate ?? statusDate ?? null)
  useEffect(() => {
    if (!reasonPopup) return
    const close = () => setReasonPopup(null)
    window.addEventListener('mousedown', close)
    return () => window.removeEventListener('mousedown', close)
  }, [reasonPopup])
  useEffect(() => {
    setStatusDateDrag(null)
    setPreviewStatusDate(null)
    onStatusDatePreviewChange?.(null)
  }, [statusDate, todayMarker, viewSnapshot?.versionId, onStatusDatePreviewChange])
  useEffect(() => {
    if (discardSignal === 0) return
    setGroupEditor(null)
    setPreviewStatusDate(null)
    pendingStatusPreview.current = null
    if (statusPreviewRaf.current != null) {
      window.cancelAnimationFrame(statusPreviewRaf.current)
      statusPreviewRaf.current = null
    }
    setPreviewMap({})
    pendingPreview.current = null
    if (throttleTimer.current) {
      clearTimeout(throttleTimer.current)
      throttleTimer.current = null
    }
    setColFilters(prev => {
      if (!prev.status) return prev
      const next = { ...prev }
      delete next.status
      return next
    })
    onStatusDatePreviewChange?.(null)
  }, [discardSignal, onStatusDatePreviewChange])

  // 固定基线由用户显式设置；保存版本不改变比较基准。
  const statusBaseline = viewSnapshot ? viewSnapshot.planBaseline : currentProject?.plan_baseline
  const baselineTaskMap = useMemo(() => new Map(statusBaseline?.tasks.map(t => [t.id, t]) ?? []), [statusBaseline])

  const colW = colWProp ?? DEF_COLW
  const zoom = appearance.chartZoom ?? CHART_ZOOM.normal
  const scale = zoom / 100
  const { row: ROW_H, bar: BAR_H } = useRowSize(appearance.mode)
  const BAR_TOP = (ROW_H - BAR_H) / 2
  const unit = timelineScale(colW)
  const dayScale = unit === '天'
  const showWeekdays = appearance.weekdays && dayScale
  const HDR_H = HDR_H1 + (showWeekdays ? 32 : 20)
  const dragStep=taskDragStep(colW,isMinute)
  const subdayDrag=dragStep<1440
  const pendingTimelineCenter = useRef<number | null>(null)

  // ── Expand/collapse ────────────────────────────────────────────────────
  const [expanded, setExpanded] = useState<Record<string,boolean>>({})
  useEffect(() => {
    if (!tasks.length) return
    const m: Record<string,boolean> = {}
    tasks.forEach(t => { m[t.id] = true })
    setExpanded(prev => ({ ...m, ...prev }))
  }, [tasks.length])  // eslint-disable-line react-hooks/exhaustive-deps

  // ── Expand / Collapse all signals ──────────────────────────────────────
  useEffect(() => {
    if (!expandAllSignal) return
    const m: Record<string,boolean> = {}
    tasks.forEach(t => { m[t.id] = true })
    setExpanded(m)
  }, [expandAllSignal]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!collapseAllSignal) return
    const m: Record<string,boolean> = {}
    tasks.forEach(t => { m[t.id] = false })
    setExpanded(m)
  }, [collapseAllSignal]) // eslint-disable-line react-hooks/exhaustive-deps

  // ── Name editing ───────────────────────────────────────────────────────
  const [editId, setEditId]     = useState<string|null>(null)
  const [editName, setEditName] = useState('')
  const nameInputRef            = useRef<HTMLInputElement>(null)
  const nameCommittedRef        = useRef(false)
  const editNameRef             = useRef(editName)
  editNameRef.current = editName  // always keep ref in sync
  useEffect(() => { if (editId) { nameCommittedRef.current = false; nameInputRef.current?.select() } }, [editId])

  // ── Drag state ─────────────────────────────────────────────────────────
  const [drag, setDrag]           = useState<DragState|null>(null)
  const [previewMap, setPreviewMap] = useState<Record<string,Task>>({})

  // ── 版本对比映射（按 ID 查找对比版本中的任务） ─────────────────────────
  const comparisonMap = useMemo(() => {
    const source = comparison?.tasks ?? statusBaseline?.tasks ?? []
    return new Map(source.map(t => [t.id, t]))
  }, [comparison, statusBaseline])

  const allowCascade=useBenefit('cascadeSort')
  const [preferredCol, setSortCol] = useState<OptionalCol | null>(null)
  const [preferredDir, setSortDir] = useState<'asc' | 'desc' | null>(null)
  // Pause saved sorting without losing the user's order on reactivation.
  const sortCol=allowCascade?preferredCol:null
  const sortDir=allowCascade?preferredDir:null
  const [colFilters, setColFilters] = useState<Partial<Record<OptionalCol, Set<string>>>>({})
  const analysisTasks = useMemo(() => Object.keys(previewMap).length
    ? tasks.map(t => previewMap[t.id] ?? t) : tasks, [tasks, previewMap])
  const showTotal = visibleCols.includes('slack')
  const showFree = visibleCols.includes('freeSlack')
  const needsTiming = showCriticalPath || showTotal || showFree ||
    sortCol === 'slack' || sortCol === 'freeSlack' || !!colFilters.slack?.size || !!colFilters.freeSlack?.size
  const scheduleAnalysis = useMemo(() => {
    if (!needsTiming) return null
    if (analysisTasks === tasks && planAnalysis) return planAnalysis
    return analyzeSchedule(analysisTasks, deps, viewSnapshot ? null : currentProject?.end_date)
  }, [needsTiming, planAnalysis, analysisTasks, tasks, deps, viewSnapshot, currentProject?.end_date])
  const varianceMap = useMemo(() => {
    const baseline = statusBaseline
    const originals = new Map(baseline?.tasks.map(t => [t.id, t]) ?? [])
    return new Map(analysisTasks.map(t => [t.id, baseline && originals.has(t.id) ? taskScheduleVariance(t, originals.get(t.id)!) : null]))
  }, [analysisTasks, statusBaseline])
  const metricValue = useCallback((task: Task, key: string): number | null => {
    if (key === 'freeSlack') return scheduleAnalysis?.tasks.get(task.id)?.freeSlack ?? null
    if (key === 'slack') return scheduleAnalysis?.tasks.get(task.id)?.totalSlack ?? null
    const value = varianceMap.get(task.id)
    return key === 'baselineStart' ? value?.start ?? null : key === 'baselineFinish' ? value?.finish ?? null : value?.duration ?? null
  }, [scheduleAnalysis, varianceMap])
  const metricText = useCallback((task: Task, key: string) => {
    const value = metricValue(task, key)
    if (key === 'slack' || key === 'freeSlack') return formatSlack(value, isMinute)
    return isMinute ? value == null ? '—' : fmtMinDur(value, { signed: true }) : formatBaselineDuration(value, isMinute, true)
  }, [metricValue, isMinute])

  // 摘要任务集合（有子任务的任务不可直接拖动，日期由子任务决定）
  const summarySet = useMemo(() => {
    const s = new Set<string>()
    tasks.forEach(t => { if (t.parent_id) s.add(t.parent_id) })
    return s
  }, [tasks])

  const downstreamIds = useMemo(() => downstreamLookup(deps), [deps])
  const taskById = useMemo(() => new Map(tasks.map(task => [task.id, task])), [tasks])
  const dependencyIndex = useMemo(() => {
    const incoming = new Map<string, Dependency[]>(), outgoing = new Map<string, Dependency[]>()
    for (const dep of deps) {
      const ins = incoming.get(dep.to_task_id) ?? [], outs = outgoing.get(dep.from_task_id) ?? []
      ins.push(dep); outs.push(dep)
      incoming.set(dep.to_task_id, ins); outgoing.set(dep.from_task_id, outs)
    }
    return { incoming, outgoing }
  }, [deps])

  // ── Dependency connect ─────────────────────────────────────────────────
  const [connect, setConnect]     = useState<ConnectState|null>(null)
  const [hoverPoint, setHoverPoint] = useState({ x: 0, y: 0 })
  const [tooltipTask, setTooltipTask] = useState<string | null>(null)
  const [hoveredBar, setHoveredBar] = useState<string|null>(null)
  useEffect(() => {
    setTooltipTask(null)
    if (!hoveredBar) return
    const timer = setTimeout(() => setTooltipTask(hoveredBar), 450)
    return () => clearTimeout(timer)
  }, [hoveredBar])
  const [editingDepId, setEditingDepId] = useState<string | null>(null)
  const editingDep = editingDepId ? deps.find(dep => dep.id === editingDepId) : undefined
  const [selectedDep, setSelectedDep] = useState<string|null>(null)

  // ── Dependency line drag (调整 lag) ────────────────────────────────────
  interface DepDragState {
    depId: string
    startX: number       // mousedown 时的 SVG X 坐标
    startLag: number     // 起始 lag（分钟）
    deltaLag: number     // 当前拖拽产生的 lag 差（分钟）
    labelX: number       // 提示标签 X
    labelY: number       // 提示标签 Y
    dragging: boolean    // 是否进入真正拖拽（移动超过阈值）
  }
  const [depDrag, setDepDrag] = useState<DepDragState|null>(null)
  // 保持一个可转发的 handleDepLagChange 引用，以便在全局 mouseup 中调用（声明顺序靠后）
  const handleDepLagChangeRef = useRef<((depId: string, newLag: number) => Promise<void>) | null>(null)
  // 标记刚结束一次真实拖拽，用于抑制随后的 click 事件
  const depDragJustEndedRef = useRef(false)

  // ── Row reorder drag ────────────────────────────────────────────────────
  type RowDrag = { taskId: string; taskIds: string[]; startY: number; dragging: boolean }
  const [rowDrag, setRowDrag] = useState<RowDrag | null>(null)
  const [dropIdx, setDropIdx] = useState<number|null>(null)
  const [rowDragPoint, setRowDragPoint] = useState<{ x: number; y: number } | null>(null)
  const rowDragSession = useRef<RowDrag | null>(null)
  const rowDropIndex = useRef<number | null>(null)
  const rowPointer = useRef({ x: 0, y: 0 })
  const rowDragJustEnded = useRef(false)

  // ── Context menu ────────────────────────────────────────────────────────
  interface CtxMenu { x: number; y: number; taskId: string }
  const [detailTask,setDetailTask]=useState<Task|null>(null)
  const [ctxMenu, setCtxMenu] = useState<CtxMenu|null>(null)
  function openTaskMenu(e:React.MouseEvent,taskId:string,fromButton=false){
    e.preventDefault();e.stopPropagation()
    if(!selectedIds.includes(taskId))dispatch(setSelectedIds([taskId]))
    const anchor=e.currentTarget.getBoundingClientRect()
    setCtxMenu({taskId,x:fromButton?anchor.left:e.clientX,y:fromButton?anchor.bottom:e.clientY})
  }

  // ── Cell editing ────────────────────────────────────────────────────────
  type CellEdit = ({taskId:string; field:'duration'} & DurationEntry) |
    {taskId:string; field:'start_date'|'end_date'; value:string}
  const [cellEdit, setCellEdit] = useState<CellEdit | null>(null)
  const cellCommittedRef = useRef(false)
  const cancelEditorRef = useRef(false)
  useEffect(() => { cellCommittedRef.current = false }, [cellEdit?.taskId, cellEdit?.field])
  const [gridError, setGridError] = useState('')
  const [gridNotice, setGridNotice] = useState('')

  // ── Panel resize / collapse ─────────────────────────────────────────────
  const [panelW, setPanelW]           = useState(INIT_LEFT_W)
  const [panelCollapsed, setPanelCollapsed] = useState(false)
  const [rightCollapsed, setRightCollapsed] = useState(false)
  const [restoringView, setRestoringView] = useState(!!viewRestore)
  const [splitterDrag, setSplitterDrag] = useState<{ startX: number; startW: number } | null>(null)
  const prevPanelW = useRef(INIT_LEFT_W)

  // ── Name column resize (independent of panel splitter) ──────────────────
  const [nameW, setNameW] = useState(COL_NAME)
  const [nameDrag, setNameDrag] = useState<{ startX: number; startW: number } | null>(null)

  // ── Predecessor popup ────────────────────────────────────────────────────
  const [predPopup, setPredPopup] = useState<{ taskId: string; x: number; y: number } | null>(null)
  const [succPopup, setSuccPopup] = useState<{ taskId: string; x: number; y: number } | null>(null)
  const [selectedCell, setSelectedCell] = useState<{ taskId: string; col: OptionalCol | 'name' } | null>(null)
  const [cellRangeEnd, setCellRangeEnd] = useState<{ taskId: string; col: OptionalCol | 'name' } | null>(null)
  const cellRangeDrag = useRef<{ anchor: { taskId: string; col: OptionalCol | 'name' }; moved: boolean } | null>(null)
  const cellRangeClickHandled = useRef(false)
  useEffect(() => {
    const end = () => {
      if (cellRangeDrag.current?.moved) cellRangeClickHandled.current = true
      cellRangeDrag.current = null
    }
    window.addEventListener('mouseup', end); window.addEventListener('blur', end)
    return () => { window.removeEventListener('mouseup', end); window.removeEventListener('blur', end) }
  }, [])
  const [activeEditor, setActiveEditor] = useState<{ taskId: string; col: OptionalCol } | null>(null)

  // ── Post-create edit modal ───────────────────────────────────────────────
  const [editModalTaskId, setEditModalTaskId] = useState<string | null>(null)

  // ── Column visibility (from props) ──────────────────────────────────────
  // Dynamic panel width based on visible columns
  const LEFT_W_DYN = useMemo(() => taskGridWidth(visibleCols), [visibleCols])

  // Auto-adjust panel width when visible columns change
  useEffect(() => {
    setPanelW(LEFT_W_DYN)
  }, [LEFT_W_DYN])

  // ── Column sort & filter ────────────────────────────────────────────────
  const [colDropdown, setColDropdown] = useState<OptionalCol | null>(null)
  const colDropdownRef = useRef<HTMLDivElement>(null)

  // 列拖动重排（visibleCols 顺序即渲染顺序，通过 CSS flex order 反映）
  const [draggedCol, setDraggedCol] = useState<OptionalCol | null>(null)
  const [dragOverCol, setDragOverCol] = useState<OptionalCol | null>(null)
  const colOrderMap = useMemo(() => {
    const m = new Map<OptionalCol, number>()
    visibleCols.forEach((k, i) => m.set(k, i))
    return m
  }, [visibleCols])
  const colOrderOf = useCallback((k: OptionalCol) => colOrderMap.get(k) ?? 999, [colOrderMap])
  const handleColReorder = useCallback((fromKey: OptionalCol, toKey: OptionalCol) => {
    if (fromKey === toKey || !onVisibleColsChange) return
    const next = visibleCols.filter(k => k !== fromKey)
    const idx = next.indexOf(toKey)
    if (idx === -1) return
    next.splice(idx, 0, fromKey)
    onVisibleColsChange(next)
  }, [visibleCols, onVisibleColsChange])

  const toggleSort = useCallback((col: OptionalCol) => {
    if (!allowCascade) return
    if (sortCol === col) {
      if (sortDir === 'asc') setSortDir('desc')
      else if (sortDir === 'desc') { setSortCol(null); setSortDir(null) }
      else setSortDir('asc')
    } else {
      setSortCol(col); setSortDir('asc')
    }
  }, [allowCascade, sortCol, sortDir])

  // 关闭列下拉菜单
  useEffect(() => {
    if (!colDropdown) return
    const close = (e: MouseEvent) => {
      if (colDropdownRef.current && !colDropdownRef.current.contains(e.target as Node)) setColDropdown(null)
    }
    window.addEventListener('mousedown', close)
    return () => window.removeEventListener('mousedown', close)
  }, [colDropdown])

  useEffect(() => {
    if (!ctxMenu) return
    const close = () => setCtxMenu(null)
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }
    window.addEventListener('click', close)
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('click', close); window.removeEventListener('keydown', onKey) }
  }, [ctxMenu])

  useEffect(() => {
    if (!predPopup) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setPredPopup(null) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [predPopup])

  useEffect(() => {
    if (!succPopup) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setSuccPopup(null) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [succPopup])

  const inkId = React.useId()
  const svgRef         = useRef<SVGSVGElement>(null)
  const leftRef        = useRef<HTMLDivElement>(null)
  const rightRef       = useRef<HTMLDivElement>(null)
  const rightHeaderRef = useRef<HTMLDivElement>(null)
  const scrollHLock    = useRef(false)
  const { viewport, measureViewport } = useGanttViewport(leftRef, rightRef, rightHeaderRef, zoom, viewRestore?.id)

  // 测量右侧面板水平滚动条高度，用于左侧面板底部补偿
  const [hScrollbarH, setHScrollbarH] = useState(0)
  useEffect(() => {
    const el = rightRef.current
    if (!el) return
    const measure = () => setHScrollbarH(el.offsetHeight - el.clientHeight)
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // One CSS pixel spans four days at the yearly scale. Keep the fractional
  // scroll target across zooms, but release it when the user scrolls.
  const preciseLeft = useRef<{ actual: number; target: number } | null>(null)
  const syncTimelineScrollLeft = useCallback((sl: number) => {
    scrollHLock.current = true
    if (rightRef.current) {
      rightRef.current.scrollLeft = sl
      const actual = rightRef.current.scrollLeft
      preciseLeft.current = { actual, target: Math.abs(actual - sl) < 1 ? sl : actual }
    }
    if (rightHeaderRef.current) rightHeaderRef.current.scrollLeft = sl
    measureViewport()
    requestAnimationFrame(() => { scrollHLock.current = false })
  }, [measureViewport])

  // ── Sync scroll: vertical sync between left and right panels ──
  const scrollVLock = useRef(false)

  const onLeftBodyScroll = useCallback(() => {
    measureViewport()
    if (scrollVLock.current) return
    if (!leftRef.current || !rightRef.current) return
    scrollVLock.current = true
    rightRef.current.scrollTop = leftRef.current.scrollTop
    requestAnimationFrame(() => { scrollVLock.current = false })
  }, [measureViewport])

  const onRightBodyScroll = useCallback(() => {
    measureViewport()
    if (!rightRef.current || !leftRef.current) return
    if (rightRef.current.scrollLeft !== preciseLeft.current?.actual) preciseLeft.current = null
    if (!scrollVLock.current) {
      scrollVLock.current = true
      leftRef.current.scrollTop = rightRef.current.scrollTop
      requestAnimationFrame(() => { scrollVLock.current = false })
    }
    if (scrollHLock.current) return
    scrollHLock.current = true
    if (rightHeaderRef.current)
      rightHeaderRef.current.scrollLeft = rightRef.current.scrollLeft
    requestAnimationFrame(() => { scrollHLock.current = false })
  }, [measureViewport])

  const onRightHeaderScroll = useCallback(() => {
    if (!rightHeaderRef.current || !rightRef.current) return
    if (scrollHLock.current) return
    scrollHLock.current = true
    rightRef.current.scrollLeft = rightHeaderRef.current.scrollLeft
    if (rightRef.current.scrollLeft !== preciseLeft.current?.actual) preciseLeft.current = null
    measureViewport()
    requestAnimationFrame(() => { scrollHLock.current = false })
  }, [measureViewport])

  // ── Flat row list ───────────────────────────────────────────────────────
  // A search or dependency can lead outside the current filter. Show that
  // path as context without changing the saved view, export set or fill targets.
  const [peek, setPeek] = useState<{ id: string; left: number; top: number } | null>(null)
  useEffect(() => { setPeek(null) }, [filterKey, colFilters, diffFilter, traceHighlight?.onlyPath, viewSnapshot?.versionId, projectId])
  const traceExpanded = useMemo(() => {
    const result = new Set<string>()
    if (!traceHighlight && !peek) return result
    const byId = new Map(tasks.map(t => [t.id, t]))
    const targets = new Set(traceHighlight?.taskIds)
    if (peek) targets.add(peek.id)
    for (const id of targets) {
      let parent = byId.get(id)?.parent_id
      while (parent && !result.has(parent)) { result.add(parent); parent = byId.get(parent)?.parent_id }
    }
    return result
  }, [traceHighlight, tasks, peek])
  const { rows: outline, numbers: wbsMap } = useMemo(() => buildTaskOutline(tasks), [tasks])
  const numberW = useMemo(() => {
    // Reserve room for the drag grip, tabular digits and narrower separators.
    let width = COL_NUM
    for (const { task, level } of outline) {
      const digits = wbsMap.get(task.id)!.length - level
      width = Math.max(width, 30 + digits * 8 + level * 4)
      if (width >= 160) return 160
    }
    return width
  }, [outline, wbsMap])
  const flatRows = useMemo((): FlatRow[] => {
    const rows: FlatRow[] = []
    let collapsedLevel = Infinity
    for (const row of outline) {
      if (row.level > collapsedLevel) continue
      const isExpanded = traceExpanded.has(row.task.id) || (expanded[row.task.id] ?? true)
      rows.push({ ...row, expanded: isExpanded })
      collapsedLevel = row.hasChildren && !isExpanded ? row.level : Infinity
    }
    return rows
  }, [outline, expanded, traceExpanded])

  // ── Date range ──────────────────────────────────────────────────────────
  const { origin: firstDay, totalDays: spanDays } = useMemo(() => {
    if (!tasks.length) {
      const o=sod(new Date()); o.setDate(o.getDate()-o.getDay())
      return { origin:o, totalDays:isMinute ? MINUTE_TIMELINE_DAYS : 60 }
    }
    let mn=new Date(9999,0,1), mx=new Date(2000,0,1)
    const datedTasks = showComparison || diffFilter ? [...tasks, ...comparisonMap.values()] : tasks
    datedTasks.forEach(t=>{
      if (t.start_date){const d=new Date(t.start_date); if(d<mn)mn=d}
      if (t.end_date)  {const d=new Date(t.end_date);   if(d>mx)mx=d}
    })
    if (currentProject?.start_date) { const d=new Date(currentProject.start_date); if(d<mn)mn=d }
    if (currentProject?.end_date)   { const d=new Date(currentProject.end_date);   if(d>mx)mx=d }
    if (statusDate) { const d = new Date(statusDate); if (d < mn) mn = d; if (d > mx) mx = d }
    if (mn.getFullYear() === 9999) mn = sod(new Date())
    if (mx < mn) mx = addDays(mn, 7)
    if (isMinute) {
      return { origin: sod(mn), totalDays: Math.max(MINUTE_TIMELINE_DAYS, Math.ceil(diffDays(sod(mn), mx)) + 1) }
    }
    const o=sod(mn); o.setDate(o.getDate()-o.getDay()-60)
    return { origin:o, totalDays:civilDayNumber(mx) + 21 - civilDayNumber(o) }
  }, [tasks, currentProject?.start_date, currentProject?.end_date, isMinute, statusDate, showComparison, diffFilter, comparisonMap])

  // A short project can fit into a small part of one quarter. Leave room
  // on both sides so that changing scale can still center the same date.
  // Whole weeks preserve the existing boundaries of the weekly grid.
  const paddingDays = colW < 14 ? Math.ceil(2048 / (7 * colW)) * 7 : 0
  const origin = useMemo(() => paddingDays ? addDays(firstDay, -paddingDays) : firstDay, [firstDay, paddingDays])
  const calendarDays = spanDays + paddingDays * 2
  const workWeek = activeSettings?.calendar
  const originDay = civilDayNumber(origin)
  const workAxis = useMemo(() => appearance.daysOff ? null : workingDayAxis(originDay, workWeek),
    [appearance.daysOff, originDay, workWeek])
  const axis = dayScale ? workAxis : null
  // CSS fills any spare space at the current zoom immediately. Keeping the
  // intrinsic SVG width tied to the plan avoids a second scroll clamp when
  // a wide screen can show the entire plan. Draw dates in that space too.
  const planDays = axis ? Math.max(1, axis.column(calendarDays)) : calendarDays
  const timelineWidth = Math.max(800, planDays * colW)
  const totalDays = Math.ceil(Math.max(timelineWidth, viewport.width) / colW)
  const tickDate = (column: number) => addDays(origin, axis?.offset(column) ?? column)
  const pxPerMin = colW / 1440
  const dateToX = useCallback((d: Date) => {
    if (isMinute && !axis) return diffMins(origin, d) * pxPerMin
    const offset = civilOffset(d, originDay)
    return (axis?.column(offset) ?? offset) * colW
  }, [origin, originDay, axis, pxPerMin, colW, isMinute])

  // Fit the timeline into the space beside the editor without changing the
  // saved splitter, zoom or scroll position. Full-width phone sheets cover it.
  React.useLayoutEffect(() => {
    if (!previewRef) return
    previewRef.current = (id, sheet) => {
      const body = rightRef.current
      const content = body?.closest<HTMLElement>('.gantt-zoom-content')
      const frame = content?.parentElement
      const task = taskById.get(id)
      if (!body || !content || !frame || !task?.start_date || rightCollapsed) return
      const start = dateToX(new Date(task.start_date))
      const end = task.end_date ? dateToX(new Date(task.end_date)) : start
      if (!Number.isFinite(start + end)) return
      const original = preciseLeft.current?.actual === body.scrollLeft ? preciseLeft.current.target : body.scrollLeft
      let fitted = false
      const reset = () => {
        if (!fitted) return
        fitted = false
        content.style.removeProperty('max-width')
        syncTimelineScrollLeft(original)
      }
      const fit = () => {
        const bounds = frame.getBoundingClientRect()
        const available = sheet.getBoundingClientRect().left - bounds.left
        if (available < 380 || available >= bounds.width) { reset(); return }
        content.style.maxWidth = Math.floor(available / scale) + 'px'
        fitted = true
        syncTimelineScrollLeft(Math.max(0, (start + end - body.clientWidth) / 2))
      }
      fit()
      const observer = new ResizeObserver(fit)
      observer.observe(frame)
      observer.observe(sheet)
      return () => { observer.disconnect(); reset() }
    }
    return () => { previewRef.current = null }
  }, [previewRef, rightCollapsed, taskById, dateToX, scale, syncTimelineScrollLeft])
  const slackWidth = (end: string, minutes: number) => {
    if (minutes <= 0) return 0
    if (!axis) return minutes * pxPerMin
    const at = civilOffset(new Date(end), originDay)
    return (axis.column(at + minutes / 1440) - axis.column(at)) * colW
  }
  const xToStatusDate = useCallback((x: number) => {
    const rawMins = x / pxPerMin
    const snap = isMinute ? SNAP_MIN : 1440
    const mins = Math.round(rawMins / snap) * snap
    const d = addMins(origin, axis ? Math.round(axis.offset(mins / 1440) * 1440) : mins)
    return fmtDt(isMinute ? d : sod(d))
  }, [origin, axis, pxPerMin, isMinute])
  const initialTaskX = useCallback((reference: Date): number | null => {
    let minTs = Infinity
    let maxTs = -Infinity
    let nearest: number | null = null
    const target = reference.getTime()
    const parents = new Set(tasks.filter(t => !t.is_deleted).map(t => t.parent_id))
    tasks.forEach(t => {
      if (t.is_deleted || parents.has(t.id)) return
      if (todayMarker) {
        // On old or future schedules the nearest work can be months away
        // from the today line. Start on that work, not an empty grid.
        const from = t.start_date ?? t.end_date
        if (!from) return
        const start = new Date(from).getTime(), end = new Date(t.end_date ?? from).getTime()
        const candidate = Math.max(start, Math.min(target, end))
        if (Number.isFinite(candidate) && (nearest == null || Math.abs(candidate - target) < Math.abs(nearest - target))) nearest = candidate
        return
      }
      if (t.start_date) {
        const ts = new Date(t.start_date).getTime()
        if (Number.isFinite(ts) && ts < minTs) minTs = ts
      }
      if (t.end_date) {
        const ts = new Date(t.end_date).getTime()
        if (Number.isFinite(ts) && ts > maxTs) maxTs = ts
      }
    })
    if (nearest != null) return dateToX(new Date(nearest))
    if (minTs === Infinity || maxTs === -Infinity) return null
    return dateToX(new Date(Math.round((minTs + maxTs) / 2)))
  }, [tasks, dateToX, todayMarker])
  const depLagToInput = useCallback((lag: number | null | undefined) => (
    isMinute ? (lag ?? 0) / 60 : Number(((lag ?? 0) / 1440).toFixed(6))
  ), [isMinute])
  const depLagFromInput = useCallback((lag: number) => (
    Math.round(lag * (isMinute ? 60 : 1440))
  ), [isMinute])

  // Convert the old center back to a civil date before projecting it on the new
  // axis. The browser can already have clamped scrollLeft after shrinking.
  const lastScale = useRef({ axis, colW, originDay })
  React.useLayoutEffect(() => {
    const prev = lastScale.current
    lastScale.current = { axis, colW, originDay }
    if (prev.colW === colW && prev.axis === axis) return
    const el = rightRef.current
    if (!el) return
    const viewW = el.clientWidth
    if (pendingTimelineCenter.current != null) {
      const center = pendingTimelineCenter.current
      pendingTimelineCenter.current = null
      syncTimelineScrollLeft(Math.max(0, dateToX(new Date(center)) - viewW / 2))
      return
    }
    const oldCenter = ((preciseLeft.current?.target ?? viewport.left) + viewW / 2) / prev.colW
    const centerDay = (prev.axis?.offset(oldCenter) ?? oldCenter) + (prev.originDay - originDay)
    syncTimelineScrollLeft(Math.max(0, (axis?.column(centerDay) ?? centerDay) * colW - viewW / 2))
  }, [colW, axis, originDay, viewport.left, dateToX, syncTimelineScrollLeft])

  // ── Initial scroll: center on status date or today ─────────────────────
  const scrolledForProject = useRef<string>('')
  const handledFocus = useRef(0)
  useEffect(() => {
    const key = projectId + (todayMarker ? '/ordinary' : '/status')
    if (scrolledForProject.current === key || !tasks.length) return
    if (viewRestore && !scrolledForProject.current) { scrolledForProject.current = key; return }
    // statusDate === undefined means project data hasn't loaded yet; wait for it
    if (statusDate === undefined) return
    scrolledForProject.current = key
    const target = statusDate ? new Date(statusDate) : sod(new Date())
    const anchor = dateToX(target)
    const work = todayMarker || (isMinute && !statusDate) ? initialTaskX(target) : null
    const beforeFocus = handledFocus.current
    requestAnimationFrame(() => {
      if (scrolledForProject.current !== key || handledFocus.current !== beforeFocus) return
      const vw = rightRef.current?.clientWidth ?? 600
      const x = work == null || (todayMarker && Math.abs(work - anchor) < vw / 4) ? anchor : work
      syncTimelineScrollLeft(Math.max(0, x - (isMinute ? vw / 2 : vw / 3)))
    })
  }, [tasks.length, statusDate, todayMarker, dateToX, initialTaskX, syncTimelineScrollLeft, projectId, isMinute, viewRestore])

  // ── Display rows: apply previewMap + search filter ──────────────────────
  const statusDateObj = useMemo(() => parseLocal(effectiveChartStatusDate), [effectiveChartStatusDate])
  const progressAt = progressDate(effectiveChartStatusDate, !!isMinute)
  const waitingIds = useMemo(() => Object.keys(assignmentMeta ?? {}).filter(id => assignmentMeta?.[id]?.waitingFor?.length),
    [assignmentMeta])
  const summaryProgressMap = useMemo(
    () => viewSnapshot?.statusReview
      ? new Map(viewSnapshot.statusReview.records.map(r => [r.taskId, r.percent]))
      : ganttProgressOverrides(analysisTasks, progressAt, progressMode, activeSettings, waitingIds),
    [viewSnapshot, analysisTasks, progressAt, progressMode, activeSettings, waitingIds]
  )

  const { displayRows, includedTaskIds, chartFiltered } = useMemo(() => {
    const withPreview = Object.keys(previewMap).length
      ? flatRows.map(r => previewMap[r.task.id] ? { ...r, task: previewMap[r.task.id] } : r)
      : flatRows
    let rows = withPreview
    let includedTaskIds: Set<string> | undefined

    // 安全地向上遍历祖先链并加入 matched，防止循环引用
    const addAncestors = (t: Task, matched: Set<string>) => {
      const seen = new Set<string>()
      let cur: Task | undefined = t
      while (cur?.parent_id) {
        if (matched.has(cur.parent_id) || seen.has(cur.parent_id)) break
        seen.add(cur.parent_id)
        matched.add(cur.parent_id)
        cur = taskById.get(cur.parent_id)
      }
    }
    const filterRows = (matches: (task: Task) => boolean) => {
      const direct = new Set(tasks.filter(matches).map(task => task.id))
      const matched = new Set(direct)
      tasks.forEach(task => { if (direct.has(task.id)) addAncestors(task, matched) })
      includedTaskIds = matched
      const extra = peek && !matched.has(peek.id) && taskById.get(peek.id)
      const visible = extra ? new Set(matched) : matched
      if (extra) { visible.add(extra.id); addAncestors(extra, visible) }
      // Ancestors and the temporary row are never fill targets.
      rows = rows.filter(row => visible.has(row.task.id)).map(row => ({ ...row, contextOnly: row.contextOnly || !direct.has(row.task.id) }))
    }

    // Combine predicates before adding ancestors so different children cannot satisfy different filters.
    const predicates: ((task: Task) => boolean)[] = []
    if (taskPredicate) predicates.push(taskPredicate)
    if (dateRange) predicates.push(task => taskMatchesDateRange(task, dateRange))

    // 列筛选（多列并列）
    const sdForStatus = statusDateObj
    const byIdForStatus = new Map(tasks.map(x => [x.id, x] as const))
    const hasBaseline = !!statusBaseline
    const statusCtx = { allTasks: tasks, deps, planBaseline: statusBaseline, summaryProgress: summaryProgressMap, settings: activeSettings, progressMode, isMinute }
    const statusValue = (t: Task): string => {
      const st = computeTaskStatus(byIdForStatus.get(t.id) ?? t, sdForStatus, statusCtx).status
      const isNewTask = hasBaseline && !baselineTaskMap.has(t.id)
      if (isNewTask && (st === 'notstarted' || st === 'started' || st === 'completed')) return `new:${st}`
      return st
    }
    const activeFilterEntries = Object.entries(colFilters).filter(([, v]) => v && (v as Set<string>).size > 0) as [OptionalCol, Set<string>][]
    if (activeFilterEntries.length > 0) {
      const colVal = (t: Task, k: OptionalCol): string => {
        switch (k) {
          case 'assigned': return assignedLabel(t)
          case 'pct':        return String(summaryProgressMap.get(t.id) ?? computeTaskProgress(t, progressAt, progressMode, activeSettings))
          case 'duration':   return durationKey(t)
          case 'start':      return (t.start_date ?? '').split('T')[0]
          case 'end':        return (t.end_date ?? '').split('T')[0]
          case 'pred':       return (dependencyIndex.incoming.get(t.id)?.length ?? 0) > 0 ? '有' : '无'
          case 'succ':       return (dependencyIndex.outgoing.get(t.id)?.length ?? 0) > 0 ? '有' : '无'
          case 'lag':        { const d = dependencyIndex.incoming.get(t.id)?.[0]; return d ? String(d.lag ?? 0) : '' }
          case 'taskType':   return t.auto_schedule === false ? '手动' : '自动'
          case 'ctype':      return t.auto_schedule === false ? '' : (t.constraint_type ?? 'asap')
          case 'cdate':      return t.auto_schedule === false ? '' : (t.constraint_date ?? '').slice(0,hasHourTime(t.constraint_date) ? 16 : 10)
          case 'ddate':      return (t.deadline ?? '').slice(0,hasHourTime(t.deadline) ? 16 : 10)
          case 'status':     return statusValue(t)
          case 'slack': case 'freeSlack': case 'baselineStart': case 'baselineFinish': case 'baselineDuration': return metricText(t, k)
          case 'inactive':   return t.inactive ? '是' : '否'
        }
      }
      predicates.push(task => activeFilterEntries.every(([key, values]) => values.has(colVal(task, key))))
    }

    // 差异筛选：只显示版本对比中变更的任务
    if (diffFilter?.taskCodes?.length) {
      const codes = new Set(diffFilter.taskCodes)
      predicates.push(task => codes.has(task.task_code))
    }
    if (traceHighlight?.onlyPath) filterRows(task => traceHighlight.taskIds.has(task.id))
    else if (predicates.length) filterRows(task => predicates.every(matches => matches(task)))

    // 排序（保持树形结构：仅对同层级兄弟排序）
    if (sortCol && sortDir) {
      const getSortVal = (t: Task): number | string => {
        switch (sortCol) {
          case 'assigned': return assignedLabel(t)
          case 'pct':        return summaryProgressMap.get(t.id) ?? computeTaskProgress(t, progressAt, progressMode, activeSettings)
          case 'duration':   return Number(durationKey(t))
          case 'start':      return t.start_date ?? ''
          case 'end':        return t.end_date ?? ''
          case 'pred':       return (dependencyIndex.incoming.get(t.id)?.length ?? 0)
          case 'succ':       return (dependencyIndex.outgoing.get(t.id)?.length ?? 0)
          case 'lag':        { const d = dependencyIndex.incoming.get(t.id)?.[0]; return d?.lag ?? 0 }
          case 'taskType':   return t.auto_schedule === false ? '手动' : '自动'
          case 'ctype':      return t.auto_schedule === false ? '' : (t.constraint_type ?? '')
          case 'cdate':      return t.auto_schedule === false ? '' : (t.constraint_date ?? '')
          case 'ddate':      return t.deadline ?? ''
          case 'status':     return statusValue(t)
          case 'slack': case 'freeSlack': case 'baselineStart': case 'baselineFinish': case 'baselineDuration': return metricValue(t, sortCol) ?? -Infinity
          default:           return 0
        }
      }
      const cmp = (a: Task, b: Task): number => {
        const va = getSortVal(a), vb = getSortVal(b)
        const r = typeof va === 'number' && typeof vb === 'number'
          ? va - vb : String(va).localeCompare(String(vb))
        return sortDir === 'desc' ? -r : r
      }
      // 按父 id 分桶，同父兄弟内部排序，再按树形结构重建
      const byParent = new Map<string | null, FlatRow[]>()
      rows.forEach(r => {
        const p = r.task.parent_id ?? null
        if (!byParent.has(p)) byParent.set(p, [])
        byParent.get(p)!.push(r)
      })
      byParent.forEach(arr => arr.sort((a, b) => cmp(a.task, b.task)))
      const rebuilt: FlatRow[] = []
      const emit = (parentId: string | null) => {
        const siblings = byParent.get(parentId) ?? []
        for (const r of siblings) {
          rebuilt.push(r)
          emit(r.task.id)
        }
      }
      emit(null)
      rows = rebuilt
    }

    const chartFiltered = !!(dateRange || workspaceFiltered || activeFilterEntries.length || diffFilter?.taskCodes?.length || traceHighlight?.onlyPath)
    return { displayRows: rows, includedTaskIds, chartFiltered }
  }, [activeSettings, durationKey, flatRows, previewMap, assignedLabel, taskPredicate, workspaceFiltered, peek, dateRange, traceHighlight, tasks, deps, colFilters, diffFilter, sortCol, sortDir, effectiveChartStatusDate, statusDateObj, progressAt, summaryProgressMap, progressMode, statusBaseline, baselineTaskMap, isMinute, metricText, metricValue, taskById, dependencyIndex])


  // Only offer creation when the result can stay visible in its group.
  const personalRows = readOnly && !viewSnapshot ? personalActions : undefined
  const canAddInGroup = (!readOnly || !!personalRows) && !viewSnapshot && !workspaceFiltered && !chartFiltered
  const showGroupActions = canAddInGroup && appearance.advanced
  const editingParent = canAddInGroup && !showGroupActions ? groupEditor?.parentId ?? undefined : undefined
  // Flat and empty projects have no group footer. Keep their single shortcut
  // outside the row index so it never becomes a selectable or draggable task.
  const showRootActions = canAddInGroup && (summarySet.size === 0 || !!personalRows) &&
    (appearance.advanced || groupEditor?.parentId === null || (!!personalRows && !tasks.length))
  const { slots, taskPositions: rowIdx, addPositions } = useMemo(
    () => ganttRowLayout(displayRows, showGroupActions, editingParent), [displayRows, showGroupActions, editingParent])
  // Re-anchor both scroll panes by task, not by the old pixel offset. A saved
  // layout has its own scroll target and takes precedence over this adjustment.
  const previousRows = useRef({ slots, ROW_H, advanced: appearance.advanced, viewRestore })
  React.useLayoutEffect(() => {
    const prev = previousRows.current
    previousRows.current = { slots, ROW_H, advanced: appearance.advanced, viewRestore }
    if (viewRestore !== prev.viewRestore || (prev.ROW_H === ROW_H && prev.advanced === appearance.advanced)) return
    const first = Math.floor(viewport.top / prev.ROW_H)
    let i = first
    while (prev.slots[i]?.kind === 'add') i++
    const anchor = prev.slots[i]?.row.task.id
    if (!anchor || rowIdx[anchor] === undefined) return
    const next = Math.max(0, (rowIdx[anchor] + viewport.top / prev.ROW_H - i) * ROW_H)
    if (leftRef.current) leftRef.current.scrollTop = next
    if (rightRef.current) rightRef.current.scrollTop = next
    measureViewport()
  }, [ROW_H, appearance.advanced, slots, rowIdx, viewport.top, viewRestore, measureViewport])
  const editorPosition = groupEditor?.parentId ? addPositions.get(groupEditor.parentId) : undefined
  const editorVisible = groupEditor?.parentId === null ? showRootActions : editorPosition !== undefined
  useEffect(() => {
    if (groupEditor && !editorVisible) setGroupEditor(null)
  }, [groupEditor, editorVisible])
  const rowDropTarget = useCallback((index: number | null) => ganttDropTarget(slots, index), [slots])
  const movingRows = useMemo(() => taskMoveSelection(tasks, rowDrag?.taskIds ?? []), [tasks, rowDrag?.taskIds])
  const movingRowIds = useMemo(() => new Set(movingRows.ids), [movingRows])
  const rowDrop = useMemo(() => {
    const target = rowDropTarget(dropIdx)
    return target && rowDrag ? { ...target, plan: buildTaskRowMove(tasks, rowDrag.taskIds, target.target.id, target.position) } : null
  }, [dropIdx, rowDrag, rowDropTarget, tasks])



  const withSummaryRollupPreview = useCallback((map: Record<string, Task>): Record<string, Task> => {
    const correction = calibrationEdits(tasks, Object.values(map), scheduleOptions.statusDate)
    const fullPreview = tasks.map(t => map[t.id] ?? t)
    for (const summaryTask of rollupSummaryTasks(fullPreview, correction?.ancestors)) {
      map[summaryTask.id] = summaryTask
    }
    return map
  }, [tasks, scheduleOptions.statusDate])

  const rowWindow = viewportRange(slots.length, ROW_H, viewport.top, viewport.height, 6)
  const viewportSlots = useMemo(() => rangeIndices(rowWindow).map(i => slots[i]), [slots, rowWindow.start, rowWindow.end])
  const viewportRows = useMemo(() => viewportSlots.filter(slot => slot.kind === 'task'), [viewportSlots])
  // Keep an active input mounted while it scrolls out of view, so scrolling
  // cannot lose its value or accidentally commit an edit through unmount/blur.
  const renderedSlots = useMemo(() => {
    const pinned = [editId, cellEdit?.taskId, activeEditor?.taskId]
      .flatMap(id => id && rowIdx[id] !== undefined ? [rowIdx[id]] : [])
    if (editorPosition !== undefined) pinned.push(editorPosition)
    return pinned.length ? rangeIndices(rowWindow, pinned).map(i => slots[i]) : viewportSlots
  }, [slots, viewportSlots, rowWindow.start, rowWindow.end, editId, cellEdit?.taskId, activeEditor?.taskId, editorPosition, rowIdx])
  useEffect(() => { measureViewport() }, [slots.length, showRootActions, ROW_H, HDR_H, measureViewport])

  const dependencyGeometry = useMemo(() => {
    const resolveRow = (id: string) => {
      // Only collapsed children may route through a visible ancestor.
      if (includedTaskIds && !includedTaskIds.has(id)) return undefined
      const seen = new Set<string>()
      let current: string | null = id
      while (current && !seen.has(current)) {
        if (rowIdx[current] !== undefined) return rowIdx[current]
        seen.add(current); current = taskById.get(current)?.parent_id ?? null
      }
      return undefined
    }
    return deps.flatMap(dep => {
      const fi = resolveRow(dep.from_task_id), ti = resolveRow(dep.to_task_id)
      if (fi === undefined || ti === undefined || fi === ti) return []
      const from = slots[fi].row.task, to = slots[ti].row.task
      if (!from.start_date || !from.end_date || !to.start_date || !to.end_date) return []
      const fromStart = dateToX(new Date(from.start_date)), toStart = dateToX(new Date(to.start_date))
      const fromEnd = Math.max(fromStart, dateToX(new Date(from.end_date))), toEnd = Math.max(toStart, dateToX(new Date(to.end_date)))
      const type = Number(dep.type ?? 2)
      const x1 = type === 0 || type === 1 ? fromStart : fromEnd, x2 = type === 1 || type === 3 ? toEnd : toStart
      const y1 = fi * ROW_H + ROW_H / 2, y2 = ti * ROW_H + ROW_H / 2
      return [{ dep, x1, x2, y1, y2, ...dependencyRoute(x1, y1, x2, y2, type) }]
    })
  }, [deps, slots, includedTaskIds, rowIdx, taskById, dateToX, ROW_H])
  const visibleDependencies = useMemo(() => dependencyGeometry.filter(item => item.dep.id === selectedDep || item.dep.id === depDrag?.depId || routeIntersects(item.points, {
    left: viewport.left - 160, right: viewport.left + viewport.width + 160,
    top: rowWindow.start * ROW_H, bottom: rowWindow.end * ROW_H,
  })), [dependencyGeometry, selectedDep, depDrag?.depId, viewport.left, viewport.width, rowWindow.start, rowWindow.end, ROW_H])

  // The time axis keeps its full width; only ticks near the horizontal viewport
  // are created. This also bounds the hourly grid on long plans.
  const tickIndices = (size: number, count: number) => rangeIndices(viewportRange(count, size, viewport.left, viewport.width, 2))
  const visibleDays = viewportRange(totalDays, colW, viewport.left, viewport.width, 2)
  const dayTicks = colW >= 14 ? rangeIndices(visibleDays) : []
  const restDays = new Set(appearance.daysOff ? dayTicks.filter(d => workWeek
    ? !calendarDay(workWeek, originDay + d)
    : [0, 6].includes((origin.getDay() + d) % 7)) : [])
  const offHours = appearance.daysOff && workWeek && isMinute && colW >= 48 ? [
    [0, workWeek.startHour], [workWeek.breakStart ?? 0, workWeek.breakEnd ?? 0], [workWeek.endHour, 24],
  ].filter(([a, b]) => b > a) : []
  const firstTick = tickDate(visibleDays.start), lastTick = tickDate(Math.max(0, visibleDays.end - 1))
  const periods = unit === '小时' ? [] : timelinePeriods(firstTick, lastTick,
    unit === '年' || unit === '季度' ? unit : '月', dateToX)
  const years = unit === '季度' || unit === '月' ? timelinePeriods(firstTick, lastTick, '年', dateToX) : []
  // At midnight a single day may be wider than the viewport on both sides.
  // Center captions in the visible part of their band, leaving grid lines fixed.
  function captionBounds(start: number, end: number) {
    const left = Math.max(viewport.left, start), right = Math.min(end, viewport.left + viewport.width)
    return { center: (left + right) / 2, space: right - left }
  }

  const pendingCellReveal = useRef<{ taskId: string; col: string } | null>(null)
  const revealCell = (cell: { taskId: string; col: string }) => {
    const index = rowIdx[cell.taskId], el = leftRef.current
    if (index === undefined || !el) return
    pendingCellReveal.current = cell
    if (index * ROW_H < el.scrollTop) el.scrollTop = index * ROW_H
    else if ((index + 1) * ROW_H > el.scrollTop + el.clientHeight) el.scrollTop = (index + 1) * ROW_H - el.clientHeight
    onLeftBodyScroll()
    measureViewport()
    const element = el.querySelector<HTMLElement>(`[data-task-cell="${cell.taskId}"][data-col="${cell.col}"]`)
    if (element) { element.scrollIntoView({ block: 'nearest', inline: 'nearest' }); pendingCellReveal.current = null }
  }
  useEffect(() => {
    const cell = pendingCellReveal.current
    if (!cell) return
    const element = leftRef.current?.querySelector<HTMLElement>(`[data-task-cell="${cell.taskId}"][data-col="${cell.col}"]`)
    if (!element) return
    element.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    pendingCellReveal.current = null
  })

  // ── Project start date（用于"空"类型任务的自动对齐）──────────────────────
  const projectStartDate = useMemo(() => {
    if (currentProject?.start_date) return normalizeScheduleDate(currentProject.start_date, isMinute)!
    // Fallback: earliest task start date
    const starts = tasks.filter(t => t.start_date).map(t => new Date(t.start_date!))
    const start = starts.length === 0 ? new Date() : new Date(Math.min(...starts.map(x => x.getTime())))
    return normalizeScheduleDate(fmtDt(start), isMinute)!
  }, [currentProject?.start_date, tasks, isMinute])

  const defaultStart = useMemo(() => {
    const status = normalizeScheduleDate(statusDate, isMinute)
    return status && status > projectStartDate ? status : projectStartDate
  }, [projectStartDate, statusDate, isMinute])

  // ── 关键路径计算（正推 + 反推，浮动=0 的任务即为关键路径） ─────────────────
  const inactiveSet = useMemo((): Set<string> => {
    const byId = new Map(tasks.map(t => [t.id, t] as const))
    const cache = new Map<string, boolean>()
    const check = (id: string): boolean => {
      if (cache.has(id)) return cache.get(id)!
      const t = byId.get(id); if (!t) { cache.set(id, false); return false }
      const v = !!t.inactive || (t.parent_id ? check(t.parent_id) : false)
      cache.set(id, v); return v
    }
    const s = new Set<string>()
    tasks.forEach(t => { if (check(t.id)) s.add(t.id) })
    return s
  }, [tasks])

  const critical = showCriticalPath ? scheduleAnalysis : null

  // ── 摘要任务进度（所有后代叶子任务按工期加权的完成度） ──────────────



  // Pointer coordinates and portals use screen pixels. Scroll offsets,
  // grid cells and the SVG use the unscaled layout coordinates.
  const getSvgX = useCallback((clientX:number) => {
    const rect = svgRef.current?.getBoundingClientRect()
    return rect ? (clientX - rect.left) / scale : 0
  }, [scale])

  // Opening a filter may expose children of a collapsed summary. Other
  // branches keep their old state, including when the filter is cleared.
  useEffect(() => {
    if ((!workspaceFiltered && !dateRange) || !includedTaskIds) return
    const parents: Record<string, boolean> = {}
    for (const id of includedTaskIds) {
      const parent = taskById.get(id)?.parent_id
      if (parent) parents[parent] = true
    }
    setExpanded(previous => ({ ...previous, ...parents }))
  }, [filterKey]) // eslint-disable-line react-hooks/exhaustive-deps

  const pendingFocusTask = useRef<string | null>(null)
  useEffect(() => {
    if (!focusSignal || !selectedIds.length || restoringView || handledFocus.current === focusSignal) return
    const id = selectedIds[0]
    if (!taskById.has(id)) return
    handledFocus.current = focusSignal
    pendingFocusTask.current = id
    if (includedTaskIds && !includedTaskIds.has(id)) {
      const left = rightRef.current?.scrollLeft ?? 0
      const top = leftRef.current?.scrollTop ?? 0
      setPeek(previous => ({ id, left: previous?.left ?? left, top: previous?.top ?? top }))
      return
    }
    setPeek(null)
    if (rowIdx[id] === undefined || peek) {
      const ancestors: Record<string, boolean> = {}
      let task = taskById.get(id)
      while (task?.parent_id && !ancestors[task.parent_id]) {
        ancestors[task.parent_id] = true
        task = taskById.get(task.parent_id)
      }
      setExpanded(previous => ({ ...previous, ...ancestors }))
    }
  }, [focusSignal, restoringView]) // eslint-disable-line react-hooks/exhaustive-deps

  const returnToFilter = () => {
    if (!peek) return
    setPeek(null)
    pendingFocusTask.current = null
    dispatch(setSelectedIds(selectedIds.filter(id => includedTaskIds?.has(id))))
    requestAnimationFrame(() => {
      if (leftRef.current) leftRef.current.scrollTop = peek.top
      if (rightRef.current) rightRef.current.scrollTop = peek.top
      syncTimelineScrollLeft(peek.left)
      measureViewport()
    })
  }
  useEffect(() => {
    const taskId = pendingFocusTask.current
    if (!taskId || rowIdx[taskId] === undefined) return
    if (leftRef.current) leftRef.current.scrollTop = Math.max(0, rowIdx[taskId] * ROW_H - 80)
    const task = tasks.find(t => t.id === taskId)
    if (task?.start_date && rightRef.current) {
      const startX = dateToX(new Date(task.start_date))
      const endX = task.end_date ? dateToX(new Date(task.end_date)) : startX
      syncTimelineScrollLeft(Math.max(0, (startX + endX) / 2 - rightRef.current.clientWidth / 2))
    }
    pendingFocusTask.current = null
  }, [focusSignal, rowIdx, tasks, dateToX, syncTimelineScrollLeft, ROW_H])

  const gridRowIds = useMemo(() => displayRows.map(row => row.task.id), [displayRows])
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds])
  const allRowsSelected = gridRowIds.length > 0 && selectedSet.size >= gridRowIds.length && gridRowIds.every(id => selectedSet.has(id))
  const selectionAnchor = useRef<string | null>(null)
  const toggleVisibleRows = () => {
    selectionAnchor.current = null
    setSelectedDep(null)
    setSelectedCell(null)
    setCellRangeEnd(null)
    dispatch(setSelectedIds(allRowsSelected ? [] : gridRowIds))
  }
  const selectTask = useCallback((taskId: string, e: { shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean }, toggle = false) => {
    const order = gridRowIds
    const anchor = selectionAnchor.current ?? selectedIds[0] ?? taskId
    if (e.shiftKey && order.includes(anchor)) {
      const a = order.indexOf(anchor), b = order.indexOf(taskId)
      const range = order.slice(Math.min(a, b), Math.max(a, b) + 1)
      dispatch(setSelectedIds(e.ctrlKey || e.metaKey ? [...new Set([...selectedIds, ...range])] : range))
    } else {
      dispatch(setSelectedIds(toggle || e.ctrlKey || e.metaKey
        ? (selectedIds.includes(taskId) ? selectedIds.filter(id => id !== taskId) : [...selectedIds, taskId]) : [taskId]))
      selectionAnchor.current = taskId
    }
  }, [gridRowIds, selectedIds, dispatch])

  const startStatusDateDrag = useCallback((e: React.MouseEvent) => {
    if (e.button !== 0) return
    e.preventDefault(); e.stopPropagation()
    setSelectedDep(null)
    setStatusDateDrag({ startX: getSvgX(e.clientX), originX: dateToX(new Date(effectiveChartStatusDate!)), dragging: false })
    setPreviewStatusDate(effectiveChartStatusDate)
    onStatusDatePreviewChange?.(effectiveChartStatusDate)
  }, [getSvgX, dateToX, effectiveChartStatusDate, onStatusDatePreviewChange])
  const handleStatusDateKey = useCallback((e: React.KeyboardEvent) => {
    if (!['ArrowLeft', 'ArrowRight'].includes(e.key) || !effectiveChartStatusDate) return
    e.preventDefault(); e.stopPropagation()
    const step = (isMinute ? (e.shiftKey ? 1440 : SNAP_MIN) : (e.shiftKey ? 7 : 1) * 1440) * (e.key === 'ArrowRight' ? 1 : -1)
    const minutes = axis && !e.shiftKey
      ? axis.shiftMinutes(civilOffset(new Date(effectiveChartStatusDate), originDay), step) : step
    const date = addMinutesStr(isMinute ? alignHour(effectiveChartStatusDate) : effectiveChartStatusDate, minutes)
    if (!date) return
    if (readOnly || viewSnapshot) { setPreviewStatusDate(date); onStatusDatePreviewChange?.(date) }
    else { dispatch(labelDraftStep('移动状态日期线')); dispatch(setStatusDate({ projectId, statusDate: date })) }
  }, [isMinute, effectiveChartStatusDate, axis, originDay, readOnly, viewSnapshot, dispatch, projectId, onStatusDatePreviewChange])

  const barDragJustEndedRef = useRef(false)
  const handleBarClick = useCallback((e: React.MouseEvent, taskId: string) => {
    e.stopPropagation()
    // 拖动完成后的 click 不改变多选；普通单击与左侧任务行共用选中状态。
    if (barDragJustEndedRef.current) {
      barDragJustEndedRef.current = false
      return
    }
    setSelectedDep(null)
    setSelectedCell(null)
    setCellRangeEnd(null)
    selectTask(taskId, e)
  }, [selectTask])

  // ── Bar drag: mousedown ─────────────────────────────────────────────────
  const onBarMouseDown = useCallback((e: React.MouseEvent, task: Task) => {
    if (e.button !== 0 || e.shiftKey || e.ctrlKey || e.metaKey) return
    barDragJustEndedRef.current = false
    if (readOnly) return
    if (!task.start_date || !task.end_date) return
    e.stopPropagation(); e.preventDefault()
    setSelectedDep(null)

    const isSummary = summarySet.has(task.id)

    // 摘要任务只允许整体平移（move），不允许 resize
    let mode: DragMode = 'move'
    if (!isSummary) {
      // 根据鼠标位置判断操作类型（扩大边缘热区到15px）
      const taskX = dateToX(new Date(task.start_date))
      const taskW = dateToX(new Date(task.end_date)) - taskX
      const mouseX = getSvgX(e.clientX)
      const EDGE_SIZE = 15

      // 短条（宽度不足 2*EDGE_SIZE）：整体平移，不做 resize
      if (taskW > EDGE_SIZE * 2) {
        if (mouseX < taskX + EDGE_SIZE) {
          mode = 'resize-left'
        } else if (mouseX > taskX + taskW - EDGE_SIZE) {
          mode = 'resize-right'
        }
      }

      // auto_schedule 任务根据依赖类型限制拖动方向（无依赖则不限制）
      if (scheduleEnabled && task.auto_schedule !== false) {
        const incoming = deps.filter(d => d.to_task_id === task.id)
        if (incoming.length > 0) {
          const depType = incoming[0].type ?? 2
          if (depType === 3 || depType === 1) {
            if (mode !== 'move' && mode !== 'resize-left') return
          } else {
            if (mode !== 'move' && mode !== 'resize-right') return
          }
        }
      }
    }

    setDrag({
      taskId: task.id, mode,
      startMouseX: getSvgX(e.clientX),
      origStart: new Date(task.start_date),
      origEnd:   new Date(task.end_date),
      dragging: false,
    })
    setPreviewMap({ [task.id]: { ...task } })
  }, [scheduleEnabled, getSvgX, dateToX, summarySet, deps, readOnly])

  // ── Row drag handle: mousedown ──────────────────────────────────────────
  const canDragRow = useCallback((id:string) => {
    if(!readOnly)return true
    const task=taskById.get(id)
    return !!personalRows && !!task && !inactiveSet.has(id) &&
      canMovePersonalTask(task,summarySet.has(id),assignmentMeta?.[id],personalRows.userId)
  },[readOnly,personalRows,taskById,inactiveSet,summarySet,assignmentMeta])
  const onRowDragStart = useCallback((e: React.MouseEvent, taskId: string) => {
    rowDragJustEnded.current = false
    if (!canDragRow(taskId) || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || (sortCol && sortDir)) return
    if ((e.target as HTMLElement).closest('input, button, select, textarea, a')) return
    e.preventDefault()
    const taskIds = selectedIds.includes(taskId) && selectedIds.every(canDragRow) ? [...selectedIds] : [taskId]
    const session = { taskId, taskIds, startY: e.clientY, dragging: false }
    rowDragSession.current = session
    rowPointer.current = { x: e.clientX, y: e.clientY }
    rowDropIndex.current = null
    setDropIdx(null)
    setRowDrag({ ...session })
  }, [canDragRow, selectedIds, sortCol, sortDir])

  // List dragging is independent of timeline dragging. RAF keeps edge scrolling
  // moving even while the pointer is held still; drop markers never shift rows.
  useEffect(() => {
    if (!rowDrag) return
    const session = rowDragSession.current
    if (!session) return
    let frame = 0
    const cancel = () => {
      rowDragSession.current = null
      rowDropIndex.current = null
      setRowDrag(null); setDropIdx(null); setRowDragPoint(null)
    }
    if (!session.taskIds.every(canDragRow)) { cancel(); return }
    const locate = () => {
      const el = leftRef.current, point = rowPointer.current
      if (!el) return
      const rect = el.getBoundingClientRect()
      const inside = point.x >= rect.left && point.x <= rect.right && point.y >= rect.top && point.y <= rect.bottom
      const index = inside ? Math.min(slots.length, Math.max(0, ((point.y - rect.top) / scale + el.scrollTop) / ROW_H)) : null
      rowDropIndex.current = index
      setDropIdx(index)
      setRowDragPoint(point)
    }
    const onMove = (e: MouseEvent) => {
      if (!rowDragSession.current) return
      if ((e.buttons & 1) === 0) { cancel(); return }
      rowPointer.current = { x: e.clientX, y: e.clientY }
      if (!session.dragging && Math.abs(e.clientY - session.startY) > 4) {
        session.dragging = true
        rowDragJustEnded.current = true
        setRowDrag({ ...session })
        setCtxMenu(null); setHoveredBar(null)
        dispatch(setSelectedIds(session.taskIds))
      }
      if (session.dragging) { e.preventDefault(); locate() }
    }
    const scroll = () => {
      const el = leftRef.current
      if (rowDragSession.current && session.dragging && el) {
        const rect = el.getBoundingClientRect(), point = rowPointer.current
        if (point.x >= rect.left && point.x <= rect.right && point.y >= rect.top && point.y <= rect.bottom) {
          const edge = 36
          const delta = point.y < rect.top + edge ? -Math.ceil((rect.top + edge - point.y) / 3)
            : point.y > rect.bottom - edge ? Math.ceil((point.y - rect.bottom + edge) / 3) : 0
          if (delta) {
            const before = el.scrollTop
            el.scrollTop += delta / scale
            if (before !== el.scrollTop) { onLeftBodyScroll(); locate() }
          }
        }
      }
      frame = requestAnimationFrame(scroll)
    }
    const onUp = (e: MouseEvent) => {
      if (!rowDragSession.current) return
      rowPointer.current = { x: e.clientX, y: e.clientY }
      if (session.dragging) {
        locate()
        const target = rowDropTarget(rowDropIndex.current)
        if (target) {
          const plan = buildTaskRowMove(tasks, session.taskIds, target.target.id, target.position)
          if (!plan.invalidReason && plan.updates.length) {
            if(readOnly) {
              if(target.position==='inside') setExpanded(prev=>({...prev,[target.target.id]:true}))
              personalRows?.move({taskIds:session.taskIds,targetId:target.target.id,side:target.position})
              cancel()
              return
            }
            const updates = new Map(plan.updates.map(t => [t.id, t]))
            const next = tasks.map(t => updates.get(t.id) ?? t)
            for (const summary of rollupSummaryTasks(next)) updates.set(summary.id, summary)
            const linked = cascadeDragSuccessors(tasks, deps, Object.fromEntries(updates), [], scheduleOptions)
            dispatch(labelDraftStep({ label: '拖动任务顺序', directTaskIds: session.taskIds }))
            dispatch(updateTasks(Object.values(linked)))
            dispatch(markDirty(Object.keys(linked)))
            if (plan.parentId) setExpanded(prev => ({ ...prev, [plan.parentId!]: true }))
          }
        }
      }
      cancel()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel() }
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('blur', cancel)
    frame = requestAnimationFrame(scroll)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('blur', cancel)
    }
  }, [scheduleOptions, !!rowDrag, readOnly, personalRows, canDragRow, tasks, deps, slots.length, rowDropTarget, dispatch, onLeftBodyScroll, ROW_H, scale])

  // ── 节流函数：限制setState频率，trailing 确保最后一帧一定生效 ──────────
  const throttleTimer = useRef<NodeJS.Timeout | null>(null)
  const pendingPreview = useRef<Record<string, Task> | null>(null)
  const statusPreviewRaf = useRef<number | null>(null)
  const pendingStatusPreview = useRef<string | null>(null)
  const throttledSetPreview = useCallback((map: Record<string, Task>) => {
    pendingPreview.current = map
    if (throttleTimer.current) return
    setPreviewMap(map)
    throttleTimer.current = setTimeout(() => {
      throttleTimer.current = null
      // flush latest pending value so the last frame is never dropped
      if (pendingPreview.current) {
        setPreviewMap(pendingPreview.current)
        pendingPreview.current = null
      }
    }, 16) // 60fps
  }, [])
  const throttledSetStatusPreview = useCallback((nextStatusDate: string) => {
    pendingStatusPreview.current = nextStatusDate
    if (statusPreviewRaf.current != null) return
    statusPreviewRaf.current = window.requestAnimationFrame(() => {
      statusPreviewRaf.current = null
      const next = pendingStatusPreview.current
      pendingStatusPreview.current = null
      if (!next) return
      setPreviewStatusDate(next)
      onStatusDatePreviewChange?.(next)
    })
  }, [onStatusDatePreviewChange])
  useEffect(() => {
    return () => {
      if (statusPreviewRaf.current != null) window.cancelAnimationFrame(statusPreviewRaf.current)
    }
  }, [])

  // ── Global mousemove ────────────────────────────────────────────────────
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      // A hover after releasing the mouse (or switching input devices) is not
      // a drag, even if the matching mouseup has not reached this window yet.
      if ((e.buttons & 1) === 0) return
      const svgX = getSvgX(e.clientX)

      if (statusDateDrag) {
        const dx = svgX - statusDateDrag.startX
        if (!statusDateDrag.dragging && Math.abs(dx) > 2) {
          setStatusDateDrag(prev => prev ? { ...prev, dragging: true } : null)
        }
        if (statusDateDrag.dragging || Math.abs(dx) > 2) {
          throttledSetStatusPreview(xToStatusDate(statusDateDrag.originX + dx))
        }
      }

      if (drag) {
        const dx = svgX - drag.startMouseX

        // 只有鼠标移动超过4像素才开始真正拖动
        if (!drag.dragging && Math.abs(dx) > 4) {
          barDragJustEndedRef.current = true
          setDrag(prev => prev ? { ...prev, dragging: true } : null)
        }

        // 只有在真正拖动时才更新日期（小时级精度，吸附到整点）
        if (drag.dragging || Math.abs(dx) > 4) {
          setHoverPoint({ x: e.clientX, y: e.clientY })
          const minsRaw = Math.round(dx * 1440 / colW)
          const visibleMins = Math.round(minsRaw / dragStep) * dragStep
          const resizeEnd = drag.mode === 'resize-right'
          const mins = axis ? axis.shiftMinutes(civilOffset(resizeEnd ? drag.origEnd : drag.origStart, originDay),
            visibleMins, resizeEnd) : visibleMins
          const days = mins / 1440
          const orig = tasks.find(t => t.id === drag.taskId)
          if (!orig) return

          if (drag.mode === 'move' && selectedIds.includes(drag.taskId) && selectedIds.length > 1) {
            const updated = buildBulkEdit(tasks, deps, selectedIds, { shiftMinutes: mins }, subdayDrag, statusDate ?? fmtDt(new Date()), undefined, scheduleOptions)
            throttledSetPreview(Object.fromEntries(updated.map(t => [t.id, t])))
            return
          }
          const isSummaryDrag = summarySet.has(drag.taskId)

          // ── 摘要任务拖动：整体平移所有后代 ──
          if (isSummaryDrag) {
            const descendantIds = getDescendantIds(drag.taskId, tasks)
            const descendantSet = new Set(descendantIds)
            const effectiveDays = days

            let map: Record<string, Task> = {}

            // 平移所有后代
            for (const did of descendantIds) {
              const dt = tasks.find(t => t.id === did)
              if (!dt?.start_date || !dt?.end_date) continue
              const s = addDays(new Date(dt.start_date), effectiveDays)
              const e = addDays(new Date(dt.end_date), effectiveDays)
              const span = scheduleEnabled && dt.auto_schedule !== false && moveToWork(dt, fmtDt(s), scheduleOptions)
              map[did] = { ...dt, ...(span || { start_date: fmtDt(s), end_date: fmtDt(e), duration: diffMins(s, e) }) }
            }

            // 级联子树外部的下游依赖
            // 收集子树中所有任务的下游（排除子树内部的）
            const externalDownstream = new Set<string>()
            for (const did of descendantIds) {
              const ds = downstreamIds(did)
              for (const d of ds) {
                if (!descendantSet.has(d)) externalDownstream.add(d)
              }
            }
            map = cascadeDragSuccessors(tasks, deps, map, [...externalDownstream], scheduleOptions)

            // 更新摘要任务日期（包括被拖的摘要任务本身及其祖先）
            const refreshSummary = (pid: string | null) => {
              const seen = new Set<string>()
              let curPid = pid
              while (curPid && !seen.has(curPid)) {
                seen.add(curPid)
                const children = tasks.filter(c => c.parent_id === curPid)
                if (children.length === 0) break
                let minS: string | null = null, maxE: string | null = null
                for (const c of children) {
                  const ct = map[c.id] ?? c
                  const s = ct.start_date ?? null
                  const e2 = ct.end_date ?? null
                  if (s && (!minS || s < minS)) minS = s
                  if (e2 && (!maxE || e2 > maxE)) maxE = e2
                }
                if (minS && maxE) {
                  const p = tasks.find(x => x.id === curPid)
                  if (p) map[curPid] = { ...p, start_date: minS, end_date: maxE, duration: diffMins(new Date(minS), new Date(maxE)) }
                }
                curPid = tasks.find(x => x.id === curPid)?.parent_id ?? null
              }
            }
            // 从被拖摘要任务开始往上刷新
            refreshSummary(drag.taskId)
            // 从外部级联影响到的任务的父级也刷新
            for (const id of Object.keys(map)) {
              const tk = tasks.find(x => x.id === id)
              if (tk?.parent_id && !descendantSet.has(tk.parent_id) && tk.parent_id !== drag.taskId) {
                refreshSummary(tk.parent_id)
              }
            }

            throttledSetPreview(withSummaryRollupPreview(map))
          } else {
          // ── 普通叶子任务拖动（原有逻辑） ──
          let newStart = drag.origStart, newEnd = drag.origEnd

          if (drag.mode === 'move') {
            newStart = addDays(drag.origStart, days)
            newEnd   = addDays(drag.origEnd,   days)
          } else if (drag.mode === 'resize-right') {
            const resized = resizeTaskSchedule(orig, 'end', fmtDt(addDays(drag.origEnd, days)), subdayDrag)
            newEnd = new Date(resized.end_date!)
          } else if (drag.mode === 'resize-left') {
            const resized = resizeTaskSchedule(orig, 'start', fmtDt(addDays(drag.origStart, days)), subdayDrag)
            newStart = new Date(resized.start_date!)
          }

          if (subdayDrag) {
            newStart = new Date(alignHour(fmtDt(newStart))!)
            newEnd = orig.is_milestone ? newStart : new Date(alignHour(fmtDt(newEnd), 'end')!)
          }
          let map: Record<string, Task> = {
            [orig.id]: {
              ...orig,
              start_date: fmtDt(newStart),
              end_date:   fmtDt(newEnd),
              duration:   diffMins(newStart, newEnd),
            },
          }

          // 自动后继跟随依赖；手动后继保持当前已确认或草稿中的日期。
          if (drag.mode === 'move' && scheduleEnabled && orig.auto_schedule !== false) {
            const span = moveToWork(orig, fmtDt(newStart), { ...scheduleOptions, isMinute: subdayDrag })
            if (span) map[orig.id] = { ...orig, ...span }
          }
          map = cascadeDragSuccessors(tasks, deps, map, downstreamIds(drag.taskId), scheduleOptions)

          // ── 更新摘要任务（父任务）日期范围 ──
          const affectedParents = new Set<string>()
          for (const id of Object.keys(map)) {
            const tk = tasks.find(x => x.id === id)
            if (tk?.parent_id) affectedParents.add(tk.parent_id)
          }
          for (const pid of affectedParents) {
            let curPid: string | null = pid
            const seen = new Set<string>()
            while (curPid && !seen.has(curPid)) {
              seen.add(curPid)
              const children = tasks.filter(c => c.parent_id === curPid)
              if (children.length === 0) break
              let minS: string | null = null
              let maxE: string | null = null
              for (const c of children) {
                const ct = map[c.id] ?? c
                const s = ct.start_date ?? null
                const e2 = ct.end_date ?? null
                if (s && (!minS || s < minS)) minS = s
                if (e2 && (!maxE || e2 > maxE)) maxE = e2
              }
              if (minS && maxE) {
                const parent = tasks.find(x => x.id === curPid)
                if (parent) {
                  map[curPid] = {
                    ...parent,
                    start_date: minS,
                    end_date: maxE,
                    duration: diffMins(new Date(minS), new Date(maxE)),
                  }
                }
              }
              curPid = tasks.find(x => x.id === curPid)?.parent_id ?? null
            }
          }

          throttledSetPreview(withSummaryRollupPreview(map))
          } // end else (非摘要任务)
        }
      }

      if (splitterDrag) {
        const delta = Math.round((e.clientX - splitterDrag.startX) / scale)
        const newW = Math.max(COL_NUM + nameW, Math.min(900, splitterDrag.startW + delta))
        setPanelW(newW)
        if (panelCollapsed) setPanelCollapsed(false)
      }

      if (nameDrag) {
        const delta = Math.round((e.clientX - nameDrag.startX) / scale)
        // The splitter sits outside the task panel. Its width is already excluded.
        const maxNameW = (panelCollapsed ? 0 : panelW) - COL_NUM
        setNameW(Math.max(MIN_NAME_W + numberW - COL_NUM, Math.min(maxNameW, nameDrag.startW + delta)))
      }

      if (depDrag) {
        const dx = svgX - depDrag.startX
        const rawMinutes = dx * 1440 / colW
        const step = isMinute ? SNAP_MIN : dragStep
        const visibleLag = Math.round(rawMinutes / step) * step
        const deltaLag = axis ? axis.shiftMinutes(axis.offset(depDrag.startX / colW), visibleLag) : visibleLag
        if (!depDrag.dragging && Math.abs(dx) > 3) {
          setDepDrag(prev => prev ? { ...prev, dragging: true, deltaLag } : null)
        } else if (depDrag.dragging && deltaLag !== depDrag.deltaLag) {
          setDepDrag(prev => prev ? { ...prev, deltaLag } : null)
        }
      }
    }
    window.addEventListener('mousemove', onMove)
    return () => window.removeEventListener('mousemove', onMove)
  }, [scheduleOptions, scheduleEnabled, drag, tasks, deps, getSvgX, colW, axis, originDay, scale, splitterDrag, panelCollapsed, panelW, nameW, numberW, throttledSetPreview, downstreamIds, nameDrag, depDrag, withSummaryRollupPreview, dragStep, subdayDrag, isMinute, statusDateDrag, throttledSetStatusPreview, xToStatusDate, selectedIds, statusDate])

  // ── Global mouseup ──────────────────────────────────────────────────────
  useEffect(() => {
    const onUp = async (e: MouseEvent) => {
      if (statusDateDrag) {
        const latest = pendingStatusPreview.current ?? previewStatusDate
        const committedStatusDate = statusDate ?? null
        if (statusPreviewRaf.current != null) {
          window.cancelAnimationFrame(statusPreviewRaf.current)
          statusPreviewRaf.current = null
        }
        pendingStatusPreview.current = null
        setStatusDateDrag(null)
        if (latest && latest !== committedStatusDate) {
          if (!readOnly && !viewSnapshot) {
            dispatch(labelDraftStep('移动状态日期线'))
            dispatch(setStatusDate({ projectId, statusDate: latest }))
          }
          setPreviewStatusDate(null)
          onStatusDatePreviewChange?.(null)
        } else {
          setPreviewStatusDate(null)
          onStatusDatePreviewChange?.(null)
        }
      }

      if (drag) {
        const latestPreview = pendingPreview.current ?? previewMap
        // 清理节流定时器
        if (throttleTimer.current) {
          clearTimeout(throttleTimer.current)
          throttleTimer.current = null
        }
        pendingPreview.current = null

        // Use pendingPreview if previewMap is stale (throttle dropped the last frame)
        const finalPreview = drag.dragging ? Object.values(latestPreview) : []
        setDrag(null)
        setPreviewMap({})

        const isSummaryDrag = summarySet.has(drag.taskId)

        // 保留完整列表用于乐观UI更新（包含级联下游 + 摘要任务）
        let allUpdated = [...finalPreview]

        // dirtyList: 只标记需要服务端保存的任务（服务端自动级联 + 重算摘要）
        let dirtyList: Task[] = []

        if (finalPreview.length > 0 && isSummaryDrag) {
          // ── 摘要任务拖动提交：只提交非摘要后代 + 外部级联任务（服务端自动重算摘要日期）
          dirtyList = finalPreview.filter(t => !summarySet.has(t.id))
        } else if (finalPreview.length > 0 && !isSummaryDrag) {
          // ── 普通叶子任务拖动：暂存直接编辑与自动后继的预览。
          // 手动后继不参与依赖级联，只有显式选中平移时才会更新。
          const draggedTask = tasks.find(t => t.id === drag.taskId)
          if (scheduleEnabled && draggedTask && draggedTask.auto_schedule !== false) {
            const dragged = finalPreview.find(t => t.id === drag.taskId)
            const incoming = deps.filter(d => d.active !== false && d.to_task_id === drag.taskId)
            const depType = incoming.length > 0 ? (incoming[0].type ?? 2) : -1
            const previewById = new Map(
              finalPreview
                .filter(t => !summarySet.has(t.id))
                .map(t => [t.id, t] as const)
            )

            if (drag.mode === 'move' && dragged) {
              previewById.set(draggedTask.id, {
                ...draggedTask,
                start_date: dragged.start_date,
                end_date: dragged.end_date,
                duration: dragged.duration ?? draggedTask.duration,
                auto_schedule: false,
              })
            } else if (depType === 3 || depType === 1) {
              const newStart = dragged?.start_date ?? draggedTask.start_date
              if (newStart) previewById.set(draggedTask.id, resizeTaskSchedule(draggedTask, 'start', newStart, subdayDrag))
            } else {
              const hasIncoming = incoming.length > 0
              const fixedStart = hasIncoming ? draggedTask.start_date! : (dragged?.start_date ?? draggedTask.start_date!)
              const newEnd = dragged?.end_date ?? draggedTask.end_date
              if (newEnd) previewById.set(draggedTask.id, resizeTaskSchedule({ ...draggedTask, start_date: fixedStart }, 'end', newEnd, subdayDrag))
            }
            dirtyList = [...previewById.values()]
          } else if (draggedTask) {
            dirtyList = finalPreview.filter(t => !summarySet.has(t.id))
          }
        }

        if (dirtyList.length > 0 || allUpdated.length > 0) {
          if (dirtyList.length > 0) {
            const dirtyById = new Map(dirtyList.map(t => [t.id, t]))
            allUpdated = allUpdated.map(t => dirtyById.get(t.id) ?? t)
            for (const t of dirtyList) {
              if (!allUpdated.some(u => u.id === t.id)) allUpdated.push(t)
            }
          }

          // All linked changes from this gesture form one undo step.
          dispatch(labelDraftStep({ label: drag.mode === 'move' ? '移动任务' : '调整任务工期',
            directTaskIds: drag.mode === 'move' ? [...taskBranchIds(tasks, selectedIds.includes(drag.taskId) ? selectedIds : [drag.taskId])] : [drag.taskId] }))
          dispatch(updateTasks(allUpdated.length > 0 ? allUpdated : dirtyList))
          // 只标记需要服务端保存的任务为脏（下游级联由服务端自动完成）
          dispatch(markDirty(dirtyList.map(t => t.id)))
          // 自动描述：拖动任务
          const draggedTask = tasks.find(t => t.id === drag.taskId)
          if (draggedTask) {
            const desc = drag.mode === 'move'
              ? `移动了任务「${draggedTask.name}」`
              : `调整了「${draggedTask.name}」的工期`
            dispatch(setEditDescription({ taskId: drag.taskId, description: desc }))
          }
          // 本地暂存变更；由工具栏“确认并保存”统一写库并创建版本快照。
        }
      }

      if (splitterDrag) setSplitterDrag(null)
      if (nameDrag) setNameDrag(null)

      if (depDrag) {
        const { depId, startLag, deltaLag, dragging } = depDrag
        setDepDrag(null)
        if (dragging) depDragJustEndedRef.current = true
        if (dragging && deltaLag !== 0) {
          const newLag = startLag + deltaLag
          await handleDepLagChangeRef.current?.(depId, newLag)
        }
      }
    }
    window.addEventListener('mouseup', onUp)
    return () => window.removeEventListener('mouseup', onUp)
  }, [scheduleEnabled, drag, previewMap, displayRows, tasks, deps, selectedIds, dispatch, projectId, dateToX, getSvgX, colW, splitterDrag, nameDrag, depDrag, statusDateDrag, previewStatusDate, onStatusDatePreviewChange, readOnly, viewSnapshot, isMinute, subdayDrag])

  // ── Commit name edit ────────────────────────────────────────────────────
  const commitName = useCallback(async () => {
    if (nameCommittedRef.current) return          // prevent double commit (Enter+blur)
    nameCommittedRef.current = true
    const name = editNameRef.current.trim()       // always use latest value via ref
    if (!editId || !name) { setEditId(null); return }
    const orig = tasks.find(t=>t.id===editId)
    if (!orig) { setEditId(null); return }
    if (orig.name !== name) {
      const updated = { ...orig, name }
      dispatch(labelDraftStep({ label: '重命名任务', directTaskIds: [editId] }))
      dispatch(updateTasks([updated]))
      dispatch(markDirty([editId]))
      dispatch(setEditDescription({ taskId: editId, description: `重命名「${orig.name}」→「${name}」` }))
    }
    setEditId(null)
  }, [editId, tasks, dispatch])

  // ── Commit inline cell edit ─────────────────────────────────────────────
  const commitCellEdit = useCallback(async (valueOverride?: string) => {
    if (!cellEdit || cellCommittedRef.current || readOnly) return
    cellCommittedRef.current = true
    const orig = tasks.find(t => t.id === cellEdit.taskId)
    if (!orig) { setCellEdit(null); return }

    const value = cellEdit.field === 'duration' ? convertEntry(cellEdit,'hour',editConfig).value : valueOverride ?? cellEdit.value
    if (cellEdit.field === 'duration' && value === durationValue(orig,editConfig)) { setCellEdit(null); return }
    const patch = cellEdit.field === 'duration' && !enteredHours(cellEdit,editConfig) ? {} :
      buildTaskScheduleEdit(orig, deps, cellEdit.field, value, isMinute, editConfig)
    if (cellEdit.field === 'duration' && !Object.keys(patch).length) {
      setGridError('请填写能折算为正整数小时的有效工期。')
    }

    if (Object.keys(patch).length === 0) { setCellEdit(null); return }
    const updated = { ...orig, ...patch } as typeof orig
    if (cellEdit.field === 'start_date' || cellEdit.field === 'end_date') {
      const span = scheduleDurationMinutes(updated.start_date, updated.end_date, isMinute)
      if (span != null && span < (updated.is_milestone ? 0 : 1)) {
        setGridError('结束时间必须晚于开始时间；本次日期修改未应用。')
        setCellEdit(null)
        return
      }
    }
    setGridError('')
    if (buildSaveDiff([orig], [], [updated], []).tasksToUpdate.length === 0) { setCellEdit(null); return }


    const nextTasks = tasks.map(t => t.id === updated.id ? updated : t)
    const cascadedRaw = cascadeTaskEdits(tasks, nextTasks, deps, scheduleOptions).filter(t => t.id !== updated.id)
    const cascaded = isMinute ? cascadedRaw : snapTaskUpdatesToDayLevel(cascadedRaw, nextTasks, deps)
    dispatch(labelDraftStep({ label: '修改任务单元格', directTaskIds: [orig.id] }))
    dispatch(updateTasks([updated, ...cascaded]))
    dispatch(markDirty([orig.id, ...cascaded.map(t => t.id)]))
    // 自动描述：单元格编辑
    const fieldLabels: Record<string, string> = { duration: '工期', start_date: '开始日期', end_date: '结束日期' }
    dispatch(setEditDescription({ taskId: orig.id, description: `修改了「${orig.name}」的${fieldLabels[cellEdit.field] ?? cellEdit.field}` }))
    setCellEdit(null)
  }, [editConfig, scheduleOptions, cellEdit, tasks, deps, dispatch, isMinute, readOnly])

  // ── 通用字段修改（限制类型/日期/状态等） ─────────────────────────
  const handleTaskFieldChange = useCallback((taskId: string, patch: Partial<Task>) => {
    if (readOnly) return
    const t = tasks.find(x => x.id === taskId)
    if (!t) return

    const updated = { ...t, ...patch }
    const isConstraintChange = 'constraint_type' in patch || 'constraint_date' in patch
    const nextTasks = tasks.map(x => x.id === taskId ? updated : x)
    const cascadedRaw = isConstraintChange ? runFullCascade(nextTasks, deps, scheduleOptions) : []
    const cascaded = isMinute ? cascadedRaw : snapTaskUpdatesToDayLevel(cascadedRaw, nextTasks, deps)
    const merged = new Map<string, Task>([[updated.id, updated]])
    for (const c of cascaded) merged.set(c.id, c)
    const updates = Array.from(merged.values())
    dispatch(labelDraftStep({ label: isConstraintChange ? '修改任务限制' : '修改任务属性', directTaskIds: [taskId] }))
    dispatch(updateTasks(updates))
    dispatch(markDirty(updates.map(x => x.id)))
    const fields = Object.keys(patch)
    const fieldLabels: Record<string, string> = { constraint_type: '限制类型', constraint_date: '限制日期', status: '状态', deadline: '截止日期' }
    const label = fields.map(f => fieldLabels[f] ?? f).join('、')
    dispatch(setEditDescription({ taskId, description: `修改了「${t.name}」的${label}` }))
  }, [scheduleOptions, tasks, deps, dispatch, isMinute, readOnly])

  const normalizeAnchor = useCallback((value: string | Date | null | undefined): string | null => {
    if (!value) return null
    const d = value instanceof Date ? value : new Date(String(value))
    if (isNaN(d.getTime())) return null
    return isMinute ? alignHour(fmtDt(d)) : `${fmtDate(sod(d))}T00:00:00`
  }, [isMinute])

  const autoAnchorForTask = useCallback((task: Task, allTasks: Task[] = tasks): string => {
    const candidates: string[] = []
    const today = normalizeAnchor(new Date())
    if (today) candidates.push(today)
    const statusAnchor = normalizeAnchor(effectiveChartStatusDate)
    if (statusAnchor) candidates.push(statusAnchor)
    const parentStart = task.parent_id
      ? normalizeAnchor(allTasks.find(x => x.id === task.parent_id)?.start_date)
      : null
    if (parentStart) candidates.push(parentStart)
    candidates.sort()
    return candidates[candidates.length - 1] ?? today ?? fmtDt(new Date())
  }, [tasks, effectiveChartStatusDate, normalizeAnchor])

  const buildAutoScheduleTask = useCallback((
    task: Task,
    autoSchedule: boolean,
    nextDeps: Dependency[] = deps,
    allTasks: Task[] = tasks,
  ): Task => {
    const updated = { ...task, auto_schedule: autoSchedule }
    if (!autoSchedule || !scheduleEnabled) return updated
    const hasIncoming = nextDeps.some(d => d.active !== false && d.to_task_id === task.id)
    if (hasIncoming || !task.start_date || !task.end_date) return updated
    if (hasPastStartDate(task.start_date)) return updated
    const ct = task.constraint_type
    if (ct && ct !== 'asap' && ct !== 'none') return updated

    const anchor = autoAnchorForTask(task, allTasks)
    const span = moveToWork(task, anchor, scheduleOptions)
    if (span) return { ...updated, ...span }
    const dur = task.duration ?? Math.max(0, diffMins(new Date(task.start_date), new Date(task.end_date)))
    const newEndDate = addMins(new Date(anchor), dur)
    return {
      ...updated,
      start_date: anchor,
      end_date: isMinute || hasHourBoundary(task) ? fmtDt(newEndDate) : `${fmtDate(sod(newEndDate))}T00:00:00`,
      duration: dur,
    }
  }, [scheduleEnabled, scheduleOptions, deps, tasks, autoAnchorForTask, isMinute])

  // ── 本地依赖变更后重算：先 anchor（拉无依赖任务回 anchor），再 cascade ──
  const recascade = useCallback((nextDeps: Dependency[], nextTasks?: Task[]) => {
    let baseTasks = nextTasks ?? tasks
    const merged = new Map<string, Task>()
    for (const t of baseTasks) {
      if (t.is_deleted || t.auto_schedule === false || t.is_milestone) continue
      const hadIncoming = deps.some(d => d.active !== false && d.to_task_id === t.id)
      const hasIncoming = nextDeps.some(d => d.active !== false && d.to_task_id === t.id)
      if (!hadIncoming || hasIncoming) continue
      const anchored = buildAutoScheduleTask(t, true, nextDeps, baseTasks)
      if (anchored.start_date !== t.start_date || anchored.end_date !== t.end_date || anchored.duration !== t.duration) {
        merged.set(t.id, anchored)
      }
    }
    if (merged.size > 0) {
      baseTasks = baseTasks.map(t => merged.get(t.id) ?? t)
    }
    const cascaded = runFullCascade(baseTasks, nextDeps, scheduleOptions)
    const normalizedCascaded = isMinute ? cascaded : snapTaskUpdatesToDayLevel(cascaded, baseTasks, nextDeps)
    for (const t of normalizedCascaded) merged.set(t.id, t)
    if (merged.size > 0) {
      const list = Array.from(merged.values())
      dispatch(updateTasks(list))
      dispatch(markDirty(list.map(t => t.id)))
    }
  }, [scheduleOptions, dispatch, tasks, deps, isMinute, buildAutoScheduleTask])

  // ── 自动排程开关 ────────────────────────────────────────────────────────
  const handleAutoScheduleChange = useCallback(async (taskId: string, autoSchedule: boolean) => {
    const t = tasks.find(x => x.id === taskId)
    if (!t) return

    const updated = buildAutoScheduleTask(t, autoSchedule, deps, tasks)
    dispatch(labelDraftStep({ label: '切换排程模式', directTaskIds: [taskId] }))
    dispatch(updateTasks([updated]))
    dispatch(markDirty([taskId]))
    dispatch(setEditDescription({ taskId, description: `「${t.name}」切换为${autoSchedule ? '自动' : '手动'}排程` }))
    if (autoSchedule) {
      recascade(deps, tasks.map(x => x.id === taskId ? updated : x))
    }
  }, [tasks, deps, dispatch, buildAutoScheduleTask, recascade])

  // ── Change dependency lag ───────────────────────────────────────────────
  const handleDepLagChange = useCallback(async (depId: string, newLag: number) => {
    const dep = deps.find(d => d.id === depId)
    if (readOnly || viewSnapshot || !dep || (dep.lag ?? 0) === newLag) return
    const changedDependency = { ...dep, lag: newLag }
    const nextDeps = deps.map(d => d.id === depId ? changedDependency : d)
    const { updatedTasks } = planScheduleCollapse(tasks, nextDeps, { changedDependency }, scheduleOptions)
    dispatch(labelDraftStep({ label: '修改依赖间隔', directTaskIds: [] }))
    dispatch(updateDependency({ id: depId, lag: newLag }))
    if (updatedTasks.length) {
      dispatch(updateTasks(updatedTasks))
      dispatch(markDirty(updatedTasks.map(t => t.id)))
    }
  }, [scheduleOptions, dispatch, deps, tasks, isMinute, readOnly, viewSnapshot])
  // 同步 ref，供全局 mouseup 使用
  handleDepLagChangeRef.current = handleDepLagChange

  // ── 开始拖拽依赖线 (调整 lag) ─────────────────────────────────────────
  const onDepLineMouseDown = useCallback((e: React.MouseEvent, dep: Dependency, midX: number, midY: number) => {
    if (readOnly || viewSnapshot) return
    depDragJustEndedRef.current = false
    // 仅响应左键：避免右键/中键被 preventDefault 吞掉 contextmenu
    if (e.button !== 0) return
    e.stopPropagation()
    e.preventDefault()
    setDepDrag({
      depId: dep.id,
      startX: getSvgX(e.clientX),
      startLag: dep.lag ?? 0,
      deltaLag: 0,
      labelX: midX,
      labelY: midY,
      dragging: false,
    })
  }, [readOnly, viewSnapshot, getSvgX])

  // ── Change dependency type ──────────────────────────────────────────────
  const handleDepTypeChange = useCallback(async (depId: string, newType: number) => {
    dispatch(labelDraftStep({ label: '修改依赖类型', directTaskIds: [] }))
    dispatch(updateDependency({ id: depId, type: newType }))
    const nextDeps = deps.map(d => d.id === depId ? { ...d, type: newType } : d)
    recascade(nextDeps)
  }, [dispatch, deps, recascade])

  // ── 切换任务调度模式：空/手动/依赖类型 ─────────────────────────────────
  const handleScheduleModeChange = useCallback(async (taskId: string, value: string) => {
    const t = tasks.find(x => x.id === taskId)
    if (!t) return

    dispatch(labelDraftStep({ label: '修改排程模式', directTaskIds: [taskId] }))
    if (value === 'empty') {
      // 空：删除所有入依赖并自动排程；已在今天之前开始的任务保留原日期。
      const incoming = deps.filter(d => d.to_task_id === taskId)
      for (const dep of incoming) dispatch(removeDependency(dep.id))
      const remainDeps = deps.filter(d => !incoming.some(x => x.id === d.id))
      const dur = t.duration ?? 0
      const emptyStart = projectStartDate
      const newEnd = addMinutesStr(emptyStart, dur)
      const updatedEmpty = !scheduleEnabled || hasPastStartDate(t.start_date)
        ? { ...t, auto_schedule: true }
        : { ...t, auto_schedule: true, start_date: emptyStart, end_date: newEnd, duration: dur }
      dispatch(updateTasks([updatedEmpty]))
      dispatch(markDirty([taskId]))
      dispatch(setEditDescription({ taskId, description: `「${t.name}」排程模式改为无约束` }))
      recascade(remainDeps, tasks.map(x => x.id === taskId ? updatedEmpty : x))
    } else if (value === 'manual') {
      // 手动：删除所有入依赖，auto_schedule=false
      const incoming = deps.filter(d => d.to_task_id === taskId)
      for (const dep of incoming) dispatch(removeDependency(dep.id))
      const remainDeps = deps.filter(d => !incoming.some(x => x.id === d.id))
      const updatedManual = { ...t, auto_schedule: false }
      dispatch(updateTasks([updatedManual]))
      dispatch(markDirty([taskId]))
      dispatch(setEditDescription({ taskId, description: `「${t.name}」排程模式改为手动` }))
      recascade(remainDeps, tasks.map(x => x.id === taskId ? updatedManual : x))
    }
  }, [scheduleEnabled, tasks, deps, dispatch, projectStartDate, recascade])

  const removeDependenciesAndCollapse = useCallback((ids: string[]) => {
    if (readOnly || viewSnapshot) return
    const plan = planDependencyRemoval(tasks, deps, ids, scheduleOptions)
    if (!plan.removedDependencies.length) return
    dispatch(labelDraftStep({ label: '移除任务依赖', directTaskIds: plan.removedDependencies.map(d => d.to_task_id) }))
    for (const dep of plan.removedDependencies) dispatch(removeDependency(dep.id))
    if (plan.updatedTasks.length) {
      dispatch(updateTasks(plan.updatedTasks))
      dispatch(markDirty(plan.updatedTasks.map(t => t.id)))
    }
  }, [scheduleOptions, dispatch, tasks, deps, isMinute, readOnly, viewSnapshot])

  const addTaskLink = useCallback((fromTaskId: string, toTaskId: string, type: number) => {
    if (readOnly || viewSnapshot) return
    if (fromTaskId === toTaskId) return '任务不能关联自身'
    if (summarySet.has(fromTaskId) || summarySet.has(toTaskId)) return '请选择具体任务或里程碑'
    if (deps.some(d => d.from_task_id === fromTaskId && d.to_task_id === toTaskId)) return '这两个任务已有依赖'
    if (wouldCreateCycle(fromTaskId, toTaskId, deps)) return '此关系会形成循环依赖，请选择其他任务'
    dispatch(labelDraftStep({ label: '修改任务依赖', directTaskIds: [toTaskId] }))
    const newDep: Dependency = {
      id: uuid(), project_id: projectId,
      from_task_id: fromTaskId, to_task_id: toTaskId,
      type, lag: 0, active: true,
    }
    dispatch(addDependency(newDep))
    let nextTasks = tasks
    const toTask_ = tasks.find(x => x.id === toTaskId)
    if (scheduleEnabled && toTask_ && toTask_.auto_schedule === false) {
      const updatedTo = { ...toTask_, auto_schedule: true }
      dispatch(updateTasks([updatedTo]))
      dispatch(markDirty([toTaskId]))
      nextTasks = tasks.map(t => t.id === toTaskId ? updatedTo : t)
    }
    recascade([...deps, newDep], nextTasks)
  }, [scheduleEnabled, deps, tasks, dispatch, projectId, recascade, readOnly, viewSnapshot, summarySet])

  const togglePredecessor = useCallback((from: string, to: string) => {
    if (readOnly) return
    const existing = deps.find(d => d.from_task_id === from && d.to_task_id === to)
    if (existing) removeDependenciesAndCollapse([existing.id])
    else return addTaskLink(from, to, 2)
  }, [readOnly, deps, removeDependenciesAndCollapse, addTaskLink])

  function linkTarget(clientX: number, clientY: number): ConnectState['target'] {
    const hit = document.elementFromPoint(clientX, clientY)
    const bar = hit?.closest<SVGGElement>('[data-task-bar]')
    if (!bar || !svgRef.current?.contains(bar)) return null
    const taskId = bar.dataset.taskBar!
    if (summarySet.has(taskId)) return null
    const port = hit?.closest('[data-link-end]')?.getAttribute('data-link-end')
    if (port === 'start' || port === 'finish') return { taskId, end: port }
    const body = bar.querySelector('[data-link-body]')?.getBoundingClientRect()
    return body ? { taskId, end: clientX < body.left + body.width / 2 ? 'start' : 'finish' } : null
  }

  function renderLinkHandles(task: Task, rowIndex: number, left: number, right: number, cy: number) {
    if (readOnly || viewSnapshot || (!selectedIds.includes(task.id) && hoveredBar !== task.id &&
        !(connect && (connect.fromTaskId === task.id || Math.floor(connect.curY / ROW_H) === rowIndex)))) return null
    return (['start', 'finish'] as const).map(end => {
      const cx = end === 'start' ? left - 11 : right + 11
      const active = connect?.target?.taskId === task.id && connect.target.end === end
      return <g key={end} data-link-end={end} aria-label={task.name + (end === 'start' ? ' · 开始端' : ' · 完成端')}
        className="task-link-handle" onClick={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}
        onMouseDown={e => e.stopPropagation()}
        onPointerDown={e => {
          if (e.button !== 0 || !e.isPrimary) return
          e.preventDefault(); e.stopPropagation()
          e.currentTarget.setPointerCapture(e.pointerId)
          setGridError('')
          setConnect({ pointerId: e.pointerId, fromTaskId: task.id, fromEnd: end, fromX: cx, fromY: cy, curX: cx, curY: cy, target: null })
        }}
        onPointerMove={e => {
          if (connect?.pointerId !== e.pointerId || connect.fromTaskId !== task.id || connect.fromEnd !== end) return
          const rect = svgRef.current?.getBoundingClientRect()
          if (rect) setConnect({ ...connect, curX: getSvgX(e.clientX), curY: (e.clientY - rect.top) / scale, target: linkTarget(e.clientX, e.clientY) })
        }}
        onPointerUp={e => {
          if (connect?.pointerId !== e.pointerId) return
          const target = linkTarget(e.clientX, e.clientY)
          if (target && target.taskId !== task.id) {
            const type = (end === 'finish' ? 2 : 0) + (target.end === 'finish' ? 1 : 0)
            const error = addTaskLink(task.id, target.taskId, type)
            if (error) setGridError(error)
          }
          setConnect(null)
        }}
        onLostPointerCapture={e => setConnect(prev => prev?.pointerId === e.pointerId ? null : prev)}
        onPointerCancel={() => setConnect(null)}>
        <rect x={cx-10} y={cy-11} width={21} height={22} fill="transparent" />
        <circle cx={cx} cy={cy} r={6.5} fill={active ? '#ffd180' : '#fafafa'} stroke={active ? '#cc7600' : '#62676b'} strokeWidth={1.3} />
      </g>
    })
  }

  // ── Delete selected dependency ──────────────────────────────────────────
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (editingDep || readOnly || viewSnapshot || leftRef.current?.closest('[inert]')) return
      if ((e.key === 'Delete' || e.key === 'Backspace') && selectedDep && !document.activeElement?.closest('input, textarea, select, [contenteditable=true], [role=dialog], dialog')) {
        e.preventDefault()
        removeDependenciesAndCollapse([selectedDep])
        setSelectedDep(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [selectedDep, editingDep, readOnly, viewSnapshot, removeDependenciesAndCollapse])

  // ── Context menu: add task helper（本地新建，保存版本时入库）────────────
  const addTask = useCallback((
    name: string,
    parent_id: string | null,
    order_index: number,
    extra: { is_milestone?: boolean; start_date?: string | null; auto_schedule?: boolean } = {}
  ): Task | null => {
    const schedule = defaultTaskSchedule(extra.start_date !== undefined ? extra.start_date : defaultStart, isMinute, extra.is_milestone, activeSettings)

    const siblings = tasks.filter(t => !t.is_deleted && t.parent_id === parent_id && t.order_index >= order_index)
    if (siblings.length > 0) {
      const shifted = siblings.map(t => ({ ...t, order_index: t.order_index + 1 }))
      dispatch(updateTasks(shifted))
      dispatch(markDirty(shifted.map(t => t.id)))
    }
    // 客户端生成 id + task_code
    const maxCode = tasks.reduce((m, t) => {
      const n = parseInt(t.task_code, 10)
      return !isNaN(n) && n > m ? n : m
    }, 0)
    const newTask: Task = {
      id: uuid(),
      project_id: projectId,
      task_code: String(maxCode + 1),
      name,
      parent_id,
      order_index,
      assignee: null,
      ...schedule,
      duration_unit: isMinute ? 'minute' : 'day',
      percent_done: 0,
      is_milestone: extra.is_milestone ?? false,
      note: null,
      auto_schedule: extra.auto_schedule !== undefined ? extra.auto_schedule : true,
      constraint_type: 'asap',
      constraint_date: null,
      status: null,
      rollup: false,
      inactive: false,
      project_boundary: 'ask',
      baseline_end_date: null,
      original_start_date: null,
      original_end_date: null,
      deadline: null,
      is_deleted: false,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    } as Task
    dispatch(addTasks([newTask]))
    dispatch(markDirty([newTask.id]))
    return newTask
  }, [activeSettings, tasks, dispatch, projectId, defaultStart, isMinute])

  const createdChild = useRef<string | null>(null)
  useEffect(() => {
    const taskId = createdChild.current
    if (!taskId) return
    createdChild.current = null
    // A column sort may place the new child away from the add row.
    revealCell({ taskId, col: 'name' })
    leftRef.current?.focus({ preventScroll: true })
  }, [rowIdx])

  function createGroupChild(name: string, again: boolean): boolean {
    if (!groupEditor || draftBusy || rowDrag || !editorVisible || !name.trim()) return false
    const { parentId, milestone } = groupEditor
    const parent = parentId === null ? undefined : taskById.get(parentId)
    if (parentId !== null && (!parent || parent.is_deleted || parent.is_milestone)) return false
    dispatch(labelDraftStep(milestone ? '添加里程碑' : '添加任务'))
    const child = addTask(name.trim(), parentId, nextChildOrder(tasks, parentId), {
      start_date: parent?.start_date ?? defaultStart, is_milestone: milestone,
    })
    if (!child) return false
    // A group containing only milestones can grow when its first task is added.
    const ancestors = new Set<string>()
    let current: Task | undefined = parent
    while (current && !ancestors.has(current.id)) {
      ancestors.add(current.id)
      current = current.parent_id ? taskById.get(current.parent_id) : undefined
    }
    const summaries = parent ? rollupSummaryTasks([...tasks, child]).filter(task => ancestors.has(task.id)) : []
    if (summaries.length) {
      dispatch(updateTasks(summaries))
      dispatch(markDirty(summaries.map(task => task.id)))
    }
    const keepEditing = again && appearance.advanced && !(sortCol && sortDir)
    if (!keepEditing) createdChild.current = child.id
    selectionAnchor.current = child.id
    dispatch(setSelectedIds([child.id]))
    setSelectedDep(null)
    setSelectedCell({ taskId: child.id, col: 'name' })
    setCellRangeEnd(null)
    if (!keepEditing) setGroupEditor(null)
    return keepEditing
  }

  // ── Context menu: action handlers ────────────────────────────────────────
  const handleCtxDeleteTask = useCallback((taskId: string) => {
    setCtxMenu(null)
    if (readOnly) return
    const ids = taskBranchIds(tasks, [taskId])
    if (!ids.size || !confirm(`确定删除 ${ids.size} 个任务（包含所有层级的子任务）？`)) return
    dispatch(labelDraftStep({ label: '删除任务及子任务', directTaskIds: [...ids] }))
    dispatch(deleteTasks([...ids], scheduleOptions))
  }, [scheduleOptions, dispatch, tasks, isMinute, readOnly])

  const handleCtxDeleteParentOnly = useCallback((taskId: string) => {
    setCtxMenu(null)
    if (readOnly || viewSnapshot) return
    const parent = tasks.find(t => t.id === taskId && !t.is_deleted)
    if (!parent || !tasks.some(t => !t.is_deleted && t.parent_id === taskId)) return
    if (!confirm(`仅删除父任务「${parent.name}」？全部子任务将保留并提升一层，可整步撤销。`)) return
    dispatch(labelDraftStep({ label: '仅删除父任务，保留子任务', directTaskIds: [taskId] }))
    dispatch(deleteTasks([taskId], { ...scheduleOptions, includeDescendants: false }))
  }, [scheduleOptions, dispatch, tasks, isMinute, readOnly, viewSnapshot])

  const handleCtxAddAbove = useCallback((taskId: string) => {
    setCtxMenu(null)
    const t = tasks.find(x => x.id === taskId)
    if (!t) return
    addTask('New Task', t.parent_id, t.order_index, { start_date: t.start_date ?? defaultStart })
  }, [tasks, addTask, defaultStart])

  const handleCtxAddBelow = useCallback((taskId: string) => {
    setCtxMenu(null)
    const t = tasks.find(x => x.id === taskId)
    if (!t) return
    addTask('New Task', t.parent_id, t.order_index + 1, { start_date: t.start_date ?? defaultStart })
  }, [tasks, addTask, defaultStart])

  const handleCtxAddMilestone = useCallback((taskId: string) => {
    setCtxMenu(null)
    const t = tasks.find(x => x.id === taskId)
    if (!t) return
    const nt = addTask('New Milestone', t.parent_id, t.order_index + 1, { is_milestone: true })
    if (nt) setEditModalTaskId(nt.id)
  }, [tasks, addTask])

  const handleCtxAddSubtask = useCallback((taskId: string) => {
    setCtxMenu(null)
    const t = tasks.find(x => x.id === taskId)
    if (!t) return
    addTask('New Sub-task', taskId, nextChildOrder(tasks, taskId), { start_date: t.start_date ?? defaultStart })
    setExpanded(prev => ({ ...prev, [taskId]: true }))
  }, [tasks, addTask, defaultStart])

  const handleCtxAddSuccessor = useCallback((taskId: string) => {
    setCtxMenu(null)
    const t = tasks.find(x => x.id === taskId)
    if (!t) return
    const newTask = addTask('New Task', t.parent_id, t.order_index + 1)
    if (!newTask) return
    const newDep: Dependency = {
      id: uuid(), project_id: projectId,
      from_task_id: taskId, to_task_id: newTask.id,
      type: 2, lag: 0, active: true,
    }
    dispatch(addDependency(newDep))
    recascade([...deps, newDep], [...tasks, newTask])
    setEditModalTaskId(newTask.id)
  }, [tasks, deps, addTask, dispatch, projectId, recascade])

  const handleCtxAddPredecessor = useCallback((taskId: string) => {
    setCtxMenu(null)
    const t = tasks.find(x => x.id === taskId)
    if (!t) return
    const newTask = addTask('New Task', t.parent_id, t.order_index)
    if (!newTask) return
    const newDep: Dependency = {
      id: uuid(), project_id: projectId,
      from_task_id: newTask.id, to_task_id: taskId,
      type: 2, lag: 0, active: true,
    }
    dispatch(addDependency(newDep))
    recascade([...deps, newDep], [...tasks, newTask])
    setEditModalTaskId(newTask.id)
  }, [tasks, deps, addTask, dispatch, projectId, recascade])

  const handleCtxDeleteDep = useCallback((depId: string) => {
    setCtxMenu(null)
    removeDependenciesAndCollapse([depId])
  }, [removeDependenciesAndCollapse])

  const handleCtxEdit = useCallback((taskId: string) => {
    setCtxMenu(null)
    setEditModalTaskId(taskId)
  }, [])

  const handleCtxCopyTo = useCallback((targetId: string, position: 'before' | 'after', duplicate = false) => {
    setCtxMenu(null)
    if (readOnly || viewSnapshot) return
    const { tasksToAdd, tasksToUpdate, dependenciesToAdd, skippedDependencies } = buildTaskCopies(tasks, deps, duplicate ? [targetId] : clipboard.map(t=>t.id), targetId, position, duplicate ? undefined : {tasks:clipboard,dependencies:clipboardDeps})
    if (tasksToAdd.length === 0) return
    dispatch(labelDraftStep({ label: position === 'before' ? '复制任务到上方' : '复制任务到下方', directTaskIds: tasksToAdd.map(t => t.id) }))
    if (tasksToUpdate.length > 0) dispatch(updateTasks(tasksToUpdate))
    dispatch(addTasks(tasksToAdd))
    for (const dep of dependenciesToAdd) dispatch(addDependency(dep))
    dispatch(markDirty([...tasksToUpdate, ...tasksToAdd].map(t => t.id)))
    const updates = new Map(tasksToUpdate.map(t => [t.id, t]))
    recascade([...deps, ...dependenciesToAdd], [...tasks.map(t => updates.get(t.id) ?? t), ...tasksToAdd])
    dispatch(setSelectedIds(tasksToAdd.map(t => t.id)))
    if (skippedDependencies?.length) alert(`任务已复制，${skippedDependencies.length} 条依赖无法保留：\n${[...new Set(skippedDependencies.map(w => w.reason))].join('\n')}`)
  }, [dispatch, tasks, deps, clipboard, clipboardDeps, readOnly, viewSnapshot, recascade])

  const handleCtxConvertMilestone = useCallback(async (taskId: string) => {
    setCtxMenu(null)
    const t = tasks.find(x => x.id === taskId)
    if (!t) return

    const toMilestone = !t.is_milestone
    const updated = { ...t, ...defaultTaskSchedule(t.start_date, isMinute, toMilestone, activeSettings), is_milestone: toMilestone }
    const cascaded = cascadeTaskEdits(tasks, tasks.map(task => task.id === taskId ? updated : task), deps, scheduleOptions)
    const merged = new Map([[taskId, updated], ...cascaded.map(task => [task.id, task] as const)])
    const updates = isMinute ? [...merged.values()] : snapTaskUpdatesToDayLevel([...merged.values()], tasks, deps)
    dispatch(labelDraftStep({ label: toMilestone ? '转为里程碑' : '转为普通任务', directTaskIds: [taskId] }))
    dispatch(updateTasks(updates))
    dispatch(markDirty(updates.map(task => task.id)))
  }, [activeSettings, scheduleOptions, dispatch, tasks, deps, isMinute])

  const handleCtxIndent = useCallback((taskId: string) => {
    setCtxMenu(null)
    if (!canDragRow(taskId) || viewSnapshot || draftBusy) return
    const task = taskById.get(taskId)
    if (!task || task.is_deleted) return
    const anchor = tasks
      .filter(t => !t.is_deleted && t.parent_id === task.parent_id && t.order_index < task.order_index)
      .sort((a, b) => b.order_index - a.order_index)[0]
    if (!anchor) { setGridNotice('同级的第一项无法继续缩进。'); return }
    if (anchor.is_milestone) { setGridNotice('前一项是里程碑，不能包含子任务。'); return }
    const depsToRemove = deps.filter(d => d.from_task_id === anchor.id || d.to_task_id === anchor.id)
    if(readOnly) {
      if(!personalRows || inactiveSet.has(anchor.id) || !canUseParent(anchor,summarySet.has(anchor.id),!!depsToRemove.length,assignmentMeta?.[anchor.id],personalRows.userId)) {
        setGridNotice('前一项无法作为父任务，请选择可用的分组。')
        return
      }
      setExpanded(prev=>({...prev,[anchor.id]:true}))
      setGridNotice('')
      personalRows.move({taskIds:[taskId],targetId:anchor.id,side:'inside'})
      return
    }
    if (depsToRemove.length && !confirm(`缩进后「${anchor.name}」将成为摘要任务，需移除它的 ${depsToRemove.length} 条依赖关系。继续缩进吗？`)) return
    dispatch(labelDraftStep({ label: '缩进为子任务', directTaskIds: [taskId] }))
    setExpanded(prev => ({ ...prev, [anchor.id]: true }))
    setGridNotice('')
    for (const dep of depsToRemove) dispatch(removeDependency(dep.id))
    const existingChildren = tasks.filter(t => t.parent_id === anchor.id)
    const newOrder = existingChildren.length > 0 ? Math.max(...existingChildren.map(t => t.order_index)) + 1 : 0
    const movedTask = { ...task, parent_id: anchor.id, order_index: newOrder }
    dispatch(updateTasks([movedTask]))
    dispatch(markDirty([taskId]))
    const remainDeps = deps.filter(d => !depsToRemove.some(x => x.id === d.id))
    const nextTasks = tasks.map(t => t.id === taskId ? movedTask : t)
    recascade(remainDeps, nextTasks)
  }, [dispatch, tasks, taskById, deps, recascade, draftBusy, readOnly, viewSnapshot, canDragRow, personalRows, inactiveSet, summarySet, assignmentMeta])

  const handleCtxOutdent = useCallback((taskId: string) => {
    setCtxMenu(null)
    const task = tasks.find(t => t.id === taskId)
    if (!canDragRow(taskId) || viewSnapshot || draftBusy || !task || task.is_deleted) return
    const parent = task.parent_id ? taskById.get(task.parent_id) : null
    if (!parent || parent.is_deleted) { setGridNotice('顶层任务无需再提升。'); return }
    if(readOnly) {
      setGridNotice('')
      personalRows?.move({taskIds:[taskId],targetId:parent.id,side:'after'})
      return
    }
    dispatch(labelDraftStep({ label: '提升一级', directTaskIds: [taskId] }))
    setGridNotice('')

    // 升级时删除被升级任务与旧父任务之间的依赖关系
    const depsToRemove = deps.filter(d =>
      (d.from_task_id === taskId && d.to_task_id === parent.id) ||
      (d.from_task_id === parent.id && d.to_task_id === taskId)
    )
    for (const dep of depsToRemove) dispatch(removeDependency(dep.id))

    const siblingsAfterParent = tasks
      .filter(t => t.parent_id === parent.parent_id && t.order_index > parent.order_index)
    const shifted = siblingsAfterParent.map(s => ({ ...s, order_index: s.order_index + 1 }))
    const updated = { ...task, parent_id: parent.parent_id, order_index: parent.order_index + 1 }
    const allUpdates = [updated, ...shifted]
    dispatch(updateTasks(allUpdates))
    dispatch(markDirty([taskId, ...shifted.map(s => s.id)]))
    const remainDeps = deps.filter(d => !depsToRemove.some(x => x.id === d.id))
    const nextTasks = tasks.map(t => {
      const u = allUpdates.find(x => x.id === t.id)
      return u ?? t
    })
    recascade(remainDeps, nextTasks)
  }, [dispatch, tasks, taskById, deps, recascade, draftBusy, readOnly, viewSnapshot, canDragRow, personalRows])

  const handleCtxRemoveAllDeps = useCallback((taskId: string) => {
    setCtxMenu(null)
    const taskDeps = deps.filter(d => d.from_task_id === taskId || d.to_task_id === taskId)
    removeDependenciesAndCollapse(taskDeps.map(d => d.id))
  }, [deps, removeDependenciesAndCollapse])

  const handleCtxToggleAutoSchedule = useCallback((taskId: string) => {
    setCtxMenu(null)
    const t = tasks.find(x => x.id === taskId)
    if (!t) return
    const next = t.auto_schedule === false  // 当前手动 → 改自动；当前自动 → 改手动
    const updated = buildAutoScheduleTask(t, next, deps, tasks)
    dispatch(updateTasks([updated]))
    dispatch(markDirty([taskId]))
    // 从手动切回自动：跑级联 + anchor，让任务回到正确位置
    if (next === true) {
      const nextTasks = tasks.map(x => x.id === taskId ? updated : x)
      recascade(deps, nextTasks)
    }
  }, [tasks, deps, dispatch, recascade, buildAutoScheduleTask])

  const toggle = useCallback((id: string) => {
    setExpanded(prev=>({ ...prev, [id]:!(prev[id]??true) }))
  }, [])

  const totalH = (slots.length + Number(showRootActions)) * ROW_H
  const plotHeight = Math.max(totalH + 8, viewport.height)
  const statusMarker = effectiveChartStatusDate && (!todayMarker || appearance.today) ? {
    x: dateToX(new Date(effectiveChartStatusDate)),
    label: fmtStatusLineLabel(effectiveChartStatusDate, !todayMarker && isMinute),
  } : null
  // In ordinary projects today is already the fixed anchor. In tracking
  // projects it is an independent visual guide, never an editable cutoff.
  const calendarToday = appearance.today && !todayMarker && !viewSnapshot && today
    ? dateToX(new Date(today + 'T00:00:00')) : undefined
  const badges = dateBadges(todayMarker ? undefined : statusMarker?.x, todayMarker ? statusMarker?.x : calendarToday, viewport)
  const progressFor = (task: Task) => summaryProgressMap.get(task.id) ?? computeTaskProgress(task, progressAt, progressMode, activeSettings)

  // ── Dynamic panel sizing ─────────────────────────────────────────────────
  const effectivePanelW = panelCollapsed ? 0 : panelW

  // Preserve the legacy browser cache until a saved project layout overrides it.
  const colWidthStorageKey = `gantt-col-widths-${projectId}`
  const [colWidthOverrides, setColWidthOverrides] = useState<Partial<Record<OptionalCol, number>>>(() => {
    if (typeof window === 'undefined') return {}
    try {
      const saved = localStorage.getItem(`gantt-col-widths-${projectId}`)
      if (saved) return JSON.parse(saved) as Partial<Record<OptionalCol, number>>
    } catch { /* ignore */ }
    return {}
  })
  const [colResizeDrag, setColResizeDrag] = useState<{ col: OptionalCol; startX: number; startW: number } | null>(null)
  useEffect(() => {
    if (!colResizeDrag) return
    const onMove = (e: MouseEvent) => {
      const dx = Math.round((e.clientX - colResizeDrag.startX) / scale)
      const newW = Math.max(24, colResizeDrag.startW + dx)
      setColWidthOverrides(p => ({ ...p, [colResizeDrag.col]: newW }))
    }
    const onUp = () => {
      setColResizeDrag(null)
      setColWidthOverrides(p => {
        try { localStorage.setItem(colWidthStorageKey, JSON.stringify(p)) } catch { /* ignore */ }
        return p
      })
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => { window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp) }
  }, [colResizeDrag, colWidthStorageKey, scale])

  // 右折叠时：按内容宽度自动展开左面板列（折叠恢复后回到用户设置）
  const autoFitColWidths = useMemo(() => {
    if (!rightCollapsed) return null
    const isCJK = (c: string) => /[\u3000-\u303f\u3400-\u9fff\uff00-\uffef]/.test(c)
    const measure = (s: string) => {
      let w = 0
      for (const c of s) w += isCJK(c) ? 13 : 7
      return w
    }
    const CELL_PAD = 16
    const HDR_PAD = 40 // 表头含排序/筛选图标
    const headerW = (label: string) => measure(label) + HDR_PAD
    const contentW = (fn: (t: Task) => string) => {
      let m = 0
      for (const t of tasks) m = Math.max(m, measure(fn(t)))
      return m + CELL_PAD
    }
    return {
      slack: 110, freeSlack: 110, baselineStart: 140, baselineFinish: 140, baselineDuration: 140,
      name:       Math.max(MIN_NAME_W, headerW('任务名称'), contentW(t => t.name ?? '') + 32),
      assigned: Math.max(headerW('分配'),contentW(assignedLabel)),
      pct:        Math.max(headerW('完成'),     contentW(t => `${Math.round(t.percent_done ?? 0)}%`)),
      duration:   Math.max(headerW('持续时间'), contentW(durationLabel)),
      start:      Math.max(headerW('开始时间'), contentW(t => isMinute || hasHourBoundary(t)
        ? (t.start_date ?? '').slice(0, 16).replace('T', ' ')
        : (t.start_date ?? '').split('T')[0])),
      end:        Math.max(headerW('完成时间'), contentW(t => isMinute || hasHourBoundary(t)
        ? (t.end_date ?? '').slice(0, 16).replace('T', ' ')
        : (t.end_date ?? '').split('T')[0])),
      pred:       Math.max(headerW('前置'), numberW),
      succ:       Math.max(headerW('后继'), numberW),
      lag:        headerW('延迟'),
      taskType:   Math.max(headerW('任务类型'), contentW(t => t.auto_schedule === false ? '手动' : '自动')),
      ctype:      Math.max(headerW('限制类型'), contentW(t => t.auto_schedule === false ? '' : (t.constraint_type ?? 'asap'))),
      cdate:      Math.max(headerW('限制日期'), contentW(t => t.auto_schedule === false ? '' : (t.constraint_date ?? '').slice(0,hasHourTime(t.constraint_date) ? 16 : 10))),
      ddate:      Math.max(headerW('截止日期'), contentW(t => (t.deadline ?? '').slice(0,hasHourTime(t.deadline) ? 16 : 10))),
      status:     Math.max(headerW('状态'),     contentW(t => t.status ?? '')),
      inactive:   Math.max(headerW('无效'),     contentW(t => t.inactive ? '是' : '否')),
    } as Record<OptionalCol | 'name', number>
  }, [rightCollapsed, tasks, assignedLabel, numberW, isMinute, durationLabel])

  // Right columns: only include visible optional columns
  const RIGHT_COL_BASES = useMemo(() =>
    OPTIONAL_COL_META.filter(c => visibleCols.includes(c.key)).map(c =>
      Math.max(['start', 'end', 'cdate', 'ddate'].includes(c.key) ? (isMinute && ['start', 'end'].includes(c.key) ? 128 : 88) : 0,
        autoFitColWidths ? autoFitColWidths[c.key] : (colWidthOverrides[c.key] ?? c.width))
    ),
    [visibleCols, colWidthOverrides, autoFitColWidths, isMinute])
  const RIGHT_COLS_TOTAL = RIGHT_COL_BASES.reduce((a, b) => a + b, 0)
  const rightColWidths = RIGHT_COL_BASES
  const actionWidth = 38
  // Share the original fixed-column space so existing layouts keep their splitter position.
  const nameColW = autoFitColWidths ? autoFitColWidths.name + actionWidth : Math.max(MIN_NAME_W, nameW - (numberW - COL_NUM))
  const leftNaturalW = numberW + nameColW + RIGHT_COLS_TOTAL
  const leftInnerW = Math.max(leftNaturalW, effectivePanelW)
  // Map visible column keys to their computed widths
  const visibleColWidths = useMemo(() => {
    const map: Record<OptionalCol, number> = { assigned:0, pct: 0, duration: 0, start: 0, end: 0, pred: 0, succ: 0, lag: 0, taskType: 0, ctype: 0, cdate: 0, ddate: 0, status: 0, inactive: 0, slack: 0, freeSlack: 0, baselineStart: 0, baselineFinish: 0, baselineDuration: 0 }
    const visibleKeys = OPTIONAL_COL_META.filter(c => visibleCols.includes(c.key)).map(c => c.key)
    visibleKeys.forEach((k, i) => { map[k] = rightColWidths[i] ?? 0 })
    return map
  }, [visibleCols, rightColWidths])
  const colPctW    = visibleColWidths.pct
  const colDurW    = visibleColWidths.duration
  const colStartW  = visibleColWidths.start
  const colEndW    = visibleColWidths.end
  const colPredW   = visibleColWidths.pred
  const colSuccW   = visibleColWidths.succ
  const colLagW    = visibleColWidths.lag
  const colTaskTypeW = visibleColWidths.taskType
  const colCtypeW  = visibleColWidths.ctype
  const colCdateW  = visibleColWidths.cdate
  const colDDateW  = visibleColWidths.ddate
  const colStatusW = visibleColWidths.status
  const colInactiveW = visibleColWidths.inactive

  // ── Distinct values per filterable column (for filter dropdowns) ─────────
  const distinctValues = useMemo(() => {
    if (!colDropdown) return {} as Record<OptionalCol, string[]>
    const fmt = (s: string | null | undefined) => (s ?? '').split('T')[0]
    const pred = (t: Task) => (dependencyIndex.incoming.get(t.id)?.length ?? 0) > 0 ? '有' : '无'
    const succ = (t: Task) => (dependencyIndex.outgoing.get(t.id)?.length ?? 0) > 0 ? '有' : '无'
    const sdForStatus = statusDateObj
    const byIdForStatus = new Map(tasks.map(x => [x.id, x] as const))
    const hasBaseline = !!statusBaseline
    const statusCtx = { allTasks: tasks, deps, planBaseline: statusBaseline, summaryProgress: summaryProgressMap, settings: activeSettings, progressMode, isMinute }
    const statusValue = (t: Task): string => {
      const st = computeTaskStatus(byIdForStatus.get(t.id) ?? t, sdForStatus, statusCtx).status
      const isNewTask = hasBaseline && !baselineTaskMap.has(t.id)
      if (isNewTask && (st === 'notstarted' || st === 'started' || st === 'completed')) return `new:${st}`
      return st
    }
    const builder: Record<OptionalCol, (t: Task) => string> = {
      assigned: assignedLabel,
      pct:        t => String(summaryProgressMap.get(t.id) ?? computeTaskProgress(t, progressAt, progressMode, activeSettings)),
      duration:   durationKey,
      start:      t => fmt(t.start_date),
      end:        t => fmt(t.end_date),
      pred,
      succ,
      lag:        t => {
        const d = dependencyIndex.incoming.get(t.id)?.[0]
        return d ? String(d.lag ?? 0) : ''
      },
      taskType:   t => t.auto_schedule === false ? '手动' : '自动',
      ctype:      t => t.auto_schedule === false ? '' : (t.constraint_type ?? 'asap'),
      cdate:      t => t.auto_schedule === false ? '' : fmt(t.constraint_date),
      ddate:      t => fmt(t.deadline),
      status:     statusValue,
      inactive:   t => t.inactive ? '是' : '否',
      slack: t => metricText(t, 'slack'), freeSlack: t => metricText(t, 'freeSlack'), baselineStart: t => metricText(t, 'baselineStart'),
      baselineFinish: t => metricText(t, 'baselineFinish'), baselineDuration: t => metricText(t, 'baselineDuration'),
    }
    const out = {} as Record<OptionalCol, string[]>
    ;[colDropdown].forEach(k => {
      const s = new Set<string>()
      tasks.forEach(t => s.add(builder[k](t)))
      out[k] = [...s].sort()
    })
    return out
  }, [activeSettings, tasks, deps, effectiveChartStatusDate, statusDateObj, progressAt, summaryProgressMap, progressMode, statusBaseline, baselineTaskMap, isMinute, metricText, metricValue, taskById, dependencyIndex, colDropdown, assignedLabel, durationKey])

  const colDisplayLabel = useCallback((k: OptionalCol, v: string): string => {
    if (v === '') return '（空）'
    if (k === 'duration') return ganttDurationLabel(Number(v),durationConfig)
    if (k === 'ctype') return CONSTRAINT_TYPES.find(c => c.value === v)?.label ?? v
    if (k === 'status') {
      if (v.startsWith('new:')) {
        const base = v.slice(4)
        return `新任务，${STATUS_META[base as keyof typeof STATUS_META]?.label ?? base}`
      }
      return STATUS_META[v as keyof typeof STATUS_META]?.label ?? v
    }
    return v
  }, [durationConfig])

  const renderColHeader = (colKey: OptionalCol, label: string, width: number) => {
    if (width <= 0) return null
    const sortActive = sortCol === colKey
    const filterSet  = colFilters[colKey]
    const hasFilter  = !!filterSet && filterSet.size > 0
    const values     = distinctValues[colKey] ?? []
    const isDragging = draggedCol === colKey
    const isDragOver = dragOverCol === colKey && draggedCol !== null && draggedCol !== colKey
    return (
      <div style={{ width, position: 'relative', order: colOrderOf(colKey),
                    opacity: isDragging ? 0.4 : 1,
                    boxShadow: isDragOver ? 'inset 3px 0 0 #3b82f6' : undefined }}
           draggable={!readOnly}
           onDragStart={e => {
             setDraggedCol(colKey)
             e.dataTransfer.effectAllowed = 'move'
             try { e.dataTransfer.setData('text/plain', colKey) } catch { /* ignore */ }
           }}
           onDragEnd={() => { setDraggedCol(null); setDragOverCol(null) }}
           onDragEnter={e => { if (draggedCol && draggedCol !== colKey) { e.preventDefault(); setDragOverCol(colKey) } }}
           onDragOver={e => { if (draggedCol && draggedCol !== colKey) { e.preventDefault(); e.dataTransfer.dropEffect = 'move' } }}
           onDragLeave={() => { if (dragOverCol === colKey) setDragOverCol(null) }}
           onDrop={e => {
             e.preventDefault()
             if (draggedCol) handleColReorder(draggedCol, colKey)
             setDraggedCol(null); setDragOverCol(null)
           }}
           className="h-full flex items-center px-1 border-r border-gray-200 flex-none overflow-visible select-none cursor-grab active:cursor-grabbing">
        {width >= 24 && (
          <div className="flex items-center w-full gap-0.5">
            <span className={'text-[11px] truncate flex-1'+(allowCascade?' cursor-pointer':'')}
                  onClick={e => { e.stopPropagation(); toggleSort(colKey) }}
                  title={allowCascade?'点击排序，拖动表头可调整列顺序':'级联排序需要 Advanced 或更高版本'}>{label}</span>
            <button type="button" className="flex-none p-0.5 hover:bg-gray-200 rounded cursor-pointer"
                    onClick={e => { e.stopPropagation(); toggleSort(colKey) }}
                    disabled={!allowCascade} title={allowCascade?'排序':'级联排序需要 Advanced 或更高版本'}>
              <svg width="8" height="10" viewBox="0 0 8 10">
                <path d="M4 0 L7 4 L1 4 Z" fill={sortActive && sortDir === 'asc' ? '#2563eb' : '#cbd5e1'} />
                <path d="M4 10 L7 6 L1 6 Z" fill={sortActive && sortDir === 'desc' ? '#2563eb' : '#cbd5e1'} />
              </svg>
            </button>
            <button type="button" className="flex-none p-0.5 hover:bg-gray-200 rounded cursor-pointer"
                    onClick={e => { e.stopPropagation(); setColDropdown(colDropdown === colKey ? null : colKey) }}
                    title="筛选">
              <svg width="10" height="10" viewBox="0 0 10 10">
                <path d="M0.5 1 H9.5 L6 5 V9 L4 9 V5 Z" fill={hasFilter ? '#f97316' : '#94a3b8'} />
              </svg>
            </button>
          </div>
        )}
        {/* 列宽拖动手柄 */}
        <div
          className="group/colresize"
          style={{ position: 'absolute', right: -3, top: 0, width: 7, height: '100%', cursor: 'col-resize', zIndex: 3 }}
          onMouseDown={e => { e.preventDefault(); e.stopPropagation(); setColResizeDrag({ col: colKey, startX: e.clientX, startW: width }) }}
          onClick={e => e.stopPropagation()}
        >
          <div className="absolute left-1/2 top-1/4 -translate-x-1/2 w-[2px] h-1/2 rounded bg-transparent group-hover/colresize:bg-blue-400 transition-colors" />
        </div>
        {colDropdown === colKey && (
          <div ref={colDropdownRef}
               className="absolute top-full right-0 z-50 bg-white border border-gray-300 rounded shadow-lg py-1 min-w-[140px] max-h-[300px] overflow-y-auto"
               onClick={e => e.stopPropagation()}>
            <div className="px-2 py-1 text-[11px] text-gray-500 border-b border-gray-100 flex items-center justify-between">
              <span>筛选</span>
              {hasFilter && (
                <button className="text-[10px] text-blue-600 hover:underline"
                        onClick={() => { setColFilters(p => { const n = { ...p }; delete n[colKey]; return n }) }}>清除</button>
              )}
            </div>
            <div className="px-2 py-1 text-[11px] cursor-pointer hover:bg-blue-50 flex items-center gap-1"
                 onClick={() => {
                   setColFilters(p => {
                     const all = new Set(values)
                     return { ...p, [colKey]: (filterSet && filterSet.size === values.length) ? new Set<string>() : all }
                   })
                 }}>
              <input type="checkbox" readOnly className="pointer-events-none"
                     checked={!!filterSet && filterSet.size === values.length} />
              <span>全选</span>
            </div>
            {values.map(v => {
              const checked = !filterSet || filterSet.has(v)
              return (
                <div key={v}
                     className="px-2 py-1 text-[11px] cursor-pointer hover:bg-blue-50 flex items-center gap-1 truncate"
                     onClick={() => {
                       setColFilters(p => {
                         const cur = p[colKey] ? new Set(p[colKey]) : new Set(values)
                         if (cur.has(v)) cur.delete(v); else cur.add(v)
                         return { ...p, [colKey]: cur }
                       })
                     }}>
                  <input type="checkbox" readOnly className="pointer-events-none" checked={checked} />
                  <span className="truncate">{colDisplayLabel(colKey, v)}</span>
                </div>
              )
            })}
          </div>
        )}
      </div>
    )
  }

  const gridColumns = useMemo(() => ['name', ...visibleCols] as (OptionalCol | 'name')[], [visibleCols])
  useEffect(() => {
    if (!exportRowsRef) return
    exportRowsRef.current = peek && includedTaskIds ? gridRowIds.filter(id => includedTaskIds.has(id)) : gridRowIds
    return () => { exportRowsRef.current = [] }
  }, [exportRowsRef, gridRowIds, includedTaskIds, peek])
  const selectedRect = selectedCell ? gridSelectionRect(gridRowIds, gridColumns, selectedCell, cellRangeEnd ?? selectedCell) : null
  const handleCellRangeStart = (e: React.MouseEvent) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('input,textarea,select,button,[contenteditable=true]')) return
    cellRangeClickHandled.current = false
    const element = (e.target as HTMLElement).closest<HTMLElement>('[data-task-cell]')
    const col = element?.dataset.col as OptionalCol | 'name' | undefined
    // Let the name cell handle row selection and renaming.
    if (col === 'name') return
    if (!element?.dataset.taskCell || !col || !['duration', 'start', 'end', 'cdate', 'ddate'].includes(col) || e.ctrlKey || e.metaKey) {
      setCellRangeEnd(null); return
    }
    e.preventDefault()
    leftRef.current?.focus({ preventScroll: true })
    const cell = { taskId: element.dataset.taskCell, col }
    const anchor = e.shiftKey && selectedCell && gridRowIds.includes(selectedCell.taskId) && gridColumns.includes(selectedCell.col) ? selectedCell : cell
    setSelectedCell(anchor); setCellRangeEnd(cell)
    cellRangeDrag.current = { anchor, moved: e.shiftKey }
  }
  const handleCellRangeMove = (e: React.MouseEvent) => {
    const gesture = cellRangeDrag.current
    if (!gesture || e.buttons !== 1) return
    const element = (e.target as HTMLElement).closest<HTMLElement>('[data-task-cell]')
    const col = element?.dataset.col as OptionalCol | 'name' | undefined
    if (!element?.dataset.taskCell || !col || !gridColumns.includes(col)) return
    if (element.dataset.taskCell !== gesture.anchor.taskId || col !== gesture.anchor.col) gesture.moved = true
    if (gesture.moved) { e.preventDefault(); setCellRangeEnd({ taskId: element.dataset.taskCell, col }) }
  }
  const beginCellEditing = useCallback((cell: { taskId: string; col: OptionalCol | 'name' }) => {
    if (readOnly) return
    const task = tasks.find(t => t.id === cell.taskId)
    if (!task) return
    if (!gridCellEditable(task, cell.col, tasks, deps, scheduleOptions)) {
      if (cell.col === 'start' || cell.col === 'end') setGridNotice(tasks.some(t => !t.is_deleted && t.parent_id === task.id)
        ? '摘要任务的日期由子任务汇总，请修改子任务日期。'
        : `${cell.col === 'start' ? '开始' : '完成'}日期由前置依赖决定，可调整前置关系或切换为手动排程后修改。`)
      return
    }
    setGridNotice('')
    cancelEditorRef.current = false
    cellCommittedRef.current = false
    if (cell.col === 'name') { nameCommittedRef.current = false; setEditId(task.id); setEditName(task.name) }
    else if (['duration', 'start', 'end'].includes(cell.col)) {
      const field = cell.col === 'start' ? 'start_date' : cell.col === 'end' ? 'end_date' : cell.col as 'duration'
      setCellEdit(field === 'duration'
        ? {taskId:task.id, field, ...durationEntry(durationText(task),durationConfig)}
        : {taskId:task.id, field, value:(task[field] ?? '').slice(0, isMinute || hasHourBoundary(task) ? 16 : 10)})
    } else if (cell.col === 'pred' || cell.col === 'succ') {
      const el = leftRef.current?.querySelector<HTMLElement>(`[data-task-cell="${cell.taskId}"][data-col="${cell.col}"]`)
      const rect = el?.getBoundingClientRect()
      if (rect) {
        const popup = { taskId: task.id, x: rect.left, y: Math.min(rect.bottom, window.innerHeight - 330) }
        if (cell.col === 'pred') { setPredPopup(popup) }
        else { setSuccPopup(popup) }
      }
    } else if (cell.col === 'inactive') handleTaskFieldChange(task.id, { inactive: !task.inactive })
    else setActiveEditor({ taskId: task.id, col: cell.col })
  }, [scheduleOptions, durationText, durationConfig, tasks, deps, isMinute, readOnly, handleTaskFieldChange])

  const handleGridFillDown = () => {
    if (readOnly || !selectedCell) return
    try {
      const contextRows = displayRows.filter(row => row.contextOnly).map(row => row.task.id)
      const next = applyGridFillDown(tasks, deps, gridRowIds, gridColumns, selectedCell, cellRangeEnd, isMinute, contextRows, scheduleOptions)
      const diff = buildSaveDiff(tasks, deps, next.tasks, next.dependencies)
      if (!diff.tasksToUpdate.length && !diff.depsToUpdate.length) {
        setGridError(''); setGridNotice('选区下方已与首行相同，无需重复填充。'); return
      }
      const original = new Map(tasks.map(task => [task.id, task]))
      const manualCount = next.tasks.filter(task => original.get(task.id)?.auto_schedule !== false && task.auto_schedule === false).length
      dispatch(labelDraftStep({ label: '向下填充单元格', directTaskIds: next.editedIds }))
      dispatch(setTasks(next))
      dispatch(markDirty(next.editedIds))
      for (const taskId of next.editedIds) dispatch(setEditDescription({ taskId, description: '向下填充表格数据' }))
      setSelectedCell({ ...next.selection.start, col: next.selection.start.col as OptionalCol | 'name' })
      setCellRangeEnd({ ...next.selection.end, col: next.selection.end.col as OptionalCol | 'name' })
      setGridError('')
      setGridNotice(`已将选区首行向下填充，可一步撤销。${manualCount ? `${manualCount} 个自动排程任务已按填充日期转为手动排程。` : ''}`)
    } catch (err) { setGridNotice(''); setGridError(err instanceof Error ? err.message : String(err)) }
  }
  const handleGridKey = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).closest('[data-group-add],.task-outline-number')) return
    if (!selectedCell || e.nativeEvent.isComposing || e.keyCode === 229 || (e.target as HTMLElement).closest('button')) return
    const editing = !!(editId || cellEdit || activeEditor)
    if (drag || connect || statusDateDrag || depDrag || rowDrag) return
    if (!editing && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'd') {
      e.preventDefault(); e.stopPropagation(); handleGridFillDown(); return
    }
    if (e.key === 'Escape') {
      // With no editor or range to dismiss, Esc can leave in-page fullscreen.
      if (!editing && !cellRangeEnd && !gridError && !cellRangeDrag.current && e.currentTarget.closest('[data-project-fullscreen]')) return
      e.preventDefault(); e.stopPropagation()
      cancelEditorRef.current = true; cellCommittedRef.current = true; nameCommittedRef.current = true
      setEditId(null); setCellEdit(null); setActiveEditor(null); setGridError('')
      cellRangeDrag.current = null; setCellRangeEnd(null)
      requestAnimationFrame(() => leftRef.current?.focus({ preventScroll: true }))
      return
    }
    if (!editing && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const task = taskById.get(selectedCell.taskId)
      if (!task || !gridRowIds.includes(task.id)) return
      if (e.shiftKey && e.key === 'Enter') {
        e.preventDefault(); e.stopPropagation()
        if (onCollaborate && !summarySet.has(task.id)) onCollaborate(task.id)
        else if (readOnly || viewSnapshot) setDetailTask(task)
        else if (!draftBusy && !e.repeat) handleCtxEdit(task.id)
        return
      }
      if (!e.shiftKey && (e.key === 'Enter' || e.key === 'F2' || e.key === ' ')) {
        e.preventDefault(); e.stopPropagation()
        if (!draftBusy && !viewSnapshot) beginCellEditing(selectedCell)
        return
      }
      // Only a single focused name handles hierarchy commands. Other cells and
      // existing ranges retain spreadsheet-style Shift + arrow selection.
      if (e.shiftKey && selectedCell.col === 'name' && !cellRangeEnd && selectedIds.length <= 1) {
        if (summarySet.has(task.id) && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
          e.preventDefault(); e.stopPropagation()
          setExpanded(prev => ({ ...prev, [task.id]: e.key === 'ArrowDown' }))
          return
        }
        if (canDragRow(task.id) && !viewSnapshot && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
          e.preventDefault(); e.stopPropagation()
          if (draftBusy || e.repeat) return
          if (workspaceFiltered || chartFiltered || (sortCol && sortDir)) {
            setGridNotice('调整层级前，请先清除筛选和列排序。')
          } else if (e.key === 'ArrowRight') handleCtxIndent(task.id)
          else handleCtxOutdent(task.id)
          return
        }
      }
    }
    const tab = e.key === 'Tab'
    const enter = e.key === 'Enter'
    const arrow = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)
    if (!editing && arrow && e.shiftKey && (e.ctrlKey || e.metaKey)) {
      e.preventDefault(); e.stopPropagation()
      const cursor = cellRangeEnd ?? selectedCell
      const next = { taskId: e.key === 'ArrowUp' ? gridRowIds[0] : e.key === 'ArrowDown' ? gridRowIds.at(-1)! : cursor.taskId,
        col: e.key === 'ArrowLeft' ? gridColumns[0] : e.key === 'ArrowRight' ? gridColumns.at(-1)! : cursor.col }
      setCellRangeEnd(next)
      revealCell(next)
      return
    }
    if ((!tab && !enter && !arrow) || (editing && arrow) || e.ctrlKey || e.metaKey || e.altKey) return
    e.preventDefault(); e.stopPropagation()
    const dateInput = (e.target as HTMLElement).closest('[data-date-editor]')?.querySelector<HTMLInputElement>('input[type="text"]')
    const dateTask = tasks.find(task => task.id === selectedCell.taskId)
    const referenceDate = cellEdit?.field === 'end_date' ? dateTask?.end_date : selectedCell.col === 'cdate' ? dateTask?.constraint_date : selectedCell.col === 'ddate' ? dateTask?.deadline : dateTask?.start_date
    const parsedDate = dateInput ? (dateInput.value.trim() ? parseDateInput(dateInput.value, cellEdit ? isMinute || !!dateTask && hasHourBoundary(dateTask) : hasHourTime(referenceDate), Number(referenceDate?.slice(0, 4)) || new Date().getFullYear(), referenceDate) : '') : undefined
    if (dateInput && (parsedDate == null || (!parsedDate && cellEdit))) { setGridError('日期无效，请输入年-月-日，例如 26-11-04'); return }
    if (editId) void commitName()
    if (cellEdit) void commitCellEdit(parsedDate ?? undefined)
    if (activeEditor) { (e.target as HTMLElement).blur(); setActiveEditor(null) }
    const cursor = e.shiftKey && arrow && !editing ? cellRangeEnd ?? selectedCell : selectedCell
    let row = displayRows.findIndex(r => r.task.id === cursor.taskId)
    let col = gridColumns.indexOf(cursor.col)
    const direction = e.shiftKey ? -1 : 1
    const total = displayRows.length * gridColumns.length
    for (let tries = 0; tries < total; tries++) {
      if (enter || e.key === 'ArrowDown' || e.key === 'ArrowUp') row += enter ? direction : e.key === 'ArrowDown' ? 1 : -1
      else col += tab ? direction : e.key === 'ArrowRight' ? 1 : -1
      if (col >= gridColumns.length) { col = 0; row++ }
      if (col < 0) { col = gridColumns.length - 1; row-- }
      if (row < 0 || row >= displayRows.length) { leftRef.current?.focus({ preventScroll: true }); return }
      const task = displayRows[row].task
      if (tab && !gridCellEditable(task, gridColumns[col], tasks, deps, scheduleOptions)) continue
      const next = { taskId: task.id, col: gridColumns[col] }
      if (e.shiftKey && arrow && !editing) setCellRangeEnd(next)
      else { setSelectedCell(next); setCellRangeEnd(null) }
      dispatch(setSelectedIds([task.id])); selectionAnchor.current = task.id
      requestAnimationFrame(() => {
        leftRef.current?.focus({ preventScroll: true })
        revealCell(next)
      })
      return
    }
  }
  const handleGridCopy = (e: React.ClipboardEvent) => {
    if (!selectedRect || (e.target as HTMLElement).closest('input,textarea,select,[contenteditable=true]')) return
    const byId = new Map(tasks.map(task => [task.id, task]))
    const rows = gridRowIds.slice(selectedRect.top, selectedRect.bottom + 1).map(id =>
      gridColumns.slice(selectedRect.left, selectedRect.right + 1).map(col => {
        const task = byId.get(id)!
        if (col === 'name') return task.name
        if (col === 'start' || col === 'end') return formatDateDisplay(col === 'start' ? task.start_date : task.end_date, isMinute || hasHourBoundary(task))
        const summary = summarySet.has(id), incoming = dependencyIndex.incoming.get(id) ?? []
        // Copy uses the complete plan, including rows not mounted in the DOM.
        switch (col) {
          case 'assigned': return assignedLabel(task)
          case 'duration': return durationLabel(task)
          case 'pct': return `${summaryProgressMap.get(id) ?? (summary ? 0 : computeTaskProgress(task, progressAt, progressMode, activeSettings))}%`
          case 'pred': case 'succ': return summary ? '—' : (col === 'pred' ? incoming : dependencyIndex.outgoing.get(id) ?? [])
            .map(dep => wbsMap.get(col === 'pred' ? dep.from_task_id : dep.to_task_id)).filter(Boolean).join(',')
          case 'lag': return summary || !incoming.length ? '—' : String(depLagToInput(incoming[0].lag))
          case 'taskType': return summary ? '—' : task.auto_schedule === false ? '手动' : '自动'
          case 'ctype': return summary || task.auto_schedule === false ? '—' : CONSTRAINT_TYPES.find(c => c.value === (task.constraint_type || DEFAULT_CONSTRAINT_TYPE))?.label ?? ''
          case 'cdate': return summary || task.auto_schedule === false || !CONSTRAINT_TYPES.find(c => c.value === (task.constraint_type || DEFAULT_CONSTRAINT_TYPE))?.needsDate ? '—' : formatDateDisplay(task.constraint_date, hasHourTime(task.constraint_date))
          case 'ddate': return summary || !task.deadline ? '—' : formatDateDisplay(task.deadline, hasHourTime(task.deadline))
          case 'inactive': return task.inactive ? '是' : '否'
          case 'slack': case 'freeSlack': case 'baselineStart': case 'baselineFinish': case 'baselineDuration': return metricText(task, col)
          case 'status': {
            const { status } = computeTaskStatus(task, statusDateObj,
              { allTasks: tasks, deps, planBaseline: statusBaseline, summaryProgress: summaryProgressMap, settings: activeSettings, progressMode, seqMap: wbsMap, isMinute })
            const prefix = statusBaseline && !baselineTaskMap.has(id) ? '新任务，' : ''
            const delta = baselineTaskMap.has(id) ? taskScheduleVariance(task, baselineTaskMap.get(id)!).finish : null
            return `${prefix}${STATUS_META[status].label}${delta ? ` ${formatBaselineDuration(delta, isMinute, true)}` : ''}`
          }
        }
      }))
    e.preventDefault(); e.stopPropagation()
    e.clipboardData.setData('text/plain', serializeClipboardGrid(rows))
    setGridNotice(`已复制 ${rows.length} 行 × ${rows[0].length} 列，可粘贴到 Excel 或任务表格。`)
  }
  const handleGridPaste = (e: React.ClipboardEvent) => {
    if (readOnly || !selectedCell) return
    const text = e.clipboardData.getData('text/plain')
    const inputCell = (e.target as HTMLElement).closest<HTMLElement>('[data-task-cell]')
    if ((e.target as HTMLElement).closest('input,textarea,select,[contenteditable=true]')
      && !(inputCell && ['duration', 'start', 'end', 'cdate', 'ddate'].includes(inputCell.dataset.col ?? '') && /[\t\r\n]/.test(text.trimEnd()))) return
    if (!text) return
    e.preventDefault(); e.stopPropagation()
    try {
      const next = applyGridPaste(tasks, deps, gridRowIds, gridColumns, selectedCell, text, isMinute, cellRangeEnd, scheduleOptions)
      const original = new Map(tasks.map(task => [task.id, task]))
      const manualCount = next.tasks.filter(task => original.get(task.id)?.auto_schedule !== false && task.auto_schedule === false).length
      cellCommittedRef.current = true; cancelEditorRef.current = true
      setCellEdit(null); setActiveEditor(null)
      dispatch(labelDraftStep({ label: '粘贴单元格区域', directTaskIds: next.editedIds }))
      dispatch(setTasks(next))
      setSelectedCell({ ...next.selection.start, col: next.selection.start.col as OptionalCol | 'name' })
      setCellRangeEnd({ ...next.selection.end, col: next.selection.end.col as OptionalCol | 'name' })
      dispatch(markDirty(next.editedIds))
      for (const taskId of next.editedIds) dispatch(setEditDescription({ taskId, description: '粘贴表格数据' }))
      setGridError('')
      setGridNotice(manualCount ? `已按粘贴日期更新，${manualCount} 个自动排程任务已转为手动排程，可一步撤销。` : '已粘贴单元格，可一步撤销。')
    } catch (err) { setGridNotice(''); setGridError(err instanceof Error ? err.message : String(err)) }
  }

  useEffect(() => {
    if (!timelineRequest || !rightRef.current) return
    const { kind } = timelineRequest
    if (kind === 'status') {
      if (!effectiveChartStatusDate) return
      const target = new Date(effectiveChartStatusDate)
      syncTimelineScrollLeft(Math.max(0, dateToX(target) - rightRef.current.clientWidth / 2))
      return
    }
    const candidates = tasks.filter(t => !t.is_deleted && (kind === 'all' || (kind === 'tasks' ? timelineRequest.taskIds?.includes(t.id) : selectedIds.includes(t.id))))
    const datedTasks = showComparison || diffFilter ? [...candidates, ...candidates.flatMap(t => comparisonMap.get(t.id) ? [comparisonMap.get(t.id)!] : [])] : candidates
    const starts = datedTasks.flatMap(t => t.start_date ? [new Date(t.start_date).getTime()] : []).filter(Number.isFinite)
    const ends = datedTasks.flatMap(t => t.end_date ? [new Date(t.end_date).getTime()] : []).filter(Number.isFinite)
    if (!starts.length || !ends.length) return
    const min = Math.min(...starts), max = Math.max(...ends)
    const width = Math.max(160, rightRef.current.clientWidth - 80)
    const days = Math.max(isMinute ? 30 / 1440 : 1, (max - min) / 86400000)
    let scale = Math.max(0.1, Math.min(isMinute ? 2880 : 56, width / days))
    let center = (min + max) / 2
    if (workAxis && scale < 240) {
      const from = workAxis.column(civilOffset(new Date(min), originDay))
      const to = workAxis.column(civilOffset(new Date(max), originDay))
      const fitDays = Math.min(isMinute ? 239 : 56, width / Math.max(1, to - from))
      if (fitDays >= 14) {
        scale = fitDays
        center = addDays(origin, workAxis.offset((from + to) / 2)).getTime()
      }
    }
    if (kind === 'selection') {
      setExpanded(prev => ({ ...prev, ...Object.fromEntries(tasks.filter(t => selectedIds.some(id => getDescendantIds(t.id, tasks).includes(id))).map(t => [t.id, true])) }))
    }
    // Center only after the new scale has committed. Otherwise the generic
    // zoom effect could rescale an already-centered scroll position twice.
    scale = clampTimelineZoom(scale)
    if (scale !== colW && onColWChange) {
      pendingTimelineCenter.current = center
      onColWChange(scale)
      return
    }
    const frame = requestAnimationFrame(() => {
      syncTimelineScrollLeft(Math.max(0, dateToX(new Date(center)) - (rightRef.current?.clientWidth ?? 600) / 2))
    })
    return () => cancelAnimationFrame(frame)
  }, [timelineRequest]) // explicit navigation only; editing does not move the viewport

  useEffect(() => {
    function centerTime() {
      const el = rightRef.current
      const left = preciseLeft.current?.actual === el?.scrollLeft && preciseLeft.current
        ? preciseLeft.current.target : el?.scrollLeft ?? 0
      const column = (left + (el?.clientWidth ?? 0) / 2) / colW
      if (axis) return addDays(origin, axis.offset(column)).getTime()
      return isMinute ? origin.getTime() + column * 86400000 : addDays(origin, column).getTime()
    }
    onCaptureReady?.(() => ({
      expanded, filters: Object.fromEntries(Object.entries(colFilters).map(([key, values]) => [key, [...values!]])),
      sortCol: preferredCol, sortDir: preferredDir, widths: colWidthOverrides, nameWidth: nameW - FORMER_SELECTION_WIDTH, panelWidth: panelW,
      panelCollapsed, rightCollapsed,
      centerTime: centerTime(),
      scrollTop: leftRef.current?.scrollTop ?? 0,
    }))
    return () => onCaptureReady?.(null)
  }, [onCaptureReady, expanded, colFilters, preferredCol, preferredDir, colWidthOverrides, nameW, panelW, panelCollapsed, rightCollapsed, origin, colW, isMinute, axis])

  useEffect(() => {
    if (!viewRestore) return
    // Restore geometry without transitions before calculating the viewport center.
    setRestoringView(true)
    const view = viewRestore.state
    setExpanded(view.expanded)
    const validKeys = new Set(OPTIONAL_COL_META.map(c => c.key))
    setColFilters(Object.fromEntries(Object.entries(view.filters).filter(([k]) => validKeys.has(k as OptionalCol)).map(([k, v]) => [k, new Set(v)])))
    setSortCol(validKeys.has(view.sortCol as OptionalCol) ? view.sortCol as OptionalCol : null)
    setSortDir(view.sortDir)
    setColWidthOverrides(Object.fromEntries(Object.entries(view.widths).filter(([k]) => validKeys.has(k as OptionalCol))))
    setNameW(Math.max(MIN_NAME_W, view.nameWidth + FORMER_SELECTION_WIDTH))
    setPanelW(Math.max(200, view.panelWidth))
    prevPanelW.current = Math.max(200, view.panelWidth)
    setPanelCollapsed(view.panelCollapsed); setRightCollapsed(view.rightCollapsed)
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        syncTimelineScrollLeft(Math.max(0, dateToX(new Date(view.centerTime)) - (rightRef.current?.clientWidth ?? 0) / 2))
        if (leftRef.current) leftRef.current.scrollTop = view.scrollTop
        if (rightRef.current) rightRef.current.scrollTop = view.scrollTop
        setRestoringView(false)
      })
    })
    return () => cancelAnimationFrame(frame)
  }, [viewRestore])

  useEffect(() => {
    const cancelGesture = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      setDrag(null); setConnect(null); setDepDrag(null); setRowDrag(null); setDropIdx(null)
      setStatusDateDrag(null); setPreviewMap({}); setPreviewStatusDate(null)
      pendingPreview.current = null; pendingStatusPreview.current = null
      if (throttleTimer.current) { clearTimeout(throttleTimer.current); throttleTimer.current = null }
      if (statusPreviewRaf.current != null) { cancelAnimationFrame(statusPreviewRaf.current); statusPreviewRaf.current = null }
      onStatusDatePreviewChange?.(null)
    }
    window.addEventListener('keydown', cancelGesture)
    return () => window.removeEventListener('keydown', cancelGesture)
  }, [onStatusDatePreviewChange])

  // ─────────────────────────────────────────────────────────────────────────
  return (
    <div className="gantt-schedule flex flex-col h-full overflow-x-hidden overflow-y-auto select-none"
         data-skin={appearance.skin} data-mode={appearance.mode} data-row-height={ROW_H} data-chart-zoom={zoom}
         data-strike={appearance.strikeCompleted || undefined} data-fade={appearance.fadeCompleted || undefined}
         data-gantt-gesture={!!(drag || connect || depDrag || rowDrag || statusDateDrag || splitterDrag || nameDrag || colResizeDrag) || undefined}
         style={{ fontSize:13,
                  cursor: (splitterDrag || nameDrag) ? 'col-resize' : undefined }}>
      {connect?.target && connect.target.taskId !== connect.fromTaskId && svgRef.current && ReactDOM.createPortal(
        <div className="task-link-preview" role="status" style={{
          left: Math.max(6, Math.min(window.innerWidth - 248, svgRef.current.getBoundingClientRect().left + connect.curX * scale + 14)),
          top: Math.max(6, Math.min(window.innerHeight - 66, svgRef.current.getBoundingClientRect().top + connect.curY * scale + 14)),
        }}>
          <div>{taskById.get(connect.fromTaskId)?.name}（{connect.fromEnd === 'start' ? '开始' : '完成'}）</div>
          <div>{taskById.get(connect.target.taskId)?.name}（{connect.target.end === 'start' ? '开始' : '完成'}）</div>
        </div>, document.body)}
      {gridError && <div role="alert" className="flex-none bg-red-50 text-red-700 text-xs px-3 py-2">{gridError}<button className="ml-2" onClick={() => setGridError('')}>关闭</button></div>}
      {gridNotice && <div role="status" className="flex-none bg-blue-50 text-blue-700 text-xs px-3 py-2">{gridNotice}<button className="ml-2" onClick={() => setGridNotice('')}>关闭</button></div>}
      {peek && includedTaskIds && !includedTaskIds.has(peek.id) && taskById.has(peek.id) &&
        <div role="status" className="gantt-filter-peek">
          <span>临时显示筛选外的任务 · #{wbsMap.get(peek.id)} {taskById.get(peek.id)?.name}</span>
          <button type="button" onClick={returnToFilter}>返回筛选结果</button>
        </div>}
      {/* On short landscape screens the date header can scroll out of the
          way, leaving at least one row accessible even with workload open. */}
      <div className="gantt-zoom-frame" style={{ minHeight: (HDR_H + MARKER_H + ROW_H) * scale }}>
      {selectedRect && (selectedRect.bottom > selectedRect.top || selectedRect.right > selectedRect.left) &&
        <div role="status" className="grid-selection-count">已选 {selectedRect.bottom - selectedRect.top + 1} 行 × {selectedRect.right - selectedRect.left + 1} 列<span>，可粘贴或向下填充。</span></div>}
      <div className="gantt-zoom-content" style={{
        width: `${100 / scale}%`, height: `${100 / scale}%`,
        transform: scale === 1 ? undefined : `scale(${scale})`,
      }}>

      {(drag?.dragging || (tooltipTask && !drag && !connect && !ctxMenu)) && (() => {
        const task = tasks.find(t => t.id === (drag?.taskId ?? tooltipTask))
        if (!task) return null
        const preview = previewMap[task.id] ?? task
        const timing = scheduleAnalysis?.tasks.get(task.id)
        const date = (v: string | null | undefined) => v ? (subdayDrag || hasHourBoundary(preview) ? v.slice(0, 16).replace('T', ' ') : v.slice(0, 10)) : '未设置'
        const changed = Object.values(previewMap).filter(p => {
          const old = taskById.get(p.id)
          return old && (old.start_date !== p.start_date || old.end_date !== p.end_date)
        }).length
        const delta = drag && preview.start_date ? diffMins(drag.origStart, new Date(preview.start_date)) : 0
        return ReactDOM.createPortal(<div role="tooltip" className="fixed z-[9500] pointer-events-none rounded-lg bg-slate-800 text-white shadow-xl p-3 text-xs space-y-1 max-w-[320px]"
          style={{ left: Math.max(8, Math.min(hoverPoint.x + 16, window.innerWidth - 330)), top: Math.max(8, Math.min(hoverPoint.y + 20, window.innerHeight - 260)), maxWidth: 'min(320px, 100vw - 16px)' }}>
          <div className="font-semibold truncate">{task.name}</div>
          {critical?.criticalSummaries.has(task.id) && <div className="text-red-200">包含关键任务</div>}
          {timing && (showCriticalPath || showTotal || showFree) && <div className={timing.critical ? 'text-red-200' : 'text-sky-200'}>
            {showCriticalPath && timing.critical && <strong>关键任务 · </strong>}
            {timing.reason ?? `总时差 ${formatSlack(timing.totalSlack, isMinute)} · 自由时差 ${formatSlack(timing.freeSlack, isMinute)}`}
          </div>}
          <div>分配：{assignedLabel(task) || '未分配'} · {task.auto_schedule === false ? '手动排程' : '自动排程'}</div>
          {!!assignmentMeta?.[task.id]?.waitingFor?.length && <div className="text-amber-200 truncate">
            等待前置「{assignmentMeta[task.id].waitingFor?.join('、')}」
          </div>}
          <div>开始：{date(preview.start_date)}</div><div>结束：{date(preview.end_date)}</div>
          <div>工期：{durationLabel(preview) || '—'} · 完成：{summaryProgressMap.get(task.id) ?? computeTaskProgress(preview, progressAt, progressMode, activeSettings)}%</div>
          {task.constraint_type && <div>限制：{CONSTRAINT_TYPES.find(c => c.value === task.constraint_type)?.label ?? task.constraint_type} {date(task.constraint_date)}</div>}
          {task.deadline && <div>截止：{date(task.deadline)}</div>}
          {drag?.dragging && <><div className="text-blue-200">{drag.mode === 'move' ? `移动 ${fmtMinDur(delta, { signed: true, dayOnly: !subdayDrag })}` : '调整工期'} · 影响 {changed} 个任务</div>
            {drag.mode === 'move' && scheduleEnabled && task.auto_schedule !== false && !summarySet.has(task.id) && <div className="text-amber-200">松开后切换为手动排程</div>}
            <div className="text-gray-300">Esc 取消；松开后可撤销，确认前不保存</div></>}
          {!drag && <div className="text-gray-300">双击编辑 · Shift 连选 · Ctrl/⌘ 多选</div>}
        </div>, document.body)
      })()}

      {/* Keep the splitter and timeline reachable on narrow screens without
          changing the panel width saved for the user's larger workspace. */}
      <div className={`${rightCollapsed ? 'flex-1' : 'flex-none'} gantt-task-panel bg-white`}
           onScroll={event => {
             // The grid body scrolls vertically inside this horizontal scroller.
             // Keep group controls in the panel without re-rendering the task rows.
             const panel = event.currentTarget
             const offset = Math.max(0, panel.scrollLeft)
             panel.style.setProperty('--group-scroll-x', offset + 'px')
             panel.toggleAttribute('data-group-context', offset > numberW)
           }}
           style={{ width: rightCollapsed ? undefined : effectivePanelW,
                    maxWidth: rightCollapsed ? undefined : 'max(60%, calc(100% - 184px))',
                    minWidth: 0, overflowX: 'scroll', overflowY: 'hidden', transition: splitterDrag || restoringView ? undefined : 'width 0.15s ease' }}>
       <div className="gantt-task-grid flex flex-col h-full" data-fit-grid={(nameW === COL_NAME && !autoFitColWidths) || undefined}
            style={{ '--grid-width': leftInnerW + 'px', '--outline-width': numberW + 'px', '--extra-fields': RIGHT_COLS_TOTAL + 'px' } as React.CSSProperties}>
        {/* Column headers */}
        <div className="gantt-grid-head flex-none flex items-end border-b font-semibold text-[12px]"
             style={{ height: HDR_H + MARKER_H }}>
          <button type="button" data-grid-part="sequence" aria-pressed={allRowsSelected}
                  disabled={!gridRowIds.length} onClick={toggleVisibleRows}
                  aria-label="编号，选择所有显示的任务"
                  title={allRowsSelected ? '点击清除任务选择' : '点击全选当前显示的任务，点单个编号可增减选择'}
                  className="h-full flex items-center justify-center border-r border-gray-200 flex-none">
            编号
          </button>
          <div data-grid-part="name" style={{ width: nameColW - actionWidth, paddingLeft: 4, minWidth: MIN_NAME_W - actionWidth, position: 'relative' }}
               className="h-full flex items-center border-r border-gray-200 flex-none">
            <span className="flex-1 text-center self-center max-sm:pl-6 max-sm:text-left">任务名称</span>

            {/* Name column resize handle — wider grab zone with hover highlight */}
            <div
              className="group/resize"
              style={{ position: 'absolute', right: -3, top: 0, width: 7, height: '100%', cursor: 'col-resize', zIndex: 2 }}
              onMouseDown={e => { e.preventDefault(); e.stopPropagation(); setNameDrag({ startX: e.clientX, startW: nameW }) }}
            >
              <div className="absolute left-1/2 top-1/4 -translate-x-1/2 w-[2px] h-1/2 rounded bg-transparent group-hover/resize:bg-blue-400 transition-colors" />
            </div>
          </div>
          {renderColHeader('assigned','已分配',visibleColWidths.assigned)}
          {renderColHeader('status', '状态', colStatusW)}
          {renderColHeader('duration', '持续时间', colDurW)}
          {renderColHeader('start', '开始', colStartW)}
          {renderColHeader('end', '完成时间', colEndW)}
          {renderColHeader('pred', '前置', colPredW)}
          {renderColHeader('succ', '后继', colSuccW)}
          {renderColHeader('lag', '延迟', colLagW)}
          {renderColHeader('taskType', '任务类型', colTaskTypeW)}
          {renderColHeader('ctype', '限制类型', colCtypeW)}
          {renderColHeader('cdate', '限制日期', colCdateW)}
          {renderColHeader('ddate', '截止日期', colDDateW)}
          {renderColHeader('pct', '完成', colPctW)}
          {renderColHeader('inactive', '无效', colInactiveW)}
          {(['slack', 'freeSlack', 'baselineStart', 'baselineFinish', 'baselineDuration'] as const).map(key => <React.Fragment key={key}>{renderColHeader(key, OPTIONAL_COL_META.find(c => c.key === key)!.label, visibleColWidths[key])}</React.Fragment>)}
            {onVisibleColsChange && <TaskColumnMenu columns={OPTIONAL_COL_META} selected={visibleCols} onChange={onVisibleColsChange}
              shortcuts={[
                { label: '总时差和自由时差', keys: ['slack', 'freeSlack'] },
                { label: '已分配和状态', keys: ['assigned', 'status'], icon: 'people' },
              ]} />}
        </div>

        {/* Rows */}
        <div ref={leftRef} data-gantt-grid data-row-count={displayRows.length} data-rendered-row-count={renderedSlots.filter(s => s.kind === 'task').length} data-project-id={projectId} data-grid-range={selectedRect ? `${selectedRect.top},${selectedRect.bottom},${selectedRect.left},${selectedRect.right}` : undefined} tabIndex={0} onKeyDownCapture={handleGridKey} onCopy={handleGridCopy} onPaste={handleGridPaste}
             onMouseDownCapture={handleCellRangeStart} onMouseMoveCapture={handleCellRangeMove}
             onClickCapture={event => { if (cellRangeClickHandled.current) { cellRangeClickHandled.current = false; event.preventDefault(); event.stopPropagation(); leftRef.current?.focus({ preventScroll: true }) } }}
             onDoubleClickCapture={() => { cancelEditorRef.current = false; cellCommittedRef.current = false }}
             className="relative overflow-y-scroll flex-1 scrollbar-hide outline-none"
             onScroll={onLeftBodyScroll}
             style={{ cursor: rowDrag?.dragging ? 'grabbing' : undefined }}>
          {(tasks.length > 0 || dateRange || traceHighlight?.onlyPath) && displayRows.length === 0 && <p role="status" className="px-4 py-8 text-center text-sm text-gray-500">没有符合当前筛选条件的任务</p>}
          <div style={{ position: 'relative', height: totalH + 8 }}>
          {renderedSlots.map(({ kind, row, index, taskIndex: i }) => {
            const t = row.task
            if (kind === 'add') return <GroupAddRow key={'add-' + t.id} parent={t} level={row.level}
              top={index * ROW_H} height={ROW_H} sequence={wbsMap.get(t.id)!} disabled={draftBusy||!!personalRows&&inactiveSet.has(t.id)}
              onPersonalCreate={personalRows?()=>personalRows.create(t.id,'inside'):undefined}
              adjacent={slots[index - 1]?.kind === 'add' || slots[index + 1]?.kind === 'add'}
              editor={groupEditor?.parentId === t.id ? groupEditor : null}
              onEdit={setGroupEditor} onCreate={createGroupChild} />
            const sel = selectedSet.has(t.id)
            const movable = canDragRow(t.id)
            const isEditing = editId === t.id
            const isDraggingThis = rowDrag?.dragging && movingRowIds.has(t.id)
            const incomingDeps = dependencyIndex.incoming.get(t.id) ?? []
            const predNums = incomingDeps
              .map(d => wbsMap.get(d.from_task_id))
              .filter(Boolean)
              .join(',')
            const outgoingDeps = dependencyIndex.outgoing.get(t.id) ?? []
            const succNums = outgoingDeps
              .map(d => wbsMap.get(d.to_task_id))
              .filter(Boolean)
              .join(',')
            const timed = isMinute || hasHourBoundary(t)
            const fmtCell = (s: string | null) => s ? formatDateDisplay(s, timed) : ''
            const cellRing = (col: OptionalCol | 'name') => {
              const column = gridColumns.indexOf(col)
              if (selectedRect && i >= selectedRect.top && i <= selectedRect.bottom && column >= selectedRect.left && column <= selectedRect.right) return 'ring-1 ring-inset ring-blue-400 bg-blue-100'
              return selectedCell?.taskId === t.id && selectedCell?.col === col ? 'ring-2 ring-inset ring-blue-500' : ''
            }
            const pickCell = (col: OptionalCol | 'name') => () => {
              if (col === 'name') setCellRangeEnd(null)
              setSelectedCell({ taskId: t.id, col })
              leftRef.current?.focus({ preventScroll: true })
            }
            return (
              <React.Fragment key={t.id}>
                <div
                  className={`flex border-b border-gray-100 cursor-pointer
                    ${traceHighlight?.taskIds.has(t.id) ? t.id === traceHighlight.focusId ? 'bg-violet-100' : 'bg-violet-50' : sel ? 'bg-blue-50' : 'hover:bg-gray-50'}`}
                  style={{ position: 'absolute', top: index * ROW_H, left: 0, right: 0, height: ROW_H, opacity: isDraggingThis ? 0.35 : 1 }}
                  data-task-row={t.id}
                  data-overdue={highlightedOverdue?.has(t.id) || undefined}
                  data-completed={progressFor(t) >= 100 || undefined}
                  data-group-row={row.hasChildren || undefined}
                  aria-selected={sel}
                  data-critical={critical?.criticalTasks.has(t.id) || undefined}
                  data-critical-summary={critical?.criticalSummaries.has(t.id) || undefined}
                  data-trace-task={traceHighlight?.taskIds.has(t.id) ? t.id === traceHighlight.focusId ? 'focus' : 'path' : undefined}
                  onMouseDownCapture={() => { rowDragJustEnded.current = false }}
                  onClickCapture={e => {
                    if (rowDragJustEnded.current) { rowDragJustEnded.current = false; e.preventDefault(); e.stopPropagation(); return }
                    if (rowDrag?.dragging || (e.target as HTMLElement).closest('input,button,select,textarea')) return
                    selectTask(t.id, e)
                    leftRef.current?.focus({ preventScroll: true })
                  }}
                  onClick={e => {
                    if (rowDrag?.dragging || e.detail > 1) return
                    if (isEditing || cellEdit?.taskId === t.id) return
                    // Center right panel on clicked task
                    if (!e.ctrlKey && !e.metaKey && t.start_date && t.end_date && rightRef.current) {
                      const x1 = dateToX(new Date(t.start_date))
                      const x2 = dateToX(new Date(t.end_date))
                      const barCenter = (x1 + x2) / 2
                      syncTimelineScrollLeft(Math.max(0, barCenter - rightRef.current.clientWidth / 2))
                    }
                  }}
                  onContextMenu={e=>openTaskMenu(e,t.id)}
                >
                  {/* ── WBS number cell with drag handle ── */}
                  <div data-grid-part="sequence" data-outline={wbsMap.get(t.id)} title={`层级编号 ${wbsMap.get(t.id)} · 任务编码 ${t.task_code}`}
                       className="flex items-center border-r border-gray-100 h-full flex-none flex-shrink-0 relative group/wbs">
                    {/* Drag handle */}
                    <div
                      className={`flex items-center justify-center w-5 h-full flex-none ${!movable || (sortCol && sortDir) ? 'cursor-default opacity-25' : 'cursor-grab active:cursor-grabbing text-slate-400 hover:bg-blue-100 hover:text-blue-600'}`}
                      onMouseDown={e => { e.stopPropagation(); onRowDragStart(e, t.id) }}
                      data-task-drag-handle={t.id}
                      aria-disabled={!movable||!!(sortCol&&sortDir)}
                      title={!movable ? personalRows?'只能拖动本人的末级任务':'只读任务' : sortCol && sortDir ? '请先取消列排序，再拖动任务' : '拖动排序'}
                    >
                      <svg viewBox="0 0 6 10" width="6" height="10" fill="#9ca3af">
                        <circle cx="1.5" cy="1.5" r="1" /><circle cx="4.5" cy="1.5" r="1" />
                        <circle cx="1.5" cy="5" r="1" /><circle cx="4.5" cy="5" r="1" />
                        <circle cx="1.5" cy="8.5" r="1" /><circle cx="4.5" cy="8.5" r="1" />
                      </svg>
                    </div>
                    <button type="button" className="task-outline-number tabular-nums truncate"
                            data-summary={row.hasChildren || undefined} aria-pressed={sel}
                            aria-label={`选择任务 ${wbsMap.get(t.id)} ${t.name}`}
                            onClick={e => {
                              e.stopPropagation()
                              setSelectedDep(null)
                              setSelectedCell(null)
                              setCellRangeEnd(null)
                              selectTask(t.id, e, true)
                            }}>
                      {wbsMap.get(t.id)}
                    </button>
                  </div>

                  {/* ── Name cell ─────────────────────────────────── */}
                  <div data-grid-part="name" style={{ width: nameColW - actionWidth, minWidth: MIN_NAME_W - actionWidth, paddingLeft: 'calc(4px + ' + row.level + ' * var(--task-indent, 16px))',
                         cursor: movable && !isEditing && !(sortCol && sortDir) ? 'grab' : undefined }}
                       className={`flex items-center border-r border-gray-100 h-full flex-none overflow-hidden ${isEditing ? '' : cellRing('name')}`}
                       data-task-cell={t.id}
                       data-col="name" onClick={pickCell('name')}
                       onMouseDown={e => { if (!isEditing) onRowDragStart(e, t.id) }}
                       title={movable && sortCol && sortDir ? '请先取消列排序，再拖动任务' : readOnly ? movable?'按住任务名称上下拖动，双击打开任务协作':onCollaborate&&!row.hasChildren?'双击打开任务协作':undefined : '按住任务名称上下拖动，双击编辑名称'}
                       onDoubleClick={() => {
                         if (onCollaborate && !row.hasChildren) onCollaborate(t.id)
                         else if (!readOnly) { setEditId(t.id); setEditName(t.name) }
                       }}>
                    {row.hasChildren
                      ? <button type="button" data-task-toggle={t.id} aria-expanded={row.expanded}
                                aria-label={`${row.expanded ? '收起' : '展开'}「${t.name}」的子任务`}
                                title={row.expanded ? '收起子任务' : '展开子任务'}
                                onMouseDown={e => e.stopPropagation()}
                                onDoubleClick={e => e.stopPropagation()}
                                onKeyDown={e => e.stopPropagation()}
                                onClick={e => { e.stopPropagation(); toggle(t.id) }}
                                className="task-branch-toggle">
                          <span aria-hidden="true">{row.expanded ? '−' : '+'}</span>
                        </button>
                      : critical?.criticalTasks.has(t.id)
                        ? <span title="关键任务" aria-label="关键任务" role="img" className="w-5 mr-1 flex-none flex justify-center text-[#ba3e2b]"><CriticalPathIcon size={14} /></span>
                        : <span className="task-leaf-spacer w-5 mr-1 flex-none" aria-hidden="true" />
                    }
                    {isEditing
                      ? <span className="task-name-editor" onDoubleClick={e => e.stopPropagation()} onClick={e => e.stopPropagation()}>
                          <input ref={nameInputRef} aria-label="编辑任务名称" maxLength={255} value={editName}
                            onChange={e => setEditName(e.target.value)} onBlur={commitName}
                            onKeyDown={e => {
                              if (e.nativeEvent.isComposing || e.keyCode === 229) return
                              if (e.key === 'Enter') void commitName()
                              if (e.key === 'Escape') { nameCommittedRef.current = true; setEditId(null) }
                            }} />
                          <button type="button" title="确认名称" aria-label="确认名称" disabled={!editName.trim()}
                            onMouseDown={e => e.preventDefault()}
                            onClick={() => { void commitName(); leftRef.current?.focus({ preventScroll: true }) }}>
                            <WorkspaceIcon name="check" size={15}/>
                          </button>
                        </span>
                      : <span title={t.name} className={`truncate text-[13px] flex-1 min-w-0 ${row.hasChildren
                          ? 'font-bold text-gray-800' : 'text-gray-700'}`}>
                          {t.name}
                        </span>
                    }

                    {(personalRows||!readOnly) && !isEditing && <span className="task-row-shortcuts task-row-insert">
                      <button type="button" title="在下方新增同级任务" aria-label={`在「${t.name}」下方新增任务`} data-add-after={t.id}
                        onMouseDown={e=>e.stopPropagation()} onDoubleClick={e=>e.stopPropagation()}
                        onClick={e=>{e.stopPropagation();if(personalRows)personalRows.create(t.id,'after');else handleCtxAddBelow(t.id)}}>
                        <WorkspaceIcon name="plus" size={15}/>
                      </button>
                    </span>}
                    {!readOnly && !isEditing && <span className="task-row-shortcuts">
                      <button type="button" title="任务设置 (Shift + Enter)" aria-label={`编辑「${t.name}」的任务设置`}
                        onMouseDown={e=>e.stopPropagation()} onDoubleClick={e=>e.stopPropagation()}
                        onClick={e=>{e.stopPropagation();handleCtxEdit(t.id)}}>
                        <WorkspaceIcon name="settings" size={15}/>
                      </button>
                      <button type="button" title="复制任务到下方" aria-label={`复制「${t.name}」到下方`} onMouseDown={e=>e.stopPropagation()}
                        onDoubleClick={e=>e.stopPropagation()} onClick={e=>{e.stopPropagation();handleCtxCopyTo(t.id,'after',true)}}>
                        <svg viewBox="0 0 20 20" aria-hidden="true"><rect x="6" y="6" width="11" height="11" rx="2"/><path d="M3 13V3h10"/></svg>
                      </button>
                      <button type="button" title="删除任务" aria-label={`删除「${t.name}」`} onMouseDown={e=>e.stopPropagation()}
                        onDoubleClick={e=>e.stopPropagation()} onClick={e=>{e.stopPropagation();handleCtxDeleteTask(t.id)}}>
                        <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 5h14M7 5V3h6v2M5 6l1 11h8l1-11"/></svg>
                      </button>
                    </span>}
                  </div>

                  {(['slack', 'freeSlack', 'baselineStart', 'baselineFinish', 'baselineDuration'] as const).filter(key => visibleColWidths[key] > 0).map(key => {
                    const value = metricValue(t, key)
                    const reason = key === 'slack' || key === 'freeSlack' ? scheduleAnalysis?.tasks.get(t.id)?.reason ?? (row.hasChildren ? '摘要任务不单独计算' : '停用任务不参与计算') : !statusBaseline ? '尚未设置固定项目基线' : '此任务不在固定基线中'
                    return <div key={key} data-task-cell={t.id} data-col={key} style={{ width: visibleColWidths[key], order: colOrderOf(key) }}
                      title={value == null ? reason : key === 'freeSlack' ? '保持后续任务日期及项目期限时，可推迟的时间' : key === 'slack' ? '按当前计划计算的可延迟时间；负值表示需提前' : `相对固定基线「${statusBaseline?.sourceVersionName}」，正值为延后或增加`}
                      className={`flex h-full flex-none items-center justify-end border-r border-gray-100 px-2 text-[11px] ${cellRing(key)} ${value != null && (key === 'slack' || key === 'freeSlack' ? value < 0 : value > 0) ? 'text-red-700' : 'text-gray-600'}`}
                      onClick={pickCell(key)}>{metricText(t, key)}</div>
                  })}

                  {/* ── Assignee cell ─────────────────────────────── */}
                  {visibleColWidths.assigned>0&&<div data-col="assigned" data-task-cell={t.id} style={{width:visibleColWidths.assigned,order:colOrderOf('assigned')}} className="allocation-cell">
                    {!summarySet.has(t.id)&&<button disabled={readOnly||!onAllocate} title={'分配人员 · '+t.name}
                      onClick={e=>{e.stopPropagation();const rect=e.currentTarget.getBoundingClientRect();onAllocate?.({task:t,left:rect.left,bottom:rect.bottom})}}>
                      <TaskOwnerLabel names={assignedLabel(t)}/></button>}</div>}
                  {/* ── 状态（自动计算；与"完成"换位） ───────────────── */}
                  {colStatusW > 0 && (() => {
                    const { status: st, reason: statusReason } = computeTaskStatus(
                      t, parseLocal(effectiveChartStatusDate),
                      { allTasks: tasks, deps, planBaseline: statusBaseline, summaryProgress: summaryProgressMap, settings: activeSettings, progressMode, seqMap: wbsMap, isMinute },
                    )
                    const meta = STATUS_META[st]
                    const delta = baselineTaskMap.has(t.id) ? taskScheduleVariance(t, baselineTaskMap.get(t.id)!).finish : null
                    const deltaText = delta ? ` ${formatBaselineDuration(delta, isMinute, true)}` : ''
                    const isNewTask = !!statusBaseline && !baselineTaskMap.has(t.id)
                    const labelText = (isNewTask && (st === 'notstarted' || st === 'started' || st === 'completed'))
                      ? `新任务，${meta.label}`
                      : meta.label
                    const filledReason = filledReasonByCode.get(t.task_code) ?? ''
                    const tooltipParts: string[] = [`${labelText}${deltaText}`]
                    if (statusReason) tooltipParts.push(`基线分析: ${statusReason}`)
                    if (filledReason) tooltipParts.push(`填报原因: ${filledReason}`)
                    const tooltip = tooltipParts.length > 1 || statusReason || filledReason ? tooltipParts.join('\n') : ''
                    return (
                      <div data-task-cell={t.id} data-col="status" style={{ width: colStatusW, order: colOrderOf('status') }}
                           className={`flex items-center border-r border-gray-100 h-full flex-none px-1 overflow-hidden ${cellRing('status')} ${filledReason ? 'cursor-pointer' : ''}`}
                           onClick={e => {
                             pickCell('status')()
                             if (filledReason) {
                               e.stopPropagation()
                               const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
                               setReasonPopup({
                                 x: rect.left,
                                 y: rect.bottom + 4,
                                 reason: filledReason,
                                 taskName: t.name,
                               })
                             }
                           }}
                           title={tooltip}>
                        <span className="inline-flex items-center gap-1 truncate task-state" data-state={st}
                              style={{ color: meta.color }}>
                          <span className="inline-block rounded-full" style={{ width: 8, height: 8, background: meta.color }} />
                          {labelText}{deltaText}
                          {filledReason && <span className="text-orange-500 ml-0.5">*</span>}
                        </span>
                      </div>
                    )
                  })()}

                  {/* ── Duration cell ─────────────────────────────── */}
                  {colDurW > 0 && (
                  <div style={{ width: colDurW, order: colOrderOf('duration') }}
                       className={`flex items-center justify-end border-r border-gray-100 h-full flex-none px-1 overflow-hidden ${cellRing('duration')}`}
                       data-task-cell={t.id}
                       data-col="duration" onClick={pickCell('duration')}
                       onDoubleClick={e => {
                         e.stopPropagation()
                         if (onCollaborate && !row.hasChildren) return onCollaborate(t.id)
                         if (readOnly || row.hasChildren || t.is_milestone) return
                         beginCellEditing({taskId:t.id,col:'duration'})
                       }}>
                    {cellEdit?.taskId === t.id && cellEdit.field === 'duration'
                      ? <DurationInput compact label="工期" config={durationConfig} entry={cellEdit}
                          onChange={entry=>setCellEdit({...cellEdit,...entry})} onBlur={()=>void commitCellEdit()}
                          onKeyDown={e=>{
                            if (e.nativeEvent.isComposing || e.keyCode === 229) return
                            if (!e.metaKey && !e.ctrlKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
                              e.preventDefault()
                              const step = e.shiftKey ? 10 : e.altKey ? 0.1 : 1
                              const next = Number((Number(cellEdit.value) + (e.key === 'ArrowUp' ? step : -step)).toFixed(6))
                              if (next <= 0 || !Number.isFinite(next)) return
                              const entry = {...cellEdit,value:String(next)}
                              if (!enteredHours(entry,editConfig)) { setGridNotice('工期需折合为整小时。'); return }
                              setGridNotice('')
                              setCellEdit(entry)
                            }
                            if (e.key === 'Enter') void commitCellEdit()
                            if (e.key === 'Escape') setCellEdit(null)
                          }}/>
                      : <span className="text-[11px] text-gray-600" title={t.duration==null?'':durationValue(t,editConfig)+'小时'}>
                          {durationLabel(t)}
                        </span>
                    }
                  </div>
                  )}

                  {/* ── Start date cell ───────────────────────────── */}
                  {colStartW > 0 && (
                  <div style={{ width: colStartW, order: colOrderOf('start') }}
                       className={`flex items-center border-r border-gray-100 h-full flex-none px-1 overflow-hidden ${cellRing('start')}`}
                       data-task-cell={t.id}
                       data-col="start" onClick={pickCell('start')}
                       onDoubleClick={e => {
                         e.stopPropagation()
                         beginCellEditing({ taskId: t.id, col: 'start' })
                       }}>
                    {cellEdit?.taskId === t.id && cellEdit.field === 'start_date'
                      ? <DateCellEditor label={timed ? '开始时间' : '开始日期'} includeTime={timed} value={cellEdit.value}
                          onChange={value => setCellEdit(p => p ? { ...p, value } : null)}
                          onCommit={value => { void commitCellEdit(value) }} onCancel={() => setCellEdit(null)} />
                      : <span className="text-[11px] text-gray-600">
                          {fmtCell(t.start_date)}
                        </span>
                    }
                  </div>
                  )}

                  {/* ── End date cell ────────────────────────────── */}
                  {colEndW > 0 && (
                  <div style={{ width: colEndW, order: colOrderOf('end') }}
                       className={`flex items-center border-r border-gray-100 h-full flex-none px-1 overflow-hidden ${cellRing('end')}`}
                       data-task-cell={t.id}
                       data-col="end" onClick={pickCell('end')}
                       onDoubleClick={e => {
                         e.stopPropagation()
                         beginCellEditing({ taskId: t.id, col: 'end' })
                       }}>
                    {cellEdit?.taskId === t.id && cellEdit.field === 'end_date'
                      ? <DateCellEditor label={timed ? '完成时间' : '完成日期'} includeTime={timed} value={cellEdit.value}
                          onChange={value => setCellEdit(p => p ? { ...p, value } : null)}
                          onCommit={value => { void commitCellEdit(value) }} onCancel={() => setCellEdit(null)} />
                      : <span className="text-[11px] text-gray-600">
                          {fmtCell(t.end_date)}
                        </span>
                    }
                  </div>
                  )}

                  {/* ── Predecessors cell (clickable popup) ───────── */}
                  {colPredW > 0 && (
                  <div data-task-cell={t.id} data-col="pred" style={{ width: colPredW, order: colOrderOf('pred') }}
                       className={`flex items-center border-r border-gray-100 h-full flex-none px-1 overflow-hidden relative group ${cellRing('pred')}`}
                       onClick={e => { e.stopPropagation(); setSelectedCell({ taskId: t.id, col: 'pred' }) }}
                       onDoubleClick={e => {
                         e.stopPropagation()
                         if (row.hasChildren || readOnly) return
                         const rect = e.currentTarget.getBoundingClientRect()
                         const popupH = 320
                         const spaceBelow = window.innerHeight - rect.bottom
                         const yPos = spaceBelow < popupH ? rect.top - popupH : rect.bottom
                         setPredPopup({ taskId: t.id, x: rect.left, y: yPos })
                       }}>
                    <span title={predNums} className="text-[11px] text-gray-600 truncate flex-1">{row.hasChildren ? '—' : predNums}</span>
                    {!row.hasChildren && <span className="text-[9px] text-gray-400 flex-none group-hover:text-gray-600">▾</span>}
                  </div>
                  )}

                  {/* ── Successors cell (clickable popup) ────── */}
                  {colSuccW > 0 && (
                  <div data-task-cell={t.id} data-col="succ" style={{ width: colSuccW, order: colOrderOf('succ') }}
                       className={`flex items-center border-r border-gray-100 h-full flex-none px-1 overflow-hidden relative group ${cellRing('succ')}`}
                       onClick={e => { e.stopPropagation(); setSelectedCell({ taskId: t.id, col: 'succ' }) }}
                       onDoubleClick={e => {
                         e.stopPropagation()
                         if (row.hasChildren || readOnly) return
                         const rect = e.currentTarget.getBoundingClientRect()
                         const popupH = 320
                         const spaceBelow = window.innerHeight - rect.bottom
                         const yPos = spaceBelow < popupH ? rect.top - popupH : rect.bottom
                         setSuccPopup({ taskId: t.id, x: rect.left, y: yPos })
                       }}>
                    <span title={succNums} className="text-[11px] text-gray-600 truncate flex-1">{row.hasChildren ? '—' : succNums}</span>
                    {!row.hasChildren && <span className="text-[9px] text-gray-400 flex-none group-hover:text-gray-600">▾</span>}
                  </div>
                  )}

                  {/* ── 延迟 cell ── */}
                  {colLagW > 0 && (
                  <div data-task-cell={t.id} data-col="lag" style={{ width: colLagW, order: colOrderOf('lag') }}
                       className={`flex items-center border-r border-gray-100 h-full flex-none px-1 overflow-hidden ${cellRing('lag')}`}
                       onClick={e => { e.stopPropagation(); setSelectedCell({ taskId: t.id, col: 'lag' }) }}
                       onDoubleClick={e => {
                         e.stopPropagation()
                         if (readOnly || viewSnapshot || row.hasChildren || incomingDeps.length === 0) return
                         setActiveEditor({ taskId: t.id, col: 'lag' })
                       }}>
                    {row.hasChildren || incomingDeps.length === 0 ? (
                      <span className="text-[11px] text-gray-300 w-full text-center">—</span>
                    ) : activeEditor?.taskId === t.id && activeEditor?.col === 'lag' ? (
                      <input autoFocus type="number"
                        className="text-[11px] border border-blue-400 rounded px-0.5 bg-white w-full focus:outline-none"
                        defaultValue={depLagToInput(incomingDeps[0].lag)}
                        onClick={e => e.stopPropagation()}
                        onBlur={e => {
                          if (cancelEditorRef.current) { setActiveEditor(null); return }
                          const v = depLagFromInput(Number(e.target.value) || 0)
                          if (v % 60 === 0 && v !== (incomingDeps[0].lag ?? 0)) handleDepLagChange(incomingDeps[0].id, v)
                          setActiveEditor(null)
                        }}
                        onKeyDown={e => {
                          if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                          if (e.key === 'Escape') setActiveEditor(null)
                        }} />
                    ) : (
                      <span className="text-[11px] text-gray-600 w-full text-right">{depLagToInput(incomingDeps[0].lag)}</span>
                    )}
                  </div>
                  )}

                  {/* ── 任务类型 ─────────────────────────────────── */}
                  {colTaskTypeW > 0 && (
                  <div style={{ width: colTaskTypeW, order: colOrderOf('taskType') }}
                       className={`flex items-center border-r border-gray-100 h-full flex-none px-1 overflow-hidden ${cellRing('taskType')}`}
                       data-task-cell={t.id}
                       data-col="taskType" onClick={pickCell('taskType')}
                       onDoubleClick={e => { e.stopPropagation(); if (!readOnly && !row.hasChildren) setActiveEditor({ taskId: t.id, col: 'taskType' }) }}>
                    {row.hasChildren ? (
                      <span className="text-[11px] text-gray-300 w-full text-center">—</span>
                    ) : activeEditor?.taskId === t.id && activeEditor?.col === 'taskType' ? (
                      <select autoFocus
                        className="text-[11px] border border-blue-400 rounded px-0.5 bg-white text-gray-700 focus:outline-none cursor-pointer w-full"
                        value={t.auto_schedule === false ? 'manual' : 'auto'}
                        onClick={e => e.stopPropagation()}
                        onBlur={() => setActiveEditor(null)}
                        onChange={e => {
                          handleAutoScheduleChange(t.id, e.target.value === 'auto')
                          setActiveEditor(null)
                        }}>
                        <option value="auto">自动</option>
                        <option value="manual">手动</option>
                      </select>
                    ) : (
                      <span className={`text-[11px] truncate w-full ${t.auto_schedule === false ? 'text-amber-700' : 'text-gray-600'}`}>
                        {t.auto_schedule === false ? '手动' : '自动'}
                      </span>
                    )}
                  </div>
                  )}

                  {/* ── 限制类型 ─────────────────────────────────── */}
                  {colCtypeW > 0 && (
                  <div style={{ width: colCtypeW, order: colOrderOf('ctype') }}
                       className={`flex items-center border-r border-gray-100 h-full flex-none px-1 overflow-hidden ${cellRing('ctype')}`}
                       data-task-cell={t.id}
                       data-col="ctype" onClick={pickCell('ctype')}
                       onDoubleClick={e => { e.stopPropagation(); if (!readOnly && !row.hasChildren && t.auto_schedule !== false) setActiveEditor({ taskId: t.id, col: 'ctype' }) }}>
                    {row.hasChildren || t.auto_schedule === false ? (
                      <span className="text-[11px] text-gray-300 w-full text-center">—</span>
                    ) : activeEditor?.taskId === t.id && activeEditor?.col === 'ctype' ? (
                      <select autoFocus
                        className="text-[11px] border border-blue-400 rounded px-0.5 bg-white text-gray-700 focus:outline-none cursor-pointer w-full"
                        value={t.constraint_type || DEFAULT_CONSTRAINT_TYPE}
                        onClick={e => e.stopPropagation()}
                        onBlur={() => setActiveEditor(null)}
                        onChange={e => { handleTaskFieldChange(t.id, { constraint_type: e.target.value }); setActiveEditor(null) }}>
                        {CONSTRAINT_TYPES.map(o => (
                          <option key={o.value} value={o.value}>{o.label}</option>
                        ))}
                      </select>
                    ) : (
                      <span className="text-[11px] text-gray-600 truncate w-full">
                        {CONSTRAINT_TYPES.find(c => c.value === (t.constraint_type || DEFAULT_CONSTRAINT_TYPE))?.label ?? ''}
                      </span>
                    )}
                  </div>
                  )}
                  {/* ── 限制日期 ─────────────────────────────────── */}
                  {colCdateW > 0 && (() => {
                    const ct = t.constraint_type || DEFAULT_CONSTRAINT_TYPE
                    const meta = CONSTRAINT_TYPES.find(c => c.value === ct)
                    const needsDate = !!meta?.needsDate && !row.hasChildren && t.auto_schedule !== false
                    const showHour = hasHourTime(t.constraint_date)
                    const dv = (t.constraint_date ?? '').slice(0,showHour ? 16 : 10)
                    const editing = activeEditor?.taskId === t.id && activeEditor?.col === 'cdate'
                    return (
                      <div data-task-cell={t.id} data-col="cdate" style={{ width: colCdateW, order: colOrderOf('cdate') }}
                           className={`flex items-center border-r border-gray-100 h-full flex-none px-1 overflow-hidden ${cellRing('cdate')}`}
                           onClick={e => { e.stopPropagation(); setSelectedCell({ taskId: t.id, col: 'cdate' }) }}
                           onDoubleClick={e => { e.stopPropagation(); if (!readOnly && needsDate) setActiveEditor({ taskId: t.id, col: 'cdate' }) }}>
                        {!needsDate ? (
                          <span className="text-[11px] text-gray-300 w-full text-center">—</span>
                        ) : editing ? (
                          <DateCellEditor label="限制日期" defaultValue={dv} includeTime={showHour} allowEmpty
                            onCommit={value => {
                              if (cancelEditorRef.current) { setActiveEditor(null); return }
                              handleTaskFieldChange(t.id, { constraint_date: value || null })
                              setActiveEditor(null)
                            }}
                            onCancel={() => setActiveEditor(null)} />
                        ) : (
                          <span className="text-[11px] text-gray-600 w-full" title={dv}>{formatDateDisplay(dv,showHour)}</span>
                        )}
                      </div>
                    )
                  })()}
                  {/* ── 截止日期 ─────────────────────────────────── */}
                  {colDDateW > 0 && (() => {
                    if (row.hasChildren) {
                      return (
                        <div data-task-cell={t.id} data-col="ddate" style={{ width: colDDateW, order: colOrderOf('ddate') }}
                             className={`flex items-center border-r border-gray-100 h-full flex-none px-1 overflow-hidden ${cellRing('ddate')}`}
                             onClick={pickCell('ddate')}>
                          <span className="text-[11px] text-gray-300 w-full text-center">—</span>
                        </div>
                      )
                    }
                    const showHour = hasHourTime(t.deadline)
                    const dv = (t.deadline ?? '').slice(0,showHour ? 16 : 10)
                    const ev = (t.end_date ?? '').slice(0,showHour ? 16 : 10)
                    const overdue = !!(dv && ev && ev > dv)
                    const editing = activeEditor?.taskId === t.id && activeEditor?.col === 'ddate'
                    return (
                      <div data-task-cell={t.id} data-col="ddate" style={{ width: colDDateW, order: colOrderOf('ddate') }}
                           className={`flex items-center border-r border-gray-100 h-full flex-none px-1 overflow-hidden ${cellRing('ddate')}`}
                           onClick={e => { e.stopPropagation(); setSelectedCell({ taskId: t.id, col: 'ddate' }) }}
                           onDoubleClick={e => { e.stopPropagation(); if (!readOnly) setActiveEditor({ taskId: t.id, col: 'ddate' }) }}
                           title={overdue ? `计划结束 ${ev} 已超过截止日期 ${dv}` : ''}>
                        {editing ? (
                          <DateCellEditor label="截止日期" defaultValue={dv} includeTime={showHour} allowEmpty
                            onCommit={value => {
                              if (cancelEditorRef.current) { setActiveEditor(null); return }
                              handleTaskFieldChange(t.id, { deadline: value || null })
                              setActiveEditor(null)
                            }}
                            onCancel={() => setActiveEditor(null)} />
                        ) : dv ? (
                          <span className={`text-[11px] w-full ${overdue ? 'text-red-600 font-semibold' : 'text-gray-600'}`}>
                            {overdue && <span className="mr-0.5">⚠</span>}{formatDateDisplay(dv,showHour)}
                          </span>
                        ) : (
                          <span className="text-[11px] text-gray-300 w-full">—</span>
                        )}
                      </div>
                    )
                  })()}
                  {/* ── Percent done cell（与"状态"换位；read-only, based on status date） ── */}
                  {colPctW > 0 && (
                  <div style={{ width: colPctW, order: colOrderOf('pct') }}
                       className={`flex items-center justify-end border-r border-gray-100 h-full flex-none px-1 overflow-hidden ${cellRing('pct')}`}
                       data-task-cell={t.id}
                       data-col="pct" onClick={pickCell('pct')}>
                    {progressMode === 'manual' && !readOnly && !viewSnapshot && !row.hasChildren ?
                      <button type="button" className="text-xs text-blue-700 hover:underline" aria-label={`填报 ${t.name} 完成比例`}
                        onClick={e => { e.stopPropagation(); setEditModalTaskId(t.id) }}>{t.percent_done ?? 0}%</button> :
                    <span className="text-[11px] text-gray-600">
                      {summaryProgressMap.get(t.id) ?? (row.hasChildren ? 0 : computeTaskProgress(t, progressAt, progressMode, activeSettings))}%
                    </span>}
                  </div>
                  )}
                  {/* ── 无效 ────────────────────────────────────── */}
                  {colInactiveW > 0 && (
                  <div style={{ width: colInactiveW, order: colOrderOf('inactive') }}
                       className={`flex items-center justify-center h-full flex-none px-1 overflow-hidden ${cellRing('inactive')}`}
                       data-task-cell={t.id}
                       data-col="inactive" onClick={pickCell('inactive')}>
                    <input type="checkbox" disabled={readOnly}
                      checked={t.inactive ?? false}
                      onClick={e => e.stopPropagation()}
                      onChange={e => handleTaskFieldChange(t.id, { inactive: e.target.checked })}
                      className="w-4 h-4 accent-blue-500 cursor-pointer" />
                  </div>
                  )}
                  <div className="task-action-cell">
                    {!isEditing&&<button type="button" className="task-row-menu-trigger" aria-label={t.name+'的任务菜单'} aria-haspopup="menu"
                      onMouseDown={e=>e.stopPropagation()} onDoubleClick={e=>e.stopPropagation()} onClick={e=>openTaskMenu(e,t.id,true)}>•••</button>}
                  </div>
                </div>
              </React.Fragment>
            )
          })}
          {showRootActions && <GroupAddRow parent={null} level={-1}
            top={slots.length * ROW_H} height={ROW_H} sequence={null} disabled={draftBusy} adjacent={false}
            onPersonalCreate={personalRows?()=>personalRows.create(null,'inside'):undefined}
            editor={groupEditor?.parentId === null ? groupEditor : null}
            onEdit={setGroupEditor} onCreate={createGroupChild} />}
          {rowDrag?.dragging && dropIdx !== null && (
            <div data-task-drop-indicator aria-hidden="true" className="absolute inset-x-0 z-10 pointer-events-none"
                 style={rowDrop?.position==='inside' ?
                   { top:Math.floor(dropIdx)*ROW_H,height:ROW_H,border:'2px solid '+(rowDrop.plan.invalidReason?'#ef4444':'#2563eb'),background:'#2563eb12' } :
                   { top: Math.max(0, Math.round(dropIdx) * ROW_H - 1), height: 2, background: rowDrop?.plan.invalidReason ? '#ef4444' : '#2563eb' }} />
          )}
          </div>
          {/* 补偿右侧水平滚动条高度，使左右面板底部对齐 */}
          {hScrollbarH > 0 && <div style={{ height: hScrollbarH, flexShrink: 0 }} />}
        </div>
       </div>
      </div>

      {rowDrag?.dragging && rowDragPoint && ReactDOM.createPortal(
        <div data-task-drag-preview role="status" className="fixed z-[10000] pointer-events-none rounded-lg border bg-white px-3 py-2 text-xs shadow-xl max-w-[320px]"
             style={{ left: Math.min(rowDragPoint.x + 18, window.innerWidth - 330), top: Math.min(rowDragPoint.y + 18, window.innerHeight - 100),
               borderColor: rowDrop?.plan.invalidReason ? '#ef4444' : '#3b82f6' }}>
          <div className="font-medium text-gray-800">移动 {movingRows.roots.length} 个任务{movingRows.ids.length > movingRows.roots.length ? '（含子任务）' : ''}</div>
          {rowDrop?.plan.invalidReason ? <div className="mt-1 text-red-600">{rowDrop.plan.invalidReason}</div>
            : rowDrop ? <><div className="mt-1 text-blue-700">放到「{rowDrop.target.name}」{rowDrop.position === 'inside' ? '组内末尾' : rowDrop.position === 'before' ? '上方' : '下方'}</div>
              <div className="mt-1 text-gray-500">{rowDrop.plan.parentId ? `父任务：${tasks.find(t => t.id === rowDrop.plan.parentId)?.name ?? ''}` : '顶级任务'} · Esc 取消</div></>
            : <div className="mt-1 text-gray-500">移回左侧任务列表后放置 · Esc 取消</div>}
        </div>, document.body,
      )}

      {/* ── Splitter ─────────────────────────────────────────────────── */}
      <div
        data-gantt-splitter=""
        className="flex-none relative flex flex-col items-center justify-center select-none"
        style={{
          width: 6,
          background: splitterDrag ? '#c8defd' : '#e4eaf2',
          cursor: 'col-resize',
          zIndex: 10,
        }}
        onMouseDown={e => {
          e.preventDefault()
          setSplitterDrag({ startX: e.clientX, startW: panelCollapsed ? 0 : panelW })
        }}
      >
        <div className="flex flex-col items-center rounded-full bg-white shadow-sm"
             style={{ border: '1px solid #d1d5db', padding: '2px 0' }}
             onMouseDown={e => e.stopPropagation()}
        >
          {/* Collapse / expand left panel */}
          <button
            title={panelCollapsed ? '展开左面板' : '折叠左面板'}
            style={{
              width: 14, height: 14, background: 'transparent', border: 'none',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              cursor: 'pointer', fontSize: 11, color: '#6b7280', lineHeight: 1,
            }}
            onClick={e => {
              e.stopPropagation()
              if (panelCollapsed) {
                setPanelCollapsed(false)
                setPanelW(prevPanelW.current)
              } else {
                prevPanelW.current = panelW
                setPanelCollapsed(true)
              }
            }}
          >
            {panelCollapsed ? '›' : '‹'}
          </button>
          {/* Collapse / expand right panel (timeline) */}
          <button
            title={rightCollapsed ? '展开右面板' : '折叠右面板'}
            style={{
              width: 14, height: 14, background: 'transparent', border: 'none',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              cursor: 'pointer', fontSize: 11,
              color: rightCollapsed ? '#2563eb' : '#6b7280', lineHeight: 1,
            }}
            onClick={e => {
              e.stopPropagation()
              setRightCollapsed(v => !v)
            }}
          >
            {rightCollapsed ? '‹' : '›'}
          </button>
        </div>
      </div>

      {/* ── Right timeline（上：日期头冻结；上下同步横向滚动，仅下方纵向滚动）──── */}
      <div className="flex flex-col min-h-0 bg-white"
           style={{ flex: rightCollapsed ? '0 0 0px' : '1 1 0%', overflow: 'hidden',
                    transition: splitterDrag || restoringView ? undefined : 'flex 0.2s ease' }}>
        <div
          ref={rightHeaderRef}
          onScroll={onRightHeaderScroll}
          className="flex-none overflow-x-auto overflow-y-hidden shrink-0 border-b border-gray-300 bg-gray-50 scrollbar-hide"
          style={{ height: HDR_H + MARKER_H, minHeight: HDR_H + MARKER_H, flexShrink: 0 }}
        >
          <svg
            width={timelineWidth}
            height={HDR_H + MARKER_H}
            style={{ display: 'block', minWidth: '100%', fontFamily: 'system-ui, sans-serif' }}
            overflow="hidden"
          >
            <rect x={0} y={0} width="100%" height={HDR_H} fill="#f6f8fc" />
            <line x1={0} y1={HDR_H} x2="100%" y2={HDR_H} stroke="#dae3ee" />
            {colW < 240 ? (
              <>
                {years.map(({x, end, label}) => {
                  const { center, space } = captionBounds(x, end)
                  return <g key={label} data-calendar-year={label}>
                    <line x1={x} y1={0} x2={x} y2={HDR_H1} stroke="#c7d2e0" />
                    {space >= 48 && <text x={center} y={HDR_H1-8} fontSize={12}
                      textAnchor="middle" fill="#374151" fontWeight="600">{label}</text>}
                  </g>
                })}
                {years.length > 0 && <line x1={0} y1={HDR_H1} x2="100%" y2={HDR_H1} stroke="#dae3ee" />}
                {periods.map(({ x, end, year, label }) => {
                  const { center, space } = captionBounds(x, end)
                  const text = colW >= 7 && space >= 76 ? year + '年' + label : label
                  const minLabelWidth = unit === '年' || unit === '季度' ? 48 : 32
                  return <g key={x} data-period-label={text}>
                    <line x1={x} y1={years.length ? HDR_H1 : 0} x2={x} y2={colW < 7 ? HDR_H : HDR_H1} stroke="#dae3ee" />
                    {space >= minLabelWidth && <text x={center}
                      y={unit === '年' ? HDR_H/2 + 4 : years.length ? HDR_H-6 : HDR_H1-8}
                      fontSize={12} textAnchor="middle" fill="#374151" fontWeight={years.length ? 400 : 600}>
                      {text}
                    </text>}
                  </g>
                })}
                {colW < 7
                  ? null
                  : colW < 14
                  ? (() => {
                      const nodes: React.ReactNode[] = []
                      for (const week of tickIndices(colW * 7, Math.ceil(totalDays / 7))) {
                        const d = week * 7
                        const date = addDays(origin, d)
                        const x = d * colW
                        const w7 = Math.min(7, totalDays - d) * colW
                        nodes.push(
                          <g key={`hw${d}`}>
                            <line x1={x} y1={HDR_H1} x2={x} y2={HDR_H} stroke="#dae3ee" />
                            <text x={x + w7 / 2} y={HDR_H - 6} fontSize={10} textAnchor="middle"
                                  fill="#374151" fontWeight={600}>
                              {`${date.getMonth()+1}/${date.getDate()}`}
                            </text>
                          </g>
                        )
                      }
                      return nodes
                    })()
                  : dayTicks.map(d => {
                      const date = tickDate(d)
                      const rest = restDays.has(d)
                      const x    = d*colW
                      return (
                        <g key={`hd${d}`}>
                          {rest && (
                            <rect x={x} y={HDR_H1} width={colW} height={HDR_H - HDR_H1} fill="#eaf0f7" />
                          )}
                          <line x1={x} y1={HDR_H1} x2={x} y2={HDR_H} stroke="#e8edf4" />
                          <text x={x+colW/2} y={HDR_H - (showWeekdays ? 18 : 6)} fontSize={colW >= 24 ? 12 : 10} textAnchor="middle"
                                fill={rest ? '#1865bc' : '#344a65'} fontWeight={showWeekdays ? 400 : 600}>
                            {String(date.getDate()).padStart(2, '0')}
                          </text>
                          {showWeekdays && <text data-weekday={fmtDate(date)} x={x+colW/2} y={HDR_H - 4}
                            fontSize={colW >= 24 ? 11 : 10} textAnchor="middle" fill={rest ? '#1865bc' : '#6b7480'}>
                            {colW >= 24 ? '周' : ''}{WEEKDAY_CN[date.getDay()]}
                          </text>}
                        </g>
                      )
                    })
                }
              </>
            ) : (
              <>
                {/* ── 小时级 + 默认：顶 = 日期(周X)，二 = 小时（每天 24 格）── */}
                {dayTicks.map(d => {
                  const date = addDays(origin, d)
                  const dow = date.getDay()
                  const rest = restDays.has(d)
                  const x = d * colW
                  const wd = WEEKDAY_CN[dow]
                  const pad = (n: number) => String(n).padStart(2, '0')
                  const { center, space } = captionBounds(x, x + colW)
                  const month = pad(date.getMonth() + 1), day = pad(date.getDate())
                  const longDate = `${month}月${day}日(${wd})`
                  const label = space >= 124 ? `${date.getFullYear()}年${longDate}`
                    : space >= 80 ? longDate : space >= 40 ? `${month}/${day}` : `${day}日`
                  const prevDate = d > 0 ? addDays(origin, d - 1) : null
                  const monthBoundary = prevDate && prevDate.getMonth() !== date.getMonth()
                  return (
                    <g key={`htd${d}`}>
                      {rest && (
                        <rect x={x} y={0} width={colW} height={HDR_H1} fill="#f3f4f6" opacity={0.4} />
                      )}
                      <line x1={x} y1={0} x2={x} y2={HDR_H1}
                            stroke={monthBoundary ? '#9ca3af' : '#e5e7eb'} />
                      {space >= 28 && (
                        <text data-hour-date={fmtDate(date)} x={center} y={HDR_H1 - 8} fontSize={11} textAnchor="middle"
                              fill={rest ? '#7589a4' : '#344a65'} fontWeight={600}>
                          {label}
                        </text>
                      )}
                    </g>
                  )
                })}
                {(() => {
                  // 二级：小时网格，标签密度自适应。任何能塞下数字的宽度都尽量显示。
                  const slotW = colW / 24
                  // 至少显示 0/12（或 0/6/12/18）的稀疏标签
                  const labelEvery =
                    slotW >= 50 ? 1
                    : slotW >= 28 ? 2
                    : slotW >= 16 ? 3
                    : slotW >= 8  ? 6
                    : slotW >= 4  ? 12
                    : 0
                  // 网格线密度：颜色按重要性区分
                  const showAllLines = slotW >= 8
                  const nodes: React.ReactNode[] = []
                  for (const d of dayTicks) {
                    for (let hh = 0; hh < 24; hh++) {
                      const x = d * colW + hh * slotW
                      const isMidnight = hh === 0
                      const isMajor = labelEvery > 0 && hh % labelEvery === 0
                      // 不显示所有线时只显示标签对应的整点线
                      if (!showAllLines && !isMidnight && !isMajor) continue
                      const showLabel = labelEvery > 0 && hh % labelEvery === 0
                      nodes.push(
                        <g key={`hh${d}_${hh}`}>
                          <line x1={x} y1={HDR_H1} x2={x} y2={HDR_H}
                                stroke={isMidnight ? '#d1d5db' : (isMajor ? '#e5e7eb' : '#f3f4f6')} />
                          {showLabel && (
                            <text x={x + slotW / 2} y={HDR_H - 6} fontSize={9}
                                  textAnchor="middle"
                                  fill={isMidnight ? '#374151' : '#6b7280'}>
                              {String(hh).padStart(2,'0')}
                            </text>
                          )}
                        </g>
                      )
                    }
                  }
                  return nodes
                })()}
              </>
            )}
            {/* Date markers aligned under day numbers */}
            {(() => {
              const nodes: React.ReactNode[] = []
              const LBL_Y = HDR_H + MARKER_H - 5
              // 项目起止：结束日期始终取 max(项目设定 end_date, 所有任务最晚 end_date)
              const psRaw = currentProject?.start_date ?? null
              let maxTaskEnd = ''
              tasks.forEach(t => {
                const e = t.end_date ? String(t.end_date) : ''
                if (e && e > maxTaskEnd) maxTaskEnd = e
              })
              const projEnd = currentProject?.end_date ? String(currentProject.end_date) : ''
              let peRaw: string | null = null
              if (projEnd && maxTaskEnd) peRaw = projEnd > maxTaskEnd ? projEnd : maxTaskEnd
              else peRaw = projEnd || maxTaskEnd || null
              const toMarkerDate = (s: string) => {
                if (isMinute) return new Date(s)
                const d = s.includes('T') ? s.split('T')[0] : s
                return new Date(d + 'T00:00:00')
              }
              if (psRaw && peRaw) {
                const start = dateToX(toMarkerDate(psRaw))
                const end = dateToX(toMarkerDate(peRaw))
                const y = HDR_H + MARKER_H/2
                nodes.push(<path key="project-span" d={`M${start},${y-4}v8m0,-4H${end}m0,-4v8`} fill="none" stroke="#a8b9ce" strokeWidth={2.5} />)
              }
              if (psRaw) {
                const x = dateToX(toMarkerDate(psRaw))
                nodes.push(
                  <text key="lbl-ps" x={x-3} y={LBL_Y} fontSize={10} textAnchor="end"
                        fill="#63758c" fontWeight={500}>{isMinute ? '开始时间' : '开始日期'}</text>
                )
              }
              if (peRaw) {
                const x = dateToX(toMarkerDate(peRaw))
                nodes.push(
                  <text key="lbl-pe" x={x+3} y={LBL_Y} fontSize={10} textAnchor="start"
                        fill="#63758c" fontWeight={500}>{isMinute ? '结束时间' : '结束日期'}</text>
                )
              }
              for (const pl of projectLines) {
                if (!pl.visible) continue
                const dateStr = (pl.line_date ?? '').split('T')[0]
                if (!dateStr) continue
                const x = dateToX(new Date(dateStr + 'T00:00:00'))
                nodes.push(
                  <text key={`lbl-pl-${pl.id}`} x={x+3} y={LBL_Y} fontSize={10}
                        fill={pl.color} fontWeight={600}>{pl.name}</text>
                )
              }
              if (calendarToday != null && badges.today != null) {
                nodes.push(<g key="calendar-today" data-calendar-today="label" data-date={today}
                  transform={`translate(${badges.today} ${HDR_H})`} pointerEvents="none">
                  <rect width={42} height={MARKER_H} rx={4} fill="#ffe3e6" />
                  <text x={21} y={14} textAnchor="middle" fontSize={12} fill="#b6243b">今天</text>
                </g>)
              }
              if (statusMarker) {
                const { x } = statusMarker
                const badgeWidth = todayMarker ? 42 : 66
                const caption = todayMarker ? '今天' : '状态日期'
                const fixedMarker = todayMarker || !!viewSnapshot?.statusReview
                const badgeX = (todayMarker ? badges.today : badges.status) ?? x
                nodes.push(<g key="status-marker" data-status-date-handle={todayMarker ? undefined : 'label'}
                  data-today-marker={todayMarker ? 'label' : undefined} data-date={effectiveChartStatusDate}
                  transform={`translate(${x} ${HDR_H})`} style={{cursor:fixedMarker ? 'default' : 'col-resize'}}
                  onMouseDown={fixedMarker ? undefined : startStatusDateDrag}>
                  <title>{`${caption} · ${statusMarker.label}`}</title>
                  <rect x={badgeX-x} width={badgeWidth} height={MARKER_H} rx={4} fill="#d83d53" />
                  <text x={badgeX-x+badgeWidth/2} y={14} textAnchor="middle" fontSize={12} fill="white">{caption}</text>
                </g>)
              }
              return nodes
            })()}
          </svg>
        </div>
        <div
          ref={rightRef}
          data-timeline-scroll data-rendered-dependency-count={visibleDependencies.length} data-col-width={colW} data-origin={fmtDt(origin)} data-time-unit={unit}
          onScroll={onRightBodyScroll}
          className="flex-1 overflow-auto min-h-0"
          style={{ cursor: statusDateDrag ? 'col-resize' : drag ? 'ew-resize' : connect ? 'crosshair' : 'default' }}
        >
          <svg ref={svgRef}
               width={timelineWidth} height={plotHeight}
               style={{ display:'block', minWidth:'100%' }}
               onClick={() => setSelectedDep(null)}>
          <defs>
            <pattern id="gantt-slack-hatch" width="8" height="8" patternUnits="userSpaceOnUse">
              <path d="M-2 2L2-2M0 8L8 0M6 10L10 6" stroke="#aab3bb" strokeWidth="3" />
            </pattern>
            <marker id="dep-arrow" viewBox="0 0 8 8" refX="7" refY="4"
                    markerWidth="5" markerHeight="5" orient="auto">
              <path d="M0,0 L8,4 L0,8 Z" fill="#efa52e" />
            </marker>
            <marker id="dep-arrow-sel" viewBox="0 0 8 8" refX="7" refY="4"
                    markerWidth="5" markerHeight="5" orient="auto">
              <path d="M0,0 L8,4 L0,8 Z" fill="#ef4444" />
            </marker>
            <marker id="dep-arrow-trace" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="5" markerHeight="5" orient="auto">
              <path d="M0,0 L8,4 L0,8 Z" fill="#7c3aed" />
            </marker>
            <marker id="connect-arrow" viewBox="0 0 8 8" refX="7" refY="4"
                    markerWidth="5" markerHeight="5" orient="auto">
              <path d="M0,0 L8,4 L0,8 Z" fill="#f5a623" />
            </marker>
          </defs>

          {colW < 7
            ? periods.map(({x, label}) => <line key={x} data-grid-period={label}
                x1={x} y1={0} x2={x} y2={plotHeight} stroke="#dae3ee" />)
            : colW < 14
            ? /* 周视图：每7天画分隔线 */
              (() => {
                const nodes: React.ReactNode[] = []
                for (const week of tickIndices(colW * 7, Math.ceil(totalDays / 7))) {
                      const d = week * 7
                  const x = d * colW
                  nodes.push(
                    <line key={`bw${d}`} x1={x} y1={0} x2={x} y2={plotHeight} stroke="#e8edf4" />
                  )
                }
                return nodes
              })()
            : /* 日视图：项目休息日、非工作时段与日期分隔线 */
              dayTicks.map(d => {
                const x = d * colW
                const rest = restDays.has(d)
                return (
                  <g key={`bd${d}`} data-grid-date={fmtDate(tickDate(d))} data-rest-day={rest || undefined}>
                    {rest ? <rect x={x} y={0} width={colW} height={plotHeight} fill="#f5f8fc"/> :
                      offHours.map(([a,b]) => <rect key={a} x={x + a * colW / 24} width={(b-a) * colW / 24}
                        height={plotHeight} fill="#f6f8fc" pointerEvents="none" data-rest-hours={a + '-' + b} />)}
                    <line x1={x} y1={0} x2={x} y2={plotHeight} stroke="#e8edf4" />
                  </g>
                )
              })
          }

          {colW >= 240 && dayTicks.map(d =>
            <g key={d} data-hour-grid={d} pointerEvents="none">
              {Array.from({length:23},(_,i)=>(d+(i+1)/24)*colW).map((x,h)=>
                <line key={h} x1={x} x2={x} y1={0} y2={plotHeight} stroke="#ebedef" />)}
            </g>)}

          {/* Row lines */}
          {viewportSlots.map(({ index: i })=>(
            <line key={`rl${i}`} x1={0} y1={(i+1)*ROW_H}
                  x2="100%" y2={(i+1)*ROW_H} stroke="#e8edf4" />
          ))}

          {/* Match the group, selected and hover bands in the task table. */}
          {viewportRows.map(({ row, index: i }) => {
            const selected = selectedSet.has(row.task.id)
            const hover = hoveredBar === row.task.id
            return selected || row.hasChildren || hover
              ? <rect key={`sh${i}`} x={0} y={i*ROW_H} width="100%" height={ROW_H-1} pointerEvents="none"
                  fill={selected ? '#cfe5ff' : hover ? '#e9f4ff' : '#eaf0f9'} opacity={selected ? 0.6 : 0.48} />
              : null
          })}

          {/* Comparison baseline bars (版本对比 / 差异基线) */}
          {(showComparison || diffFilter) && comparisonMap.size > 0 && viewportRows.map(({ row, index: i }) => {
            const t = previewMap[row.task.id] ?? row.task
            const ct = comparisonMap.get(t.id)
            if (!ct?.start_date || !ct?.end_date) return null

            const cx = dateToX(new Date(ct.start_date))
            const cw = Math.max(subdayDrag ? 4 : colW * 0.4, dateToX(new Date(ct.end_date)) - cx)
            // 基线条位于当前任务条正下方
            const ch = diffFilter ? 10 : 7
            const cy = i * ROW_H + BAR_TOP + BAR_H + 1

            const variance = taskScheduleVariance(t, ct)
            const endDeltaMins = variance.finish ?? 0
            const startDeltaMins = variance.start ?? 0
            const durationDeltaMins = variance.duration ?? 0
            // 颜色：延后=红，提前=绿，准时=灰
            const colorDelta = endDeltaMins || durationDeltaMins || startDeltaMins
            const barColor = colorDelta > 0 ? '#ef4444' : colorDelta < 0 ? '#22c55e' : '#9ca3af'
            const barOpacity = colorDelta === 0 ? 0.4 : 0.6
            const startDeltaLabel = formatCompareDelta(startDeltaMins, isMinute)
            const endDeltaLabel = formatCompareDelta(endDeltaMins, isMinute)
            const durationDeltaLabel = formatCompareDelta(durationDeltaMins, isMinute)
            const dateLabel = (date: string | null) => toDateTimeStr(date)?.slice(0, isMinute ? 16 : 10).replace('T', ' ') ?? '—'
            const tooltip = `${comparison ? `对比版本：${comparison.versionName}` : `固定基线：${statusBaseline?.sourceVersionName}`}\n${t.name}\n基线开始：${dateLabel(ct.start_date)}；当前开始：${dateLabel(t.start_date)}\n基线完成：${dateLabel(ct.end_date)}；当前完成：${dateLabel(t.end_date)}\n基线工期：${formatBaselineDuration(ct.duration, isMinute)}；当前工期：${formatBaselineDuration(t.duration, isMinute)}\n开始偏差：${formatBaselineDuration(variance.start, isMinute, true)}；完成偏差：${formatBaselineDuration(variance.finish, isMinute, true)}；工期偏差：${formatBaselineDuration(variance.duration, isMinute, true)}`

            if (ct.is_milestone) {
              const r = 5, mx = cx, my = cy + ch / 2
              return (
                <g key={`cmp-${t.id}`} data-baseline-bar={t.id} data-baseline-source={comparison ? 'version' : 'fixed'}>
                  <title>{tooltip}</title>
                  <polygon
                    points={`${mx},${my-r} ${mx+r},${my} ${mx},${my+r} ${mx-r},${my}`}
                    fill={barColor} opacity={barOpacity} stroke={barColor} strokeWidth={1}
                  />
                  {endDeltaLabel && (
                    <text x={mx + r + 6} y={my + 3} fontSize={9} fill={barColor} fontWeight="600" style={{ pointerEvents: 'none' }}>
                      {endDeltaLabel}
                    </text>
                  )}
                </g>
              )
            }

            // 差异模式下用虚线边框突出基线条
            const rightEdge = Math.max(t.end_date ? dateToX(new Date(t.end_date)) : cx, cx + cw) + 4
            return (
              <g key={`cmp-${t.id}`} data-baseline-bar={t.id} data-baseline-source={comparison ? 'version' : 'fixed'}>
                <title>{tooltip}</title>
                <rect x={cx} y={cy} width={cw} height={ch} fill={barColor} opacity={barOpacity} rx={2}
                  stroke={diffFilter ? barColor : 'none'} strokeWidth={diffFilter ? 0.8 : 0}
                  strokeDasharray={diffFilter ? '3,2' : 'none'} />
                {(startDeltaLabel || endDeltaLabel || durationDeltaLabel) && (
                  <text
                    x={rightEdge}
                    y={cy + ch / 2 + 3}
                    fontSize={9}
                    fill={barColor}
                    fontWeight="600"
                    style={{ pointerEvents: 'none' }}
                  >
                    {startDeltaLabel && `开始${startDeltaLabel}`}
                    {startDeltaLabel && endDeltaLabel && '  '}
                    {endDeltaLabel && `结束${endDeltaLabel}`}
                    {durationDeltaLabel && `  工期${durationDeltaLabel}`}
                  </text>
                )}
              </g>
            )
          })}

          {/* Shadows use the actual finish, not the minimum clickable bar width.
              Draw underneath links so both connection handles remain usable. */}
          {(showTotal || showFree) && viewportRows.map(({ row: { task }, index }) => {
            const timing = scheduleAnalysis?.tasks.get(task.id)
            if (!timing || !task.end_date) return null
            const total = showTotal ? slackWidth(task.end_date, timing.totalSlack ?? 0) : 0
            const free = showFree ? slackWidth(task.end_date, timing.freeSlack ?? 0) : 0
            if (!total && !free) return null
            const x = dateToX(new Date(task.end_date))
            const y = index * ROW_H + BAR_TOP
            return <g key={task.id} data-slack-for={task.id} pointerEvents="none" aria-hidden="true">
              {total > 0 && <rect x={x} y={y} width={total} height={BAR_H} fill="url(#gantt-slack-hatch)"
                stroke="#aab3bb" strokeWidth={0.7} rx={1} opacity={0.8} data-float="total" />}
              {free > 0 && <rect x={x} y={total ? y+BAR_H-2 : y} width={free} height={total ? 2 : BAR_H}
                fill={total ? '#688695' : 'url(#gantt-slack-hatch)'} stroke="#688695" strokeWidth={total ? 0 : 0.7} data-float="free" />}
            </g>
          })}

          {/* Fixed guides go behind the task text and assignees. Only the
              editable cutoff needs to cross the bars while it is moving. */}
          {calendarToday != null && <line data-calendar-today="body" x1={calendarToday} x2={calendarToday}
            y1={0} y2={plotHeight} stroke="#e4485c" strokeWidth={1.5} strokeDasharray="5 3" pointerEvents="none" />}
          {statusMarker && !statusDateDrag && <line x1={statusMarker.x} x2={statusMarker.x} y1={0} y2={plotHeight}
            data-today-marker={todayMarker ? 'body' : undefined} stroke="#e4485c" strokeWidth={1.5} pointerEvents="none" />}
          {statusMarker && !todayMarker && !viewSnapshot?.statusReview && <line
            x1={statusMarker.x} y1={0} x2={statusMarker.x} y2={plotHeight}
            stroke="transparent" strokeWidth={14}
            style={{ cursor: viewSnapshot ? 'ew-resize' : 'col-resize' }}
            data-status-date-handle="body"
            role="slider" tabIndex={0} aria-label="状态日期线" aria-valuetext={statusMarker.label}
            onKeyDown={handleStatusDateKey}
            onMouseDown={startStatusDateDrag}
          />}

          {/* Dependency arrows — 渲染在 bar 之前，避免 10px 命中带覆盖任务条阻挡拖拽 */}
          {visibleDependencies.map(({ dep, x1, x2, y1, y2, path: d }) => {
            const isSel = selectedDep === dep.id
            const traced = traceHighlight?.dependencyIds.has(dep.id)
            const driving = critical?.criticalDependencies.has(dep.id)
            const midPtX = (x1+x2)/2
            const midPtY = (y1+y2)/2
            const isDragTarget = depDrag?.depId === dep.id && depDrag.dragging
            return (
              <g key={dep.id} data-dependency-id={dep.id} data-critical={driving || undefined} data-trace-edge={traced ? 'true' : undefined}>
                <path d={d} stroke="transparent" strokeWidth={10} fill="none"
                      role="button" tabIndex={0} aria-haspopup="dialog"
                      aria-label={`设置依赖：${taskById.get(dep.from_task_id)?.name} → ${taskById.get(dep.to_task_id)?.name}`}
                      style={{ cursor: 'pointer' }}
                      onKeyDown={e => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault(); e.stopPropagation()
                          setSelectedDep(dep.id); setEditingDepId(dep.id)
                        }
                      }}
                      onClick={e=>{
                        e.stopPropagation()
                        // 若刚完成拖拽则不触发选中切换
                        if (depDragJustEndedRef.current) {
                          depDragJustEndedRef.current = false
                          return
                        }
                        e.currentTarget.focus({ preventScroll: true })
                        setSelectedDep(dep.id); setEditingDepId(dep.id)
                      }}
                      onMouseDown={e=>onDepLineMouseDown(e, dep, midPtX, midPtY)} />
                <path d={d}
                      stroke={traced ? '#7c3aed' : isDragTarget ? '#3b82f6' : isSel || driving ? '#ef4444' : '#efa52e'}
                      strokeWidth={traced || isDragTarget ? 2.5 : isSel || driving ? 2 : 1.5}
                      strokeDasharray={isDragTarget ? '5 3' : undefined}
                      fill="none" markerEnd={`url(#dep-arrow${traced ? '-trace' : isDragTarget || isSel || driving ? '-sel' : ''})`}
                      style={{ pointerEvents:'none' }} />

              </g>
            )
          })}

          {/* Task bars */}
          {viewportRows.map(({ row, index: i }) => {
            const t = row.task
            if (!t.start_date || !t.end_date) return null
            const customColor=assignmentMeta?.[t.id]?.color
            const isCritical = critical?.criticalTasks.has(t.id)
            const traced = traceHighlight?.taskIds.has(t.id)
            const x  = dateToX(new Date(t.start_date))
            // 最小条宽：天级用 0.4 个列宽（保证不足一天的任务可见）；
            // 小时级走绝对像素，避免小时级任务被拉成"一天"宽。
            const minW = subdayDrag ? 4 : colW * 0.4
            const w  = Math.max(minW, dateToX(new Date(t.end_date))-x)
            const y  = i*ROW_H + BAR_TOP
            const isDragging = !!previewMap[t.id]

            const progress = progressFor(t)
            const inactiveDim = inactiveSet.has(t.id) ? 0.35 : appearance.fadeCompleted && progress >= 100 ? 0.46 : 1
            const avatars = appearance.avatars && !row.hasChildren ? taskAvatars(assignedLabel(t), BAR_H) : null
            const placement = appearance.taskName

            // 截止日期标记：红色虚线 + 超期时标记超出段
            const deadlinePrecision = hasHourTime(t.deadline) ? 16 : 10
            const deadlineStr = t.deadline?.slice(0,deadlinePrecision)
            const endStrForDL = t.end_date?.slice(0,deadlinePrecision)
            const overdue = !!(deadlineStr && endStrForDL && endStrForDL > deadlineStr) && !row.hasChildren
            const deadlineAt = parseLocal(deadlineStr)
            const deadlineX = deadlineAt ? dateToX(deadlineAt) : null
            const deadlineMarker = indicators.deadlineDate && deadlineStr && deadlineX != null && !row.hasChildren ? (
              <g style={{ pointerEvents: 'none' }}>
                <line x1={deadlineX} y1={y-3} x2={deadlineX} y2={y+BAR_H+3}
                      stroke="#dc2626" strokeWidth={1.5} strokeDasharray="3,2" />
                <polygon points={`${deadlineX},${y-5} ${deadlineX+7},${y-2} ${deadlineX},${y+1}`} fill="#dc2626" />
                {overdue && deadlineX < x + w && (
                  <rect x={Math.max(deadlineX, x)} y={y}
                        width={(x + w) - Math.max(deadlineX, x)} height={BAR_H}
                        fill="#dc2626" opacity={0.28} rx={2} />
                )}
                {overdue && (
                  <text x={x + w + 4} y={y + BAR_H/2 + 3} fontSize={10}
                        fill="#dc2626" fontWeight="700">⚠ 超期</text>
                )}
              </g>
            ) : null

            // 限制日期标记：紫色菱形（位置+方向提示限制类型）
            const cDateStr = t.constraint_date?.slice(0,hasHourTime(t.constraint_date) ? 16 : 10)
            const cTypeStr = t.constraint_type || null
            const constraintAt = parseLocal(cDateStr)
            const cDateX = constraintAt ? dateToX(constraintAt) : null
            const constraintMarker = indicators.constraintDate && cDateStr && cDateX != null && !row.hasChildren ? (() => {
              const cy = y + BAR_H/2
              const r = 4
              const arrow = cTypeStr === 'startnoearlierthan'
                ? <polygon points={`${cDateX+r+1},${cy-3} ${cDateX+r+5},${cy} ${cDateX+r+1},${cy+3}`} fill="#7c3aed" />
                : cTypeStr === 'finishnolaterthan'
                ? <polygon points={`${cDateX-r-1},${cy-3} ${cDateX-r-5},${cy} ${cDateX-r-1},${cy+3}`} fill="#7c3aed" />
                : null
              return (
                <g style={{ pointerEvents: 'none' }}>
                  <line x1={cDateX} y1={y-3} x2={cDateX} y2={y+BAR_H+3}
                        stroke="#7c3aed" strokeWidth={1.2} strokeDasharray="2,2" opacity={0.7} />
                  <polygon points={`${cDateX},${cy-r} ${cDateX+r},${cy} ${cDateX},${cy+r} ${cDateX-r},${cy}`}
                           fill="#ede9fe" stroke="#7c3aed" strokeWidth={1.2} />
                  {arrow}
                </g>
              )
            })() : null

            if (t.is_milestone) {
              const r=BAR_H/2, cx=x, cy=y+r
              const label = layoutTaskLabel(t.name, x - r, r * 2, viewport, { milestone: true, placement, avatarWidth: avatars?.width })
              return (
                <g key={t.id}
                   style={{ cursor:'pointer', opacity: (isDragging?0.7:1) * inactiveDim }}
                   onMouseEnter={e => { setHoveredBar(t.id); setHoverPoint({ x: e.clientX, y: e.clientY }) }}
                   onMouseLeave={()=>setHoveredBar(null)}
                   data-task-bar={t.id} data-overdue={highlightedOverdue?.has(t.id) || undefined}
                   data-critical={isCritical || undefined}
                   onDoubleClick={e => { e.stopPropagation(); if (onCollaborate&&!row.hasChildren) onCollaborate(t.id); else if (!readOnly) setEditModalTaskId(t.id) }}
                 onClick={e => handleBarClick(e, t.id)}
                   onContextMenu={e=>openTaskMenu(e,t.id)}
                   onMouseDown={e => onBarMouseDown(e, t)}>
                  {avatars && <TaskAvatars avatars={avatars} barEnd={cx+r} cy={cy} separator={label?.anchor === 'start'} />}
                  {label && <text data-chart-label="outside" x={label.x} y={cy+4} fontSize={12} textAnchor={label.anchor} className="timeline-label" fill="#435d7c" pointerEvents="none">{label.text}</text>}
                  <polygon data-link-body="" points={`${cx},${cy-r} ${cx+r},${cy} ${cx},${cy+r} ${cx-r},${cy}`}
                           fill={traced ? '#a78bfa' : isCritical ? '#e74a32' : customColor??'#fbbf24'}
                           stroke={traced ? '#6d28d9' : isCritical ? '#ac3323' : '#f59e0b'} strokeWidth={1} />
                  {renderLinkHandles(t, i, cx-r, cx+r, cy)}
                  {deadlineMarker}
                  {constraintMarker}
                </g>
              )
            }

            if (row.hasChildren) {
              const onPath = critical?.criticalSummaries.has(t.id)
              const sPct = summaryProgressMap.get(t.id) ?? 0
              const label = layoutTaskLabel(t.name, x, w, viewport, { summary: true, progress: sPct, placement })
              const sDoneW = w * Math.max(0, Math.min(1, sPct / 100))
              return (
                <g key={t.id}
                   onMouseEnter={e => { setHoveredBar(t.id); setHoverPoint({ x: e.clientX, y: e.clientY }) }}
                   onMouseLeave={() => setHoveredBar(null)}
                   data-task-bar={t.id} data-overdue={highlightedOverdue?.has(t.id) || undefined}
                   data-critical-summary={onPath || undefined}
                   onDoubleClick={e => { e.stopPropagation(); if (onCollaborate&&!row.hasChildren) onCollaborate(t.id); else if (!readOnly) setEditModalTaskId(t.id) }}
                 onClick={e => handleBarClick(e, t.id)}
                   onContextMenu={e=>openTaskMenu(e,t.id)}
                   onMouseDown={e=>{ if(e.button!==0)return; onBarMouseDown(e,t) }}
                   style={{ cursor:'grab', opacity: (isDragging?0.7:1) * inactiveDim }}>
                  <rect x={x} y={y} width={w} height={BAR_H} fill="transparent" />
                  {label && <text data-chart-label="summary" x={label.x} y={y+BAR_H/2+1} fontSize={12} fill={traced ? '#4c1d95' : onPath ? '#982819' : '#256447'}
                    fontWeight={600} pointerEvents="none">{label.text}</text>}
                  <rect x={x} y={y+BAR_H-4} width={w} height={4} rx={2} fill={traced ? '#c4b5fd' : onPath ? '#ffb9ae' : customColor ?? '#9dd7ba'} />
                  {sDoneW > 0 && <rect x={x} y={y+BAR_H-4} width={sDoneW} height={4} rx={2}
                    fill={traced ? '#8b5cf6' : onPath ? '#e74a32' : customColor ? `color-mix(in srgb, ${customColor} 72%, black)` : '#36996e'} />}
                </g>
              )
            }

            const pct   = Math.max(0, Math.min(1, progress / 100))
            const doneW = w * pct
            const timing = scheduleAnalysis?.tasks.get(t.id)
            const shadow = slackWidth(t.end_date, Math.max(0, showTotal ? timing?.totalSlack ?? 0 : 0, showFree ? timing?.freeSlack ?? 0 : 0))
            const hovered = hoveredBar === t.id
            const label = layoutTaskLabel(t.name, x, w, viewport, { progress: pct > 0 ? Math.round(pct * 100) : undefined,
              slack: shadow, placement, avatarWidth: avatars?.width })
            const barBg = traced ? t.id === traceHighlight?.focusId ? '#a78bfa' : '#ddd6fe' : isCritical ? '#ffcbc1' : customColor ?? '#a4e4e3'
            const barDone = traced ? '#7547d4' : isCritical ? '#f55d46' : customColor ? `color-mix(in srgb, ${customColor} 72%, black)` : '#087b83'
            const ink = traced ? '#301865' : isCritical ? '#35120d' : customColor ? customBarInk(customColor) : '#084951'
            const doneInk = traced ? '#fff' : isCritical ? ink : customColor ? customBarInk(customColor, true) : '#fff'
            const split = label?.inside && doneW > 0.5 && doneW < w && ink !== doneInk
            const gradient = `${inkId}-ink-${i}`
            const outline = isCritical && !traced ? '#bd4835' : !traced && !customColor ? '#55bbb9' : undefined

            return (
              <g key={t.id} style={{ opacity: (isDragging?0.65:1) * inactiveDim }}
                 onMouseEnter={e => { setHoveredBar(t.id); setHoverPoint({ x: e.clientX, y: e.clientY }) }}
                 onMouseLeave={()=>setHoveredBar(null)}
                 data-task-bar={t.id} data-overdue={highlightedOverdue?.has(t.id) || undefined}
                 data-critical={isCritical || undefined}
                 onDoubleClick={e => { e.stopPropagation(); if (onCollaborate&&!row.hasChildren) onCollaborate(t.id); else if (!readOnly) setEditModalTaskId(t.id) }}
                 onClick={e => handleBarClick(e, t.id)}
                 onContextMenu={e=>openTaskMenu(e,t.id)}
                 onMouseMove={(e) => {
                   // 动态更新光标样式
                   const mouseX = getSvgX(e.clientX)
                   const EDGE_SIZE = 15
                   let cursor = 'grab'
                   // 短条整体平移，不显示 resize 光标
                   if (w > EDGE_SIZE * 2) {
                     if (mouseX < x + EDGE_SIZE) cursor = 'ew-resize'
                     else if (mouseX > x + w - EDGE_SIZE) cursor = 'ew-resize'
                   }
                   e.currentTarget.style.cursor = cursor
                 }}>
                {/* 任务条背景（整个区域，无交互） */}
                <rect data-bar-background="" x={x} y={y} width={w} height={BAR_H} fill={barBg} rx={4}
                      stroke={outline} strokeWidth={0.8} pointerEvents="none" />
                {doneW>0.5 && (
                  <rect data-bar-progress="" x={x} y={y} width={doneW} height={BAR_H} fill={barDone} rx={4} pointerEvents="none" />
                )}
                {/* Switch the text color exactly where the progress fill ends. */}
                {split && <linearGradient id={gradient} gradientUnits="userSpaceOnUse" x1={x} x2={x + w} y1={0} y2={0}>
                  <stop offset={pct} stopColor={doneInk} /><stop offset={pct} stopColor={ink} />
                </linearGradient>}
                {avatars && <TaskAvatars avatars={avatars} barEnd={x+w+shadow} cy={y+BAR_H/2} separator={label?.anchor === 'start'} />}
                {label && <text data-chart-label={label.inside ? 'inside' : 'outside'}
                  x={label.x} y={y+BAR_H/2+4} fontSize={12} textAnchor={label.anchor} pointerEvents="none"
                  className={label.inside ? undefined : 'timeline-label'}
                  fill={!label.inside ? isCritical && !traced ? '#982819' : '#435d7c'
                    : split ? `url(#${gradient})` : pct === 1 ? doneInk : ink}>
                  {label.text}
                </text>}
                {/* 边缘高亮提示：hover时显示左右边缘的resize区域 */}
                {hovered && w > 30 && (
                  <>
                    {/* 左边缘提示 */}
                    <rect x={x} y={y} width={15} height={BAR_H} fill="rgba(0,0,0,0.1)" rx={3}
                          style={{ pointerEvents:'none' }} />
                    {/* 右边缘提示 */}
                    <rect x={x+w-15} y={y} width={15} height={BAR_H} fill="rgba(0,0,0,0.1)" rx={3}
                          style={{ pointerEvents:'none' }} />
                  </>
                )}
                {/* 单一交互层：根据鼠标位置自动判断操作类型 */}
                <rect data-link-body="" x={x} y={y} width={w} height={BAR_H} fill="transparent"
                      onMouseDown={e=>onBarMouseDown(e,t)}
                      style={{ cursor:'grab' }} />
                {renderLinkHandles(t, i, x, x+w, y+BAR_H/2)}
                {deadlineMarker}
                {constraintMarker}
              </g>
            )
          })}

          {/* Live connect line */}
          {connect && (
            <path d={`M${connect.fromX},${connect.fromY} L${connect.curX},${connect.curY}`}
                  stroke="#f5a623" strokeWidth={2} strokeDasharray="5 3" fill="none"
                  markerEnd="url(#connect-arrow)" style={{ pointerEvents:'none' }} />
          )}

          {/* 依赖线拖拽中的 lag 提示 */}
          {depDrag && depDrag.dragging && (() => {
            const newLag = depDrag.startLag + depDrag.deltaLag
            const label = `延迟 ${fmtMinDur(newLag, { signed: true, dayOnly: !isMinute && newLag % 1440 === 0 })}`
            const badgeW = Math.max(72, label.length * 9)
            const bx = depDrag.labelX - badgeW/2
            const by = depDrag.labelY - 28
            return (
              <g style={{ pointerEvents:'none' }}>
                <rect x={bx} y={by} width={badgeW} height={22} rx={4}
                      fill="#1e40af" opacity={0.92} />
                <text x={depDrag.labelX} y={by+15} textAnchor="middle"
                      fontSize={12} fill="white" fontWeight="bold">
                  {label}
                </text>
              </g>
            )
          })()}

          {/* Project start / end lines */}
          {(() => {
            const nodes: React.ReactNode[] = []
            const psRaw = currentProject?.start_date ?? null
            // 结束线对齐到 max(项目 end_date, 所有任务最晚 end_date)
            let maxTaskEnd = ''
            tasks.forEach(t => {
              const e = t.end_date ? String(t.end_date) : ''
              if (e && e > maxTaskEnd) maxTaskEnd = e
            })
            const projEnd = currentProject?.end_date ? String(currentProject.end_date) : ''
            let peRaw: string | null = null
            if (projEnd && maxTaskEnd) peRaw = projEnd > maxTaskEnd ? projEnd : maxTaskEnd
            else peRaw = projEnd || maxTaskEnd || null
            const toLineDate = (s: string) => {
              if (isMinute) return new Date(s)
              const d = s.includes('T') ? s.split('T')[0] : s
              return new Date(d + 'T00:00:00')
            }
            if (psRaw) {
              const px = dateToX(toLineDate(psRaw))
              nodes.push(
                <g key="proj-start">
                  <line x1={px} y1={0} x2={px} y2={plotHeight}
                        stroke="#97acc6" strokeWidth={1.25} strokeDasharray="4 4" pointerEvents="none" />
                </g>
              )
            }
            if (peRaw) {
              const px = dateToX(toLineDate(peRaw))
              nodes.push(
                <g key="proj-end">
                  <line x1={px} y1={0} x2={px} y2={plotHeight}
                        stroke="#97acc6" strokeWidth={1.25} strokeDasharray="4 4" pointerEvents="none" />
                </g>
              )
            }
            return nodes
          })()}

          {/* Project lines (label is rendered in the header SVG, aligned with 开始日期/结束日期) */}
          {projectLines.filter(pl => pl.visible).map(pl => {
            const dateStr = (pl.line_date ?? '').split('T')[0]
            if (!dateStr) return null
            const px = dateToX(new Date(dateStr + 'T00:00:00'))
            return (
              <g key={pl.id}>
                <line x1={px} y1={0} x2={px} y2={plotHeight}
                      stroke={pl.color} strokeWidth={2} strokeDasharray="4 4" />
              </g>
            )
          })}
          {/* Status date */}
          {statusMarker && statusDateDrag && (() => {
            const { x: sx, label } = statusMarker
            const badgeW = Math.max(92, label.length * 7 + 16)
            return (
              <g pointerEvents="none">
                <line x1={sx} y1={0} x2={sx} y2={plotHeight} stroke="#e4485c" strokeWidth={2.5} />
                <rect x={sx - badgeW / 2} y={8} width={badgeW} height={24} rx={4} fill="#ef4444" opacity={0.94} />
                <text x={sx} y={24} textAnchor="middle" fontSize={12} fill="white" fontWeight={700}>{label}</text>
              </g>
            )
          })()}

        </svg>
        </div>
      </div>

      </div>
      </div>
      {/* Menus and dialogs stay in screen coordinates at every zoom level. */}
      {ctxMenu && (() => {
        const task=tasks.find(t=>t.id===ctxMenu.taskId)
        if(!task)return null
        const tid=task.id
        const close=()=>setCtxMenu(null)
        const settings:TaskCommand={label:readOnly?'查看自定义字段':'任务设置',icon:'settings',run:()=>{
          if(readOnly){close();setDetailTask(task)}else handleCtxEdit(tid)
        }}
        const groups:TaskCommand[][]=[[settings]]
        if (onCollaborate && !summarySet.has(tid)) groups[0].unshift({
          label:'任务协作',icon:'settings',run:()=>{close();onCollaborate(tid)},
        })
        if(personalRows) {
          const linked=deps.some(d=>d.from_task_id===tid||d.to_task_id===tid)
          const parentAllowed=!inactiveSet.has(tid) && canUseParent(task,summarySet.has(tid),linked,assignmentMeta?.[tid],personalRows.userId)
          groups.push([
            {label:'上方插入任务',icon:'add',run:()=>{close();personalRows.create(tid,'before')}},
            {label:'下方新增任务',icon:'add',run:()=>{close();personalRows.create(tid,'after')}},
            {label:'添加子任务',icon:'child',disabled:!parentAllowed,run:()=>{close();personalRows.create(tid,'inside')}},
          ])
          if(canDragRow(tid))groups.push([
            {label:'缩进为子任务',icon:'indent',disabled:!tasks.some(t=>!t.is_deleted&&t.parent_id===task.parent_id&&t.order_index<task.order_index),run:()=>handleCtxIndent(tid)},
            {label:'提升一级',icon:'outdent',disabled:!task.parent_id,run:()=>handleCtxOutdent(tid)},
          ])
        }
        if(!readOnly&&!viewSnapshot){
          const summary=summarySet.has(tid)
          const links=deps.filter(d=>d.from_task_id===tid||d.to_task_id===tid)
          const scheduling:TaskCommand[]=[
            {label:'上方插入任务',icon:'add',run:()=>handleCtxAddAbove(tid)},
            {label:'添加前置任务',icon:'link',run:()=>handleCtxAddPredecessor(tid),disabled:summary},
            {label:'添加后续任务',icon:'link',run:()=>handleCtxAddSuccessor(tid),disabled:summary},
            {label:task.auto_schedule===false?'设为自动任务':'设为手动任务',icon:'settings',run:()=>handleCtxToggleAutoSchedule(tid)},
            {label:'管理后续依赖',icon:'link',disabled:summary,run:()=>{close();setPredPopup(null);setSuccPopup({taskId:tid,x:Math.max(8,Math.min(ctxMenu.x,window.innerWidth-308)),y:Math.max(8,Math.min(ctxMenu.y,window.innerHeight-328))})}},
          ]
          groups.push([
            {label:'添加任务',icon:'add',run:()=>handleCtxAddBelow(tid)},
            {label:'添加子任务',icon:'child',disabled:task.is_milestone,run:()=>handleCtxAddSubtask(tid)},
            {label:'添加里程碑',icon:'milestone',run:()=>handleCtxAddMilestone(tid)},
          ],[
            {label:'缩进为子任务',icon:'indent',disabled:!tasks.some(t=>!t.is_deleted&&t.parent_id===task.parent_id&&t.order_index<task.order_index),run:()=>handleCtxIndent(tid)},
            {label:'提升一级',icon:'outdent',disabled:!task.parent_id,run:()=>handleCtxOutdent(tid)},
            {label:task.is_milestone?'转换为任务':'转换为里程碑',icon:'milestone',disabled:summary,run:()=>handleCtxConvertMilestone(tid)},
          ],[
            {label:'复制',icon:'copy',run:()=>{dispatch(copyTasks(selectedIds.includes(tid)?selectedIds:[tid]));close()}},
            {label:'粘贴',icon:'paste',disabled:!clipboard.length,children:[
              {label:'粘贴到上方',icon:'paste',run:()=>handleCtxCopyTo(tid,'before')},
              {label:'粘贴到下方',icon:'paste',run:()=>handleCtxCopyTo(tid,'after')},
            ]},
          ])
          if(onTaskColor){
            const palette=[['青色','#52becb'],['蓝色','#4285cf'],['绿色','#4ca777'],['橙色','#df973e'],['紫色','#9273ce'],['红色','#cf6262']]
            groups.push([{label:'任务颜色',icon:'color',children:[
              ...palette.map(([label,color]):TaskCommand=>({label,icon:'color',swatch:color,run:()=>{close();onTaskColor(tid,color)}})),
              {label:'自定义颜色',icon:'color',pickColor:{initial:assignmentMeta?.[tid]?.color??'#52becb',apply:color=>{close();onTaskColor(tid,color)}}},
              {label:'恢复默认颜色',icon:'color',run:()=>{close();onTaskColor(tid,null)}},
            ]}])
          }
          groups.push([{label:'排程与依赖',icon:'more',children:scheduling}])
          if(links.length)groups.push([{label:'删除依赖关系',icon:'link',children:links.map(d=>({
            id:d.id,label:(tasks.find(t=>t.id===d.from_task_id)?.name??'?')+' → '+(tasks.find(t=>t.id===d.to_task_id)?.name??'?'),
            icon:'link',run:()=>handleCtxDeleteDep(d.id),
          }))}])
          const remove:TaskCommand[]=[{label:summary?'删除任务及子任务':'删除任务',icon:'delete',danger:true,run:()=>handleCtxDeleteTask(tid)}]
          if(summary)remove.push({label:'仅删除父任务（保留子任务）',icon:'delete',danger:true,run:()=>handleCtxDeleteParentOnly(tid)})
          groups.push(remove)
        }
        return <TaskContextMenu key={tid+':'+ctxMenu.x+':'+ctxMenu.y} x={ctxMenu.x} y={ctxMenu.y} taskName={task.name} groups={groups} onClose={close}/>
      })()}
      {editingDep && <DependencyLagDialog key={editingDep.id+':'+(editingDep.lag ?? 0)}
        lag={editingDep.lag ?? 0} readOnly={readOnly || !!viewSnapshot}
        link={`${taskById.get(editingDep.from_task_id)?.name}（${(editingDep.type ?? 2) & 2 ? '完成' : '开始'}） → ${taskById.get(editingDep.to_task_id)?.name}（${(editingDep.type ?? 2) & 1 ? '完成' : '开始'}）`}
        onClose={() => setEditingDepId(null)}
        onSave={minutes => { void handleDepLagChange(editingDep.id, minutes); setEditingDepId(null) }}
        onRemove={() => { removeDependenciesAndCollapse([editingDep.id]); setSelectedDep(null); setEditingDepId(null) }} />}
      {detailTask&&<TaskCustomFieldsPanel task={detailTask} fields={taskCustomFields(detailTask,viewSnapshot?.customFields??currentProject?.custom_fields)} onClose={()=>setDetailTask(null)}/>}

      {/* ── 延期原因 popover (portal) ────────────────────────────────── */}
      {reasonPopup && ReactDOM.createPortal(
        <div className="fixed bg-white border border-orange-300 rounded-md shadow-lg p-2.5 text-[12px] max-w-[320px] z-[70]"
             style={{ left: reasonPopup.x, top: reasonPopup.y }}
             onMouseDown={e => e.stopPropagation()}>
          <div className="text-[11px] text-gray-500 mb-1">填报原因 · {reasonPopup.taskName}</div>
          <div className="text-gray-800 whitespace-pre-wrap break-words">{reasonPopup.reason}</div>
        </div>,
        document.body,
      )}

      {/* Shared, bounded task search for both dependency directions. */}
      {(predPopup || succPopup) && (() => {
        const popup = predPopup ?? succPopup!
        if (summarySet.has(popup.taskId)) return null
        const predecessor = !!predPopup
        const label = predecessor ? '前置任务' : '后续任务'
        const close = () => { setPredPopup(null); setSuccPopup(null) }
        const linkedIds = predecessor
          ? deps.filter(d => d.to_task_id === popup.taskId).map(d => d.from_task_id)
          : deps.filter(d => d.from_task_id === popup.taskId).map(d => d.to_task_id)
        return <>
          <div className="fixed inset-0 z-[49]" onClick={close} aria-hidden />
          <div role="dialog" aria-label={label} className="fixed z-[50] overflow-y-auto rounded-lg border border-gray-200 bg-white p-3 shadow-2xl"
            style={{ left: Math.max(8, Math.min(popup.x, window.innerWidth - 336)), top: Math.max(8, Math.min(popup.y, window.innerHeight - 364)), width: 320, maxWidth: 'calc(100vw - 16px)', maxHeight: 'calc(100vh - 16px)' }}
            onClick={e => e.stopPropagation()}>
            <div className="mb-2 flex items-center justify-between"><h3 className="text-sm font-medium">{label}</h3>
              <button type="button" aria-label={`关闭${label}选择`} onClick={close} className="text-xl leading-none text-gray-400">×</button>
            </div>
            <DependencyTaskPicker tasks={tasks} numbers={wbsMap} taskId={popup.taskId} selectedIds={linkedIds}
              label={`${label}编号`} mode="toggle" readOnly={!!readOnly} onCancel={close}
              onPick={id => predecessor ? togglePredecessor(id, popup.taskId) : togglePredecessor(popup.taskId, id)} />
          </div>
        </>
      })()}
      {/* ── Post-create edit modal ───────────────────────────────────── */}
      {editModalTaskId && (
        <EditTaskModal
          taskId={editModalTaskId}
          projectId={projectId}
          onClose={() => {
            setEditModalTaskId(null)
            leftRef.current?.focus({ preventScroll: true })
          }}
        />
      )}
    </div>
  )
}
