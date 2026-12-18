'use client'

import Link from 'next/link'
import { useEffect, useRef, useState, type MouseEvent } from 'react'
import { watchProjectVisibility } from '@/lib/client/useVisibleProjects'
import { postTeam, teamRequest } from '@/lib/client/teamRequest'
import WorkspaceIcon from './WorkspaceIcon'

type Hit = {
  kind: 'project' | 'task' | 'assignment' | 'comment'
  project_id: string
  project_name: string
  task_id: string | null
  name: string
  code?: string
  outline?: string
  path?: string
  assignee?: string
  is_milestone?: boolean
  entry_id?: string
  detail?: string
  event_time?: string
}
const filters = { all: '全部', projects: '项目', tasks: '任务' }
const labels = { project: '项目', task: '任务', assignment: '任务分配', comment: '新评论' }
const pageSize = 30

export default function WorkspaceFinder({ notices, close, activeProject, onLeave, onNavigate }: {
  notices: boolean
  close: () => void
  activeProject?: { id: string; locate: (id: string) => boolean }
  onLeave?: (event: MouseEvent<HTMLAnchorElement>) => void
  onNavigate: () => void
}) {
  const panel = useRef<HTMLDialogElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const results = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<keyof typeof filters>('all')
  const [offset, setOffset] = useState(0)
  const [reload, setReload] = useState(0)
  const [onlyHere, setOnlyHere] = useState(false)
  const project = !notices && onlyHere ? activeProject?.id : undefined
  const key = JSON.stringify([notices, filter, query, offset, reload, project])
  const [reply, setReply] = useState<{key:string; rows:Hit[]} | null>(null)
  const hits = reply?.key === key ? reply.rows : null
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const el = panel.current!
    const position = () => {
      const edge = el.parentElement?.querySelector('aside')?.getBoundingClientRect().right || 0
      el.style.left = (edge + 420 <= window.innerWidth ? edge : 0) + 'px'
    }
    position()
    window.addEventListener('resize', position)
    el.showModal()
    search.current?.focus()
    return () => { window.removeEventListener('resize', position); el.close() }
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    const params = new URLSearchParams({ mode: notices ? 'notices' : filter, q: query.trim(), offset: String(offset) })
    if (project) params.set('project', project)
    setError('')
    setReply(null)
    let loading=false
    const update=async (initial=false) => {
      if(loading)return
      loading=true
      try {
        const rows = await teamRequest<Hit[]>('/api/workspace/finder?' + params, { signal,cache:'no-store' })
        if (signal.aborted) return
        if (!rows.length && offset > 0) { setOffset(offset - pageSize); return }
        setReply({key, rows})
        setError('')
        if(initial)results.current?.scrollTo(0, 0)
      } catch (e) {
        if (!signal.aborted) {setReply(null);setError(e instanceof Error ? e.message : '无法读取结果')}
      } finally {loading=false}
    }
    const timer=setTimeout(()=>void update(true),query ? 180 : 0)
    const stop=watchProjectVisibility(()=>void update())
    return () => { controller.abort(); clearTimeout(timer); stop() }
  }, [notices, filter, query, offset, key, project])

  const read = async (item: Hit) => {
    setBusy(true)
    setError('')
    try {
      await postTeam('/api/workspace/discussions', item.kind === 'assignment'
        ? { action: 'readAssignments', tasks: [item.task_id] }
        : { action: 'read', entries: [item.entry_id], projects: [item.project_id] })
      window.dispatchEvent(new Event('discussion-read'))
      setReload(v => v + 1)
    } catch (e) {
      setError(e instanceof Error ? e.message : '标记已读失败')
    } finally { setBusy(false) }
  }
  const visit = (event: MouseEvent<HTMLAnchorElement>, item: Hit) => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0) return
    if (activeProject?.id === item.project_id) {
      // Keep the current draft or history preview alive for same-project results.
      event.preventDefault()
      if (item.task_id && !activeProject.locate(item.task_id)) {
        setError('当前草稿或历史版本中没有这项任务')
        return
      }
    } else {
      onLeave?.(event)
      if (event.defaultPrevented) return
    }
    onNavigate()
  }

  const title = notices ? '通知' : '搜索'
  return <dialog ref={panel} className="workspace-finder" aria-label={'工作区' + title}
    onClick={e => { if (e.target === panel.current) close() }}
    onCancel={e => { e.preventDefault(); close() }}
    onKeyDown={e => {
      e.stopPropagation()
      if (e.nativeEvent.isComposing) return
      const links = Array.from(results.current?.querySelectorAll('a') ?? [])
      if (e.target === search.current && e.key === 'Enter') { e.preventDefault(); links[0]?.click(); return }
      if (!['ArrowUp', 'ArrowDown'].includes(e.key) || !links.length) return
      const index = links.indexOf(e.target as HTMLAnchorElement)
      if (index < 0 && e.target !== search.current) return
      e.preventDefault()
      if (e.key === 'ArrowDown') links[(index + 1) % links.length].focus()
      else if (index === 0 && search.current) search.current.focus()
      else links[index > 0 ? index - 1 : links.length - 1].focus()
    }}>
    <div className="finder-content">
      <header>
        <h2>{title}</h2>
        {notices && <button type="button" onClick={() => setReload(v => v + 1)}>刷新</button>}
        <button aria-label={'关闭' + title} type="button" onClick={close}><WorkspaceIcon name="close" size={20}/></button>
      </header>
      {notices ? <h3>未读任务分配与评论</h3> : <>
        <label><WorkspaceIcon name="search" />
          <input ref={search} type="search" maxLength={200} value={query} placeholder="搜索项目、任务、人员或编号"
            aria-label="搜索项目和任务" onChange={e => { setQuery(e.target.value); setOffset(0) }}/>
        </label>
        <div className="finder-tip">用空格组合搜索，如“柳州 采购”，输入 #7.3 按层级编号查找</div>
        <div className="finder-tabs">{(Object.keys(filters) as (keyof typeof filters)[]).map(key =>
          <button type="button" key={key} aria-pressed={filter === key}
            onClick={() => { setFilter(key); setOffset(0) }}>{filters[key]}</button>)}
          {activeProject && <button type="button" className="finder-scope" aria-pressed={onlyHere}
            onClick={() => { setOnlyHere(v => !v); setOffset(0) }}>仅当前项目</button>}
        </div>
      </>}
      {error && <p role="alert">{error} <button type="button" onClick={() => setReload(v => v + 1)}>重试</button></p>}
      <div className="finder-rows" aria-busy={!hits && !error} ref={results}>
        {!hits && !error && <p role="status">加载中…</p>}
        {hits?.length === 0 && <p role="status">{notices ? '暂无未读通知' : '没有找到匹配的项目或任务'}</p>}
        {hits?.slice(0, pageSize).map(item => <div key={item.entry_id || item.task_id || item.project_id}>
          <Link href={'/projects/' + item.project_id + (item.task_id ? '?task=' + item.task_id : '')}
            prefetch={false} onClick={e => visit(e, item)}>
            <WorkspaceIcon name={item.kind === 'project' ? 'folder' : item.kind === 'comment' ? 'message' : 'mine'}/>
            <span><small>{item.is_milestone ? '里程碑' : labels[item.kind]}
              {item.kind !== 'project' && ' · ' + item.project_name}{item.code && ' · 编码 ' + item.code}</small>
              <strong>{item.outline && <b className="finder-number">#{item.outline}</b>}{item.name}</strong>
              {item.kind === 'task' && (item.path || item.assignee) && <span className="finder-path">
                {item.path}{item.path && item.assignee && ' · '}{item.assignee && <em>{item.assignee}</em>}
              </span>}
              {item.detail && <span>{item.detail}</span>}
              {item.event_time && <time dateTime={item.event_time}>{new Date(item.event_time).toLocaleString('zh-CN')}</time>}
            </span>
          </Link>
          {notices && <button type="button" disabled={busy} onClick={() => read(item)} title="标为已读"
            aria-label={'标为已读 · ' + item.name}><WorkspaceIcon name="check" size={16}/></button>}
        </div>)}
      </div>
      {(offset > 0 || (hits?.length ?? 0) > pageSize) && <footer>
        <button type="button" disabled={!offset || busy} onClick={() => setOffset(offset - pageSize)}>上一页</button>
        第 {offset / pageSize + 1} 页
        <button type="button" disabled={!hits || hits.length <= pageSize || busy} onClick={() => setOffset(offset + pageSize)}>下一页</button>
      </footer>}
    </div>
  </dialog>
}
