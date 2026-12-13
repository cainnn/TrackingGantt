'use client'

import { useEffect, useRef, useState } from 'react'
import { useStore } from 'react-redux'
import { beginDraftSave, cancelDraftSave, draftsEqual, finishDraftSave, flushDraftStep, snapshotDraft } from '@/store/draftHistory'
import { setViewSnapshot } from '@/store/slices/tasksSlice'
import { useAppDispatch } from '@/store/hooks'
import type { RootState } from '@/store'
import { createPortal } from 'react-dom'
import YmdDateInput from '@/components/YmdDateInput'
import { authFetch } from '@/lib/client/authFetch'
import { statusDateLabel, type StatusPlan, type StatusSource, type StatusVersionDetail, type StatusVersionInfo } from '@/lib/statusVersion'
import type { ProgressMode } from '@/types'
import { StatusReview, type RetryStatus, type SubmitStatus } from './StatusReview'
import { StatusVersionTable } from './StatusVersionTable'
import './statusVersions.css'

interface Props {
  projectId: string
  projectName: string
  initialDate: string
  mode: ProgressMode
  canSave: boolean
  draftBlocked: boolean
  matchesPlan: (plan: StatusPlan) => boolean
  reviewDraft: () => void
  close: () => void
  save: SubmitStatus
}

function useStatusData<T>(url: string | null, refresh: number) {
  const [value, setValue] = useState<T>()
  const [error, setError] = useState('')
  useEffect(() => {
    setValue(undefined)
    setError('')
    if (!url) return
    const controller = new AbortController()
    const signal = controller.signal
    void (async () => {
      try {
        const response = await authFetch(url, { cache: 'no-store', signal })
        const result = await response.json()
        if (!result.ok || !response.ok) throw new Error(result.error ?? '读取状态日期版本失败')
        if (!signal.aborted) setValue(result.value)
      } catch (err) {
        if (!signal.aborted) setError(err instanceof Error ? err.message : '读取失败，请重试')
      }
    })()
    return () => controller.abort()
  }, [url, refresh])
  return { value, error }
}

function Reading({ error, retry }: { error: string; retry: () => void }) {
  return error ? <div className="sv-empty" role="alert">{error}<button type="button" onClick={retry}>重新读取</button></div> :
    <div className="sv-empty" role="status">正在读取…</div>
}

function savedTime(info: StatusVersionInfo) {
  return new Date(info.savedAt).toLocaleString('zh-CN', { hour12: false })
}

