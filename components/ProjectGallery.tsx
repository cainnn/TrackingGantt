'use client'

import { useState } from 'react'
import { authFetch } from '@/lib/client/authFetch'
import { useProjectStars } from '@/lib/client/useProjectStars'
import { PROJECT_HEALTH, type ProjectHealth } from '@/lib/projectWorkspace'
import { canViewAllProjects } from '@/lib/projectAccessPolicy'
import { useAppDispatch, useAppSelector } from '@/store/hooks'
import { deleteProject } from '@/store/slices/projectSlice'
import type { Project } from '@/types'
import WorkspaceIcon from './WorkspaceIcon'
import ProjectCard from './ProjectCard'

const healthFilters: ProjectHealth[] = ['on_track', 'at_risk', 'off_track', 'none']

type GalleryProps = {
  projects: Project[]
  canManage: boolean
  readOnly: boolean
  loading: boolean
  error: string
  onImport: () => void
  onCreate: () => void
  onArchived: () => void
}

export default function ProjectGallery({ projects, canManage, readOnly, loading, error, onImport, onCreate, onArchived }: GalleryProps) {
  const dispatch = useAppDispatch()
  const actor=useAppSelector(s=>s.auth.user)
  const owner=!!actor && canViewAllProjects(actor)
  const manageable=(p:Project)=>canManage && p.can_manage_people!==false && p.project_access!=='view'
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState('recent')
  const { stars } = useProjectStars()
  const [health, setHealth] = useState<ProjectHealth | 'all'>('all')
  const [selecting, setSelecting] = useState(false)
  const query = search.trim().toLocaleLowerCase()
  const matches = projects.filter(p => p.name.toLocaleLowerCase().includes(query))
  const visibleProjects = matches
    .filter(p => health === 'all' || (p.health_status ?? 'none') === health)
    .sort((a, b) => sort === 'name' ? a.name.localeCompare(b.name, 'zh-CN')
      : sort === 'progress' ? (b.progress ?? 0) - (a.progress ?? 0)
      : sort === 'starred' && stars.has(a.id) !== stars.has(b.id) ? Number(stars.has(b.id)) - Number(stars.has(a.id))
      : b.created_at.localeCompare(a.created_at))

  const manageableProjects=visibleProjects.filter(manageable)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [bulkDeleting, setBulkDeleting] = useState(false)

  const toggleSelect = (id: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id); else next.add(id)
      return next
    })
  }
  const selectAll = () => setSelectedIds(new Set(manageableProjects.map(p => p.id)))
  const invertSelect = () => setSelectedIds(prev => {
    const next = new Set<string>()
    for (const p of manageableProjects) if (!prev.has(p.id)) next.add(p.id)
    return next
  })
  const clearSelect = () => setSelectedIds(new Set())
  const handleBulkDelete = async () => {
    const ids = manageableProjects.filter(p => selectedIds.has(p.id)).map(p => p.id)
    if (ids.length === 0) return
    if (!confirm(`确定删除选中的 ${ids.length} 个项目？此操作不可撤销。`)) return
    setBulkDeleting(true)
    try {
      const results = await Promise.allSettled(ids.map(id =>
        authFetch(`/api/projects/${id}`, { method: 'DELETE' }).then(r => r.json()).then(d => ({ id, ok: d.ok }))
      ))
      const okIds: string[] = []
      const failed: string[] = []
      for (const r of results) {
        if (r.status === 'fulfilled' && r.value.ok) okIds.push(r.value.id)
        else failed.push(r.status === 'fulfilled' ? r.value.id : '?')
      }
      okIds.forEach(id => dispatch(deleteProject(id)))
      clearSelect()
      setSelecting(false)
      if (failed.length > 0) alert(`${failed.length} 个项目删除失败`)
    } finally {
      setBulkDeleting(false)
    }
  }

  const count = manageableProjects.filter(p => selectedIds.has(p.id)).length
  const batch = selecting || count > 0

  function filterBy(value: ProjectHealth | 'all') {
    setHealth(value)
    setSelecting(false)
    clearSelect()
  }

  return <section className="project-gallery" aria-label="项目列表">
    <div className="project-health-tabs" role="group" aria-label="筛选项目状态">
      <button aria-pressed={health === 'all'} onClick={() => filterBy('all')}>
        全部<span>{matches.length}</span>
      </button>
      {healthFilters.map(key => (
        <button key={key} data-health={key} aria-pressed={health === key} onClick={() => filterBy(key)}>
          <i className="health-dot" data-health={key} aria-hidden="true" />
          {PROJECT_HEALTH[key].label}
          <span>{matches.filter(p => (p.health_status ?? 'none') === key).length}</span>
        </button>
      ))}
    </div>
    <div className="project-list-controls">
      <label className="project-search">
        <WorkspaceIcon name="search" />
        <input aria-label="搜索项目" type="search" placeholder="搜索项目名称" value={search}
          onChange={e => { setSearch(e.target.value); clearSelect() }} />
      </label>
      <label className="project-sort">
        <select aria-label="项目排序" value={sort} onChange={e => setSort(e.target.value)}>
          <option value="recent">最近创建</option>
          <option value="starred">星标优先</option>
          <option value="name">项目名称</option>
          <option value="progress">进度从高到低</option>
        </select>
        <WorkspaceIcon name="down" size={14} />
      </label>
      {canManage && <>
        <button type="button" className="project-batch-toggle" aria-pressed={batch}
          disabled={!batch && !manageableProjects.length} onClick={() => { clearSelect(); setSelecting(!batch) }}>
          <WorkspaceIcon name="select" size={16} />{batch ? '退出选择' : '批量选择'}
        </button>
        <button type="button" className="project-archive-link" onClick={onArchived} disabled={bulkDeleting}>
          <WorkspaceIcon name="archive" size={16} />已归档
        </button>
        <button type="button" className="project-import-action" onClick={onImport}>
          <WorkspaceIcon name="upload" size={16} />导入项目
        </button>
        <button type="button" className="project-mobile-create" onClick={onCreate}>
          <WorkspaceIcon name="plus" size={16} />新建项目
        </button>
      </>}
    </div>
    {canManage && batch && <div className="project-selection">
      <span aria-live="polite">已选 {count} / {manageableProjects.length}</span>
      <button onClick={selectAll}>全选</button>
      <button onClick={invertSelect}>反选</button>
      <button onClick={clearSelect} disabled={!count}>清空</button>
      {count > 0 && <button onClick={handleBulkDelete} className="selection-delete" disabled={bulkDeleting}>
        <WorkspaceIcon name="delete" size={15} />{bulkDeleting ? '删除中…' : `批量删除 (${count})`}
      </button>}
    </div>}
    {!loading && !error && <p className="project-scope-note">
      <WorkspaceIcon name="folder" size={15}/>
      <span>{owner?'当前工作区的全部活动项目':'当前工作区中我已加入的项目'} · {projects.length} 个</span>
    </p>}
    {error && <p role="alert" className="mb-4 text-sm text-red-600">{error}</p>}
    {loading ? <div className="workspace-empty" role="status">加载中…</div>
      : !visibleProjects.length ? <div className="project-gallery-empty">
        <WorkspaceIcon name={query || health !== 'all' ? 'search' : 'folder'} size={34} />
        {query || health !== 'all'
          ? <><p>没有匹配的项目</p><button onClick={() => { setSearch(''); filterBy('all') }}>清除筛选</button></>
          : <p>{owner ? '当前工作区还没有活动项目。' : !canManage ? '你还没有加入项目。请联系项目所有者或项目管理员，在「人员」中添加你的账号。' : '暂无项目，可以创建或导入项目。'}</p>}
      </div>
      : <div className="project-gallery-grid" data-selecting={batch}>
        {visibleProjects.map(p => (
          <ProjectCard key={p.id} project={p} starred={stars.has(p.id)} readOnly={readOnly} canManage={manageable(p)}
            selected={selectedIds.has(p.id)} onToggleSelect={manageable(p)?() => toggleSelect(p.id):undefined} />
        ))}
      </div>}
  </section>
}
