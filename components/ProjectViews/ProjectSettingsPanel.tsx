'use client'

import { useBenefit } from '@/lib/client/useBenefit'
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useScheduleOptions } from '@/lib/client/useScheduleOptions'
import { calendarLabel, DURATION_STEPS, PROGRESS_WEIGHTS, projectSettings, settingsEqual,
  validateProjectSettings, WORKLOAD_MODES, type ProjectSettings } from '@/lib/projectSettings'
import { projectScheduleProposal } from '@/lib/projectSchedule'
import { canRecordStatus } from '@/lib/statusVersion'
import { workdayMinutes } from '@/lib/workCalendar'
import { useAppDispatch, useAppSelector } from '@/store/hooks'
import { labelDraftStep } from '@/store/draftHistory'
import { setProjectSettings } from '@/store/slices/projectSlice'
import { markDirty, setEditDescription, updateTasks } from '@/store/slices/tasksSlice'
import WorkWeekForm from './WorkWeekForm'
import WorkspaceIcon from '../WorkspaceIcon'
import './projectSettings.css'

export interface SettingsProps {
  projectId: string
  projectName: string
  hourly: boolean
  progress: number
  modeSwitch: ReactNode
  healthSelect: ReactNode
  readOnly: boolean
  shared: boolean
  workspaceReady: boolean
  onPeople: () => void
}

function Toggle({ label, checked, disabled, onChange, hint }: {
  label: string; checked: boolean; disabled?: boolean; onChange: (value: boolean) => void; hint?: string
}) {
  return <label className="setting-switch" title={hint}>
    {label}
    <input type="checkbox" role="switch" aria-label={label} checked={checked}
      disabled={disabled} onChange={e => onChange(e.target.checked)} />
  </label>
}

function Choice<T extends string>({ label, options, value, onChange }: {
  label: string; options: Record<T, string>; value: T; onChange: (value: T) => void
}) {
  return <label className="setting-choice">{label}
    <select aria-label={label} value={value} onChange={e => onChange(e.target.value as T)}>
      {(Object.keys(options) as T[]).map(key => <option value={key} key={key}>{options[key]}</option>)}
    </select>
  </label>
}

const titles = { main: '项目设置', week: '更改工作周', help: '项目设置帮助', review: '核对排期' }
const modeHints = {
  estimate: '保留分配工时，根据每人每日容量推算完成日期。多人并行时，以最后完成的资源为准。',
  duration: '保留任务日期，按工作时段与每日容量计算分配工时。',
  both: '同时保留任务日期与估算工时，将工时分摊在可用的工作日。超出容量时会在工作负载中标红。',
}
function SettingsHelp() {
  return <div className="settings-help-content">
    <h3>工作周与自动调度</h3>
    <p>工作周决定工作日和每天的工作时段。自动调度开启后，修改日期或依赖会带动后续自动任务。关闭后保留依赖，不移动后续任务。</p>
    <h3>自动预算计算</h3>
    <p>开启时汇总资源用量和费率。关闭后可在列表的「预算」列输入金额。切换时保留手填预算和资源分配。</p>
    <h3>持续时间步长</h3>
    <p>工期可以用小时、天、周或月输入和显示。一天按工作时段计算，一周按选中的工作日计算，一个月按 4 个工作周计算。天级项目以完整工作日排期，小时级项目以整小时排期。</p>
    <h3>进度</h3>
    <p>「持续时间」按叶子任务工期加权。「任务数量」对叶子任务的完成比例取平均。下方的进度模式决定每个任务采用状态日期还是实际填报值。</p>
    <h3>工作负载计算</h3>
    {Object.entries(modeHints).map(([key, text]) => <p key={key}><b>{WORKLOAD_MODES[key as keyof typeof modeHints]}</b>　{text}</p>)}
    <h3>资源日历</h3>
    <p>固定估算时可使用人员或虚拟人力各自的工作日。成员的工作日和每日容量可以在「人员」中调整。</p>
    <h3>保存设置</h3>
    <p>先应用到草稿，再通过项目页的「保存」提交版本。应用到草稿后可以撤销。</p>
  </div>
}

