'use client'

import { useMemo, useState } from 'react'
import ProgressModeSwitch from '@/components/ProgressModeSwitch'
import YmdDateInput from '@/components/YmdDateInput'
import { scheduleStatusTasks } from '@/lib/statusScheduling'
import { computeTaskProgress, progressDate } from '@/lib/projectProgress'
import { BOARD_STAGES, reportedStage } from '@/lib/projectWorkspace'
import {
  buildStatusProposal, dueStatusTasks, forecastFinish, reusableChecks, stagesForMode, statusCutoff, statusDateLabel, suggestedCompletion, validateStatusRequest,
  type StatusCheck, type StatusProposal, type StatusRequest, type StatusSource, type StatusVersionInfo,
} from '@/lib/statusVersion'
import { uuid } from '@/lib/uuid'
import type { ProgressMode, Task } from '@/types'
import { matchTask, PAGE_SIZE, PageButtons, StatusTaskName, StatusVersionTable } from './StatusVersionTable'

export type SubmitStatus = (source: StatusSource, request: StatusRequest) => Promise<StatusVersionInfo>
export type RetryStatus = { source: StatusSource; request: StatusRequest }
interface Props {
  source: StatusSource
  initialDate: string
  mode: ProgressMode
  busy: boolean
  setBusy: (busy: boolean) => void
  save: SubmitStatus
  saved: (info: StatusVersionInfo) => void
  close: () => void
  retry?: RetryStatus
  reload: (previous: RetryStatus) => void
}
interface Entry {
  choice: 'yes' | 'no' | ''
  remaining: string
  progress: string
  note: string
}

function initialEntry(task: Task, source: StatusSource, mode: ProgressMode, date: string): Entry {
  const completed = suggestedCompletion(task, stagesForMode(source, mode)[task.id], mode, progressDate(date, source.hourly)!)
  return { choice: completed ? 'yes' : 'no', remaining: '',
    progress: task.percent_done === 100 ? '' : String(task.percent_done ?? 0), note: '' }
}

function decision(task: Task, entry: Entry, manual: boolean): StatusCheck | null {
  if (entry.choice === 'yes') return { taskId: task.id, completed: true }
  if (entry.choice !== 'no' || !/^\d+$/.test(entry.remaining) || Number(entry.remaining) < 1) return null
  if (manual && (!/^\d+$/.test(entry.progress) || Number(entry.progress) >= 100)) return null
  return { taskId: task.id, completed: false, remaining: Number(entry.remaining), note: entry.note,
    ...(manual && { percent: Number(entry.progress) }) }
}

