'use client'
import { useBenefit } from '@/lib/client/useBenefit'
import { buildTaskOutline } from '@/lib/taskOutline'
import { moveToWork } from '@/lib/effort'
import DurationInput from '../DurationInput'
import { durationEntry, convertEntry, enteredHours, type DurationEntry } from '@/lib/durationEntry'
import { durationSettings } from '@/lib/projectSettings'
import { durationValue, spanForDuration } from '@/lib/workCalendar'
import { useScheduleOptions } from '@/lib/client/useScheduleOptions'

import { computeTaskProgress, computeSummaryProgressMap, progressDate, validReportedPercent } from '@/lib/projectProgress'
import { hasHourBoundary, hasHourTime, isHourlyProject } from '../../lib/projectPrecision'
import React, { useState, useEffect, useCallback, useContext, useLayoutEffect, useRef, useMemo } from 'react'
import { createPortal } from 'react-dom'
import { assignedNames } from '@/lib/projectWorkspace'
import { canAddListField, listAttributeColumns, newListField } from '@/lib/projectTaskList'
import { TaskDetailWorkspace, TaskEstimate, TaskProgressRow } from './TaskDetailWorkspace'
import TaskDependencySummary from './TaskDependencySummary'
import TaskDetailActivity, { type ActivityKind, activityTitles } from './TaskDetailActivity'
import WorkspaceIcon from '../WorkspaceIcon'
import './task-detail.css'
import { useAppDispatch, useAppSelector } from '@/store/hooks'
import { updateTasks, addDependency, updateDependency, removeDependency } from '@/store/slices/tasksSlice'
import type { Task, Dependency, TaskLifecycleEvent, TaskCustomValues, TaskCustomField } from '@/types'
import { customFieldsEqual, customValuesEqual, normalizeCustomFields, normalizeCustomValues, taskCustomFields } from '@/lib/taskCustomFields'
import TaskCustomValueInput from './TaskCustomValueInput'
import TaskCustomFieldsEditor, { emptyTaskField } from './TaskCustomFieldsEditor'
import DependencyTaskPicker from './DependencyTaskPicker'
import { labelDraftStep } from '@/store/draftHistory'
import { authFetch } from '@/lib/client/authFetch'
import { markDirty, setEditDescription } from '@/store/slices/tasksSlice'
import { CONSTRAINT_TYPES, CONSTRAINT_NEEDS_DATE } from './constants'
import { cascadeTaskEdits, runFullCascade, snapTaskUpdatesToDayLevel, wouldCreateCycle } from '@/lib/clientScheduling'
import { uuid } from '@/lib/uuid'
import { planDependencyRemoval } from '@/lib/dependencyRemoval'
import YmdDateInput from '@/components/YmdDateInput'
import { addMinutesStr, parseLocal } from '@/lib/clientTime'
import { canEditTaskStart, canEditTaskEnd, defaultTaskSchedule, hasPastStartDate, normalizeScheduleDate, scheduleDurationMinutes } from '@/lib/clientTaskEdit'
import { describeLifecycleChange } from '@/lib/taskLifecycleDisplay'

export type FieldRequest = {mode:'values';field?:TaskCustomField} | {mode:'add'} | {mode:'reuse';field:TaskCustomField}
interface Props {
  focusFields?: boolean
  fieldRequest?: FieldRequest
  onFieldsSaved?: (fields:TaskCustomField[]) => void
  taskId: string
  projectId: string
  onClose: () => void
}

const EVENT_ICONS: Record<string, { icon: string; color: string }> = {
  created: { icon: '＋', color: 'text-green-600 bg-green-50' },
  updated: { icon: '✎',  color: 'text-blue-600 bg-blue-50'  },
  moved:   { icon: '⇅',  color: 'text-amber-600 bg-amber-50'},
  deleted: { icon: '－', color: 'text-red-500 bg-red-50'    },
}

const DEP_TYPE_CN: { value: number; label: string }[] = [
  { value: 0, label: '开始到开始' },
  { value: 1, label: '开始到结束' },
  { value: 2, label: '结束到开始' },
  { value: 3, label: '结束到结束' },
]

function Toggle({label,checked,onChange}:{label:string;checked:boolean;onChange:(value:boolean)=>void}) {
  return <button type="button" role="switch" aria-label={label} aria-checked={checked} onClick={()=>onChange(!checked)}
    className={`relative inline-flex h-5 w-9 flex-none rounded-full transition-colors ${checked?'bg-blue-500':'bg-gray-300'}`}>
    <span className={`absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform ${checked?'translate-x-4':'translate-x-0'}`}/>
  </button>
}