function StatusHistory({ endpoint, savedVersion, clearSaved, close }: {
  endpoint: string; savedVersion: StatusVersionInfo | null; clearSaved: () => void; close: () => void
}) {
  const dispatch = useAppDispatch()
  const [selected, setSelected] = useState<string | null>(savedVersion?.id ?? null)
  const [date, setDate] = useState('')
  const [refresh, setRefresh] = useState(0)
  const list = useStatusData<StatusVersionInfo[]>(selected ? null : endpoint, refresh)
  const detail = useStatusData<StatusVersionDetail>(selected ? endpoint + '?id=' + selected : null, refresh)
  const version = detail.value
  const viewGantt = (v: StatusVersionDetail) => {
    const { records, workspace, ...plan } = v.snapshot
    dispatch(setViewSnapshot({
      ...plan, versionId: v.id, statusDate: v.statusDate, progressMode: v.summary.mode,
      versionName: '状态日期 ' + statusDateLabel(v.statusDate, v.summary.hourly) + ' · V' + v.number,
      statusReview: { records, workspace, progress: v.summary.progress },
    }))
    close()
  }
  if (selected) return <>
    <div className="sv-lead">
      <button type="button" className="sv-text" onClick={() => { setSelected(null); clearSaved() }}>‹ 返回版本列表</button>
      {version && <><strong>V{version.number} · {statusDateLabel(version.statusDate, version.summary.hourly)}</strong>
        <span>{version.author} · {savedTime(version)}</span><span className="sv-mode">只读快照</span>
        <span className="sv-spacer" />
        <button type="button" className="sv-text" data-action="view-status-gantt" onClick={() => viewGantt(version)}>在甘特图查看 ›</button></>}
    </div>
    {savedVersion?.id === selected && <div role="status" className="sv-success">已保存状态日期版本 V{savedVersion.number}，当前计划已同步。</div>}
    {version?.note && <div className="sv-description">{version.note}</div>}
    {!version ? <Reading error={detail.error} retry={() => setRefresh(n => n + 1)} /> :
      <StatusVersionTable summary={version.summary} snapshot={version.snapshot} />}
  </>
  if (!list.value) return <Reading error={list.error} retry={() => setRefresh(n => n + 1)} />
  const versions = list.value.filter(info => !date || info.statusDate.startsWith(date))
  return <>
    <div className="sv-lead">
      <div className="sv-date">按状态日期查找<YmdDateInput ariaLabel="按状态日期查找" value={date} onChange={e => setDate(e.target.value)} /></div>
      {date && <button type="button" className="sv-text" onClick={() => setDate('')}>清除</button>}
      <span>共 {versions.length} 个版本 · 同一天可以保留多次核对结果</span>
    </div>
    <div className="sv-scroll">
      {versions.length ? <table className="sv-table sv-history">
        <thead><tr><th>状态日期</th><th>版本说明</th><th>进度</th><th>到期</th><th>未完成</th><th>保存人</th><th>保存时间</th><th /></tr></thead>
        <tbody>{versions.map(info =>
          <tr key={info.id} data-status-version={info.number} onClick={() => setSelected(info.id)}>
            <td><strong>{statusDateLabel(info.statusDate, info.summary.hourly)}</strong> <span className="sv-mode">V{info.number}</span></td>
            <td data-title="版本说明">{info.note || '—'}</td>
            <td data-title="项目进度">{info.summary.progress}% <span className="sv-mode">{info.summary.mode === 'manual' ? '普通模式' : '状态日期模式'}</span></td><td data-title="到期">{info.summary.due}</td>
            <td data-title="未完成">{info.summary.unfinished}</td><td data-title="保存人">{info.author}</td><td data-title="保存时间">{savedTime(info)}</td>
            <td><button type="button" className="sv-text" aria-label={'查看状态日期版本 V' + info.number} onClick={() => setSelected(info.id)}>查看 ›</button></td>
          </tr>)}</tbody>
      </table> : <div className="sv-empty">{date ? '该日还没有保存版本' : '项目还没有状态日期版本'}</div>}
    </div>
  </>
}

function PrepareStatus({ endpoint, saved, ...props }: Props & { endpoint: string; saved: (info: StatusVersionInfo) => void;
  busy: boolean; setBusy: (busy: boolean) => void }) {
  const [refresh, setRefresh] = useState(0)
  const [retry, setRetry] = useState<RetryStatus>()
  const { value, error } = useStatusData<StatusSource>(props.draftBlocked ? null : endpoint + '?prepare=1', refresh)
  const reload = () => setRefresh(n => n + 1)
  if (props.draftBlocked) return <div className="sv-empty">
    <strong>当前计划有尚未保存的更改</strong>
    <p>请先审阅并保存这些更改。保存后将继续核对到期任务。</p>
    <button type="button" className="sv-primary" onClick={props.reviewDraft}>审阅计划更改</button>
  </div>
  if (!value) return <Reading error={error} retry={reload} />
  if (!props.matchesPlan(value.plan)) return <div className="sv-empty" role="alert">
    <strong>后台计划已更新</strong><p>请关闭窗口，待甘特图同步最新计划后再核对。当前草稿仍保留。</p>
    <button type="button" onClick={props.close}>返回甘特图</button>
  </div>
  return <StatusReview {...props} source={value} saved={saved} retry={retry} reload={data => { setRetry(data); reload() }} />
}