export function StatusReview({ source, mode: initialMode, initialDate, busy, setBusy, save, saved, close, retry, reload }: Props) {
  const { hourly, plan } = source
  const [mode, setMode] = useState<ProgressMode>(retry?.request.progressMode ?? initialMode)
  const manual = mode === 'manual'
  const unit = hourly ? '小时' : '天'
  const cutoff = retry?.request.statusDate ?? initialDate
  const [day, setDay] = useState(cutoff.slice(0, 10))
  const [hour, setHour] = useState(cutoff.slice(11, 13) || '00')
  const [retained] = useState(() => retry ? reusableChecks(retry.source, retry.request, source, mode) : [])
  const [entries, setEntries] = useState<Record<string, Entry>>(() => Object.fromEntries(retained.map(r => [
    mode + cutoff + r.taskId, { choice: r.completed ? 'yes' : 'no', remaining: String(r.remaining ?? ''),
      progress: String(r.percent ?? ''), note: r.note ?? '' } satisfies Entry,
  ])))
  const [note, setNote] = useState(retry?.request.note ?? '')
  const [filter, setFilter] = useState('all')
  const [query, setQuery] = useState('')
  const [editing, setEditing] = useState('')
  const [dateValid, setDateValid] = useState(true)
  const [page, setPage] = useState(0)
  const [problem, setProblem] = useState('')
  const [stale, setStale] = useState(false)
  const [preview, setPreview] = useState<{ proposal: StatusProposal; request: StatusRequest } | null>(null)
  const date = useMemo(() => {
    try { return statusCutoff(hourly ? day + 'T' + hour + ':00' : day, hourly) }
    catch { return '' }
  }, [day, hour, hourly])
  const due = useMemo(() => date ? dueStatusTasks(plan.tasks, date, hourly) : [], [date, hourly, plan.tasks])
  const decisions = useMemo(() => due.map(task => {
    // Default completions must never become manual reports on switching.
    const key = mode + date + task.id
    const entry = entries[key] ?? initialEntry(task, source, mode, date)
    const names = source.assignees?.[task.id] ?? (task.assignee ? [task.assignee] : [])
    return { task, key, names, entry, check: decision(task, entry, manual) }
  }), [due, source, date, entries, mode, manual])
  const schedule = useMemo(() => {
    if (manual || !date) return null
    const checks = new Map<string, StatusCheck>()
    for (const { task, entry, check } of decisions) {
      if (check) checks.set(task.id, check)
      else if (entry.choice === 'no') checks.set(task.id, { taskId: task.id, completed: false })
    }
    try { return { plan: scheduleStatusTasks(source, date, mode, checks, true) } }
    catch (err) { return { error: err instanceof Error ? err.message : '请核对排期' } }
  }, [source, decisions, date, manual, mode])
  // A delayed predecessor takes precedence over a previously checked box.
  // Keep the choice in memory only, in case the manager undoes that delay.
  const all = decisions.map(r => {
    const driver = schedule?.plan?.drivers.get(r.task.id)
    return { ...r, driver, deferred: !!driver?.deferred, tentative: !!schedule?.plan?.tentative.has(r.task.id),
      adjusted: schedule?.plan?.byId.get(r.task.id) }
  })
  const reviewable = all.filter(r => !r.deferred)
  const deferredCount = all.length - reviewable.length
  const incomplete = reviewable.filter(r => r.entry.choice === 'no').length + deferredCount
  const unanswered = manual ? reviewable.filter(r => !r.entry.choice) : []
  const pending = reviewable.filter(r => !r.check).length
  const rows = all.filter(r => matchTask(r.task, r.names, query) &&
    (filter === 'pending' ? !r.deferred && (!r.check || editing === r.key) :
      filter === 'unfinished' ? r.deferred || r.entry.choice === 'no' : filter === 'deferred' ? r.deferred : true))
  const pageIndex = Math.min(page, Math.max(0, Math.ceil(rows.length / PAGE_SIZE) - 1))
  const changeDate = () => { setPage(0); setProblem(''); setFilter('all'); setQuery('') }
  const changeMode = (next: ProgressMode) => {
    setMode(next)
    setEditing('')
    setPage(0)
    setFilter('all')
    setProblem('')
  }
  const confirmPending = () => {
    const changes = Object.fromEntries(unanswered.map(({ key, entry }) => [key, { ...entry, choice: 'yes' as const }]))
    setEntries(prev => ({ ...prev, ...changes }))
    setFilter('all')
    setProblem('')
  }
  const showPreview = () => {
    setProblem('')
    if (pending) {
      setQuery(''); setEditing(''); setFilter('pending'); setPage(0)
      setProblem(manual ? '请核实每项到期任务，为未完成项填写正整数剩余工期和 0 到 99 的完成百分比。' :
        '请为未完成的任务填写剩余工期，至少 1 ' + (hourly ? '小时。' : '天。'))
      return
    }
    try {
      const request = validateStatusRequest({
        id: uuid(), statusDate: date, progressMode: mode, latestId: source.latestId,
        workspaceRevision: source.workspaceRevision, note, checks: reviewable.map(r => r.check),
      }, hourly)
      setPreview({ proposal: buildStatusProposal(source, request), request })
    } catch (err) { setProblem(err instanceof Error ? err.message : '无法预览变更') }
  }
  const submit = async () => {
    if (!preview || busy || stale) return
    setBusy(true)
    setProblem('')
    try { saved(await save(source, preview.request)) }
    catch (err) {
      if ((err as { status?: number })?.status === 409) setStale(true)
      setProblem(err instanceof Error ? err.message : '保存失败，请重试')
    } finally { setBusy(false) }
  }
  const issue = problem && <div className="sv-issue" role="alert">{problem}</div>
  if (preview) {
    const { proposal } = preview
    return <>
      <div className="sv-lead"><strong>预览更新</strong><span>{statusDateLabel(date, hourly)}</span>
        <span>保存将同步更新当前计划和看板，保留固定基线和此前版本。</span></div>
      {mode !== (plan.progressMode ?? 'auto') && <div role="status" className="sv-warning" data-mode-change={mode}>
        保存后，整个项目将切换为「{manual ? '普通模式' : '状态日期模式'}」。
        {manual ? '本次核对的完成比例会写入任务。' : '原有手工填报值会保留。'}
      </div>}
      {plan.statusDate && statusDateLabel(date, hourly) < statusDateLabel(plan.statusDate, hourly) &&
        <div role="status" className="sv-warning">保存将把当前计划的状态日期从 {statusDateLabel(plan.statusDate, hourly)} 调回 {statusDateLabel(date, hourly)}。如只想查看以前的进度，请打开「已存版本」。</div>}
      {preview.request.note && <div className="sv-description">{preview.request.note}</div>}
      <StatusVersionTable preview summary={proposal.summary}
        snapshot={{ tasks: proposal.tasks, records: proposal.records, dependencies: plan.dependencies, planBaseline: plan.planBaseline }} />
      {proposal.warnings.length > 0 && <details className="sv-warning" open>
        <summary>有 {proposal.warnings.length} 项排程提醒，请核实后保存</summary>
        {proposal.warnings.map((warning, i) => <p key={i}>{warning}</p>)}
      </details>}
      {issue}
      <footer>
        {stale ? <button type="button" onClick={close}>取消</button> :
          <button type="button" disabled={busy} onClick={() => { setProblem(''); setPreview(null) }}>返回核对</button>}
        <span className="sv-spacer" />
        {stale ? <button type="button" className="sv-primary" onClick={() => reload({ source, request: preview.request })}>重新读取</button> :
          <button type="button" className="sv-primary" disabled={busy} data-action="save-status-version" onClick={submit}>
            {busy ? '正在保存…' : '保存状态日期版本'}</button>}
      </footer>
    </>
  }
  return <>
    <div className="sv-lead" data-auto-completion={!manual || undefined}>
      <div className="sv-date"><span>状态日期</span><YmdDateInput ariaLabel="版本状态日期" value={day} onValidityChange={setDateValid}
        onChange={e => { setDay(e.target.value); changeDate() }} /></div>
      {hourly && <select aria-label="状态日期整点" value={hour} onChange={e => { setHour(e.target.value); changeDate() }}>
        {Array.from({ length: 24 }, (_, h) => String(h).padStart(2, '0')).map(h => <option key={h} value={h}>{h}:00</option>)}
      </select>}
      <ProgressModeSwitch context="review" value={mode} disabled={busy} onChange={changeMode} />
      <span className="sv-mode-help" aria-live="polite">{manual ? '仅保存状态日期版本时，需要核对到期任务并为未完成项填写剩余工期和进度。' :
        (hourly ? '截至所选整点' : '截至状态日期（含当天）') + '到期的任务自动完成。只需为未完成的任务填写剩余工期。'}</span>
    </div>
    {retry && mode === retry.request.progressMode && date === cutoff && <div role="status" className="sv-warning">
      已读取最新数据，保留了 {retained.length} 项核对结果。请重新核实有变动的任务。
    </div>}
    <div className="sv-tools">
      <select aria-label="核对范围" value={filter} onChange={e => { setFilter(e.target.value); setEditing(''); setPage(0) }}>
        <option value="all">全部到期 {all.length}</option>
        <option value="pending">{manual ? '待处理' : '待估时'} {pending}</option>
        <option value="unfinished">未完成 {incomplete}</option>
        {!manual && <option value="deferred">随前置顺延 {deferredCount}</option>}
      </select>
      <input type="search" aria-label="搜索核对任务" placeholder="搜索任务或分配人员" value={query}
        onChange={e => { setQuery(e.target.value); setPage(0) }} />
      <PageButtons size={rows.length} index={pageIndex} change={setPage} />
      <span className="sv-spacer" />
      {unanswered.length > 0 && <button type="button" className="sv-text" data-action="confirm-status-pending"
        disabled={!!query || filter === 'unfinished' || filter === 'deferred' || !!schedule?.error} title="确认所有可核实的待处理项，跳过已选未完成和随前置顺延的任务。"
        onClick={confirmPending}>确认其余 {unanswered.length} 项已完成</button>}
    </div>
    {deferredCount > 0 && <div className="sv-driven" role="status">
      {deferredCount} 项随前置顺延至状态日期之后，沿用原工期，无需重复确认或估时。
    </div>}
    <div className="sv-scroll" key={mode + date + pageIndex}>
      {!!rows.length && <table className="sv-table sv-review-table">
        <thead><tr><th>任务名称</th><th>原完成日期</th><th>{manual ? '核实结果' : '完成状态'}</th><th>剩余工期</th>
          <th>进度</th><th>预计完成</th><th>延期说明</th></tr></thead>
        <tbody>{rows.slice(pageIndex * PAGE_SIZE, (pageIndex + 1) * PAGE_SIZE).map(({ task, names, entry, key, driver, deferred, tentative, adjusted }) => {
          const update = (patch: Partial<Entry>) => {
            setEntries(prev => ({ ...prev, [key]: { ...entry, ...patch } })); setProblem('')
          }
          const late = !deferred && entry.choice === 'no'
          let end = task.end_date
          if (adjusted && (driver || late)) end = tentative ? null : adjusted.end_date
          else if (late) {
            try { end = forecastFinish(date, Number(entry.remaining), hourly, plan.projectSettings?.calendar) }
            catch { end = null }
          }
          const stage = manual && !deferred && reportedStage(task.percent_done, stagesForMode(source, mode)[task.id])
          const progress = deferred && driver?.waiting ? '0%' : !end || (!deferred && !entry.choice) ? '—' : !late && !deferred ? '100%' :
            Math.min(99, computeTaskProgress(adjusted ?? { ...task, start_date: task.is_milestone ? end : task.start_date, end_date: end }, date, mode, plan.projectSettings)) + '%'
          return <tr key={task.id} data-status-task={task.id} data-deferred={deferred || undefined} onFocusCapture={() => { if (filter === 'pending') setEditing(key) }}>
            <td><StatusTaskName task={task} names={names} detail={[
              task.is_milestone && '里程碑', stage && '看板 ' + BOARD_STAGES[stage],
              driver && '前置「' + driver.predecessors.join('、') + '」',
            ].filter(Boolean).join(' · ')} /></td>
            <td data-title="原完成日期">{statusDateLabel(task.end_date, hourly)}</td>
            <td data-title="核实结果">{deferred ? <span className="sv-pill" data-kind="moved">{driver?.waiting ? '等待前置' : '关联顺延'}</span> :
              <select aria-label={'核实 ' + task.name} value={entry.choice} data-choice={entry.choice}
              onChange={e => update({ choice: e.target.value as Entry['choice'] })}>
              {manual && <option value="">待核实</option>}<option value="yes">已完成</option><option value="no">未完成</option>
            </select>}</td>
            <td data-title="剩余工期" data-collapse={!late || undefined}>{late ? <label className="sv-quantity"><input type="number" min="1" step="1" placeholder="工期"
              aria-label={'剩余工期 ' + task.name} value={entry.remaining} onChange={e => update({ remaining: e.target.value })} />{unit}</label> : '—'}</td>
            <td data-title="进度">{late && manual ? <label className="sv-quantity"><input type="number" min="0" max="99" step="1" placeholder="0–99"
              aria-label={'实际进度 ' + task.name} value={entry.progress} onChange={e => update({ progress: e.target.value })} />%</label> : progress}</td>
            <td data-title="预计完成" data-collapse={!late && !driver || undefined} className={late || driver ? 'sv-updated' : ''}>
              {tentative && driver ? '待前置估时' : entry.choice || driver ? statusDateLabel(end, hourly) : '—'}
              {driver && !tentative && adjusted && <small className="sv-sub">起 {statusDateLabel(adjusted.start_date, hourly)}</small>}
            </td>
            <td data-title="延期说明" data-collapse={!late || undefined}>{late ? <input type="text" maxLength={500} placeholder="选填" value={entry.note}
              aria-label={'延期说明 ' + task.name} onChange={e => update({ note: e.target.value })} /> : '—'}</td>
          </tr>
        })}</tbody>
      </table>}
      {!rows.length && <div className="sv-empty">{!date ? '请选择有效的状态日期' : !plan.tasks.length ? '项目还没有任务' :
        !all.length ? '截至此时没有到期任务，仍可保存当前全部任务的快照。' : '当前筛选下没有任务'}</div>}
    </div>
    {schedule?.error ? <div role="alert" className="sv-issue">{schedule.error}</div> : issue}
    <footer>
      <input type="text" className="sv-note" value={note} maxLength={1000} placeholder="版本说明（选填）" aria-label="版本说明" onChange={e => setNote(e.target.value)} />
      <span aria-live="polite">{manual ? '已处理 ' + (all.length - pending) + ' / ' + all.length :
        '已完成 ' + (all.length - incomplete)} · 未完成 {incomplete}</span>
      <button type="button" onClick={close}>取消</button>
      <button type="button" data-action="preview-status-version" disabled={!date || !dateValid || !plan.tasks.length || !!schedule?.error} className="sv-primary" onClick={showPreview}>预览更新</button>
    </footer>
  </>
}
