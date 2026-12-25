'use client'

import ProgressModeSwitch from '@/components/ProgressModeSwitch'
import { isHourlyProject } from '../../../lib/projectPrecision'
import { allocationColumns, readQuickColumns } from '@/lib/taskColumnLayout'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useParams, useRouter } from 'next/navigation'
import dynamic from 'next/dynamic'
import { isUuid } from '@/lib/projectAccessPolicy'
import { isSheetTarget } from '@/lib/sheets/model'
import { useAppDispatch, useAppSelector } from '@/store/hooks'
import { labelDraftStep, initializeDraft, resetDraft, hasDraftChanges, beginDraftSave, failDraftSave } from '@/store/draftHistory'
import { setTasks, clearTasks, clearViewSnapshot, setSelectedIds } from '@/store/slices/tasksSlice'
import { toDateTimeStr } from '@/lib/clientTime'
import type { SaveBaseline } from '@/lib/clientSave'
import { normalizePlanningStatus } from '@/lib/planningStatus'
import type { Task } from '@/types'
import { setProgressMode, setCurrentProject, setProjectHealth } from '@/store/slices/projectSlice'
import { setVersions } from '@/store/slices/versionsSlice'
import { setProjectLines, clearProjectLines } from '@/store/slices/projectLinesSlice'
import ScheduleImpactPanel from '@/components/GanttChart/ScheduleImpactPanel'
import DependencyTracePanel from '@/components/GanttChart/DependencyTracePanel'
import PlanningWizard from '@/components/GanttChart/PlanningWizard'
import { buildDependencyGraph, traceDependencyPath, type TraceMode } from '@/lib/dependencyTrace'
import { analyzeSchedule } from '@/lib/scheduleAnalysis'
import GanttToolbar from '@/components/GanttChart/GanttToolbar'
import ChartZoom from '@/components/GanttChart/ChartZoom'
import AIChatPanel from '@/components/GanttChart/AIChatPanel'
import SavedViewsMenu from '@/components/GanttChart/SavedViewsMenu'
import type { ChartViewState, SavedGanttView } from '@/lib/clientViewState'
import { DEFAULT_GANTT_VIEW, readQuickView, type GanttViewOptions } from '@/lib/ganttView'
import { getNowYmdHm } from '@/lib/statusDatePolicy'
import { resolveTaskDateFilter, type TaskDateFilter } from '@/lib/taskDateFilter'
import { useProjectViews } from '@/lib/client/useProjectViews'
import { useProjectFullscreen } from '@/lib/client/useProjectFullscreen'
import { useLivePlan } from '@/lib/client/useLivePlan'
import Link from 'next/link'
import WorkspaceShell from '@/components/WorkspaceShell'
import WorkspaceIcon from '@/components/WorkspaceIcon'
import { ScheduleContext } from '@/lib/client/useScheduleOptions'
import ProjectActions from '@/components/ProjectViews/ProjectActions'
import { useProjectStars } from '@/lib/client/useProjectStars'
import PeopleAllocationPicker,{type AllocationTarget} from '@/components/GanttChart/PeopleAllocationPicker'
import { TaskDetailWorkspace, type TaskPreview } from '@/components/GanttChart/TaskDetailWorkspace'
import ProjectViews, { PROJECT_VIEWS, type ProjectView } from '@/components/ProjectViews/ProjectViews'
import ProjectHealthSelect from '@/components/ProjectHealthSelect'
import { useBenefit } from '@/lib/client/useBenefit'
import { PLAN_NAMES, MIN_PLAN, FEATURE_NAMES } from '@/lib/subscription'
import ProjectGuide from '@/components/ProjectViews/ProjectGuide'
import WorkspaceFilter from '@/components/ProjectViews/WorkspaceFilter'
import TaskParticipation, { type ParticipationHandle } from '@/components/ProjectViews/TaskParticipation'
import { projectRoleLabel } from '@/lib/projectVisibility'
import { isContributor } from '@/lib/projectRights'
import { useWorkspace } from '@/lib/client/useWorkspace'
import { emptyWorkspace, leafTasks } from '@/lib/projectWorkspace'
import { waitingForPredecessors } from '@/lib/statusScheduling'
import { emptyFilters, matchesWorkspaceFilters, overdueTaskIds, clampTimelineZoom, workspaceFilterCount } from '@/lib/workspaceFilters'
import { taskLocations, matchesTaskSearch, taskSearchTerms } from '@/lib/taskNavigation'
import { taskMatchesDateRange } from '@/lib/taskDateFilter'
import { authFetch } from '@/lib/client/authFetch'
import { computeProjectProgressPercent, progressDate, waitingTaskIds } from '@/lib/projectProgress'
import { DEFAULT_TASK_NAME_WIDTH, taskGridWidth, DEFAULT_VISIBLE_COLS, OPTIONAL_COL_META, DEFAULT_INDICATORS, type OptionalCol, type IndicatorsConfig } from '@/components/GanttChart/GanttChart'

const SharedSheets = dynamic(() => import('@/components/SharedSheets/SharedSheets'), {ssr:false})
const GanttChart = dynamic(() => import('@/components/GanttChart/GanttChart'), {
  ssr: false,
  loading: () => (
    <div className="flex items-center justify-center h-64 text-gray-500">
      Loading Gantt Chart...
    </div>
  ),
})

function taskColumns(keys: readonly string[]): OptionalCol[] {
  return allocationColumns(keys).filter((key): key is OptionalCol => OPTIONAL_COL_META.some(col => col.key === key))
}

export default function ProjectPage() {
  const params    = useParams()
  const projectId = params.id as string
  const userId = useAppSelector(s => s.auth.user?.id)
  return <ProjectWorkspace key={`${userId}-${projectId}`} projectId={projectId} />
}

