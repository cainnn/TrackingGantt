'use client'

import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { teamRequest } from '@/lib/client/teamRequest'
import type { SaveBaseline } from '@/lib/clientSave'
import { draftsEqual, hasDraftChanges } from '@/store/draftHistory'
import { useAppDispatch, useAppSelector } from '@/store/hooks'
import { deleteProject } from '@/store/slices/projectSlice'
import WorkspaceIcon from '../WorkspaceIcon'

const titles = { template: '另存为模板', help: '另存为模板帮助', archive: '归档项目', delete: '删除项目' }
export type ProjectCommand = keyof typeof titles

type Props = {
  projectId: string
  projectName: string
  onClose: () => void
} & ({ command: ProjectCommand; workspaceReady: boolean; directory?: false }
  | { command: 'delete'; directory: true; workspaceReady?: never })

export default function ProjectCommandDialog({ projectId, projectName, command, workspaceReady, directory, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const dispatch = useAppDispatch()
  const router = useRouter()
  const changed = useAppSelector(state => !directory && hasDraftChanges(state))
  const draft = useAppSelector(s => s.draft)
  const [action, setAction] = useState(command)
  const [name, setName] = useState(projectName.slice(0, 116) + '模板')
  const [description, setDescription] = useState('')
  const [notes, setNotes] = useState(false)
  const [values, setValues] = useState(false)
  const [confirmation, setConfirmation] = useState('')
  const [revision, setRevision] = useState('')
  const [checkedCount, setCheckedCount] = useState<number | null>(null)
  const [saved, setSaved] = useState<{ id: string; name: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const baseline = directory ? null : draft.baseline
  const blocked = directory ? '' : changed || draft.pendingScheduleEdit ? '有未保存的更改，请先保存或放弃草稿，再执行此操作。'
    : draft.uncertain ? '上次保存的结果还未确认，请先核对计划。'
    : draft.saving || !workspaceReady || draft.projectId !== projectId || !baseline ? '请等待项目加载和保存完成。' : ''
  const template = action === 'template'
  const removing = action === 'delete'
  const title = saved ? '模板已保存' : titles[action]
  // After a rejected archive/delete, require a fresh confirmation against the latest saved plan.
  const needsReview = !!revision && !!error && (removing || action === 'archive')
  const canSubmit = !blocked && !needsReview && !!revision && !busy && (!template || !!name.trim()) && (!removing || confirmation === projectName)
  const close = () => { if (!busy) dialog.current?.close() }

  useLayoutEffect(() => {
    const el = dialog.current!
    if (!el.open) el.showModal()
    if (needsReview) { el.querySelector<HTMLButtonElement>('footer button')?.focus(); return }
    const input = el.querySelector<HTMLInputElement>('input[type=text]')
    if (input && !input.disabled) { input.focus(); input.select() }
    else el.querySelector('h2')?.focus()
  }, [action, saved, needsReview])

  useEffect(() => {
    if (action === 'help' || blocked || (!baseline && !directory) || saved) return
    const controller = new AbortController()
    setRevision(''); setError('')
    teamRequest<SaveBaseline>(`/api/tasks/${projectId}?save_state=1`, { cache: 'no-store', signal: controller.signal })
      .then(plan => {
        if (controller.signal.aborted) return
        if (!plan.revision || (baseline && !draftsEqual(baseline, { ...plan, lines: plan.lines ?? [], descriptions: {} }))) {
          throw new Error('后台计划有更新，请关闭对话框，核对最新计划后再试。')
        }
        setCheckedCount(plan.tasks.filter(t => !t.is_deleted).length)
        setRevision(plan.revision)
      })
      .catch(e => { if (!controller.signal.aborted) setError(e.message === 'Project not found' ? '项目已归档、删除或不再可访问。' : e.message) })
    return () => controller.abort()
  }, [action, projectId, directory, baseline, blocked, retry, saved])

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (action === 'help') { setAction('template'); return }
    if (!canSubmit || saved) return
    setError(''); setBusy(true)
    try {
      const url = template ? '/api/project-templates' : `/api/projects/${projectId}` + (removing ? '' : '/archive')
      const result = await teamRequest<{ id: string; name: string; deleted?: boolean }>(url, {
        method: removing ? 'DELETE' : 'POST',
        headers: { 'Content-Type': 'application/json', 'x-gantt-plan-revision': revision },
        body: JSON.stringify(template
          ? { projectId, projectName, name: name.trim(), description, includeNotes: notes, includeValues: values }
          : removing ? { projectName: confirmation } : { projectName, archived: true }),
      })
      if (!result || (removing ? !result.deleted : !result.id)) throw new Error('未能确认操作结果，请刷新核对。')
      if (template) {
        setSaved(result)
      } else {
        toast.success(`「${projectName}」已${removing ? '删除' : '归档'}`)
        dialog.current?.close()
        dispatch(deleteProject(projectId))
        if (!directory) router.replace(removing ? '/dashboard' : '/dashboard?archived=1')
      }
    } catch (e) {
      setError(e instanceof TypeError || e instanceof SyntaxError
        ? '未能确认操作结果，请关闭对话框并刷新列表核对。'
        : e instanceof Error ? e.message : '操作未完成，请重新核对。')
    } finally { setBusy(false) }
  }

  const count = checkedCount ?? baseline?.tasks.filter(t => !t.is_deleted).length
  return <dialog ref={dialog} className="project-command" role="dialog" aria-modal="true" aria-labelledby="project-command-title"
    data-plan-busy="true" data-command={action} onCancel={e => { e.preventDefault(); close() }} onClose={onClose}
    onKeyDown={event => event.stopPropagation()} onClick={event => {
      if (event.target !== event.currentTarget) return
      const r = event.currentTarget.getBoundingClientRect()
      if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) close()
    }}>
    <form onSubmit={submit}>
      <header>
        <WorkspaceIcon name={saved ? 'check' : removing ? 'trash' : action === 'archive' ? 'archive' : 'template'} size={20}/>
        <h2 id="project-command-title" tabIndex={-1}>{title}</h2>
        <button type="button" aria-label="关闭对话框" onClick={close} disabled={busy}><WorkspaceIcon name="close" size={19}/></button>
      </header>
      <div className="project-command-body">
        {saved ? <>
          <p role="status">「{saved.name}」已保存到当前团队。下次可以在「创建新项目」里选择这个模板。</p>
          <p className="command-muted">后续修改或删除原项目，都不会影响已保存的模板。</p>
        </> : action === 'help' ? <>
          <p>模板可以把一份已保存的项目计划重复用于新项目。</p>
          <h3>保留计划结构</h3>
          <p>保留任务层级、日期、工期、里程碑、依赖、限制、项目线、工作周和字段定义。注释与字段值可以选择是否保留。</p>
          <h3>重新开始执行</h3>
          <p>新项目的进度从零开始。人员分配、工时与预算记录、评论、附件、分享链接、基线和历史版本不会复制。</p>
          <h3>使用模板</h3>
          <p>在「所有项目 → 创建新项目」中选择团队模板，填写项目名称。可沿用原计划日期，或按新的开始日整体平移。</p>
        </> : <>
          <div className="command-source"><WorkspaceIcon name="project" size={17}/><b>{projectName}</b>{count != null && <span>{count} 项任务</span>}</div>
          {blocked ? <p role="status" className="command-warning">{blocked}</p> : <>
            {template ? <>
              <label className="command-field">模板名称
                <input type="text" required maxLength={120} value={name} disabled={busy} onChange={e => { setName(e.target.value); if (revision) setError('') }}/>
              </label>
              <label className="command-field">模板说明（选填）
                <textarea rows={2} maxLength={500} value={description} disabled={busy} placeholder="适用的项目或阶段" onChange={e => setDescription(e.target.value)}/>
              </label>
              <fieldset disabled={busy}>
                <legend>同时保留</legend>
                <label><input type="checkbox" checked={notes} onChange={e => setNotes(e.target.checked)}/>任务注释</label>
                <label><input type="checkbox" checked={values} onChange={e => setValues(e.target.checked)}/>自定义字段值</label>
              </fieldset>
              <p className="command-muted">模板保留任务、里程碑、依赖、项目设置和字段定义。人员分配、执行进度和协作记录不会复制。</p>
            </> : removing ? <>
              <p>项目及其任务、历史版本、工时、评论和附件将被永久删除。已另存的模板和其他项目不受影响。</p>
              <p className="command-danger">删除后无法恢复。如需保留项目，请选择归档。</p>
              <label className="command-field">请输入完整项目名称以确认删除
                <input type="text" required autoComplete="off" disabled={busy || needsReview} value={confirmation} placeholder={projectName}
                  onChange={e => setConfirmation(e.target.value)}/>
              </label>
            </> : <>
              <p>归档后，项目将从所有项目、项目组合和工作负载中隐藏。成员和分享访客暂时无法访问。</p>
              <p className="command-muted">任务、文件和版本记录都会保留。可从「所有项目 → 已归档」恢复，原有权限和组合关联随之恢复。</p>
            </>}
            {error ? <p role="alert">{error} {!revision && <button type="button" onClick={() => setRetry(r => r + 1)}>重新核对</button>}</p>
              : !revision && <p role="status">正在核对已保存的计划…</p>}
          </>}
        </>}
      </div>
      <footer>
        <button type="button" onClick={close} disabled={busy}>
          {saved ? '完成' : needsReview ? '关闭并核对' : blocked && action !== 'help' ? '返回项目' : '取消'}
        </button>
        {saved ? <button type="button" className="command-primary" onClick={() => {
          close(); router.push('/dashboard?create=1&template=' + saved.id)
        }}>用模板创建项目</button> : (action === 'help' || (!blocked && !needsReview)) &&
          <button type="submit" className="command-primary" disabled={action !== 'help' && !canSubmit} data-danger={removing || undefined}>
            {busy ? '正在处理…' : removing ? '永久删除' : template ? '保存模板' : action === 'archive' ? '确认归档' : '另存为模板'}
          </button>}
      </footer>
    </form>
  </dialog>
}
