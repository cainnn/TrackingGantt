'use client'

import { isHourlyProject } from '../lib/projectPrecision'
import { useState } from 'react'
import Link from 'next/link'
import { useAppDispatch } from '@/store/hooks'
import ProjectCardHealth from './ProjectCardHealth'
import type { ProjectHealth } from '@/lib/projectWorkspace'
import { deleteProject, updateProject, setProjectHealth } from '@/store/slices/projectSlice'
import { authFetch } from '@/lib/client/authFetch'
import type { Project } from '@/types'

interface ProjectCardProps {
  project: Project
  canManage?: boolean
  readOnly?: boolean
  selected?: boolean
  onToggleSelect?: () => void
}

export default function ProjectCard({ project, readOnly, canManage, selected, onToggleSelect }: ProjectCardProps) {
  const dispatch = useAppDispatch()
  const [healthError, setHealthError] = useState('')
  const [healthSaving, setHealthSaving] = useState(false)
  const [editing, setEditing] = useState(false)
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

  const handleDelete = async (e: React.MouseEvent) => {
    e.preventDefault()
    if (!confirm(`确定删除项目「${project.name}」？`)) return

    const res = await authFetch(`/api/projects/${project.id}`, { method: 'DELETE' })
    const data = await res.json()
    if (data.ok) {
      dispatch(deleteProject(project.id))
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

  const progress = project.progress ?? 0
  const progressColor = progress >= 80 ? 'text-green-600' : progress >= 50 ? 'text-blue-600' : progress >= 20 ? 'text-yellow-600' : 'text-gray-600'

  return (
    <div className={`project-card border rounded-lg p-4 hover:shadow-md transition-shadow bg-white ${selected ? 'border-blue-400 ring-1 ring-blue-200' : 'border-gray-200'}`}>
      <div className="flex items-start justify-between">
        <div className="flex-1 min-w-0">
          {editing ? (
            <form onSubmit={handleSave} className="flex items-center gap-2 mb-2">
              <input
                autoFocus
                type="text"
                value={editName}
                onChange={e => setEditName(e.target.value)}
                className="flex-1 border border-gray-300 rounded px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                disabled={loading}
              />
              <button
                type="submit"
                className="px-2 py-1 bg-blue-600 text-white text-xs rounded hover:bg-blue-700 disabled:opacity-50"
                disabled={loading || !editName.trim()}
              >
                保存
              </button>
              <button
                type="button"
                onClick={handleCancel}
                className="px-2 py-1 bg-gray-200 text-gray-700 text-xs rounded hover:bg-gray-300"
                disabled={loading}
              >
                取消
              </button>
            </form>
          ) : (
            <div className="flex items-center gap-2 mb-2">
              <Link href={`/projects/${project.id}`} className="flex-1 min-w-0 flex items-center gap-1.5">
                <h3 className="font-semibold text-gray-900 hover:text-blue-600">
                  {project.name}
                </h3>
                {isHourlyProject(project.time_granularity) && (
                  <span className="flex-none text-[10px] font-semibold px-1.5 py-0.5 rounded bg-purple-100 text-purple-700 border border-purple-200">
                    小时级
                  </span>
                )}
              </Link>
              {canManage && (
              <button
                onClick={handleEdit}
                className="text-gray-400 hover:text-blue-600 text-xs"
                title="重命名"
              >
                ✎
              </button>
              )}
            </div>
          )}
          <div className="text-sm text-gray-500 space-y-2">
            <div className="flex items-center gap-1">
              <span className="text-gray-500">开始：</span>
              {(() => {
                const isMinute = isHourlyProject(project.time_granularity)
                const sliceLen = isMinute ? 16 : 10
                const ctlVal = (project.start_date ?? '').slice(0, sliceLen)
                const dispVal = isMinute ? ctlVal.replace('T', ' ') : ctlVal
                return <span data-project-start={project.id} title="自动取未删除任务的最早开始时间" className="text-gray-700 text-xs">{dispVal || '—'}</span>
              })()}
            </div>
            {project.estimated_end_date && (
              <div className="flex items-center gap-1">
                <span className="text-gray-500">预计完成：</span>
                <span className="text-gray-700 text-xs font-medium">
                  {isHourlyProject(project.time_granularity)
                    ? project.estimated_end_date.slice(0, 16).replace('T', ' ')
                    : project.estimated_end_date.slice(0, 10)}
                </span>
              </div>
            )}
            {project.status_date && (
              <p className="text-blue-600">
                {isHourlyProject(project.time_granularity) ? '状态时间' : '状态日期'}：{isHourlyProject(project.time_granularity)
                  ? project.status_date.slice(0, 16).replace('T', ' ')
                  : project.status_date.slice(0, 10)}
              </p>
            )}
            <p className={`font-semibold ${progressColor}`}>
              进度：{progress}%
            </p>
            <div className="workspace-progress-track" role="progressbar" aria-label="项目进度" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}><i style={{ width: `${Math.max(0, Math.min(100, progress))}%` }} /></div>
          </div>
        </div>
        {canManage && (
        <button
          onClick={handleDelete}
          className="ml-2 text-gray-400 hover:text-red-600 text-sm"
          title="删除项目"
        >
          ✕
        </button>
        )}
      </div>
      <ProjectCardHealth value={project.health_status} disabled={!!readOnly || project.project_access === 'view' || healthSaving} onChange={changeHealth} />
      {healthError && <p role="alert" className="mt-1 text-xs text-red-600">{healthError}</p>}
      {canManage && onToggleSelect && <label className="mt-3 inline-flex cursor-pointer items-center gap-2 text-xs text-gray-500">
        <input type="checkbox" checked={!!selected} onChange={onToggleSelect}
          aria-label={`选择「${project.name}」用于批量删除`} className="accent-blue-500" />
        勾选以批量删除
      </label>}
    </div>
  )
}