function StatusDialog(props: Props) {
  const { projectId, projectName, canSave, close } = props
  const endpoint = '/api/projects/' + projectId + '/status-versions'
  const dialog = useRef<HTMLDialogElement>(null)
  const [creating, setCreating] = useState(canSave)
  const [busy, setBusy] = useState(false)
  const [savedVersion, setSavedVersion] = useState<StatusVersionInfo | null>(null)
  const [started, setStarted] = useState(canSave)
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  const saved = (info: StatusVersionInfo) => {
    setSavedVersion(info)
    setCreating(false)
    setStarted(false)
  }
  return createPortal(<dialog ref={dialog} aria-modal="true" role="dialog" aria-labelledby="sv-heading"
    className="sv-dialog" data-status-versions="" onCancel={e => { e.preventDefault(); if (!busy) close() }}>
    <div className="sv-header">
      <h2 id="sv-heading">状态日期版本</h2>
      <span title={projectName}>{projectName}</span>
      <button type="button" aria-label="关闭状态日期版本" className="sv-close" disabled={busy} onClick={close}>×</button>
    </div>
    <nav aria-label="状态日期版本操作">
      {canSave && <button type="button" disabled={busy} aria-pressed={creating} onClick={() => { setCreating(true); setStarted(true); setSavedVersion(null) }}>核对进度</button>}
      <button type="button" disabled={busy} aria-pressed={!creating} onClick={() => setCreating(false)}>已存版本</button>
    </nav>
    {canSave && started && <div className="sv-content" hidden={!creating}>
      <PrepareStatus {...props} busy={busy} setBusy={setBusy} endpoint={endpoint} saved={saved} />
    </div>}
    {!creating && <div className="sv-content">
      <StatusHistory close={close} endpoint={endpoint} savedVersion={savedVersion} clearSaved={() => setSavedVersion(null)} />
      <footer><span className="sv-spacer" /><button type="button" onClick={close}>关闭</button></footer>
    </div>}
  </dialog>, document.body)
}

function otherDraftChanges(state: RootState) {
  const { baseline, uncertain, pendingScheduleEdit } = state.draft
  // The cutoff and reporting mode are committed by this operation itself.
  return !baseline || uncertain || !!pendingScheduleEdit || !draftsEqual(baseline, {
    ...snapshotDraft(state), statusDate: baseline.statusDate, progressMode: baseline.progressMode,
  })
}

export default function StatusVersionDialog({ onSaved, saveIncomplete, ...props }:
  Omit<Props, 'save' | 'matchesPlan' | 'draftBlocked'> & { onSaved: (plan: StatusPlan) => void; saveIncomplete: boolean }) {
  const store = useStore<RootState>()
  const matchesPlan = (plan: StatusPlan) => {
    const { baseline } = store.getState().draft
    return !!baseline && draftsEqual(baseline, { ...plan, lines: plan.lines ?? [], descriptions: {} })
  }
  const save: SubmitStatus = async (source, request) => {
    store.dispatch(flushDraftStep())
    const state = store.getState()
    if (!props.canSave || state.tasks.viewSnapshot || state.draft.saving || state.draft.projectId !== props.projectId ||
        saveIncomplete || otherDraftChanges(state) || !matchesPlan(source.plan)) {
      throw new Error('当前草稿已变化，请返回甘特图核对更改后再保存。')
    }
    store.dispatch(beginDraftSave())
    try {
      const response = await authFetch('/api/projects/' + props.projectId + '/status-versions', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'x-gantt-plan-revision': source.plan.revision },
        body: JSON.stringify(request),
      })
      const result = await response.json()
      if (!response.ok || !result.ok || result.value?.version?.id !== request.id || !result.value?.plan?.revision) {
        throw Object.assign(new Error(result.error ?? '未收到保存结果，请重试。'), { status: response.status })
      }
      const { plan, version }: { plan: StatusPlan; version: StatusVersionInfo } = result.value
      if (store.getState().draft.projectId === props.projectId) {
        store.dispatch(finishDraftSave({ ...plan, lines: plan.lines ?? [], descriptions: {} }))
        onSaved(plan)
      }
      return version
    } catch (err) {
      if (store.getState().draft.projectId === props.projectId) store.dispatch(cancelDraftSave())
      if (err instanceof TypeError || err instanceof SyntaxError) throw new Error('未收到完整保存结果，请在此重试。重复提交不会新增版本。')
      throw err
    }
  }
  return <StatusDialog {...props} draftBlocked={saveIncomplete || otherDraftChanges(store.getState())}
    matchesPlan={matchesPlan} save={save} />
}
