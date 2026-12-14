'use client'

import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { postTeam, teamRequest } from '@/lib/client/teamRequest'
import WorkspaceIcon from './WorkspaceIcon'

type Archived = { id: string; name: string; archived_at: string; task_count: number }

export default function ArchivedProjects({ onBack, onRestored }: { onBack: () => void; onRestored: () => void }) {
  const [items, setItems] = useState<Archived[] | null>(null)
  const [search, setSearch] = useState('')
  const [error, setError] = useState('')
  const [chosen, setChosen] = useState('')
  const [restoring, setRestoring] = useState(false)
  const [reload, setReload] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    setItems(null); setError(''); setChosen('')
    teamRequest<Archived[]>('/api/projects/archived', { cache: 'no-store', signal: controller.signal })
      .then(value => { if (!controller.signal.aborted) setItems(value) })
      .catch(e => { if (!controller.signal.aborted) setError(e.message) })
    return () => controller.abort()
  }, [reload])
  async function restore(project: Archived) {
    setRestoring(true); setError('')
    try {
      const result = await postTeam<{ id: string; archived_at: null }>(`/api/projects/${project.id}/archive`, { archived: false, archivedAt: project.archived_at })
      if (!result || result.id !== project.id || result.archived_at !== null) throw new Error('请刷新核对恢复结果')
      toast.success(`「${project.name}」已恢复`)
      onRestored()
    } catch (e) {
      setError(e instanceof Error ? e.message : '恢复失败，请重试')
    } finally { setRestoring(false) }
  }
  const visible = items?.filter(p => p.name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()))
  return <section className="project-gallery project-archive" aria-label="已归档项目">
    <div className="project-list-controls">
      <button type="button" onClick={onBack} disabled={restoring}><WorkspaceIcon name="folder" size={16}/>返回所有项目</button>
      <label className="project-search">
        <WorkspaceIcon name="search"/>
        <input aria-label="搜索已归档项目" type="search" placeholder="搜索已归档项目" value={search} disabled={restoring}
          onChange={e => { setSearch(e.target.value); setChosen('') }}/>
      </label>
    </div>
    <h2><WorkspaceIcon name="archive" size={18}/>已归档 {items && <span>{items.length}</span>}</h2>
    <p>恢复后，原有成员和仍在有效期内的分享链接可再次访问项目。</p>
    {error && <p role="alert">{error} <button onClick={() => setReload(r => r + 1)}>刷新列表</button></p>}
    {!visible ? !error && <div role="status" className="workspace-empty">加载中…</div>
      : !visible.length ? <div className="project-gallery-empty">{items?.length ? '没有匹配的项目' : '暂无已归档的项目'}</div>
        : <ul>{visible.map(p => <li key={p.id}>
          <div><b>{p.name}</b><p>{p.task_count} 项任务 · {new Date(p.archived_at).toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })} 归档</p></div>
          {chosen === p.id ? <div>
            <button onClick={() => setChosen('')} disabled={restoring}>取消</button>
            <button className="restore-confirm" onClick={() => restore(p)} disabled={restoring}>{restoring ? '恢复中…' : '确认恢复'}</button>
          </div> : <button type="button" onClick={() => setChosen(p.id)} disabled={restoring}>恢复项目</button>}
        </li>)}</ul>}
  </section>
}