function ProjectWorkspace({ projectId }: { projectId: string }) {
  const dispatch  = useAppDispatch()
  const router    = useRouter()
  const { user, token }    = useAppSelector(s => s.auth)
  const { currentProject } = useAppSelector(s => s.project)
  const { versions } = useAppSelector(s => s.versions)
  const draftChanged = useAppSelector(hasDraftChanges)
  const draftHistory = useAppSelector(s => s.draft)
  const [restoreReview, setRestoreReview] = useState(false)
  const [restoring, setRestoring] = useState(false)
  const [baselineRevision, setBaselineRevision] = useState(0)
  const { tasks, dependencies, selectedIds, viewSnapshot } = useAppSelector(s => s.tasks)
  // 浏览历史版本时强制只读，防止误操作
  const right=currentProject?.id===projectId?currentProject.project_right:null
  const isViewOnly = currentProject?.project_access === 'view' || user?.role === 'view' || !!viewSnapshot
  // 浏览历史版本时，状态日期跟随被浏览版本（影响延期检测、当前线、进度计算）
  const effectiveStatusDate = useMemo(() => {
    if (!viewSnapshot) return toDateTimeStr(currentProject?.status_date ?? null)
    const v = versions.find(x => x.id === viewSnapshot.versionId)
    return toDateTimeStr(viewSnapshot.statusDate !== undefined ? viewSnapshot.statusDate : v?.status_date ?? null)
  }, [viewSnapshot, versions, currentProject?.status_date])
  const [previewStatusDate, setPreviewStatusDate] = useState<string | null>(null)
  const [discardSignal, setDiscardSignal] = useState(0)
  const [loadedBaseline, setLoadedBaseline] = useState<(SaveBaseline & { projectId: string }) | null>(null)
  const activeSettings = viewSnapshot ? viewSnapshot.projectSettings : currentProject?.project_settings
  const progressMode = (viewSnapshot ? viewSnapshot.progressMode : currentProject?.progress_mode) ?? 'auto'
  const isMinute = isHourlyProject(currentProject?.time_granularity)
  const [clock, setClock] = useState(() => getNowYmdHm())
  const today = clock.slice(0,10)
  // Today is a display anchor, never a replacement for the saved cutoff.
  const ordinary = progressMode === 'manual' && !viewSnapshot
  const chartDate = ordinary ? toDateTimeStr(today) : effectiveStatusDate
  const progressStatusDate = progressDate(ordinary ? chartDate : previewStatusDate ?? chartDate, isMinute)
  const displayedTasks = useMemo(() => (viewSnapshot?.tasks ?? tasks).filter(t => !t.is_deleted), [viewSnapshot, tasks])
  const [resourceTab,setResourceTab]=useState<'people'|'virtual'>('people')
  const [loadDrawer,setLoadDrawer]=useState(false)
  const calendarEnabled=useBenefit('calendar'), loadEnabled=useBenefit('workload')
  const [workspaceView, setWorkspaceView] = useState<ProjectView>(()=>
    typeof window!=='undefined'&&isSheetTarget(new URLSearchParams(window.location.search).get('sheet'))?'sheets':'gantt')
  const [sheetsOpened,setSheetsOpened]=useState(false)
  const lockedView=workspaceView==='calendar'&&!calendarEnabled?'calendar':workspaceView==='workload'&&!loadEnabled?'workload':null
  const [openListFields, setOpenListFields] = useState(false)
  useEffect(() => {
    if (workspaceView !== 'list') setOpenListFields(false)
  }, [workspaceView])
  const { stars, toggleStar } = useProjectStars()
  const starred = stars.has(projectId)
  const reviewId = viewSnapshot?.statusReview ? viewSnapshot.versionId : undefined
  useEffect(() => {
    if (reviewId) setWorkspaceView('gantt')
  }, [reviewId])
  const { fullscreen, toggleFullscreen } = useProjectFullscreen()
  const [smallScreen, setSmallScreen] = useState(false)
  useEffect(() => {
    const screen = window.matchMedia('(max-width: 540px)')
    const sync = () => setSmallScreen(screen.matches)
    sync()
    screen.addEventListener('change', sync)
    return () => screen.removeEventListener('change', sync)
  }, [])
  const modeInMenu = fullscreen || smallScreen
  const [progressHost, setProgressHost] = useState<HTMLDivElement | null>(null)
  const [historyHost, setHistoryHost] = useState<HTMLDivElement | null>(null)
  const participation = useRef<ParticipationHandle>(null)
  const viewNav = useRef<HTMLElement>(null)
  useEffect(() => {
    const nav = viewNav.current
    if (!nav) return
    const showActiveView = () => {
      const active = nav.querySelector<HTMLElement>('[aria-current="page"]')
      if (!active || nav.scrollWidth <= nav.clientWidth) return
      const tab = active.getBoundingClientRect()
      const bounds = nav.getBoundingClientRect()
      if (tab.left < bounds.left || tab.right > bounds.right - 16) {
        nav.scrollLeft += tab.left - bounds.left - (bounds.width - tab.width) / 2
      }
    }
    showActiveView()
    const observer = new ResizeObserver(showActiveView)
    observer.observe(nav)
    return () => observer.disconnect()
  }, [workspaceView])
  const [allocation,setAllocation]=useState<AllocationTarget|null>(null)
  const workspace = useWorkspace(projectId, loadedBaseline?.projectId === projectId, isContributor(right) && !viewSnapshot)
  const [filters, setFilters] = useState(emptyFilters)
  const viewWorkspace = useMemo(() => {
    if (viewSnapshot) {
      const review = viewSnapshot.statusReview
      const snapshot = { ...emptyWorkspace(), ...review?.workspace }
      if (review) {
        const taskMeta = { ...snapshot.taskMeta }
        for (const record of review.records) {
          taskMeta[record.taskId] = { ...taskMeta[record.taskId], stage: record.stage, frozenPercent: record.percent }
        }
        snapshot.taskMeta = taskMeta
      }
      return snapshot
    }
    if (progressMode !== 'auto' || !progressStatusDate) return workspace.data
    const blocked = waitingForPredecessors(displayedTasks, dependencies, progressStatusDate, isMinute)
    if (!blocked.size) return workspace.data
    const taskMeta = { ...workspace.data.taskMeta }
    for (const [id, waitingFor] of blocked) taskMeta[id] = { ...taskMeta[id], stage: 'open', waitingFor }
    return { ...workspace.data, taskMeta }
  }, [viewSnapshot, workspace.data, progressMode, progressStatusDate, displayedTasks, dependencies, isMinute])
  const projectProgressPct = useMemo(() => viewSnapshot?.statusReview?.progress ??
    computeProjectProgressPercent(displayedTasks, progressStatusDate, progressMode, activeSettings, waitingTaskIds(viewWorkspace.taskMeta)),
    [viewSnapshot, displayedTasks, progressStatusDate, progressMode, activeSettings, viewWorkspace.taskMeta])
  const scheduleOptions = useMemo(() => ({ isMinute, settings: activeSettings, workspace: viewWorkspace,
    statusDate: ordinary || viewSnapshot ? null : progressStatusDate,
    members:viewSnapshot?undefined:workspace.members }),
    [isMinute, activeSettings, ordinary, progressStatusDate, viewWorkspace, viewSnapshot, workspace.members])
  // ── Gantt UI state ─────────────────────────────────────────────────────
  const [colW,              setColW]              = useState(28)
  const [searchQuery,       setSearchQuery]       = useState('')
  const [dateFilter, setDateFilter] = useState<TaskDateFilter | null>(null)
  const dateRange = useMemo(() => resolveTaskDateFilter(dateFilter, today), [dateFilter, today])
  useEffect(() => {
    const refresh = () => setClock(getNowYmdHm())
    const timer = window.setInterval(refresh, 60_000)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => { window.clearInterval(timer); window.removeEventListener('focus', refresh); document.removeEventListener('visibilitychange', refresh) }
  }, [])
  useEffect(() => { setDateFilter(null) }, [projectId])
  const [expandAllSignal,   setExpandAllSignal]   = useState(0)
  const [collapseAllSignal, setCollapseAllSignal] = useState(0)
  const chartCapture = useRef<(() => ChartViewState) | null>(null)
  const previewTask = useRef<TaskPreview | null>(null)
  const chartRows = useRef<readonly string[]>([])
  const [viewRestore, setViewRestore] = useState<{ state: ChartViewState; id: number } | undefined>()
  const [timelineRequest, setTimelineRequest] = useState<{ kind: 'all' | 'selection' | 'status' | 'tasks'; taskIds?: string[]; id: number } | undefined>()
  const [focusSignal,       setFocusSignal]       = useState(0)
  const [impactOpen, setImpactOpen] = useState(false)
  const [traceOpen, setTraceOpen] = useState(false)
  const [traceMode, setTraceMode] = useState<TraceMode | 'direct'>('direct')
  const [traceTarget, setTraceTarget] = useState('')
  const [traceTolerance, setTraceTolerance] = useState(0)
  const [traceOnly, setTraceOnly] = useState(false)
  const traceFocus = selectedIds.length === 1 ? selectedIds[0] : ''
  const traceGraph = useMemo(() => traceOpen ? buildDependencyGraph(viewSnapshot?.tasks ?? tasks, viewSnapshot?.dependencies ?? dependencies) : null,
    [traceOpen, viewSnapshot, tasks, dependencies])
  const tracePath = useMemo(() => traceGraph && traceFocus && traceMode !== 'direct'
    ? traceDependencyPath(traceGraph, traceFocus, traceMode, traceTolerance * (isMinute ? 60 : 1440), traceTarget) : null,
  [traceGraph, traceFocus, traceMode, traceTolerance, isMinute, traceTarget])
  const traceHighlight = useMemo(() => tracePath ? { ...tracePath, focusId: traceFocus, onlyPath: traceOnly } : null, [tracePath, traceFocus, traceOnly])
  useEffect(() => { setTraceMode('direct'); setTraceTarget(''); setTraceOnly(false) }, [viewSnapshot?.versionId])
  const [showAI,            setShowAI]            = useState(false)
  const [showCriticalPath,  setShowCriticalPath]  = useState(false)
  const [showBaseline, setShowBaseline] = useState(false)
  const [highlightOverdue, setHighlightOverdue] = useState(false)
  const allowOverdue = useBenefit('overdue')
  const dueReference = ordinary ? (isMinute ? clock : today) : progressStatusDate
  const overdue = useMemo(() => allowOverdue
    ? overdueTaskIds(displayedTasks, viewWorkspace.taskMeta, dueReference, progressMode, activeSettings)
    : undefined, [allowOverdue, displayedTasks, viewWorkspace.taskMeta, dueReference, progressMode, activeSettings])
  useEffect(() => {
    if (filters.overdueOnly && !allowOverdue) setFilters(current => ({ ...current, overdueOnly: false }))
  }, [filters.overdueOnly, allowOverdue])
  useEffect(() => { setHighlightOverdue(false); setShowBaseline(false) }, [projectId])
  const overdueButton = {
    active: allowOverdue && highlightOverdue, count: overdue?.size ?? 0, enabled: allowOverdue,
    reference: `${ordinary ? '当前时间' : viewSnapshot ? '历史版本' : '状态日期'} ${dueReference?.slice(0,16).replace('T',' ') ?? '未设置'}`,
    toggle: () => setHighlightOverdue(v => !v),
  }
  const [pendingAIMessage,  setPendingAIMessage]  = useState<string | null>(null)
  const [visibleCols, setVisibleCols] = useState<OptionalCol[]>(DEFAULT_VISIBLE_COLS)
  // Always use the complete plan. Filtering visible rows must not shorten the
  // project, and dragging a bar must not remove its own row before mouseup.
  const needsTiming = showCriticalPath || filters.criticalOnly || visibleCols.includes('slack') || visibleCols.includes('freeSlack')
  const projectFinish = viewSnapshot ? null : currentProject?.end_date
  const analysis = useMemo(() => needsTiming
    ? analyzeSchedule(displayedTasks, viewSnapshot?.dependencies ?? dependencies, projectFinish)
    : null, [needsTiming, displayedTasks, viewSnapshot, dependencies, projectFinish])
  const locations = useMemo(() => taskLocations(displayedTasks, viewWorkspace.taskMeta), [displayedTasks, viewWorkspace.taskMeta])
  const terms = useMemo(() => taskSearchTerms(searchQuery), [searchQuery])
  const taskPredicate = useCallback((task: Task) =>
    matchesTaskSearch(task, locations.get(task.id), terms, currentProject?.name) &&
    matchesWorkspaceFilters(task, filters, viewWorkspace.taskMeta, progressStatusDate, progressMode, analysis?.criticalTasks, activeSettings, overdue, user?.id),
  [terms, locations, currentProject?.name, activeSettings, filters, viewWorkspace.taskMeta, progressStatusDate, progressMode, analysis, overdue, user?.id])
  const columnStorageKey = `gantt-cols-v4-${user?.id}-${projectId}`
  const appearanceKey = `gantt-view-v1-${user?.id}-${projectId}`
  const [appearance, setAppearance] = useState<GanttViewOptions>(DEFAULT_GANTT_VIEW)

  const [indicators, setIndicators] = useState<IndicatorsConfig>(() => {
    if (typeof window === 'undefined') return DEFAULT_INDICATORS
    try {
      const saved = localStorage.getItem(`gantt-indicators-${projectId}`)
      if (saved) {
        const parsed = JSON.parse(saved) as Partial<IndicatorsConfig>
        return { ...DEFAULT_INDICATORS, ...parsed }
      }
    } catch { /* ignore */ }
    return DEFAULT_INDICATORS
  })
  const handleIndicatorsChange = useCallback((next: IndicatorsConfig) => {
    setIndicators(next)
    try { localStorage.setItem(`gantt-indicators-${projectId}`, JSON.stringify(next)) } catch { /* ignore */ }
  }, [projectId])

  const applyLayout = useCallback((view: SavedGanttView) => {
    setSearchQuery(view.search)
    setFilters(view.workspaceFilters ?? emptyFilters())
    setDateFilter(view.dateFilter ?? null)
    setVisibleCols(taskColumns(view.columns))
    setIndicators(view.indicators)
    setAppearance(view.appearance ?? DEFAULT_GANTT_VIEW)
    setColW(clampTimelineZoom(view.colW))
    setShowCriticalPath(view.critical)
    const chart = view.chart
    const renameKeys = <T,>(record:Record<string,T>) => {
      const {assignee,...rest}=record
      if (assignee!==undefined && rest.assigned===undefined) return {...rest,assigned:assignee}
      return rest
    }
    setViewRestore(prev => ({ state: {...chart,sortCol:chart.sortCol==='assignee'?'assigned':chart.sortCol,filters:renameKeys(chart.filters),widths:renameKeys(chart.widths)}, id: (prev?.id ?? 0) + 1 }))
  }, [])
  const restoreLayout = useCallback((view: SavedGanttView | null, revision: number, shared: boolean) => {
    let quick: string[] | null = null
    let quickAppearance: GanttViewOptions | null = null
    if (!shared) {
      try {
        quick = readQuickColumns(localStorage.getItem(columnStorageKey), revision)
        if (user?.id) quickAppearance = readQuickView(localStorage.getItem(appearanceKey), revision)
      } catch { /* storage may be disabled */ }
    }
    const columns = quick ?? (view?.columnLayoutVersion === 1 ? view.columns : [])
    if (!view) {
      setVisibleCols(taskColumns(columns))
      setAppearance(quickAppearance ?? DEFAULT_GANTT_VIEW)
      return
    }
    const sameColumns = columns.length === view.columns.length && columns.every((col, i) => col === view.columns[i])
    const chart = sameColumns && view.columnLayoutVersion === 1 ? view.chart : {
      ...view.chart, panelWidth: taskGridWidth(columns), nameWidth: DEFAULT_TASK_NAME_WIDTH, panelCollapsed: false, rightCollapsed: false,
    }
    applyLayout({ ...view, columns, chart, appearance: quickAppearance ?? view.appearance })
  }, [applyLayout, columnStorageKey, appearanceKey, user?.id])
  const layouts = useProjectViews(projectId, loadedBaseline?.projectId === projectId, restoreLayout)
  const showSheets=!viewSnapshot&&(!layouts.readOnly||!!user?.viewProjectId)
  useEffect(()=>{
    if(workspaceView==='sheets'){
      if(!showSheets)setWorkspaceView('gantt')
      else setSheetsOpened(true)
    }else if(user?.id){
      const url=new URL(window.location.href)
      if(url.searchParams.has('sheet')){
        url.searchParams.delete('sheet')
        url.searchParams.delete('tab')
        window.history.replaceState(window.history.state,'',url)
      }
    }
  },[workspaceView,showSheets,user?.id])
  const handleAppearanceChange = useCallback((next: GanttViewOptions) => {
    setAppearance(next)
    if (!user?.id || layouts.readOnly || !layouts.preferences || layouts.loading) return
    try {
      localStorage.setItem(appearanceKey, JSON.stringify({ revision: layouts.preferences.revision, appearance: next }))
    } catch { /* storage may be disabled */ }
  }, [appearanceKey, user?.id, layouts.preferences, layouts.readOnly, layouts.loading])
  const handleVisibleColsChange = useCallback((columns: OptionalCol[]) => {
    setVisibleCols(columns)
    if (layouts.readOnly || !layouts.preferences) return
    try { localStorage.setItem(columnStorageKey, JSON.stringify({ revision: layouts.preferences.revision, columns })) } catch { /* storage may be disabled */ }
  }, [columnStorageKey, layouts.preferences, layouts.readOnly])
  const openedTask=useRef('')
  useEffect(()=>{
    if(layouts.loading || loadedBaseline?.projectId!==projectId) return
    const params=new URLSearchParams(window.location.search)
    const id=params.get('task')
    if(!id||openedTask.current===id)return
    const task=tasks.find(t=>t.id===id&&!t.is_deleted)
    if(!task)return
    if(params.get('allocate')==='legacy'&&!isViewOnly&&!layouts.readOnly&&
        currentProject?.id===projectId&&currentProject.project_access==='edit'){
      if(!workspace.ready&&!workspace.error)return
      if(workspace.ready&&task.assignee?.trim()&&!workspace.data.taskMeta[id]?.people&&
          !tasks.some(t=>t.parent_id===id&&!t.is_deleted)){
        setAllocation({task,left:(window.innerWidth-554)/2,bottom:Math.min(window.innerHeight/6,120)})
      }
    }
    openedTask.current=id
    dispatch(setSelectedIds([id]));setFocusSignal(n=>n+1)
  },[projectId,tasks,loadedBaseline,layouts.loading,layouts.readOnly,dispatch,isViewOnly,
    currentProject,workspace.ready,workspace.error,workspace.data])

  const livePlan = useLivePlan(projectId, loadedBaseline?.projectId === projectId && !layouts.loading,
    restoring || showAI, plan => {
      const chart = chartCapture.current?.()
      if(right==='limited'||right==='advanced'||right==='commenter')workspace.reload()
      dispatch(resetDraft({ ...plan, lines: plan.lines ?? [], descriptions: {} }))
      setLoadedBaseline({ ...plan, projectId })
      setBaselineRevision(n => n + 1)
      setPreviewStatusDate(null)
      if (chart) setViewRestore(prev => ({ state: chart, id: (prev?.id ?? 0) + 1 }))
    })

  const handleRestoreViewedSnapshot = useCallback(async () => {
    if (!viewSnapshot || viewSnapshot.statusReview) return
    if (!restoreReview || restoring || draftChanged) return
    setRestoring(true)
    dispatch(beginDraftSave())
    try {
      const restoreRes = await authFetch(`/api/versions/${projectId}/restore`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: viewSnapshot.versionId }),
      })
      const restoreData = await restoreRes.json()
      if (!restoreRes.ok || !restoreData.ok) {
        throw new Error(restoreData.error ?? `恢复失败 (${restoreRes.status})`)
      }

      const [projectData, taskData, versionsData, linesData] = await Promise.all([
        authFetch(`/api/projects/${projectId}`).then(r => r.json()),
        authFetch(`/api/tasks/${projectId}`).then(r => r.json()),
        authFetch(`/api/versions/${projectId}?list=1`).then(r => r.json()),
        authFetch(`/api/project-lines/${projectId}`).then(r => r.json()),
      ])
      if (!projectData.ok || !taskData.ok || !versionsData.ok || !linesData.ok) throw new Error('恢复已提交，但重新加载失败，请刷新核对')
      const baseline = {
        tasks: taskData.value.tasks, dependencies: taskData.value.dependencies,
        statusDate: toDateTimeStr(projectData.value.status_date), progressMode: projectData.value.progress_mode, planningStatus: normalizePlanningStatus(projectData.value.planning_status), lines: linesData.value,
        projectSettings: projectData.value.project_settings ?? null, customFields: projectData.value.custom_fields ?? [], planBaseline: projectData.value.plan_baseline ?? null,
      }
      dispatch(setCurrentProject(projectData.value))
      dispatch(resetDraft({ ...baseline, descriptions: {} }))
      dispatch(clearViewSnapshot())
      dispatch(setVersions(versionsData.value))
      setLoadedBaseline({ ...baseline, projectId })
      setBaselineRevision(n => n + 1)
      setRestoreReview(false)
    } catch (err) {
      dispatch(failDraftSave())
      alert(`恢复失败：${err instanceof Error ? err.message : String(err)}。请重新加载核对后台状态。`)
    } finally { setRestoring(false) }
  }, [dispatch, projectId, viewSnapshot, restoreReview, restoring, draftChanged])

  useEffect(() => {
    if (!user?.id) {
      const params=new URLSearchParams(window.location.search)
      const sheet=params.get('sheet'),tab=params.get('tab')
      router.replace(isUuid(projectId)&&isSheetTarget(sheet)?'/login?'+new URLSearchParams({project:projectId,sheet,...(isUuid(tab)?{tab}:{})}):'/login')
      return
    }

    dispatch(setCurrentProject(null))
    dispatch(clearTasks())
    dispatch(clearProjectLines())
    setLoadedBaseline(null)

    let cancelled = false
    void (async () => {
      try {
        const [pr, tr] = await Promise.all([
          authFetch(`/api/projects/${projectId}`).then(r => r.json()),
          authFetch(`/api/tasks/${projectId}?save_state=1`, { cache: 'no-store' }).then(r => r.json()),
        ])
        if (cancelled) return
        if (!pr.ok || (!tr.ok && [403,404].includes(tr.code))) {
          router.replace('/dashboard?access=unavailable')
          return
        }
        if (!tr.ok || !Array.isArray(tr.value?.tasks) || !Array.isArray(tr.value?.dependencies) || !Array.isArray(tr.value?.lines)) {
          throw new Error(tr.error ?? '加载项目数据失败')
        }
        // Tasks, links and save metadata must describe one database snapshot.
        // Separate requests could otherwise initialize a baseline mid-save.
        const saved = tr.value
        const baseline = { tasks: saved.tasks, dependencies: saved.dependencies, lines: saved.lines,
          statusDate: saved.statusDate, progressMode: saved.progressMode ?? 'auto', planningStatus: normalizePlanningStatus(saved.planningStatus),
          projectSettings: saved.projectSettings ?? null, customFields: saved.customFields ?? [], planBaseline: saved.planBaseline ?? null }
        dispatch(setCurrentProject({ ...pr.value, status_date: baseline.statusDate, progress_mode: baseline.progressMode, planning_status: baseline.planningStatus,
          project_settings: baseline.projectSettings, custom_fields: baseline.customFields, plan_baseline: baseline.planBaseline }))
        setColW(isHourlyProject(pr.value.time_granularity) ? 1440 : 28)
        dispatch(setTasks({ tasks: baseline.tasks, dependencies: baseline.dependencies }))
        dispatch(setProjectLines(baseline.lines))
        setLoadedBaseline({ ...baseline, projectId, revision:saved.revision })
        dispatch(initializeDraft({ projectId, baseline: { ...baseline, descriptions: {} } }))
      } catch {
        if (!cancelled) router.push('/dashboard')
      }
    })()

    return () => {
      cancelled = true
    }
  // A subscription status refresh must not reinitialize a live draft.
  }, [user?.id, user?.teamId, projectId, token, dispatch, router])

  // ── 未保存提醒 ──────────────────────────────────────────────────────
  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if (draftChanged || draftHistory.pendingScheduleEdit || draftHistory.uncertain || draftHistory.saving) {
        e.preventDefault()
      }
    }
    window.addEventListener('beforeunload', handler)
    return () => window.removeEventListener('beforeunload', handler)
  }, [draftChanged, draftHistory.pendingScheduleEdit, draftHistory.uncertain, draftHistory.saving])

  const keepDraft = draftChanged || !!draftHistory.pendingScheduleEdit || draftHistory.uncertain || draftHistory.saving
  useEffect(() => {
    if (!livePlan.suspended || keepDraft) return
    if (livePlan.suspended==='changed') window.location.reload()
    else window.location.replace('/dashboard?access=unavailable')
  }, [livePlan.suspended,keepDraft])

  const handleCaptureReady = useCallback((capture: (() => ChartViewState) | null) => { chartCapture.current = capture }, [])

  // The chart can temporarily show a row outside the active filters.
  const focusTask = (id = selectedIds[0]) => {
    // Following a link outside the traced path should leave path-only mode.
    if (traceOnly && !traceHighlight?.taskIds.has(id)) setTraceOnly(false)
    setWorkspaceView('gantt')
    setFocusSignal(n => n + 1)
  }
  const locateTask = (id: string) => {
    dispatch(setSelectedIds([id]))
    focusTask(id)
  }

  const confirmLeave = () => !(draftChanged || draftHistory.pendingScheduleEdit || draftHistory.uncertain || draftHistory.saving) || confirm('有未保存的草稿或待核对的保存结果，离开后草稿将丢失。确认离开？')

  const modeSwitch = <ProgressModeSwitch context="project" value={progressMode}
    disabled={isViewOnly || right==='editor' || loadedBaseline?.projectId !== projectId || draftHistory.saving || draftHistory.uncertain || !!draftHistory.pendingScheduleEdit}
    onChange={mode => {
      setPreviewStatusDate(null)
      dispatch(labelDraftStep('切换进度模式'))
      dispatch(setProgressMode({ projectId, progressMode: mode }))
    }} />

  const filterControls = <WorkspaceFilter library={!viewSnapshot ? layouts.filterLibrary : undefined} canFilterMine={!viewSnapshot&&!layouts.readOnly} overdueCount={overdue?.size} meta={viewWorkspace.taskMeta} tasks={displayedTasks} value={filters} onChange={setFilters} query={searchQuery} onQuery={setSearchQuery} dateFilter={dateFilter} onDateFilter={setDateFilter} today={today} />

  if (!user) return null
  if (livePlan.suspended) return <main className="project-access-paused">
    <section role="status"><WorkspaceIcon name="lock" size={24}/>
      <h1>项目访问权限已变化</h1>
      {keepDraft ? <>
        <p>已隐藏项目内容，未保存的草稿暂留在本页。恢复原权限后可以继续编辑。离开或刷新将丢失草稿。</p>
        <div><button type="button" disabled={livePlan.checking} onClick={livePlan.check}>重新检查权限</button>
          <a href="/dashboard" target="_blank" rel="noopener">在新窗口查看所有项目</a></div>
      </> : <p>正在核对可查看的内容…</p>}
    </section>
  </main>

  const healthSelect = !viewSnapshot && <ProjectHealthSelect value={workspace.ready ? workspace.health : currentProject?.health_status}
    disabled={isViewOnly || workspace.loading || workspace.saving || !workspace.ready} onChange={async health => {
      if (await workspace.save({ action: 'health', health })) dispatch(setProjectHealth({ projectId, health }))
    }} />
  const shared = layouts.readOnly || layouts.loading
  const participant = !shared && !viewSnapshot && user.role!=='view' &&
    (isContributor(right)||right==='commenter') ? right : null
  const collaborate = participant && workspace.ready && !workspace.loading && !workspace.saving
    ? (id:string)=>participation.current?.open(id) : undefined
  const openPeople = () => { setResourceTab('people'); setWorkspaceView('people') }
  const planStatus = !loadedBaseline ? 'loading' : livePlan.error ? 'error' : livePlan.checking || draftHistory.saving ?
    'checking' : livePlan.pending || draftChanged ? 'pending' : 'synced'
  const projectRole = currentProject?.id===projectId ? projectRoleLabel(user,currentProject) : '项目成员'

  return (
    <ScheduleContext.Provider value={scheduleOptions}>
    <WorkspaceShell projectFullscreen={fullscreen}
      projectTeam={{name:currentProject?.id===projectId?currentProject.name:'当前项目',open:openPeople,
        current:shared?undefined:{id:projectId,locate:id=>{
          if(!displayedTasks.some(task=>task.id===id))return false
          locateTask(id)
          return true
        }}}} teamName={user.teamName} administrator={user.role==='administrator'} createLink={user.role==='administrator' && !isViewOnly} section="gantt" username={user.displayName||user.username} onLeave={e => {
      if (!confirmLeave()) e.preventDefault()
    }}>
      <header className="project-workspace-header" data-plan-status={planStatus}>
        <div className="project-heading-main">
          <div className="project-title-row">
            <Link className="project-folder-link" href="/dashboard" aria-label={user.viewProjectId?'返回项目概览':'返回所有项目'} title={user.viewProjectId?'返回项目概览':'返回所有项目'} onClick={e => { if (!confirmLeave()) e.preventDefault() }}>
              <WorkspaceIcon name="project" size={19} />
            </Link>
            <h1 title={currentProject?.name}>{currentProject?.name ?? '加载中…'}</h1>
            {!shared && <button type="button" className="project-star" aria-label="星标项目" aria-pressed={starred}
              title={starred ? '取消星标' : '添加星标（仅在此浏览器保存）'} onClick={() => toggleStar(projectId)}>
              <WorkspaceIcon name="star" size={18} />
            </button>}
            {healthSelect}
            {(viewSnapshot || isViewOnly) && <span className="project-plan-badge">{viewSnapshot ? '历史版本 · 只读' : right&&user.role!=='view' ? projectRole : '只读项目'}</span>}
          </div>
        </div>
        {!modeInMenu && modeSwitch}
        <div className="project-heading-progress" title={activeSettings?.progressWeight === 'count' ? '项目进度，按叶子任务的完成比例取平均' : '项目进度，按叶子任务的工期加权汇总'}>
          <span className="sr-only">项目进度</span><strong data-project-progress>{projectProgressPct}%</strong>
          <div className="workspace-progress-track"><i style={{ width: `${projectProgressPct}%` }} /></div>
        </div>
        {currentProject?.id === projectId && !isViewOnly && !shared && <span className="project-role"
          title={user.role === 'administrator' && projectRole === '项目所有者' ? '项目所有者 · 超级管理员' : projectRole}>{projectRole}</span>}
        <div className="project-heading-actions">
          <div className="project-history-slot" ref={setHistoryHost} />
          {currentProject?.id === projectId && <ProjectActions workspaceReady={workspace.ready && !workspace.loading && !workspace.saving} projectId={projectId} projectName={currentProject.name}
            inGantt={workspaceView === 'gantt'} hourly={isMinute} modeSwitch={modeSwitch} healthSelect={healthSelect} progress={projectProgressPct}
            readOnly={isViewOnly} shared={shared} onPeople={openPeople} onFullscreen={toggleFullscreen}
            checkUpdates={livePlan.check} checking={!loadedBaseline || livePlan.checking || draftHistory.saving}
            onProjects={() => { if (confirmLeave()) router.push('/dashboard') }} />}
        </div>
      </header>
      <div className="project-view-bar">
        <nav ref={viewNav} className="project-view-nav scrollbar-hide" aria-label="项目视图">
          {Object.entries(PROJECT_VIEWS).filter(([key])=>showSheets||key!=='sheets').map(([key, label]) => (
            <button key={key} type="button" aria-current={workspaceView === key ? 'page' : undefined}
              onClick={() => setWorkspaceView(key as ProjectView)}>
              {label.length===4?<span className="project-view-long-name">{label}</span>:label}{((key==='workload'&&!loadEnabled)||(key==='calendar'&&!calendarEnabled))&&<WorkspaceIcon name="lock" size={12}/>}
            </button>
          ))}
        </nav>
        <div className="project-menu-tools">
          {modeInMenu && modeSwitch}
          {workspaceView !== 'gantt' && <span className="project-view-date"><button type="button" title={ordinary ? '定位到今天' : '定位到状态日期'} disabled={!progressStatusDate} onClick={()=>{setWorkspaceView('gantt');setTimelineRequest(prev=>({kind:'status',id:(prev?.id??0)+1}))}}><i />{ordinary ? '今天' : '状态日期'} <strong>{progressStatusDate ? progressStatusDate.slice(0, isMinute && !ordinary ? 16 : 10).replace('T', ' ') : '未设置'}</strong>{!ordinary && previewStatusDate && <em>预览</em>}</button></span>}
          <div className="project-progress-slot" ref={setProgressHost} />
        </div>
        <button type="button" className="project-fullscreen-toggle" data-action="toggle-fullscreen"
          aria-label={fullscreen ? '退出全屏' : '全屏'} aria-pressed={fullscreen}
          title={fullscreen ? '退出全屏（Esc）' : '全屏'} onClick={toggleFullscreen}
          onMouseDown={event => { if (document.activeElement?.closest('[data-gantt-grid]')) event.preventDefault() }}>
          <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none"
            stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d={fullscreen
              ? 'M9 3v6H3m18 0h-6V3M3 15h6v6m6 0v-6h6'
              : 'M9 3H3v6m18 0V3h-6M3 15v6h6m6 0h6v-6'}/>
          </svg>
          <span>{fullscreen ? '退出全屏' : '全屏'}</span>
        </button>
        <ProjectGuide key={workspaceView+'-'+participant} view={workspaceView} participant={participant} manual={ordinary} />
      </div>
      <TaskDetailWorkspace.Provider value={{
        meta: viewWorkspace.taskMeta, busy: workspace.saving || workspace.loading, error: workspace.error,
        save: !isViewOnly && !layouts.readOnly && !layouts.loading && workspace.ready ? workspace.save : undefined,
        allocate: setAllocation, locations, locate: locateTask,
        preview: workspaceView==='gantt' ? previewTask : undefined,
      }}>
      {participant&&workspaceView!=='sheets'&&
        <TaskParticipation openRef={participation} key={projectId+participant} project={projectId} projectName={currentProject?.name??''} userId={user.id} right={participant}
          hourly={isMinute} onLocate={locateTask} gantt={workspaceView==='gantt'} revision={loadedBaseline?.revision}
          onPlanSaved={()=>{workspace.reload();requestAnimationFrame(livePlan.check)}}
          tasks={displayedTasks} selected={selectedIds[0]} workspace={viewWorkspace} progressMode={progressMode}
          statusDate={progressStatusDate} settings={activeSettings} busy={!workspace.ready||workspace.loading||workspace.saving}
          error={workspace.error} onSave={workspace.save} reload={workspace.reload}/>}
      {workspace.error && <div role="alert" className="view-error">{workspace.error}<button onClick={workspace.reload}>重新加载工作区</button></div>}
      {livePlan.error && <div role="status" className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-800">
        {livePlan.error} <button type="button" className="ml-2 text-blue-700" disabled={livePlan.checking||draftHistory.saving}
          onClick={livePlan.check}>重试</button>
      </div>}

      {viewSnapshot && (
        <div data-status-review={viewSnapshot.statusReview ? viewSnapshot.versionId : undefined}
          className="flex flex-wrap gap-2 items-center justify-between px-4 py-2 bg-amber-50 border-b border-amber-200 text-[13px] text-amber-800">
          <span className="flex items-center gap-2">
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <circle cx="8" cy="8" r="6" />
              <path d="M8 5v3l2 1" />
            </svg>
            {viewSnapshot.statusReview ? <strong>{viewSnapshot.versionName} · 只读</strong> :
              <>正在查看历史版本「<span className="font-semibold">{viewSnapshot.versionName}</span>」（只读，不影响当前工作状态）</>}
          </span>
          <div className="flex items-center gap-2">
            {currentProject?.project_access === 'edit' && user?.role !== 'view' && !viewSnapshot.statusReview && (
              <button
                onClick={() => setRestoreReview(true)}
                disabled={draftChanged || draftHistory.saving || draftHistory.uncertain}
                title={draftChanged ? "请先保存或放弃当前草稿" : "预览恢复影响，再确认更改"}
                className="px-3 py-1 rounded bg-amber-600 text-white hover:bg-amber-700 cursor-pointer"
              >
                恢复预览
              </button>
            )}
            <button
              onClick={() => dispatch(clearViewSnapshot())}
              className="px-3 py-1 rounded border border-amber-400 text-amber-700 hover:bg-amber-100 cursor-pointer"
            >
              退出查看
            </button>
          </div>
        </div>
      )}

      {restoreReview && viewSnapshot && !viewSnapshot.statusReview && <div className="fixed inset-0 z-[10000] flex items-center justify-center bg-black/40" role="dialog" aria-modal="true" aria-label="恢复历史版本确认">
        <div className="bg-white rounded-lg p-6 w-[480px] space-y-4">
          <h2 className="font-semibold">恢复历史版本：{viewSnapshot.versionName}</h2>
          <p className="text-sm">当前 {tasks.filter(t => !t.is_deleted).length} 个任务将恢复为 {viewSnapshot.tasks.filter(t => !t.is_deleted).length} 个任务。状态日期也将恢复。</p>
          <p className="text-sm text-amber-800">确认后会写入数据库，并按现有规则删除该版本之后的版本。此操作不属于前端逐步撤销。</p>
          <div className="flex justify-end gap-3">
            <button disabled={restoring} onClick={() => setRestoreReview(false)}>取消</button>
            <button disabled={restoring || draftChanged} className="rounded bg-amber-600 text-white px-3 py-2" onClick={handleRestoreViewedSnapshot}>{restoring ? '恢复中…' : '确认更改并恢复'}</button>
          </div>
        </div>
      </div>}
      {layouts.error && <div role="alert" className="flex items-center gap-3 border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-800">
        <span>{layouts.error}</span><button type="button" disabled={layouts.loading || layouts.saving} className="text-blue-600" onClick={layouts.reload}>重新加载布局</button>
      </div>}
      <div hidden={(workspaceView==='people'||workspaceView==='sheets')&&!draftChanged}>
      {loadedBaseline?.projectId === projectId && currentProject?.id === projectId && <GanttToolbar
        key={`${projectId}-${baselineRevision}`}
        progressHost={progressHost}
        historyHost={modeInMenu ? null : historyHost}
        getChartRows={() => chartRows.current}
        onListFields={() => { setOpenListFields(true); setWorkspaceView('list') }}
        initialBaseline={loadedBaseline}
        displayStatusDate={previewStatusDate ?? effectiveStatusDate}
        onZoomChange={width => { setWorkspaceView('gantt'); setColW(clampTimelineZoom(width)) }}
        filterControls={workspaceView==='gantt'?filterControls:null}
        secondaryView={workspaceView!=='gantt'}
        onNewStagesSaved={workspace.reload}
        remotePlan={livePlan.pending}
        projectId={projectId}
        readOnly={isViewOnly}
        shared={shared}
        isMinute={isMinute}
        colW={colW}
        onExpandAll={() => setExpandAllSignal(n => n + 1)}
        onCascadeSort={column => {
          const chart = chartCapture.current?.()
          if (chart) {
            setWorkspaceView('gantt')
            setViewRestore(prev => ({state:{...chart, sortCol:column, sortDir:column?'asc':null},id:(prev?.id??0)+1}))
          }
        }}
        onCollapseAll={() => setCollapseAllSignal(n => n + 1)}
        onFocusTask={focusTask}
        onTimelineNavigate={kind => { setWorkspaceView('gantt'); setTimelineRequest(prev => ({ kind, id: (prev?.id ?? 0) + 1 })) }}
        viewControls={startNaming => <SavedViewsMenu projectId={projectId} layouts={layouts} startNaming={startNaming} capture={() => {
          const chart = chartCapture.current?.()
          return chart ? { search: searchQuery, dateFilter, workspaceFilters: filters, columnLayoutVersion: 1, columns: visibleCols, indicators, appearance, colW, critical: showCriticalPath, chart } : null
        }} apply={applyLayout} />}
        dateFilter={dateFilter}
        today={today}
        onDateFilterChange={setDateFilter}
        onToggleAI={() => { setWorkspaceView('gantt'); setShowAI(v => !v) }}
        onAutoAI={(msg: string) => { setWorkspaceView('gantt'); setShowAI(true); setPendingAIMessage(msg) }}
        impactOpen={impactOpen}
        onToggleImpact={() => { setWorkspaceView('gantt'); setImpactOpen(v => !v) }}
        traceOpen={traceOpen}
        onToggleTrace={() => { setWorkspaceView('gantt'); setTraceOpen(v => !v) }}
        onDrivingPath={() => { setWorkspaceView('gantt'); setTraceOpen(true); setTraceMode('driving'); setTraceTolerance(0) }}
        onAllPredecessors={() => {
          if (!traceFocus) return
          setWorkspaceView('gantt')
          const graph = traceGraph ?? buildDependencyGraph(viewSnapshot?.tasks ?? tasks, viewSnapshot?.dependencies ?? dependencies)
          const path = traceDependencyPath(graph, traceFocus, 'upstream')
          setTraceOpen(true); setTraceMode('upstream'); setTraceOnly(true)
          setTimelineRequest(prev => ({ kind: 'tasks', taskIds: [...path.taskIds], id: (prev?.id ?? 0) + 1 }))
        }}
        showCriticalPath={showCriticalPath}
        showBaseline={showBaseline} onShowBaseline={setShowBaseline}
        overdue={overdueButton}
        criticalAnalysis={analysis}
        onToggleCriticalPath={() => { setWorkspaceView('gantt'); setShowCriticalPath(v => !v) }}
        indicators={indicators}
        appearance={appearance}
        onAppearanceChange={handleAppearanceChange}
        onIndicatorsChange={handleIndicatorsChange}
        onDiscardChanges={() => {
          setPreviewStatusDate(null)
          setDiscardSignal(n => n + 1)
        }}
      />}

      </div>
      <div className="relative flex-1 min-h-0 overflow-hidden flex flex-col">
      <div className="flex-1 min-h-0 min-w-0 overflow-hidden flex" inert={workspaceView !== 'gantt'} style={workspaceView !== 'gantt' ? { visibility: 'hidden' } : undefined}>
        <div className="flex-1 min-w-0 overflow-hidden">
          {loadedBaseline?.projectId === projectId && !layouts.loading ? <GanttChart onCollaborate={collaborate} onTaskColor={workspace.ready&&!isViewOnly?(taskId,color)=>void workspace.save({action:'task',taskId,patch:{color}}):undefined} assignmentMeta={viewWorkspace.taskMeta} onAllocate={workspace.ready&&!isViewOnly?setAllocation:undefined}
            personalActions={participant&&isContributor(participant)&&collaborate&&workspaceView==='gantt'?{
              userId:user.id,create:(id,where)=>participation.current?.create(id,where),move:move=>participation.current?.move(move),
            }:undefined}
            projectId={projectId}
            isMinute={isMinute}
            statusDate={chartDate}
            colW={colW}
            filterKey={JSON.stringify([searchQuery, filters, dateFilter])}
            taskPredicate={taskPredicate}
            workspaceFiltered={workspaceFilterCount(filters) > 0 || terms.length > 0}
            dateRange={dateRange}
            traceHighlight={traceHighlight}
            expandAllSignal={expandAllSignal}
            collapseAllSignal={collapseAllSignal}
            focusSignal={focusSignal}
            timelineRequest={timelineRequest}
            onColWChange={width => setColW(clampTimelineZoom(width))}
            viewRestore={viewRestore}
            previewRef={previewTask}
            onCaptureReady={handleCaptureReady}
            exportRowsRef={chartRows}
            showCriticalPath={showCriticalPath}
            overdue={overdueButton.active ? overdue : undefined}
            planAnalysis={analysis}
            visibleCols={visibleCols}
            onVisibleColsChange={handleVisibleColsChange}
            indicators={indicators}
            appearance={appearance}
            today={today}
            readOnly={isViewOnly}
            showComparison={showBaseline}
            onStatusDatePreviewChange={setPreviewStatusDate}
            discardSignal={discardSignal}
          /> : <div role="status" className="flex h-64 items-center justify-center text-sm text-gray-500">正在加载项目布局…</div>}
        </div>
        {impactOpen && <ScheduleImpactPanel readOnly={isViewOnly} isMinute={isMinute}
          onClose={() => setImpactOpen(false)} onLocate={locateTask} />}
        {showAI && (
          <AIChatPanel
            projectId={projectId}
            onClose={() => setShowAI(false)}
            autoMessage={pendingAIMessage}
            onAutoMessageConsumed={() => setPendingAIMessage(null)}
          />
        )}
      </div>
      {workspaceView === 'gantt' && loadedBaseline?.projectId === projectId && <div className="gantt-load-switch">
        {loadEnabled&&<button type="button" aria-expanded={loadDrawer} onClick={() => setLoadDrawer(v => !v)}>
          {loadDrawer ? '收起工作负载' : '展开工作负载'} {loadDrawer ? '⌄' : '⌃'}
        </button>}
        {!layouts.loading && <ChartZoom percent={appearance.chartZoom}
          onChange={chartZoom => handleAppearanceChange({ ...appearance, chartZoom })} />}
      </div>}
      {showSheets&&(sheetsOpened||workspaceView==='sheets')&&loadedBaseline?.projectId===projectId&&!layouts.loading&&
        <div className="project-view-content" hidden={workspaceView!=='sheets'}>
          <SharedSheets project={projectId} tasks={displayedTasks} meta={viewWorkspace.taskMeta} ready={workspace.ready&&!workspace.loading}
            statusDate={progressStatusDate} settings={activeSettings} progressMode={progressMode} hourly={isMinute} visible={workspaceView==='sheets'}/>
        </div>}
      {workspaceView!=='sheets'&&(workspaceView!=='gantt'||(loadDrawer&&loadEnabled)) && loadedBaseline?.projectId===projectId && !layouts.loading && <div className={workspaceView==='gantt'?'gantt-load-drawer':'project-view-content'}>
      {lockedView?<section className="sub-locked">
        <WorkspaceIcon name="lock" size={25}/><h2>{FEATURE_NAMES[lockedView]}</h2>
        <p>开通 {PLAN_NAMES[MIN_PLAN[lockedView]]} 或更高版本即可使用。项目和已有排期会保留。</p>
        <a className="sub-primary" href="/dashboard?view=subscription" target="_blank" rel="noopener">查看套餐与权益</a>
      </section>:<ProjectViews locations={locations} onCollaborate={collaborate} overdue={{...overdueButton,ids:overdue}} right={right} onResourcesChanged={workspace.resourcesChanged} settings={activeSettings} initialFieldsOpen={openListFields} progressMode={progressMode} resourceTab={resourceTab} setResourceTab={setResourceTab} onMembershipChange={workspace.reload} shared={layouts.readOnly&&!user.viewProjectId} filter={workspaceView==='gantt'?null:filterControls} key={workspaceView} view={workspaceView==='gantt'?'workload':workspaceView} projectId={projectId}
        tasks={leafTasks(displayedTasks).filter(t => taskPredicate(t) && (!dateRange || taskMatchesDateRange(t, dateRange)))}
        statusDate={progressStatusDate} workspace={viewWorkspace} members={viewSnapshot ? [] : workspace.members} readOnly={isViewOnly}
        busy={workspace.saving || workspace.loading || !workspace.ready || draftHistory.saving || draftHistory.uncertain} historical={!!viewSnapshot}
        baseline={viewSnapshot ? viewSnapshot.planBaseline : currentProject?.plan_baseline} onSave={workspace.save}
        onAllocate={(task,el)=>{const rect=el.getBoundingClientRect();setAllocation({task,left:rect.left,bottom:rect.bottom})}}
        onLocate={locateTask} />}</div>}
      </div>
      </TaskDetailWorkspace.Provider>
      <PlanningWizard />
      {traceOpen && traceGraph && <DependencyTracePanel key={viewSnapshot?.versionId ?? 'current'} graph={traceGraph}
        focusId={traceFocus} mode={traceMode} path={tracePath} targetId={traceTarget} tolerance={traceTolerance}
        onlyPath={traceOnly} isMinute={!!isMinute} sourceLabel={viewSnapshot ? `历史版本：${viewSnapshot.versionName}` : draftChanged ? '当前计划（含未保存修改）' : '当前计划'}
        onModeChange={setTraceMode} onTargetChange={setTraceTarget} onToleranceChange={setTraceTolerance}
        onOnlyPathChange={setTraceOnly} onClose={() => setTraceOpen(false)}
        onClear={() => { setTraceMode('direct'); setTraceOnly(false) }}
        onFit={() => setTimelineRequest(prev => ({ kind: 'tasks', taskIds: [...(tracePath?.taskIds ?? [])], id: (prev?.id ?? 0) + 1 }))}
        onLocate={locateTask} />}
      {allocation&&!isViewOnly&&<PeopleAllocationPicker key={allocation.task.id} target={allocation} project={projectId}
        members={workspace.members} meta={workspace.data.taskMeta[allocation.task.id]} busy={workspace.saving||workspace.loading} error={workspace.error}
        canAdd={!!currentProject?.can_manage_people} onReload={workspace.reload} onClose={()=>setAllocation(null)}
        onSave={(selection,onEnrolled)=>workspace.save({
          action:'people',taskId:allocation.task.id,...selection},onEnrolled)}/>}
    </WorkspaceShell>
    </ScheduleContext.Provider>
  )
}