export default function EditTaskModal({ taskId, projectId, focusFields, fieldRequest, onFieldsSaved, onClose }: Props) {
  const scheduleOptions = useScheduleOptions()
  const dispatch = useAppDispatch()
  const allTasks = useAppSelector(s => s.tasks.tasks)
  const task = allTasks.find(t => t.id === taskId)
  const workspace = useContext(TaskDetailWorkspace)
  const saved = useAppSelector(s => s.draft.baseline?.tasks.some(t=>t.id===taskId && !t.is_deleted))
  const planBusy = useAppSelector(s => s.draft.saving || s.draft.uncertain)
  const canCollaborate = !!(saved && workspace.save && !planBusy)
  const editFields=useBenefit('customFields'),timeEnabled=useBenefit('time')
  const fieldsOnly = !!fieldRequest
  const deps = useAppSelector(s => s.tasks.dependencies)
  const incomingDeps = deps.filter(d => d.to_task_id === taskId)
  const outgoingDeps = deps.filter(d => d.from_task_id === taskId)
  const isSummary = allTasks.some(t => !t.is_deleted && t.parent_id === taskId)
  const currentProject = useAppSelector(s => s.project.currentProject)
  // 项目精度：天级 vs 小时级（创建时固定）
  const isMinute = isHourlyProject(currentProject?.time_granularity)
  const dtSlice = 16 // Tasks can start or finish on the hour even on a day axis.
  const timedConstraint = isMinute || hasHourTime(task?.constraint_date)
  const timedDeadline = isMinute || hasHourTime(task?.deadline)
  const constraintSlice = timedConstraint ? 16 : 10
  const deadlineSlice = timedDeadline ? 16 : 10
  const hourlyLag = isMinute || [...incomingDeps, ...outgoingDeps].some(d => (d.lag ?? 0) % 1440 !== 0)
  const lagMul = hourlyLag ? 60 : 1440      // 用户输入 → 存储分钟数的乘数
  const lagLabel = hourlyLag ? '小时' : '天'
  const activeSettings = scheduleOptions.settings
  const scheduleEnabled = activeSettings?.autoSchedule !== false
  const durationConfig = useMemo(() => durationSettings(activeSettings), [activeSettings])
  const durationText = useCallback((t: Pick<Task, 'start_date' | 'end_date' | 'duration'>) =>
    durationValue(t, durationConfig), [durationConfig])

  type TabKey = 'general' | 'pred' | 'succ' | 'constraint' | 'history' | ActivityKind
  const [tab, setTab] = useState<TabKey>('general')
  const panelRef = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const fieldsRef = useRef<HTMLElement>(null)
  const [copyResult, setCopyResult] = useState('')
  const [confirmClose, setConfirmClose] = useState(false)
  const [fieldFocus, setFieldFocus] = useState<string>()
  const [invalidDates,setInvalidDates] = useState<Record<string,boolean>>({})
  const dateValidity = useMemo(()=>Object.fromEntries(['start','end','deadline','constraint'].map(key=>[
    key,(valid:boolean)=>setInvalidDates(state=>!!state[key]===!valid?state:{...state,[key]:!valid})
  ])),[])
  useLayoutEffect(()=>{
    const panel = panelRef.current
    const bar = document.querySelector('.project-view-bar')
    if(!panel || !bar)return
    const place = ()=>panel.style.setProperty('--detail-top',Math.max(0,bar.getBoundingClientRect().bottom)+'px')
    place()
    const observer=new ResizeObserver(place)
    observer.observe(bar)
    window.addEventListener('resize',place)
    return ()=>{observer.disconnect();window.removeEventListener('resize',place)}
  },[])
  useLayoutEffect(()=>{
    if (!fieldsOnly && panelRef.current) return workspace.preview?.current?.(taskId,panelRef.current)
  },[fieldsOnly, taskId, workspace.preview])
  useLayoutEffect(()=>{
    if (bodyRef.current) bodyRef.current.scrollTop=0
    // The tab button in the general pane unmounts on navigation. Keep the
    // keyboard inside task details so Escape can return to the general pane.
    if (document.activeElement===document.body) {
      const target=tab==='general' ? '.detail-identity input' :
        '.detail-subnav button[aria-pressed=true], .detail-subnav button[aria-label="通用"]'
      panelRef.current?.querySelector<HTMLElement>(target)?.focus({preventScroll:true})
    }
  },[tab])
  useEffect(()=>{
    if (!fieldFocus || tab!=='general') return
    const frame=requestAnimationFrame(()=>{
      const section=fieldsRef.current
      if(!section)return
      const input=Array.from(section.querySelectorAll<HTMLElement>('[data-field-id]')).find(el=>el.dataset.fieldId===fieldFocus)
        ?.querySelector<HTMLElement>('input,select')
      const names=section.querySelectorAll<HTMLInputElement>('input[aria-label="字段名称"]')
      const target=input ?? names[names.length-1] ?? section.querySelector<HTMLElement>('input,select') ?? section.querySelector('button')
      section.scrollIntoView({block:'nearest'})
      target?.focus()
      setFieldFocus(undefined)
    })
    return ()=>cancelAnimationFrame(frame)
  },[fieldFocus,tab])
  useEffect(()=>{
    if(!copyResult)return
    const timeout=setTimeout(()=>setCopyResult(''),2500)
    return ()=>clearTimeout(timeout)
  },[copyResult])

  const progressAt = progressDate(currentProject?.status_date, isMinute)
  const manualProgress = currentProject?.progress_mode === 'manual'
  const [reported, setReported] = useState('')
  const [name,        setName]        = useState('')
  const [startDate,   setStartDate]   = useState('')
  const [endDate,     setEndDate]     = useState('')
  const [isMilestone, setIsMilestone] = useState(false)
  const [note,        setNote]        = useState('')
  const [customValues, setCustomValues] = useState<TaskCustomValues>({})
  const [customFields, setCustomFields] = useState<TaskCustomField[]>([])
  const [pendingCustomFields, setPendingCustomFields] = useState<TaskCustomField[] | undefined>()
  const manageFields = !!pendingCustomFields
  const templates = useMemo(()=>manageFields
    ? [...listAttributeColumns(allTasks,currentProject?.custom_fields).byKey.values()].map(c=>c.definition)
    : [], [allTasks,currentProject?.custom_fields,manageFields])
  const [entry, setEntry] = useState<DurationEntry>({unit:'day', value:''})
  // An intermediate digit can move midnight to the first working hour. Use
  // the same anchor for every keystroke until another edit changes the dates.
  const durationAnchor = useRef<{date:string; reverse:boolean}|null>(null)
  const durationIn = convertEntry(entry,durationConfig.durationStep,durationConfig).value
  const setDurationIn = useCallback((value:string)=>{
    durationAnchor.current = null
    setEntry(durationEntry(value,durationConfig))
  },[durationConfig])
  const [formError, setFormError] = useState('')
  const [constraintType, setConstraintType] = useState<string>('asap')
  const [constraintDate, setConstraintDate] = useState<string>('')
  const [deadline, setDeadline] = useState<string>('')
  const [manualSchedule, setManualSchedule] = useState(false)
  const [rollup, setRollup] = useState(false)
  const [inactive, setInactive] = useState(false)
  const [projectBoundary, setProjectBoundary] = useState<string>('ask')

  // Per-dep lag edits (dep.id → lag value)
  const [lagEdits, setLagEdits] = useState<Record<string, number>>({})

  const [lifecycle, setLifecycle] = useState<TaskLifecycleEvent[]>([])
  const [lcLoading, setLcLoading] = useState(false)
  const [lcError, setLcError] = useState('')

  // Adding predecessor UI
  const [addingPred,  setAddingPred]  = useState(false)

  // Adding successor UI
  const [addingSucc,  setAddingSucc]  = useState(false)

  // Table selection & pending-row state (advance-style)
  const [selectedPredId, setSelectedPredId] = useState<string | null>(null)
  const [selectedSuccId, setSelectedSuccId] = useState<string | null>(null)
  const [activeEdits, setActiveEdits] = useState<Record<string, boolean>>({})

  const wbsMap = useMemo(() => buildTaskOutline(allTasks).numbers, [allTasks])

  // Populate the selected task before the first paint. A user can type
  // immediately after opening the editor without losing that first edit.
  const prevTaskId = useRef<string | null>(null)
  useLayoutEffect(() => {
    if (!task) return
    if (prevTaskId.current === taskId) return
    prevTaskId.current = taskId
    setReported(String(task.percent_done ?? 0))
    setName(task.name)
    // 起止时间保留到整点。限制日期和截止日期沿用项目精度。
    setStartDate((task.start_date ?? '').slice(0, dtSlice))
    setEndDate((task.end_date ?? '').slice(0, dtSlice))
    setIsMilestone(task.is_milestone)
    setNote(task.note ?? '')
    setCustomValues(task.custom_values ?? {})
    const existing = taskCustomFields(task, currentProject?.custom_fields)
    const reuse = editFields && fieldRequest?.mode==='reuse' && canAddListField(existing,fieldRequest.field)
      ? newListField(fieldRequest.field,uuid()) : undefined
    setCustomFields(reuse?[...existing,reuse]:existing)
    setPendingCustomFields(editFields && fieldRequest?.mode==='add' && existing.length<100 ? [...existing,emptyTaskField()] : undefined)
    if (focusFields || fieldRequest) setFieldFocus(reuse?.id ?? (fieldRequest?.mode==='values' && fieldRequest.field?.id || 'first'))
    // 按工作日历换算，整天任务默认以天填写，短任务保留小时。
    setDurationIn(durationText(task))
    setConstraintType(task.constraint_type ?? 'asap')
    setConstraintDate((task.constraint_date ?? '').slice(0, constraintSlice))
    setDeadline((task.deadline ?? '').slice(0, deadlineSlice))
    setManualSchedule(task.auto_schedule === false)
    setRollup(task.rollup ?? false)
    setInactive(task.inactive ?? false)
    setProjectBoundary(task.project_boundary ?? 'ask')
    // Init lag edits from current deps
    const lags: Record<string, number> = {}
    const acts: Record<string, boolean> = {}
    for (const d of deps.filter(dd => dd.to_task_id === taskId || dd.from_task_id === taskId)) {
      lags[d.id] = (d.lag ?? 0) / lagMul
      acts[d.id] = d.active ?? true
    }
    setLagEdits(lags)
    setActiveEdits(acts)
  }, [durationText, taskId]) // eslint-disable-line react-hooks/exhaustive-deps

  const fmtDateStr = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`
  const normalizeAnchor = useCallback((value: string | Date | null | undefined): string | null => {
    if (!value) return null
    const d = parseLocal(value)
    if (!d || isNaN(d.getTime())) return null
    const pad = (n: number) => String(n).padStart(2, '0')
    return isMinute
      ? `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}T${pad(d.getHours())}:00`
      : `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`
  }, [isMinute])
  const autoAnchorForTask = useCallback((target: Task, taskList: Task[] = allTasks): string => {
    const candidates: string[] = []
    const today = normalizeAnchor(new Date())
    if (today) candidates.push(today)
    const statusAnchor = manualProgress ? null : normalizeAnchor(currentProject?.status_date ?? null)
    if (statusAnchor) candidates.push(statusAnchor)
    const parentStart = target.parent_id
      ? normalizeAnchor(taskList.find(x => x.id === target.parent_id)?.start_date)
      : null
    if (parentStart) candidates.push(parentStart)
    candidates.sort()
    return candidates[candidates.length - 1] ?? today ?? normalizeAnchor(new Date())!
  }, [allTasks, currentProject?.status_date, manualProgress, normalizeAnchor])
  const buildAutoScheduleTask = useCallback((
    target: Task,
    autoSchedule: boolean,
    taskList: Task[] = allTasks,
    depList: Dependency[] = deps,
  ): Task => {
    const updated = { ...target, auto_schedule: autoSchedule }
    if (!autoSchedule || !scheduleEnabled) return updated
    if (depList.some(d => d.active !== false && d.to_task_id === target.id)) return updated
    if (!target.start_date || !target.end_date) return updated
    if (hasPastStartDate(target.start_date)) return updated
    const ct = target.constraint_type
    if (ct && ct !== 'asap' && ct !== 'none') return updated
    const anchor = autoAnchorForTask(target, taskList)
    const span = moveToWork(target, anchor, scheduleOptions)
    if (span) return { ...updated, ...span }
    const dur = target.duration ?? Math.max(0, Math.round((new Date(target.end_date).getTime() - new Date(target.start_date).getTime()) / 60_000))
    return {
      ...updated,
      start_date: anchor,
      end_date: hasHourBoundary(target) ? addMinutesStr(anchor, dur) : normalizeAnchor(addMinutesStr(anchor, dur)),
      duration: dur,
    }
  }, [scheduleEnabled, scheduleOptions, allTasks, deps, autoAnchorForTask, normalizeAnchor])

  // ── 本地依赖变更后跑级联 ─────────────────────────────────────────────
  const recascadeAndUpdate = useCallback((nextDeps: Dependency[], nextTasks?: Task[]) => {
    let baseTasks = nextTasks ?? allTasks
    const allChanged: Task[] = []
    // 删除依赖后，仅未开始的自动尽早任务回到锚点；历史开始日期保留。
    const anchorCandidates = baseTasks.filter(t => {
      if (t.is_deleted || t.auto_schedule === false || t.is_milestone) return false
      const hadIncoming = deps.some(d => d.active !== false && d.to_task_id === t.id)
      const hasIncoming = nextDeps.some(d => d.active !== false && d.to_task_id === t.id)
      return hadIncoming && !hasIncoming
    })
    const anchored = anchorCandidates
      .map(t => ({ original: t, updated: buildAutoScheduleTask(t, true, baseTasks, nextDeps) }))
      .filter(({ original, updated }) =>
        updated.start_date !== original.start_date
        || updated.end_date !== original.end_date
        || updated.duration !== original.duration
      )
      .map(({ updated }) => updated)
    if (anchored.length > 0) {
      const byId = new Map(anchored.map(t => [t.id, t]))
      baseTasks = baseTasks.map(t => byId.get(t.id) ?? t)
      allChanged.push(...anchored)
    }
    const cascaded = runFullCascade(baseTasks, nextDeps, scheduleOptions)
    if (cascaded.length > 0) {
      const cById = new Map(cascaded.map(t => [t.id, t]))
      baseTasks = baseTasks.map(t => cById.get(t.id) ?? t)
      // 合并：cascade 的结果覆盖 anchor 的
      const merged = new Map<string, Task>()
      for (const t of allChanged) merged.set(t.id, t)
      for (const t of cascaded) merged.set(t.id, t)
      allChanged.length = 0
      allChanged.push(...merged.values())
    }
    if (allChanged.length > 0) {
      const normalized = isMinute ? allChanged : snapTaskUpdatesToDayLevel(allChanged, baseTasks, nextDeps)
      dispatch(updateTasks(normalized))
      dispatch(markDirty(normalized.map(t => t.id)))
      const me = normalized.find(t => t.id === taskId)
      if (me) {
        setStartDate((me.start_date ?? '').slice(0, dtSlice))
        setEndDate((me.end_date ?? '').slice(0, dtSlice))
        setDurationIn(durationText(me))
      }
    }
  }, [scheduleOptions, durationText, setDurationIn, dispatch, allTasks, deps, taskId, dtSlice, buildAutoScheduleTask, isMinute])

  // ── Add predecessor ──────────────────────────────────────────────────
  const handleAddPredecessor = useCallback((fromTaskId: string) => {
    if (addingPred) return
    if (deps.some(d => d.from_task_id === fromTaskId && d.to_task_id === taskId)) return '已经关联此任务'
    if (wouldCreateCycle(fromTaskId, taskId, deps)) return '此关系会形成循环依赖，请选择其他任务'
    dispatch(labelDraftStep({ label: '添加前置任务', directTaskIds: [taskId] }))
    setAddingPred(true)
    try {
      const newDep: Dependency = {
        id: uuid(), project_id: projectId,
        from_task_id: fromTaskId, to_task_id: taskId,
        type: 2, lag: 0, active: true,
      }
      dispatch(addDependency(newDep))
      setLagEdits(prev => ({ ...prev, [newDep.id]: 0 }))
      // 添加依赖时本任务自动切换为自动排程
      let nextTasks = allTasks
      if (scheduleEnabled && task && task.auto_schedule === false) {
        const updatedTo = { ...task, auto_schedule: true }
        // The form outlives the draft update. Saving it must not undo this switch.
        setManualSchedule(false)
        dispatch(updateTasks([updatedTo]))
        dispatch(markDirty([taskId]))
        nextTasks = allTasks.map(t => t.id === taskId ? updatedTo : t)
      }
      recascadeAndUpdate([...deps, newDep], nextTasks)
    } finally {
      setAddingPred(false)
    }
  }, [scheduleEnabled, addingPred, dispatch, projectId, taskId, deps, task, allTasks, recascadeAndUpdate])

  const removeDependencyAndCollapse = useCallback((depId: string) => {
    const plan = planDependencyRemoval(allTasks, deps, [depId], scheduleOptions)
    if (!plan.removedDependencies.length) return
    dispatch(labelDraftStep({ label: '移除任务依赖', directTaskIds: plan.removedDependencies.map(d => d.to_task_id) }))
    dispatch(removeDependency(depId))
    setLagEdits(prev => { const next = { ...prev }; delete next[depId]; return next })
    setActiveEdits(prev => { const next = { ...prev }; delete next[depId]; return next })
    if (plan.updatedTasks.length) {
      dispatch(updateTasks(plan.updatedTasks))
      dispatch(markDirty(plan.updatedTasks.map(t => t.id)))
      const me = plan.updatedTasks.find(t => t.id === taskId)
      if (me) {
        setStartDate((me.start_date ?? '').slice(0, dtSlice))
        setEndDate((me.end_date ?? '').slice(0, dtSlice))
        setDurationIn(durationText(me))
      }
    }
  }, [scheduleOptions, durationText, setDurationIn, dispatch, allTasks, deps, isMinute, taskId, dtSlice])

  // ── Add successor ─────────────────────────────────────────────────
  const handleAddSuccessor = useCallback((toTaskId: string) => {
    if (addingSucc) return
    if (deps.some(d => d.from_task_id === taskId && d.to_task_id === toTaskId)) return '已经关联此任务'
    if (wouldCreateCycle(taskId, toTaskId, deps)) return '此关系会形成循环依赖，请选择其他任务'
    dispatch(labelDraftStep({ label: '添加后续任务', directTaskIds: [toTaskId] }))
    setAddingSucc(true)
    try {
      const newDep: Dependency = {
        id: uuid(), project_id: projectId,
        from_task_id: taskId, to_task_id: toTaskId,
        type: 2, lag: 0, active: true,
      }
      dispatch(addDependency(newDep))
      let nextTasks = allTasks
      const toTask = allTasks.find(t => t.id === toTaskId)
      if (scheduleEnabled && toTask && toTask.auto_schedule === false) {
        const updatedTo = { ...toTask, auto_schedule: true }
        dispatch(updateTasks([updatedTo]))
        dispatch(markDirty([toTaskId]))
        nextTasks = allTasks.map(t => t.id === toTaskId ? updatedTo : t)
      }
      recascadeAndUpdate([...deps, newDep], nextTasks)
    } finally {
      setAddingSucc(false)
    }
  }, [scheduleEnabled, addingSucc, dispatch, projectId, taskId, deps, allTasks, recascadeAndUpdate])

  // ── Change dep type ──────────────────────────────────────────────────
  const handleDepTypeChange = useCallback((depId: string, newType: number) => {
    dispatch(labelDraftStep({ label: '修改依赖类型', directTaskIds: [] }))
    dispatch(updateDependency({ id: depId, type: newType }))
    const nextDeps = deps.map(d => d.id === depId ? { ...d, type: newType } : d)
    recascadeAndUpdate(nextDeps)
  }, [dispatch, deps, recascadeAndUpdate])

  // ── Toggle manual mode ───────────────────────────────────────────────
  const handleToggleManual = useCallback(async (manual: boolean) => {
    if (!task) return
    dispatch(labelDraftStep({ label: '切换排程模式', directTaskIds: [task.id] }))
    if (manual) {
      const updated = { ...task, auto_schedule: false }
      dispatch(updateTasks([updated]))
      dispatch(markDirty([task.id]))
      dispatch(setEditDescription({ taskId: task.id, description: `「${task.name}」切换为手动排程` }))
    } else {
      const updated = buildAutoScheduleTask(task, true)
      dispatch(updateTasks([updated]))
      dispatch(markDirty([task.id]))
      dispatch(setEditDescription({ taskId: task.id, description: `「${task.name}」切换为自动排程` }))
      setStartDate((updated.start_date ?? '').slice(0, dtSlice))
      setEndDate((updated.end_date ?? '').slice(0, dtSlice))
      durationAnchor.current = null
    }
  }, [task, dispatch, buildAutoScheduleTask, dtSlice])

  const loadLifecycle = useCallback((signal: AbortSignal) => {
    if (tab !== 'history') return
    setLcLoading(true)
    setLcError('')
    authFetch(`/api/tasks/${projectId}/${taskId}`, { signal })
      .then(r => r.json())
      .then(d => {
        if (!d.ok) throw new Error(d.error || '加载失败')
        if (!signal.aborted) setLifecycle(d.value.lifecycle)
      })
      .catch(error => {
        if (signal.aborted) return
        console.error('加载任务生命周期失败:', error)
        setLcError('变更记录加载失败，请重新打开生命周期。')
      })
      .finally(() => { if (!signal.aborted) setLcLoading(false) })
  }, [tab, projectId, taskId])

  useEffect(() => {
    const controller = new AbortController()
    loadLifecycle(controller.signal)
    return () => controller.abort()
  }, [loadLifecycle])

  // An assignment may update dates while the detail editor stays open. Keep
  // the rest of the form intact and respect dates the user has already edited.
  const priorDates = useRef(task)
  useEffect(() => {
    const before = priorDates.current
    priorDates.current = task
    if (!task || !before || before.id !== task.id || before === task || activeSettings?.workloadMode !== 'estimate') return
    if (startDate === (before.start_date ?? '').slice(0, dtSlice) && endDate === (before.end_date ?? '').slice(0, dtSlice)
      && durationIn === durationText(before)) {
      setStartDate((task.start_date ?? '').slice(0, dtSlice))
      setEndDate((task.end_date ?? '').slice(0, dtSlice))
      setDurationIn(durationText(task))
    }
  }, [task, startDate, endDate, durationIn, dtSlice, durationText, setDurationIn, activeSettings])

  if (!task) return null

  const duration = durationIn === durationText(task) ? task.duration
    : (enteredHours(entry,durationConfig) ?? 0) * 60 || task.duration
  const showTime = isMinute || hasHourBoundary({start_date:startDate, end_date:endDate})

  // Determine date editability based on dep types
  const activeIncoming = incomingDeps.map(d => ({ ...d, active: activeEdits[d.id] ?? d.active ?? true })).filter(d => d.active)
  const startReadonly = isSummary || !canEditTaskStart({ ...task, auto_schedule: scheduleEnabled && !manualSchedule }, activeIncoming)
  const endReadonly = isSummary || !canEditTaskEnd({ ...task, auto_schedule: scheduleEnabled && !manualSchedule }, activeIncoming)

  const handleDateChange = (field: 'start' | 'end', value: string) => {
    setFormError('')
    durationAnchor.current = null
    const start = field === 'start' ? value : startDate
    const end = field === 'end' ? value : endDate
    if (isMilestone) {
      setStartDate(value)
      setEndDate(value)
      setDurationIn('0')
      return
    }
    setStartDate(start)
    setEndDate(end)
    const span = scheduleDurationMinutes(start, end, isMinute)
    if (span != null && span >= 0) setDurationIn(durationText({ start_date: start, end_date: end, duration: span }))
  }

  // Work units are converted to dates before storing the elapsed span.
  const handleDurationChange = (next:DurationEntry) => {
    setEntry(next)
    setFormError('')
    if (next.unit !== entry.unit) return
    const work = (enteredHours(next,durationConfig) ?? 0) * 60
    if (durationAnchor.current?.reverse !== endReadonly)
      durationAnchor.current = {date:endReadonly ? endDate : startDate, reverse:endReadonly}
    const edge = durationAnchor.current.date
    if (!edge || !work) return
    const span = spanForDuration(edge, work, durationConfig.calendar, isMinute, endReadonly)
    if (!span || span.duration > 2147483647) { setFormError('工期超出允许范围'); return }
    setStartDate(span.start_date.slice(0, dtSlice))
    setEndDate(span.end_date.slice(0, dtSlice))
  }

  const initialFields = taskCustomFields(task,currentProject?.custom_fields)
  const fieldEdits = !customFieldsEqual(pendingCustomFields??customFields,initialFields) || !customValuesEqual(customValues,task.custom_values??{})
  const badConstraint = invalidDates.constraint && !manualSchedule && CONSTRAINT_NEEDS_DATE.has(constraintType)
  const dateError = badConstraint || invalidDates.start || invalidDates.end || invalidDates.deadline
  const switchTab = (next:TabKey) => {
    if (dateError) {
      bodyRef.current?.querySelector<HTMLInputElement>('input[aria-invalid=true]')?.focus()
      return
    }
    setTab(next)
  }
  const scheduleEdits = isMilestone!==task.is_milestone ||
    startDate!==(task.start_date??'').slice(0,dtSlice) || endDate!==(task.end_date??'').slice(0,dtSlice) ||
    durationIn!==durationText(task) || constraintType!==(task.constraint_type??'asap') ||
    constraintDate!==(task.constraint_date??'').slice(0,constraintSlice) || manualSchedule!==(task.auto_schedule===false) ||
    inactive!==!!task.inactive
  const planEdits = !fieldsOnly && (
    scheduleEdits || name!==task.name || note!==(task.note??'') || reported!==String(task.percent_done??0) ||
    deadline!==(task.deadline??'').slice(0,deadlineSlice) || rollup!==!!task.rollup ||
    [...incomingDeps,...outgoingDeps].some(dep=>
      (activeEdits[dep.id]??dep.active??true)!==(dep.active??true) ||
      (lagEdits[dep.id]!=null && Math.round(lagEdits[dep.id]*lagMul)!==(dep.lag??0)))
  )
  const requestClose = () => {
    if (planEdits || fieldEdits || dateError) setConfirmClose(true)
    else onClose()
  }
  function stageTask(updated:Task) {
    dispatch(labelDraftStep({ label: '编辑任务属性', directTaskIds: [updated.id] }))
    dispatch(updateTasks([updated]))
    dispatch(markDirty([updated.id]))
    dispatch(setEditDescription({ taskId: updated.id, description: `编辑了任务「${updated.name}」` }))
  }
  const handleSave = async () => {
    if (planBusy) return
    if (dateError) {
      setTab(badConstraint?'constraint':'general')
      bodyRef.current?.querySelector<HTMLInputElement>('input[aria-invalid=true]')?.focus()
      return
    }
    let normalizedFields: TaskCustomField[]
    try { normalizedFields = normalizeCustomFields(pendingCustomFields ?? customFields, taskCustomFields(task, currentProject?.custom_fields)) }
    catch (err) { setFormError(err instanceof Error ? err.message : '字段设置无效'); setTab('general'); setPendingCustomFields(pendingCustomFields ?? customFields); setFieldFocus('first'); return }
    let normalizedValues: TaskCustomValues
    try { normalizedValues = normalizeCustomValues(customValues, normalizedFields, task.custom_values) }
    catch (err) { setFormError(err instanceof Error ? err.message : '字段值无效'); setTab('general'); setCustomFields(normalizedFields); setPendingCustomFields(undefined); setFieldFocus('first'); return }
    // A field edit must not normalize a historical schedule or trigger a cascade.
    if (!planEdits) {
      if (fieldEdits) {
        stageTask({...task,custom_fields:normalizedFields,custom_values:normalizedValues})
        onFieldsSaved?.(normalizedFields)
      }
      onClose()
      return
    }
    if (manualProgress && !isSummary && (!reported.trim() || !validReportedPercent(Number(reported)))) {
      setTab('general'); setFormError('完成比例须为 0 至 100 的整数'); return
    }
    if (!isMilestone && (durationAnchor.current || durationIn !== durationText(task) && durationIn !== '')) {
      const work = (enteredHours(entry,durationConfig) ?? 0) * 60
      const edge = durationAnchor.current?.date ?? (endReadonly ? endDate : startDate)
      const trial = edge && work ? spanForDuration(edge, work, durationConfig.calendar, isMinute, endReadonly) : null
      if (!work || (edge && (!trial || trial.duration > 2147483647))) {
        setTab('general')
        setFormError('请填写能折算为正整数小时的有效工期')
        return
      }
    }
    if ([...incomingDeps, ...outgoingDeps].some(dep => {
      const value = lagEdits[dep.id]
      return value != null && Math.round(value * lagMul) !== dep.lag && !Number.isInteger(value * lagMul / 60)
    })) {
      setFormError('依赖间隔须为整数小时')
      return
    }
    const dateFromInput = (input: string, original: string | null) =>
      input === original?.slice(0, dtSlice) ? original : normalizeScheduleDate(input, true)
    const normalizedStart = dateFromInput(startDate, task.start_date)
    const normalizedEnd = isMilestone ? normalizedStart : dateFromInput(endDate, task.end_date)
    if (normalizedStart && normalizedEnd && normalizedStart > normalizedEnd) {
      setFormError('开始日期不能晚于结束日期')
      return
    }
    const formTask = {
      ...task,
      name: name.trim() || task.name,
      start_date: normalizedStart,
      end_date: normalizedEnd,
      duration: isMilestone ? 0 : (scheduleDurationMinutes(normalizedStart, normalizedEnd, isMinute) ?? duration),
      percent_done: manualProgress && !isSummary ? Number(reported) : task.percent_done,
      is_milestone: isMilestone,
      note: note || null,
      custom_fields: normalizedFields, custom_values: normalizedValues,
      constraint_type: constraintType || null,
      constraint_date: CONSTRAINT_NEEDS_DATE.has(constraintType) ? (constraintDate || null) : null,
      deadline: deadline || null,
      auto_schedule: !manualSchedule,
      rollup,
      inactive,
      project_boundary: projectBoundary,
    }
    const updated = task.auto_schedule === false && !manualSchedule
      ? buildAutoScheduleTask(formTask, true, allTasks.map(t => t.id === task.id ? formTask : t), deps)
      : formTask
    stageTask(updated)

    // 应用 lag/active 变更（本地）+ 级联
    const allEditableDeps = [...incomingDeps, ...outgoingDeps]
    let depsChanged = false
    let nextDeps = deps
    for (const dep of allEditableDeps) {
      const currentLagInput = (dep.lag ?? 0) / lagMul
      const newLag = Math.round((lagEdits[dep.id] ?? currentLagInput) * lagMul)
      const newActive = activeEdits[dep.id] ?? dep.active ?? true
      const lagChanged = newLag !== (dep.lag ?? 0)
      const actChanged = newActive !== (dep.active ?? true)
      if (lagChanged || actChanged) {
        dispatch(updateDependency({ id: dep.id, lag: newLag, active: newActive }))
        nextDeps = nextDeps.map(d => d.id === dep.id ? { ...d, lag: newLag, active: newActive } : d)
        depsChanged = true
      }
    }
    const nextTasks = allTasks.map(t => t.id === task.id ? updated : t)
    if (depsChanged) recascadeAndUpdate(nextDeps, nextTasks)
    else if (scheduleEdits) {
      const cascadedRaw = cascadeTaskEdits(allTasks, nextTasks, deps, scheduleOptions)
      const cascaded = isMinute ? cascadedRaw : snapTaskUpdatesToDayLevel(cascadedRaw, nextTasks, deps)
      if (cascaded.length > 0) {
        dispatch(updateTasks(cascaded))
        dispatch(markDirty(cascaded.map(t => t.id)))
      }
    }
    onClose()
  }

  const fmtDate = (s: string) => {
    const d = new Date(s)
    return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')} ${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`
  }



  const meta=workspace.meta[taskId]
  const parent=allTasks.find(t=>t.id===task.parent_id)
  const assignees=assignedNames(task,meta).join('、')
  const path=workspace.locations?.get(taskId)?.path ?? parent?.name
  const projectPath=[currentProject?.name,path].filter(Boolean).join(' / ')
  const locateBlocked = planEdits || fieldEdits || dateError
    ? '请先保存或取消当前修改，再定位任务。' : planBusy || workspace.busy ? '正在保存，请稍后定位。' : ''
  const previewTask={...task,start_date:startDate,end_date:endDate,is_milestone:isMilestone}
  const percent=isSummary
    ? computeSummaryProgressMap(allTasks,progressAt,currentProject?.progress_mode,activeSettings).get(task.id) ?? 0
    : manualProgress ? Number(reported)||0 : computeTaskProgress(previewTask,progressAt,currentProject?.progress_mode,activeSettings)
  const fields=customFields.filter(f=>!f.archived)
  const activity=tab==='time'||tab==='file'||tab==='message'
  const copyLink=async()=>{
    try{
      const link=new URL('/projects/'+projectId,location.origin)
      link.searchParams.set('task',taskId)
      await navigator.clipboard.writeText(link.href)
      setCopyResult('任务链接已复制')
    }catch{setCopyResult('无法复制，请检查浏览器权限')}
  }
  const handleKey=(e:React.KeyboardEvent<HTMLDivElement>)=>{
    e.stopPropagation()
    if(e.nativeEvent.isComposing || e.defaultPrevented)return
    if(e.key==='Escape'){
      e.preventDefault()
      if(confirmClose) setConfirmClose(false)
      else if(tab!=='general') switchTab('general')
      else requestClose()
    }
    if(e.key==='Tab' && panelRef.current && !document.querySelector('.allocation-picker')){
      const controls=[...panelRef.current.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),textarea,select:not(:disabled),[tabindex="0"]')]
        .filter(el=>el.tabIndex>=0 && el.getClientRects().length && !el.closest('[inert]'))
      const first=controls[0], last=controls[controls.length-1]
      if(e.shiftKey && document.activeElement===first){ e.preventDefault();last?.focus() }
      if(!e.shiftKey && document.activeElement===last){ e.preventDefault();first?.focus() }
    }
  }
  const dateInput=(side:'start'|'end')=>{
    const start=side==='start'
    const label=(start?'开始':'结束')+(showTime?'时间':'日期')
    const value=start?startDate:endDate
    const locked=start?startReadonly:endReadonly
    return <div className={'detail-'+side}>
      <label>{label}</label>
      {locked ? <div className="detail-locked" title={isSummary?'日期由子任务汇总':label+'由前置依赖决定'}>
        <WorkspaceIcon name="lock" size={14}/>{value.slice(0,showTime?16:10).replace('T',' ')||'—'}</div>
        : <YmdDateInput ariaLabel={label} includeTime={showTime} value={value}
          onValidityChange={dateValidity[side]} onChange={e=>handleDateChange(side,e.target.value)}/>}
    </div>
  }
  const disabledReason=!saved?'请先保存项目计划':workspace.busy?'正在保存工作区':''
  const detailActions=<div className="detail-actions">
    {!isSummary && workspace.save && <button type="button" disabled={!canCollaborate||workspace.busy}
      title={disabledReason || (assignees?'分配人员 · '+assignees:'添加被分配人')} onClick={e=>{
        const {left,bottom}=e.currentTarget.getBoundingClientRect()
        workspace.allocate?.({task,left,bottom})
      }}><WorkspaceIcon name="user" size={17}/><span>{assignees||'添加被分配人'}</span></button>}
    {workspace.save && <button disabled={!canCollaborate} title={disabledReason} onClick={()=>switchTab('file')}>
      <WorkspaceIcon name="file" size={16}/>附加文件</button>}
    {!isSummary && <button onClick={()=>switchTab('pred')}><WorkspaceIcon name="dependency" size={17}/>添加依赖</button>}
    {timeEnabled && workspace.save && <button disabled={!canCollaborate} title={disabledReason} onClick={()=>switchTab('time')}>
      <WorkspaceIcon name="time" size={16}/>记录时间</button>}
  </div>
  const extraTabs=([['pred','前置'],['succ','后续'],['constraint','限制']] as const).map(([key,title])=>
    <button key={key} type="button" onClick={()=>switchTab(key)} aria-pressed={tab===key}>{title}
      {key!=='constraint'&&<span aria-hidden="true" className="detail-count" data-count={key==='pred'?incomingDeps.length:outgoingDeps.length}/>}
    </button>)

  return createPortal(
    <div role="dialog" aria-modal="true" aria-label={fieldsOnly?'编辑自定义字段':'编辑任务'}
      className="task-detail-backdrop" onKeyDown={handleKey}
      onClick={e=>{e.stopPropagation();if(e.target===e.currentTarget)requestClose()}}>
      <div ref={panelRef} className="task-detail-panel task-editor" data-hourly={showTime||timedDeadline||undefined}>
        <header className="detail-header">
          <div className="detail-crumbs">
            <span title={projectPath}>{projectPath}</span>
            {!fieldsOnly && workspace.locate && <button type="button" title={locateBlocked || '在甘特图中定位'} disabled={!!locateBlocked}
              aria-label="在甘特图中定位当前任务" onClick={()=>{onClose();workspace.locate?.(taskId)}}>
              <WorkspaceIcon name="gantt" size={17}/></button>}
            {!fieldsOnly && <button type="button" title="生命周期" aria-label="生命周期" aria-pressed={tab==='history'}
              onClick={()=>switchTab(tab==='history'?'general':'history')}><WorkspaceIcon name="time" size={16}/></button>}
            {saved && <button type="button" title="复制任务链接" aria-label="复制任务链接" onClick={copyLink}><WorkspaceIcon name="link" size={16}/></button>}
            <button type="button" aria-label="关闭任务详情" title="关闭任务详情" onClick={requestClose}><WorkspaceIcon name="close" size={19}/></button>
          </div>
          {copyResult && <span role="status" className="detail-copied">{copyResult}</span>}
          <div className="detail-identity">
            <i aria-hidden="true" style={{backgroundColor:meta?.color||undefined}} data-milestone={isMilestone||undefined}/>
            {fieldsOnly ? <h2>{task.name}</h2> : <input type="text" aria-label="任务名称" autoFocus={!focusFields} value={name}
              maxLength={255} placeholder="任务名称" title={name} onChange={e=>setName(e.target.value)} />}
          </div>
          <div className="detail-subtitle">
            <span title={wbsMap.get(taskId)} className="max-w-[45%] truncate tabular-nums">#{wbsMap.get(taskId)}</span>
            <span>{isSummary?'摘要任务':isMilestone?'里程碑':'普通任务'}</span>
            {task.created_at && saved && <span>创建于 {task.created_at.slice(0,10).replaceAll('-','/')}</span>}
          </div>
        </header>
        {tab!=='general' && <nav className="detail-subnav" aria-label="任务设置">
          <button onClick={()=>switchTab('general')} aria-label="通用"><WorkspaceIcon name="right" size={14}/>通用</button>
          {activity ? <strong>{activityTitles[tab]}</strong> : tab==='history'?<strong>生命周期</strong>:extraTabs}
        </nav>}
        <div ref={bodyRef} className="detail-body" data-detail-tab={tab}>
          {activity && canCollaborate && <TaskDetailActivity key={tab} kind={tab} project={projectId} task={taskId}/>}
          {tab==='general' && !fieldsOnly && <>
            <section className="detail-summary">
              <TaskProgressRow task={previewTask} statusDate={progressAt} mode={manualProgress?'manual':'auto'}
                summary={isSummary} progress={percent} reported={reported} canUpdate={canCollaborate}
                setReported={value=>{setReported(value);setFormError('')}}/>
              {detailActions}
              {!saved && workspace.save && <p className="detail-tip">保存项目计划后即可分配人员、添加附件和记录工时。</p>}
              {workspace.error && <p role="alert">{workspace.error}</p>}
            </section>

            <section className="detail-schedule">
              <div className="detail-dates">
                {dateInput('start')}
                {dateInput('end')}
                <div className="detail-duration">
                  <label htmlFor="task-duration">工期</label>
                  <DurationInput id="task-duration" label="工期" config={durationConfig} entry={entry}
                    disabled={isSummary||isMilestone} onChange={handleDurationChange}/>
                </div>
                {timeEnabled && workspace.save && !isSummary && <TaskEstimate task={previewTask} canUpdate={canCollaborate}/>}
                <div className="detail-deadline">
                  <label>{timedDeadline?'截止时间':'截止日期'}
                    {deadline && <button type="button" title="清除截止日期" aria-label="清除截止日期"
                      onClick={()=>setDeadline('')}><WorkspaceIcon name="close" size={13}/></button>}
                  </label>
                  <YmdDateInput value={deadline} includeTime={timedDeadline} ariaLabel={timedDeadline?'截止时间':'截止日期'}
                    onValidityChange={dateValidity.deadline} onChange={e=>{setDeadline(e.target.value);setFormError('')}}/>
                </div>
              </div>
              {deadline && endDate && endDate.slice(0,deadlineSlice) > deadline && <p className="detail-late">计划结束 {endDate.replace('T',' ')} 已超出截止 {deadline.replace('T',' ')}</p>}
              {isSummary ? <p className="detail-tip">摘要任务的日期和工期由子任务汇总。</p> :
                (startReadonly || endReadonly) && <p className="detail-tip">{startReadonly?'开始日期':'完成日期'}由前置依赖决定，可在「前置」中调整。</p>}
              <div className="detail-relations">
                {!isSummary && <label><input type="checkbox" id="edit-milestone" checked={isMilestone}
                  onChange={e=>{
                    const checked=e.target.checked
                    setIsMilestone(checked)
                    setFormError('')
                    const schedule=defaultTaskSchedule(startDate,isMinute,checked,activeSettings)
                    setStartDate((schedule.start_date??'').slice(0,dtSlice))
                    setDurationIn(durationText(schedule))
                    setEndDate((schedule.end_date??'').slice(0,dtSlice))
                  }}/>里程碑</label>}
                <span>{manualSchedule?'手动排程':'自动排程'}</span>
                {extraTabs}
              </div>
            </section>
            <TaskDependencySummary key={taskId} id={taskId} onClose={onClose} blocked={locateBlocked}
              activeEdits={activeEdits} lagEdits={lagEdits} onEdit={(side,id)=>{
                if (side==='pred') setSelectedPredId(id)
                else setSelectedSuccId(id)
                switchTab(side)
              }}/>
            <section className="detail-note">
              <button type="button" onClick={()=>document.getElementById('task-description')?.focus()} aria-label="注释">
                <WorkspaceIcon name="edit" size={15}/>任务描述</button>
              <textarea id="task-description" aria-label="任务描述" value={note} placeholder="添加任务描述"
                onChange={e=>setNote(e.target.value)} rows={3}/>
            </section>
          </>}
          {tab==='general' && <section ref={fieldsRef} className="detail-fields" aria-label="自定义字段">
            <div className="detail-field-heading"><h3>自定义字段</h3>
              {!editFields?<span>Advanced</span>:manageFields ? <button type="button" onClick={()=>{setPendingCustomFields(undefined);setFormError('')}}>取消设置</button> :
                <button type="button" onClick={()=>{
                  setPendingCustomFields(customFields.length?customFields:[emptyTaskField()])
                  if(!customFields.length)setFieldFocus('first')
                }}>{customFields.length?'管理字段':'＋ 新增字段'}</button>}
            </div>
            {!editFields?<><p>开通 Advanced 后可编辑自定义字段。</p>
              {fields.map(field=><p key={field.id}>{field.name}　{customValues[field.id]||'未填写'}{field.unit}</p>)}</>:manageFields ? <TaskCustomFieldsEditor fields={customFields} draft={pendingCustomFields} templates={templates}
              onDraftChange={next=>{setPendingCustomFields(next);setFormError('')}}
              onApply={next=>{
                const added=next.find(f=>!f.archived && !customFields.some(old=>old.id===f.id))
                setCustomFields(next);setPendingCustomFields(undefined);setFormError('')
                if(added)setFieldFocus(added.id)
              }}/> : <>
              {fields.length===0 && <p>还没有启用的字段。可在这里或「列表 → 自定义字段」中添加。</p>}
              {fields.map(field=><label className="detail-field" key={field.id} data-field-id={field.id}>
                <span>{field.name}{field.unit?'（'+field.unit+'）':''}</span>
                <TaskCustomValueInput field={field} value={customValues[field.id]??''}
                  onChange={value=>{setCustomValues(v=>({...v,[field.id]:value}));setFormError('')}}/>
              </label>)}
              {fields.length>0 && <p>字段值仅属于当前任务，可在「列表 → 自定义字段」中显示为列。</p>}
            </>}
          </section>}

          {/* Predecessors tab (advance-style table) */}
          {tab === 'pred' && (
            <div className="px-5 py-4 flex flex-col h-full">
              <div className="border border-gray-200 rounded overflow-x-auto shrink-0 detail-deps-table">
                <div className="grid grid-cols-[1fr_160px_80px_60px] bg-gray-50 border-b border-gray-200 text-xs font-medium text-gray-500">
                  <div className="px-3 py-2">名称</div>
                  <div className="px-3 py-2">类型</div>
                  <div className="px-3 py-2">延迟</div>
                  <div className="px-3 py-2 text-center">激活</div>
                </div>
                {incomingDeps.length === 0 && (
                  <div className="px-3 py-6 text-xs text-gray-400 text-center">暂无前置任务</div>
                )}
                {incomingDeps.map(dep => {
                  const fromTask = allTasks.find(t => t.id === dep.from_task_id)
                  const isSel = selectedPredId === dep.id
                  return (
                    <div key={dep.id}
                         onClick={() => setSelectedPredId(dep.id)}
                         className={`grid grid-cols-[1fr_160px_80px_60px] items-center border-b border-gray-100 text-sm cursor-pointer
                                     ${isSel ? 'bg-blue-50' : 'hover:bg-gray-50'}`}>
                      <div className="px-3 py-1.5 flex items-center gap-1.5 min-w-0">
                        <span className="text-[11px] font-mono text-gray-500 bg-white border border-gray-200 rounded px-1 flex-none max-w-[50%] truncate">
                          {fromTask ? (wbsMap.get(fromTask.id) ?? '?') : '?'}
                        </span>
                        <span className="truncate text-gray-700">{fromTask?.name ?? '未知任务'}</span>
                      </div>
                      <div className="px-2 py-1" onClick={e => e.stopPropagation()}>
                        <select
                          value={dep.type}
                          onChange={e => handleDepTypeChange(dep.id, Number(e.target.value))}
                          className="w-full border border-gray-300 rounded px-2 py-0.5 text-xs bg-white focus:outline-none focus:border-blue-400 cursor-pointer">
                          {DEP_TYPE_CN.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                        </select>
                      </div>
                      <div className="px-2 py-1 flex items-center gap-1" onClick={e => e.stopPropagation()}>
                        <input type="number"
                          value={lagEdits[dep.id] ?? ((dep.lag ?? 0) / lagMul)}
                          onChange={e => setLagEdits(prev => ({ ...prev, [dep.id]: Number(e.target.value) || 0 }))}
                          className="w-12 border border-gray-300 rounded px-1 py-0.5 text-xs text-center focus:outline-none focus:border-blue-400" />
                        <span className="text-[11px] text-gray-400">{lagLabel}</span>
                      </div>
                      <div className="px-2 py-1 flex justify-center" onClick={e => e.stopPropagation()}>
                        <input type="checkbox"
                          checked={activeEdits[dep.id] ?? true}
                          onChange={e => setActiveEdits(prev => ({ ...prev, [dep.id]: e.target.checked }))}
                          className="w-4 h-4 accent-blue-500" />
                      </div>
                    </div>
                  )
                })}
              </div>
              {!isSummary && <div className="mt-4">
                <DependencyTaskPicker tasks={allTasks} numbers={wbsMap} taskId={taskId}
                  selectedIds={incomingDeps.map(d => d.from_task_id)} label="前置任务编号"
                  onPick={handleAddPredecessor} />
              </div>}
              <div className="mt-3 flex items-center justify-between">
                <span className="text-xs text-gray-400">修改先进入草稿，可在关闭窗口后撤销。</span>
                <button type="button" onClick={() => { if (selectedPredId) { removeDependencyAndCollapse(selectedPredId); setSelectedPredId(null) } }}
                  disabled={!selectedPredId} className="text-xs text-red-500 disabled:opacity-40">删除选中的前置关系</button>
              </div>
            </div>
          )}

          {/* Successors tab (advance-style table) */}
          {tab === 'succ' && (
            <div className="px-5 py-4 flex flex-col h-full">
              {isSummary ? (
                <div className="text-xs text-gray-400">摘要任务不能作为前置</div>
              ) : (
              <>
              <div className="border border-gray-200 rounded overflow-x-auto shrink-0 detail-deps-table">
                <div className="grid grid-cols-[1fr_160px_80px_60px] bg-gray-50 border-b border-gray-200 text-xs font-medium text-gray-500">
                  <div className="px-3 py-2">名称</div>
                  <div className="px-3 py-2">类型</div>
                  <div className="px-3 py-2">延迟</div>
                  <div className="px-3 py-2 text-center">激活</div>
                </div>
                {outgoingDeps.length === 0 && (
                  <div className="px-3 py-6 text-xs text-gray-400 text-center">暂无后续任务</div>
                )}
                {outgoingDeps.map(dep => {
                  const toTask = allTasks.find(t => t.id === dep.to_task_id)
                  const isSel = selectedSuccId === dep.id
                  return (
                    <div key={dep.id}
                         onClick={() => setSelectedSuccId(dep.id)}
                         className={`grid grid-cols-[1fr_160px_80px_60px] items-center border-b border-gray-100 text-sm cursor-pointer
                                     ${isSel ? 'bg-blue-50' : 'hover:bg-gray-50'}`}>
                      <div className="px-3 py-1.5 flex items-center gap-1.5 min-w-0">
                        <span className="text-[11px] font-mono text-gray-500 bg-white border border-gray-200 rounded px-1 flex-none max-w-[50%] truncate">
                          {toTask ? (wbsMap.get(toTask.id) ?? '?') : '?'}
                        </span>
                        <span className="truncate text-gray-700">{toTask?.name ?? '未知任务'}</span>
                      </div>
                      <div className="px-2 py-1" onClick={e => e.stopPropagation()}>
                        <select
                          value={dep.type}
                          onChange={e => handleDepTypeChange(dep.id, Number(e.target.value))}
                          className="w-full border border-gray-300 rounded px-2 py-0.5 text-xs bg-white focus:outline-none focus:border-blue-400 cursor-pointer">
                          {DEP_TYPE_CN.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                        </select>
                      </div>
                      <div className="px-2 py-1 flex items-center gap-1" onClick={e => e.stopPropagation()}>
                        <input type="number"
                          value={lagEdits[dep.id] ?? ((dep.lag ?? 0) / lagMul)}
                          onChange={e => setLagEdits(prev => ({ ...prev, [dep.id]: Number(e.target.value) || 0 }))}
                          className="w-12 border border-gray-300 rounded px-1 py-0.5 text-xs text-center focus:outline-none focus:border-blue-400" />
                        <span className="text-[11px] text-gray-400">{lagLabel}</span>
                      </div>
                      <div className="px-2 py-1 flex justify-center" onClick={e => e.stopPropagation()}>
                        <input type="checkbox"
                          checked={activeEdits[dep.id] ?? true}
                          onChange={e => setActiveEdits(prev => ({ ...prev, [dep.id]: e.target.checked }))}
                          className="w-4 h-4 accent-blue-500" />
                      </div>
                    </div>
                  )
                })}
              </div>
              {!isSummary && <div className="mt-4">
                <DependencyTaskPicker tasks={allTasks} numbers={wbsMap} taskId={taskId}
                  selectedIds={outgoingDeps.map(d => d.to_task_id)} label="后续任务编号"
                  onPick={handleAddSuccessor} />
              </div>}
              <div className="mt-3 flex items-center justify-between">
                <span className="text-xs text-gray-400">修改先进入草稿，可在关闭窗口后撤销。</span>
                <button type="button" onClick={() => { if (selectedSuccId) { removeDependencyAndCollapse(selectedSuccId); setSelectedSuccId(null) } }}
                  disabled={!selectedSuccId} className="text-xs text-red-500 disabled:opacity-40">删除选中的后续关系</button>
              </div>
              </>
              )}
            </div>
          )}

          {/* Constraint tab (advance-style two-column layout) */}
          {tab === 'constraint' && (() => {
            const dateActive = CONSTRAINT_NEEDS_DATE.has(constraintType)
            return (
              <div className="detail-constraints">
                <label className="text-sm text-gray-600">限制类型</label>
                <div className="relative">
                  <select
                    value={constraintType}
                    onChange={e => {setConstraintType(e.target.value);setFormError('')}}
                    disabled={manualSchedule}
                    title={manualSchedule ? '手动排程开启时，限制类型不生效' : ''}
                    className={`w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-blue-400 cursor-pointer appearance-none pr-8
                      ${manualSchedule ? 'bg-gray-50 text-gray-400' : 'bg-white'}`}>
                    {CONSTRAINT_TYPES.map(c => (
                      <option key={c.value} value={c.value}>{c.label}</option>
                    ))}
                  </select>
                  {!manualSchedule && constraintType !== 'asap' && (
                    <button
                      onClick={() => setConstraintType('asap')}
                      className="absolute right-7 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 text-sm"
                      title="清除">×</button>
                  )}
                </div>
                <label className="text-sm text-gray-600 pl-4">手动排程</label>
                <Toggle label="手动排程" checked={manualSchedule} onChange={setManualSchedule} />

                <label className="text-sm text-gray-600">{timedConstraint ? '限制时间' : '限制日期'}</label>
                <div inert={!dateActive||manualSchedule} className={(!dateActive || manualSchedule) ? 'opacity-50 pointer-events-none' : ''}>
                  <YmdDateInput
                    value={constraintDate}
                    ariaLabel={timedConstraint?'限制时间':'限制日期'} onValidityChange={dateValidity.constraint}
                    includeTime={timedConstraint}
                    onChange={e => {setConstraintDate(e.target.value);setFormError('')}}
                  />
                </div>
                <label className="text-sm text-gray-600 pl-4">打包</label>
                <Toggle label="打包" checked={rollup} onChange={setRollup} />

                <label className="text-sm text-gray-600">项目开始</label>
                <span className="text-sm text-gray-500">随最早任务自动调整</span>
                <label className="text-sm text-gray-600 pl-4">无效</label>
                <Toggle label="无效" checked={inactive} onChange={setInactive} />
              </div>
            )
          })()}

          {/* Lifecycle tab */}
          {tab === 'history' && (
            <div className="px-5 py-4">
              <p className="mb-4 text-xs leading-relaxed text-gray-500">
                记录任务的变更内容、时间和操作人。保存计划时可填写变更原因。
              </p>
              {lcLoading ? (
                <div className="flex items-center justify-center h-32 text-gray-400 text-sm">加载中...</div>
              ) : lcError ? (
                <div role="alert" className="py-6 text-sm text-red-600">{lcError}</div>
              ) : lifecycle.length === 0 ? (
                <div className="flex items-center justify-center h-32 text-gray-400 text-sm">暂无记录</div>
              ) : (
                <ol className="relative border-l-2 border-gray-100 ml-2 space-y-4">
                  {lifecycle.map(ev => {
                    const { icon, color } = EVENT_ICONS[ev.event_type] ?? { icon: '·', color: 'text-gray-400 bg-gray-100' }
                    return (
                      <li key={ev.id} className="ml-5">
                        <span className={`absolute -left-[11px] flex items-center justify-center
                          w-5 h-5 rounded-full text-[10px] font-bold ${color}`}>
                          {icon}
                        </span>
                        <div className="bg-gray-50 rounded-md px-3 py-2 border border-gray-100">
                          <p className="text-[13px] text-gray-700 leading-snug whitespace-pre-wrap break-words">
                            {describeLifecycleChange(ev, isMinute)}
                          </p>
                          <div className="mt-2 border-t border-gray-200 pt-2 text-xs leading-relaxed">
                            <span className="font-medium text-gray-600">变更原因：</span>
                            <span className={`whitespace-pre-wrap break-words ${ev.reason ? 'text-gray-700' : 'text-gray-400'}`}>
                              {ev.reason || '未记录'}
                            </span>
                          </div>
                          <div className="mt-1 flex items-center gap-3 text-[11px] text-gray-400">
                            <span>{fmtDate(ev.created_at)}</span>
                            {ev.created_by_name && <span>操作人：{ev.created_by_name}</span>}
                          </div>
                        </div>
                      </li>
                    )
                  })}
                </ol>
              )}
            </div>
          )}
        </div>

        {(formError || dateError) && <div role="alert" className="detail-error">{dateError?'请先修正标红的日期或时间':formError}</div>}
        {confirmClose ? <div className="detail-footer detail-discard" role="alert">
          <span>放弃面板中未保存的修改？</span>
          <button type="button" onClick={onClose}>放弃修改</button>
          <button type="button" className="detail-save" autoFocus onClick={()=>setConfirmClose(false)}>继续编辑</button>
        </div> : activity ? <footer className="detail-footer">
          <span>协作记录单独提交</span>
          <button type="button" onClick={()=>setTab('general')}>返回任务</button>
        </footer> : <footer className="detail-footer">
          {!fieldsOnly && canCollaborate && tab==='general' && <button type="button" className="detail-comment"
            onClick={()=>switchTab('message')}><WorkspaceIcon name="message" size={17}/>留下评论</button>}
          <span>保存后进入计划草稿</span>
          <button type="button" onClick={onClose}>取消</button>
          <button type="button" disabled={planBusy} className="detail-save" onClick={handleSave}>保存</button>
        </footer>}
      </div>
    </div>,document.body
  )
}
