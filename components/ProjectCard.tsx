'use client'

import { isHourlyProject } from '../lib/projectPrecision'
import { progressBasis } from '../lib/projectProgress'
import { useState } from 'react'
import { createPortal } from 'react-dom'
import Link from 'next/link'
import { projectRoleLabel } from '@/lib/projectVisibility'
import { useAppDispatch, useAppSelector } from '@/store/hooks'
import WorkspaceIcon from './WorkspaceIcon'
import ProjectCardHealth from './ProjectCardHealth'
import type { ProjectHealth } from '@/lib/projectWorkspace'
import { updateProject, setProjectHealth } from '@/store/slices/projectSlice'
import ProjectCommandDialog from './ProjectViews/ProjectCommandDialog'
import { authFetch } from '@/lib/client/authFetch'
import type { Project } from '@/types'

interface ProjectCardProps {
  project: Project
  starred?: boolean
  canManage?: boolean
  readOnly?: boolean
  selected?: boolean
  onToggleSelect?: () => void
}

export default function ProjectCard({ project, starred, readOnly, canManage, selected, onToggleSelect }: ProjectCardProps) {
  const dispatch = useAppDispatch()
  const [healthError, setHealthError] = useState('')
  const [healthSaving, setHealthSaving] = useState(false)
  const [editing, setEditing] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [editName, setEditName] = useState(project.name)
  const [loading, setLoading] = useState(false)

  async function changeHealth(health: ProjectHealth) {
    setHealthSaving(true)
    setHealthError('')
    try {
      const url = `/api/projects/${project.id}/workspace`
      const before = await authFetch(url)
      const initial = await before.json()
      if (!before.ok || !initial.ok) throw new Error(initial.error ?? '无法读取项目状态')
      const result = await authFetch(url, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'health', health, revision: initial.value.revision }),
      })
      const data = await result.json()
      if (!result.ok || !data.ok) throw new Error(data.error ?? '保存状态失败')
      dispatch(setProjectHealth({ projectId: project.id, health }))
    } catch (error) {
      setHealthError(error instanceof Error ? error.message : '保存状态失败')
    } finally {
      setHealthSaving(false)
    }
  }

  const handleEdit = () => {
    setEditName(project.name)
    setEditing(true)
  }

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!editName.trim()) return

    setLoading(true)
    try {
      const res = await authFetch(`/api/projects/${project.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: editName.trim() }),
      })
      const data = await res.json()
      if (data.ok) {
        dispatch(updateProject({ ...project, name: editName.trim() }))
        setEditing(false)
      }
    } finally {
      setLoading(false)
    }
  }

  const handleCancel = () => {
    setEditName(project.name)
    setEditing(false)
  }

  const user=useAppSelector(s=>s.auth.user)
  const limited=project.project_right==='limited'
  const progressLabel=limited?'本人任务进度':'项目进度'
  const progress = project.progress ?? 0
  const hourly = isHourlyProject(project.time_granularity)
  const displayDate = (date?: string | null) => date?.slice(0, hourly ? 16 : 10).replace('T', ' ') || '—'

  return (
    <article className="project-card" data-selected={!!selected}>
      <div className="project-card-head">
        {editing ? (
          <form onSubmit={handleSave} className="project-rename">
            <input autoFocus aria-label="项目名称" value={editName} onChange={e => setEditName(e.target.value)}
              onKeyDown={e => { if (e.key === 'Escape') handleCancel() }} disabled={loading} />
            <button type="submit" disabled={loading || !editName.trim()}>保存</button>
            <button type="button" onClick={handleCancel} disabled={loading}>取消</button>
          </form>
        ) : (
          <>
            <Link href={`/projects/${project.id}`} title={project.name}>
              <span className="project-folder"><WorkspaceIcon name="folder" size={20} /></span>
              <h3>{project.name}</h3>
              {starred && <span className="project-starred" title="已加星标" aria-label="已加星标" role="img"><WorkspaceIcon name="star" size={15} /></span>}
            </Link>
            {canManage && <div className="project-card-actions">
              <button aria-label="重命名" title="重命名" onClick={handleEdit}><WorkspaceIcon name="edit" size={15} /></button>
              <button type="button" aria-label="删除项目" title="删除项目" onClick={() => setDeleting(true)}><WorkspaceIcon name="delete" size={15} /></button>
              {deleting && createPortal(<ProjectCommandDialog command="delete" directory projectId={project.id}
                projectName={project.name} onClose={() => setDeleting(false)}/>, document.body)}
              {onToggleSelect && <label title="选择项目">
                <input type="checkbox" checked={!!selected} onChange={onToggleSelect}
                  aria-label={`选择「${project.name}」用于批量删除`} />
              </label>}
            </div>}
          </>
        )}
      </div>
      {user && <div className="project-card-access" data-limited={limited}>
        <span>{projectRoleLabel(user,project)}</span>
        {limited && <small>{project.assigned_task_count?'仅显示分配给我的 '+project.assigned_task_count+' 项任务':'暂无分配给我的任务'}</small>}
      </div>}
      <dl className="project-period">
        <div><dt>开始{hourly && <span>小时级</span>}</dt>
          <dd data-project-start={project.id} title={limited?'本人任务的最早开始时间':'自动取未删除任务的最早开始时间'}>{displayDate(project.start_date)}</dd>
        </div>
        <div><dt>预计完成</dt><dd>{displayDate(project.estimated_end_date)}</dd></div>
      </dl>
      <div className="card-progress-label">{progressLabel}<strong>{limited&&!project.assigned_task_count?'—':progress+'%'}</strong></div>
      <div className="workspace-progress-track" role="progressbar" aria-label={progressLabel} aria-valuenow={progress} aria-valuetext={limited&&!project.assigned_task_count?'暂无任务':undefined} aria-valuemin={0} aria-valuemax={100}>
        <i style={{ width: `${Math.max(0, Math.min(100, progress))}%` }} />
      </div>
      <ProjectCardHealth value={project.health_status} disabled={!!readOnly || project.project_access === 'view' || healthSaving}
        onChange={changeHealth} basis={progressBasis(project)} manual={project.progress_mode === 'manual'} />
      {healthError && <p role="alert" className="mt-1 text-xs text-red-600">{healthError}</p>}
    </article>
  )
}