export default function ProjectSettingsPanel({ projectId, projectName, hourly, progress, modeSwitch, healthSelect,
  readOnly, shared, workspaceReady, onPeople, onClose }: SettingsProps & { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const dispatch = useAppDispatch()
  const options = useScheduleOptions()
  const budgets=useBenefit('budget'),workloads=useBenefit('workload')
  const user = useAppSelector(s => s.auth.user)
  const project = useAppSelector(s => s.project.currentProject)
  const history = useAppSelector(s => s.draft)
  const { tasks, dependencies } = useAppSelector(s => s.tasks)
  const allowed = !readOnly && !shared && !!user && !!project && canRecordStatus(user, project)
  const busy = history.projectId !== projectId || history.saving || history.uncertain || !!history.pendingScheduleEdit
  const initial = useMemo(() => projectSettings(options.settings, hourly), [options.settings, hourly])
  const [draft, setDraft] = useState(initial)
  const [page, setPage] = useState<keyof typeof titles>('main')
  const change = (patch: Partial<ProjectSettings>) => setDraft(prev => ({ ...prev, ...patch }))
  const dirty = !settingsEqual(initial, draft)
  const canApply = allowed && !busy && (workspaceReady || draft.workloadMode !== 'estimate')
  const draftApplied = !readOnly && !!history.baseline && !settingsEqual(history.baseline.projectSettings, options.settings)
  const preview = useMemo(() => dirty ? projectScheduleProposal(tasks, dependencies, { ...options, settings: draft }, initial)
    : { updates: [], warnings: [], directTaskIds: [] }, [tasks, dependencies, options, draft, initial, dirty])
  const byId = useMemo(() => new Map(tasks.map(t => [t.id, t])), [tasks])
  const review = preview.updates.length > 0 || preview.warnings.length > 0
  const back = () => setPage('main')
  const close = () => dialog.current?.close()
  const dismiss = () => {
    if (page !== 'main') back()
    else if (!dirty || window.confirm('放弃本次尚未应用的项目设置？')) close()
  }
  const apply = () => {
    if (!canApply || !dirty) return
    if (review && page !== 'review') { setPage('review'); return }
    dispatch(labelDraftStep({ label: '修改项目设置', directTaskIds: preview.directTaskIds }))
    dispatch(setProjectSettings({ projectId, settings: validateProjectSettings(draft) }))
    if (preview.updates.length) {
      dispatch(updateTasks(preview.updates))
      dispatch(markDirty(preview.updates.map(t => t.id)))
      for (const t of preview.updates) dispatch(setEditDescription({ taskId: t.id, description: '按项目工作周和调度设置调整排期' }))
    }
    close()
  }
  useLayoutEffect(() => {
    const el = dialog.current!
    const bar = document.querySelector('.project-view-bar')
    const position = () => el.style.setProperty('--settings-top', Math.max(0, Math.round(bar?.getBoundingClientRect().bottom ?? 0)) + 'px')
    position()
    if (!el.open) el.showModal()
    const watcher = new ResizeObserver(position)
    if (bar) watcher.observe(bar)
    window.addEventListener('resize', position)
    return () => { watcher.disconnect(); window.removeEventListener('resize', position) }
  }, [])
  useLayoutEffect(() => {
    const el = dialog.current!
    el.querySelector('.settings-scroll')?.scrollTo(0, 0)
    el.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true })
  }, [page])
  const date = (d?: string | null) => d?.slice(0, hourly ? 16 : 10).replace('T', ' ') ?? '—'
  return <dialog ref={dialog} className="project-settings-dialog" data-plan-busy="true" aria-labelledby="project-settings-title"
    onClose={onClose} onCancel={e => { e.preventDefault(); dismiss() }}
    onClick={e => {
      if (e.target !== e.currentTarget) return
      const rect = e.currentTarget.getBoundingClientRect()
      if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) dismiss()
    }}>
    <header>
      {page !== 'main' && <button type="button" aria-label="返回项目设置" onClick={back}><span className="settings-back"><WorkspaceIcon name="right" size={18}/></span></button>}
      <h2 id="project-settings-title" tabIndex={-1}>{titles[page]}</h2>
      {page === 'main' && <button className="settings-help" type="button" aria-label="项目设置帮助" title="项目设置帮助" onClick={() => setPage('help')}><span>?</span></button>}
      <button type="button" aria-label="关闭项目设置" onClick={dismiss}><WorkspaceIcon name="close" size={20} /></button>
    </header>
    {page === 'week' ? <WorkWeekForm initial={draft.calendar} onBack={back} onDone={calendar => { change({ calendar }); back() }}/> :
      <div className="settings-scroll">
        {page === 'help' ? <SettingsHelp/> : page === 'review' ? <div className="settings-review">
          <strong>将调整 {preview.updates.length} 项任务</strong>
          <p>包含自动更新的父任务。应用后仍可撤销，保存版本后生效。</p>
          {preview.warnings.map((w, i) => <p key={i} role="alert">{w}</p>)}
          <ol>{preview.updates.map(t => {
            const old = byId.get(t.id)
            return <li key={t.id}><b>{t.name}</b>
              <s>{date(old?.start_date)} 至 {date(old?.end_date)}</s>
              <span>{date(t.start_date)} 至 {date(t.end_date)}</span>
            </li>
          })}</ol>
        </div> : <>
          {!allowed && <p className="setting-readonly">{readOnly || shared ? '当前为只读视图' : '项目所有者、项目经理及管理员可修改以下设置。'}</p>}
          <fieldset className="settings-controls" disabled={!allowed || busy}>
            <div className="settings-week">
              <b>当前工作周：</b>
              <div>{calendarLabel(draft.calendar)}</div>
              {!!draft.calendar.exceptions.length && <small>另有 {draft.calendar.exceptions.length} 个特殊日期</small>}
              <button type="button" className="settings-link" onClick={() => setPage('week')}>更改工作周</button>
            </div>
            <Toggle label="自动调度" checked={draft.autoSchedule} onChange={autoSchedule => change({ autoSchedule })} />
            <Toggle label={budgets?'自动预算计算':'自动预算计算 · Business'} disabled={!budgets} checked={draft.autoBudget} onChange={autoBudget => change({ autoBudget })} />
            <Choice label="持续时间步长" options={DURATION_STEPS} value={draft.durationStep} onChange={durationStep => change({ durationStep })} />
            {(draft.durationStep === 'month' || draft.durationStep === 'week' || (!hourly && draft.durationStep === 'hour')) &&
              <p>每天 {workdayMinutes(draft.calendar)/60} 小时，每周 {draft.calendar.weekdays.length} 个工作日{draft.durationStep === 'month' && '，每月按 4 周换算'}。{!hourly && '按完整工作日排期。'}</p>}
            <Choice label="进度" options={PROGRESS_WEIGHTS} value={draft.progressWeight} onChange={progressWeight => change({ progressWeight })} />
            {workloads?<><Choice label="工作负载计算" options={WORKLOAD_MODES} value={draft.workloadMode}
              onChange={workloadMode => change({ workloadMode, resourceCalendar: workloadMode === 'estimate' && draft.resourceCalendar })} />
            <Toggle label="资源日历" disabled={draft.workloadMode !== 'estimate'} checked={draft.resourceCalendar}
              hint="固定估算时可以按每位资源的工作日计算工期" onChange={resourceCalendar => change({ resourceCalendar })} />
            <p className="setting-explainer">{draft.workloadMode !== 'estimate' ? '选择「固定估算」后可使用资源日历。' : modeHints.estimate}</p></>:<p className="setting-explainer">工作负载计算和资源日历需开通 Business。</p>}
          </fieldset>
          {draftApplied && <p role="status">项目设置已应用到草稿，待保存计划。</p>}
          <div className="settings-extra">
            <h3>{projectName}</h3>
            <p>{hourly ? '小时级' : '天级'}项目 · 进度 {progress}%{readOnly && ' · 只读'}</p>
            {healthSelect && <div className="project-setting"><span>项目状态</span>{healthSelect}</div>}
            <div className="project-setting">{modeSwitch}</div>
            {!readOnly && <p>{healthSelect && '项目状态即时更新。'}切换进度模式后，请回到项目页保存计划。</p>}
            {!shared && <button className="project-people-action" type="button" disabled={dirty} onClick={() => {
              close(); onPeople()
            }}><WorkspaceIcon name="people" />项目人员与权限<WorkspaceIcon name="right" size={14} /></button>}
          </div>
        </>}
      </div>}
    {dirty && (page === 'main' || page === 'review') && <footer>
      <p aria-live="polite">{!canApply ? '请等待工作区加载完成或处理保存冲突。' : review && page === 'main'
        ? '涉及 ' + preview.updates.length + ' 项排期调整，请先核对。' : '应用后，点击项目页「保存」提交版本。'}</p>
      <div><button type="button" onClick={page === 'main' ? close : back}>{page === 'main' ? '取消' : '返回'}</button>
        <button type="button" className="settings-primary" disabled={!canApply} onClick={apply}>
          {review && page === 'main' ? '核对排期' : '应用到草稿'}</button></div>
    </footer>}
  </dialog>
}
