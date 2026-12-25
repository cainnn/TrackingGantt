'use client'

import { isHourlyProject } from '../../lib/projectPrecision'
import PlanBaselinePanel from './PlanBaselinePanel'
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { useAppDispatch, useAppSelector } from '@/store/hooks'
import { setVersions, addVersion, updateVersion, removeVersion } from '@/store/slices/versionsSlice'
import { setTasks, setComparison, clearComparison, setDiffFilter, clearDiffFilter, setViewSnapshot } from '@/store/slices/tasksSlice'
import { setProjectSettings, setStatusDate, setProgressMode, setPlanningStatus, setCustomFields } from '@/store/slices/projectSlice'
import { restoreTaskAttributeSnapshot } from '@/lib/taskCustomFields'
import { normalizePlanningStatus } from '@/lib/planningStatus'
import { setProjectLines } from '@/store/slices/projectLinesSlice'
import { labelDraftStep, hasDraftChanges } from '@/store/draftHistory'
import { authFetch, authFetchHeaders } from '@/lib/client/authFetch'
import { canRecordStatus } from '@/lib/statusVersion'
import { settingsEqual } from '@/lib/projectSettings'
import { diffSnapshots } from '@/lib/versionDiff'
import type { ProjectVersion, TaskLifecycleEvent, Task, TaskCustomField } from '@/types'

interface DiffItem {
  task_id?: string
  task_code: string
  task_name: string
  type: 'added' | 'removed' | 'changed'
  changes?: { field: string; old: string; new: string }[]
}

interface DependencyDiffItem {
  type: 'added' | 'removed' | 'changed'
  from_task_code: string
  from_task_name: string
  to_task_code: string
  to_task_name: string
  changes?: { field: string; old: string; new: string }[]
}

interface WeeklyDiffResult {
  base: { name: string; status_date: string; version_number: number }
  current: { name: string; status_date: string; version_number: number }
  summary: {
    task_added: number
    task_removed: number
    task_changed: number
    task_delayed: number
    task_shortened: number
    dependency_added: number
    dependency_removed: number
    dependency_changed: number
  }
  tasks: {
    diffs: DiffItem[]
    delayed: DiffItem[]
    shortened: DiffItem[]
  }
  dependencies: {
    diffs: DependencyDiffItem[]
  }
  ai_payload: unknown
}

interface Props {
  projectId: string
  open: boolean
  onClose: () => void
  readOnly?: boolean
  onShowChart?: (active:boolean) => void
}

export default function VersionPanel({ projectId, open, onClose, readOnly, onShowChart }: Props) {
  const dispatch = useAppDispatch()
  const { versions } = useAppSelector(s => s.versions)
  const { tasks, dependencies, comparison, diffFilter, selectedIds } = useAppSelector(s => s.tasks)
  const user = useAppSelector(s => s.auth.user)
  const currentProject = useAppSelector(s => s.project.currentProject)
  const isMinute = isHourlyProject(currentProject?.time_granularity)
  const formatStatusDate = useCallback((value?: string | null) => {
    if (!value) return ''
    const s = String(value)
    const m = s.match(/^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}))?/)
    if (!m) return s
    return isMinute && m[2] ? `${m[1]} ${m[2]}` : m[1]
  }, [isMinute])

  const panelRef = useRef<HTMLDivElement>(null)
  const [loading, setLoading] = useState(false)
  const draftChanged = useAppSelector(hasDraftChanges)
  const historyBusy = useAppSelector(s => s.draft.saving || s.draft.uncertain)
  const [managementReview, setManagementReview] = useState<{ kind: 'rename' | 'delete' | 'create'; version?: ProjectVersion } | null>(null)
  const [saving, setSaving] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editName, setEditName] = useState('')
  const [editDesc, setEditDesc] = useState('')
  const [newName, setNewName] = useState('')
  const [newDesc, setNewDesc] = useState('')
  const [showCreate, setShowCreate] = useState(false)
  const [showAutosave, setShowAutosave] = useState(false)

  // Tab: 'versions' | 'changelog' | 'diff'
  const [activeTab, setActiveTab] = useState<'versions' | 'changelog' | 'diff'>('versions')

  // Changelog state
  const [changelogEvents, setChangelogEvents] = useState<TaskLifecycleEvent[]>([])
  const [changelogLoading, setChangelogLoading] = useState(false)
  const [changelogFrom, setChangelogFrom] = useState(() => {
    const d = new Date(); d.setDate(d.getDate() - 7)
    return d.toISOString().split('T')[0]
  })
  const [changelogTo, setChangelogTo] = useState(() => new Date().toISOString().split('T')[0])

  const [chronological, setChronological] = useState(true)
  const [selectedEventsOnly, setSelectedEventsOnly] = useState(false)
  const visibleEvents = React.useMemo(() => changelogEvents
    .filter(ev => !selectedEventsOnly || selectedIds.includes(ev.task_id))
    .slice().sort((a, b) => (chronological ? 1 : -1) * a.created_at.localeCompare(b.created_at)),
  [changelogEvents, selectedEventsOnly, selectedIds, chronological])

  // Diff state
  const [diffBaseId, setDiffBaseId] = useState<string | null>(null)
  const [diffCompareId, setDiffCompareId] = useState<string>('current')
  const [diffResult, setDiffResult] = useState<{ base: { name: string }; compare: { name: string }; diffs: DiffItem[]; stats: { added: number; removed: number; changed: number } } | null>(null)
  const [diffLoading, setDiffLoading] = useState(false)
  const [weeklyCurrentId, setWeeklyCurrentId] = useState<string>('')
  const [weeklyResult, setWeeklyResult] = useState<WeeklyDiffResult | null>(null)
  const [weeklyLoading, setWeeklyLoading] = useState(false)

  // 加载版本列表
  const fetchVersions = useCallback(async () => {
    setLoading(true)
    try {
      const res = await authFetch(`/api/versions/${projectId}?list=1`)
      const data = await res.json()
      if (data.ok && Array.isArray(data.value)) {
        dispatch(setVersions(data.value))
      }
    } catch { /* ignore */ }
    setLoading(false)
  }, [projectId, dispatch])

  useEffect(() => {
    if (open) fetchVersions()
  }, [open, fetchVersions])

  // 点击外部关闭
  useEffect(() => {
    if (!open) return
    const handler = (e: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) onClose()
    }
    const escape = (e: KeyboardEvent) => {
      if (e.isComposing || e.defaultPrevented || e.key !== 'Escape') return
      e.preventDefault()
      if (managementReview) setManagementReview(null)
      else if (editingId) setEditingId(null)
      else if (!saving) onClose()
    }
    document.addEventListener('mousedown', handler)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('mousedown', handler)
      document.removeEventListener('keydown', escape)
    }
  }, [open, onClose, managementReview, editingId, saving])

  // 创建快照
  const handleCreate = useCallback(async () => {
    if (saving || readOnly || draftChanged || historyBusy) return false
    setSaving(true)
    try {
      const res = await authFetch(`/api/versions/${projectId}`, {
        method: 'POST',
        headers: authFetchHeaders(true),
        body: JSON.stringify({
          name: newName || undefined,
          description: newDesc || undefined,
          use_database_snapshot: true,
          status_date: currentProject?.progress_mode === 'manual' ? null : currentProject?.status_date ?? null,
        }),
      })
      const data = await res.json()
      if (data.ok && data.value) {
        dispatch(addVersion(data.value))
        setNewName('')
        setNewDesc('')
        setShowCreate(false)
        return true
      } else {
        alert(data.error ?? '创建失败')
      }
    } catch {
      alert('网络错误')
    } finally { setSaving(false) }
    return false
  }, [projectId, currentProject, newName, newDesc, saving, readOnly, draftChanged, historyBusy, dispatch])

  // 重命名
  const handleRename = useCallback(async (v: ProjectVersion) => {
    if (saving || readOnly || historyBusy) return false
    setSaving(true)
    try {
      const res = await authFetch(`/api/versions/${projectId}`, {
        method: 'PUT',
        headers: authFetchHeaders(true),
        body: JSON.stringify({ id: v.id, name: editName, description: editDesc }),
      })
      const data = await res.json()
      if (res.ok && data.ok) {
        dispatch(updateVersion({ id: v.id, name: editName, description: editDesc }))
        setEditingId(null)
        return true
      }
      alert(data.error ?? '修改版本失败')
    } catch { alert('网络错误，修改版本失败') }
    finally { setSaving(false) }
    return false
  }, [projectId, editName, editDesc, saving, readOnly, historyBusy, dispatch])

  // 删除
  const handleDelete = useCallback(async (v: ProjectVersion) => {
    if (saving || readOnly || historyBusy) return false
    setSaving(true)
    try {
      const res = await authFetch(`/api/versions/${projectId}`, {
        method: 'DELETE',
        headers: authFetchHeaders(true),
        body: JSON.stringify({ id: v.id }),
      })
      const data = await res.json()
      if (res.ok && data.ok) { dispatch(removeVersion(v.id)); return true }
      alert(data.error ?? '删除版本失败')
    } catch { alert('网络错误，删除版本失败') }
    finally { setSaving(false) }
    return false
  }, [projectId, saving, readOnly, historyBusy, dispatch])

  // 查看：临时切换图表显示该版本快照，不影响当前工作状态，全局只读
  const handleView = useCallback(async (v: ProjectVersion) => {
    try {
      const res = await authFetch(`/api/versions/${projectId}?id=${v.id}`)
      const data = await res.json()
      if (!data.ok || !data.value?.snapshot) {
        alert(data.error ?? '加载快照失败')
        return
      }
      const snap = data.value.snapshot
      const versionName = v.name || formatStatusDate(v.status_date) || `快照 #${v.version_number}`
      dispatch(clearDiffFilter()); dispatch(clearComparison())
      dispatch(setViewSnapshot({
        statusDate: snap.tracking_status_date ?? v.status_date,
        tasks: Array.isArray(snap.tasks) ? snap.tasks : [],
        dependencies: Array.isArray(snap.dependencies) ? snap.dependencies : [],
        lines: snap.lines,
        projectSettings: snap.project_settings ?? null,
        progressMode: snap.progress_mode ?? 'auto',
        planningStatus: normalizePlanningStatus(snap.planning_status),
        customFields: snap.custom_fields,
        planBaseline: snap.plan_baseline ?? null,
        versionId: v.id,
        versionName,
      }))
      onClose()
    } catch {
      alert('网络错误')
    }
  }, [projectId, dispatch, onClose])

  // 回退仅加载到本地，确认保存后才入库。
  const handleRollback = useCallback(async (v: ProjectVersion) => {
    if (!confirm(`回退到「${v.name}」（本地预览）？\n\n当前所有未保存编辑会被覆盖。\n点击顶部“保存”并确认后入库。`)) return
    try {
      const res = await authFetch(`/api/versions/${projectId}?id=${v.id}`)
      const data = await res.json()
      if (!data.ok || !data.value?.snapshot) {
        alert(data.error ?? '加载快照失败')
        return
      }
      const snap = data.value.snapshot
      const restoreSettings = Object.hasOwn(snap, 'project_settings') && !settingsEqual(snap.project_settings, currentProject?.project_settings)
      if (restoreSettings && (!currentProject || !user || !canRecordStatus(user, currentProject))) {
        alert('版本包含不同的项目设置，请联系项目所有者、项目经理或管理员恢复。')
        return
      }
      dispatch(labelDraftStep('载入历史版本到草稿'))
      if (restoreSettings) dispatch(setProjectSettings({ projectId, settings: snap.project_settings }))
      dispatch(setTasks({
        tasks: Array.isArray(snap.tasks) ? snap.tasks.map((task: Task) => ({ ...task,
          ...restoreTaskAttributeSnapshot(task, tasks.find(t => t.id === task.id), snap.custom_fields, currentProject?.custom_fields),
        })) : [],
        dependencies: Array.isArray(snap.dependencies) ? snap.dependencies : [],
      }))
      dispatch(setStatusDate({ projectId, statusDate: snap.tracking_status_date ?? v.status_date }))
      dispatch(setProgressMode({ projectId, progressMode: snap.progress_mode ?? 'auto' }))
      dispatch(setPlanningStatus({ projectId, planningStatus: normalizePlanningStatus(snap.planning_status) }))
      if (Array.isArray(snap.custom_fields)) dispatch(setCustomFields({ projectId, fields: [
        ...snap.custom_fields.map((field: TaskCustomField) => field.type === 'select' ? { ...field, options: [...new Set([...(field.options ?? []), ...(currentProject?.custom_fields?.find(f => f.id === field.id)?.options ?? [])])] } : field),
        ...(currentProject?.custom_fields ?? []).filter(f => !snap.custom_fields.some((old: { id: string }) => old.id === f.id)).map(f => ({ ...f, archived: true })),
      ] }))
      if (Array.isArray(snap.lines)) dispatch(setProjectLines(snap.lines))
      alert(`已加载「${v.name}」到本地。点击顶部“保存”并确认后入库。`)
    } catch {
      alert('网络错误')
    }
  }, [projectId, dispatch, tasks, currentProject, user])

  // 在甘特图上对比：加载版本快照作为对比叠加层
  const handleCompareOnChart = useCallback(async (v: ProjectVersion) => {
    // 如果已在对比同一版本，则取消
    if (comparison?.versionName === (v.name || `快照 #${v.version_number}`)) {
      dispatch(clearComparison())
      onShowChart?.(false)
      return
    }
    try {
      const res = await authFetch(`/api/versions/${projectId}?id=${v.id}`)
      const data = await res.json()
      if (data.ok && data.value?.snapshot?.tasks) {
        onShowChart?.(true)
        dispatch(setComparison({
          tasks: data.value.snapshot.tasks,
          versionName: v.name || `快照 #${v.version_number}`,
        }))
      }
    } catch { /* ignore */ }
  }, [projectId, dispatch, comparison, onShowChart])

  // 差异筛选：加载版本快照，计算 diff，筛选甘特图中变更的任务 + 显示基线条
  const handleDiffFilter = useCallback(async (v: ProjectVersion) => {
    const versionName = v.name || `快照 #${v.version_number}`
    // 如果已在筛选同一版本，则取消
    if (diffFilter?.versionName === versionName) {
      dispatch(clearDiffFilter())
      dispatch(clearComparison())
      return
    }
    try {
      const res = await authFetch(`/api/versions/${projectId}?id=${v.id}`)
      const data = await res.json()
      if (data.ok && data.value?.snapshot?.tasks) {
        const snapshotTasks = data.value.snapshot.tasks
        const diffs = diffSnapshots(snapshotTasks, tasks.filter(t => !t.is_deleted), {
          isMinute, customFields: currentProject?.custom_fields, progressMode: currentProject?.progress_mode,
          previousSettings: data.value.snapshot.project_settings, settings: currentProject?.project_settings,
        })
        const changedCodes = diffs.map(d => d.task_code)
        // 1. 筛选变更任务
        dispatch(setDiffFilter({ versionName, taskCodes: changedCodes }))
        // 2. 同时设置对比基线（显示旧版本的基线条）
        dispatch(setComparison({ tasks: snapshotTasks, versionName }))
      }
    } catch { /* ignore */ }
  }, [projectId, dispatch, tasks, diffFilter, isMinute, currentProject])

  // 加载变更记录
  const fetchChangelog = useCallback(async () => {
    setChangelogLoading(true)
    try {
      const res = await authFetch(`/api/tasks/${projectId}/changelog?from=${changelogFrom}&to=${changelogTo}`)
      const data = await res.json()
      if (data.ok) setChangelogEvents(data.value.events)
    } catch { /* ignore */ }
    setChangelogLoading(false)
  }, [projectId, changelogFrom, changelogTo])

  useEffect(() => {
    if (activeTab === 'changelog') fetchChangelog()
  }, [activeTab, fetchChangelog])

  const fetchDiffFor = useCallback(async (baseId: string, compareId: string) => {
    if (!baseId) return
    setDiffLoading(true)
    setWeeklyResult(null)
    try {
      const url = `/api/versions/${projectId}/diff?v1=${baseId}` +
        (compareId !== 'current' ? `&v2=${compareId}` : '')
      const res = await authFetch(url)
      const data = await res.json()
      if (data.ok) setDiffResult(data.value)
    } catch { /* ignore */ }
    setDiffLoading(false)
  }, [projectId])

  // 版本对比
  const fetchDiff = useCallback(async () => {
    if (!diffBaseId) return
    await fetchDiffFor(diffBaseId, diffCompareId)
  }, [diffBaseId, diffCompareId, fetchDiffFor])

  useEffect(() => {
    if (activeTab === 'diff' && diffBaseId) fetchDiff()
  }, [activeTab, diffBaseId, diffCompareId, fetchDiff])

  const fetchWeeklyDiff = useCallback(async () => {
    if (!weeklyCurrentId) return
    setWeeklyLoading(true)
    try {
      const res = await authFetch(`/api/versions/${projectId}/weekly-diff?current=${weeklyCurrentId}`)
      const data = await res.json()
      if (data.ok) {
        setWeeklyResult(data.value)
      } else {
        setWeeklyResult(null)
        alert(data.error ?? '没有可对比的前一次状态日期版本')
      }
    } catch {
      setWeeklyResult(null)
      alert('网络错误')
    }
    setWeeklyLoading(false)
  }, [projectId, weeklyCurrentId])

  const statusVersions = versions.filter(v => !v.is_autosave && !!v.status_date)
  const comparableVersions = versions
    .filter(v => !v.is_autosave)
    .slice()
    .sort((a, b) => b.version_number - a.version_number)
  const adjacentPairs = comparableVersions.slice(0, -1).map((newer, i) => ({
    newer,
    older: comparableVersions[i + 1],
  }))
  const versionOptionLabel = (v: ProjectVersion) => (
    `${formatStatusDate(v.status_date) || v.name || `快照 #${v.version_number}`} #${v.version_number}`
  )

  const selectCurrentVsLatest = useCallback(() => {
    const latest = comparableVersions[0]
    if (!latest) return
    setWeeklyResult(null)
    setDiffBaseId(latest.id)
    setDiffCompareId('current')
    void fetchDiffFor(latest.id, 'current')
  }, [comparableVersions, fetchDiffFor])

  if (!open) return null

  return (
    <div
      ref={panelRef}
      className="project-version-tools rounded-lg border border-gray-300 bg-white shadow-xl"
      role="dialog" aria-label="历史版本"
    >
      {/* Header with tabs */}
      <div className="border-b border-gray-200">
        <div className="flex items-center justify-between px-4 py-2">
          <div className="flex items-center gap-2">
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8">
              <path d="M2 4h12M2 8h12M2 12h12" strokeLinecap="round"/>
              <circle cx="5" cy="4" r="1.2" fill="currentColor" stroke="none"/>
              <circle cx="9" cy="8" r="1.2" fill="currentColor" stroke="none"/>
              <circle cx="6" cy="12" r="1.2" fill="currentColor" stroke="none"/>
            </svg>
            <span className="text-[13px] font-semibold text-gray-800">版本管理</span>
            <button type="button" aria-label="关闭历史版本" onClick={onClose} disabled={saving} className="px-1.5 text-base">×</button>
          </div>
          {activeTab === 'versions' && (
            <div className="flex items-center gap-3">
              <label className="flex items-center gap-1 text-[11px] text-gray-500 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={showAutosave}
                  onChange={e => setShowAutosave(e.target.checked)}
                  className="accent-gray-400 w-3 h-3"
                />
                显示自动保存
              </label>
              {!readOnly && <button
                disabled={saving || historyBusy}
                onClick={() => setShowCreate(v => !v)}
                className="text-[12px] text-blue-600 hover:text-blue-700 font-medium cursor-pointer"
              >
                + 创建快照
              </button>}
            </div>
          )}
        </div>
        <div className="flex px-4 gap-1">
          {([
            { key: 'versions' as const, label: '快照', count: versions.length },
            { key: 'changelog' as const, label: '变更记录' },
            { key: 'diff' as const, label: '版本对比' },
          ]).map(tab => (
            <button
              key={tab.key}
              onClick={() => setActiveTab(tab.key)}
              className={`px-3 py-1.5 text-[11px] font-medium rounded-t border-b-2 cursor-pointer transition-colors ${
                activeTab === tab.key
                  ? 'border-blue-500 text-blue-600 bg-blue-50/50'
                  : 'border-transparent text-gray-500 hover:text-gray-700 hover:bg-gray-50'
              }`}
            >
              {tab.label}
              {'count' in tab && tab.count != null && <span className="ml-1 text-gray-400">{tab.count}</span>}
            </button>
          ))}
        </div>
      </div>

      {managementReview && <div className="fixed inset-0 z-[10000] bg-black/40 flex items-center justify-center" role="dialog" aria-modal="true" aria-label="历史版本管理确认更改">
        <div className="bg-white rounded-lg p-5 shadow-xl w-96 space-y-4">
          <h3 className="font-semibold">确认更改历史版本</h3>
          <p className="text-sm">{managementReview.kind === 'delete' ? `删除「${managementReview.version?.name}」？此操作不可恢复。` : managementReview.kind === 'rename' ? `名称改为「${editName}」，描述改为「${editDesc || '空'}」。` : '为已保存的数据创建快照。'}</p>
          <p className="text-xs text-gray-500">这是后端历史版本管理，不属于前端草稿撤销。</p>
          <div className="flex justify-end gap-3"><button disabled={saving} onClick={() => setManagementReview(null)}>取消</button><button disabled={saving || historyBusy} className="bg-blue-600 text-white rounded px-3 py-2" onClick={async () => {
            const action = managementReview
            const done = action.kind === 'create' ? await handleCreate()
              : action.version ? await (action.kind === 'rename' ? handleRename(action.version) : handleDelete(action.version)) : false
            if (done) setManagementReview(null)
          }}>确认更改</button></div>
        </div>
      </div>}

      {/* ═══ Tab: 快照 ═══ */}
      {activeTab === 'versions' && (
        <>
          <PlanBaselinePanel projectId={projectId} versions={versions} readOnly={readOnly} />
          {/* Create form */}
          {showCreate && (
            <div className="px-4 py-3 border-b border-gray-100 bg-blue-50/50">
              <input
                type="text"
                placeholder="快照名称（可选）"
                value={newName}
                onChange={e => setNewName(e.target.value)}
                className="w-full border border-gray-300 rounded px-2.5 py-1.5 text-[12px] mb-2 focus:outline-none focus:border-blue-400"
              />
              <input
                type="text"
                placeholder="描述（可选）"
                value={newDesc}
                onChange={e => setNewDesc(e.target.value)}
                className="w-full border border-gray-300 rounded px-2.5 py-1.5 text-[12px] mb-2 focus:outline-none focus:border-blue-400"
              />
              <div className="flex gap-2">
                <button
                  onClick={() => { if (draftChanged) { alert('当前有未保存修改，请先通过顶部工具栏保存'); return }; setManagementReview({ kind: 'create' }) }}
                  disabled={saving}
                  className="px-3 py-1 text-[12px] bg-blue-600 text-white rounded hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
                >
                  {saving ? '保存中...' : '创建'}
                </button>
                <button
                  onClick={() => { setShowCreate(false); setNewName(''); setNewDesc('') }}
                  className="px-3 py-1 text-[12px] text-gray-500 hover:text-gray-700 cursor-pointer"
                >
                  取消
                </button>
              </div>
            </div>
          )}

          {/* Version list */}
          <div className="overflow-y-auto" style={{ maxHeight: showCreate ? 330 : 430 }}>
            {loading && (
              <div className="py-8 text-center text-[12px] text-gray-400">加载中...</div>
            )}
            {!loading && versions.length === 0 && (
              <div className="py-8 text-center text-[12px] text-gray-400">暂无快照版本</div>
            )}
            {!loading && versions.filter(v => showAutosave || !v.is_autosave).map(v => (
              <div key={v.id} className={`border-b border-gray-100 last:border-b-0 hover:bg-gray-50 transition-colors ${v.is_autosave ? 'bg-gray-50/60' : ''}`}>
                {editingId === v.id ? (
                  <div className="px-4 py-3">
                    <input
                      type="text"
                      value={editName}
                      onChange={e => setEditName(e.target.value)}
                      className="w-full border border-gray-300 rounded px-2.5 py-1 text-[12px] mb-1.5 focus:outline-none focus:border-blue-400"
                      autoFocus
                      onKeyDown={e => { if (e.key === 'Enter') setManagementReview({ kind: 'rename', version: v }); if (e.key === 'Escape') setEditingId(null) }}
                    />
                    <input
                      type="text"
                      value={editDesc}
                      onChange={e => setEditDesc(e.target.value)}
                      placeholder="描述"
                      className="w-full border border-gray-300 rounded px-2.5 py-1 text-[12px] mb-2 focus:outline-none focus:border-blue-400"
                      onKeyDown={e => { if (e.key === 'Enter') setManagementReview({ kind: 'rename', version: v }); if (e.key === 'Escape') setEditingId(null) }}
                    />
                    <div className="flex gap-2">
                      <button onClick={() => setManagementReview({ kind: 'rename', version: v })} className="px-2.5 py-0.5 text-[11px] bg-blue-600 text-white rounded hover:bg-blue-700 cursor-pointer">保存</button>
                      <button onClick={() => setEditingId(null)} className="px-2.5 py-0.5 text-[11px] text-gray-500 hover:text-gray-700 cursor-pointer">取消</button>
                    </div>
                  </div>
                ) : (
                  <div className="px-4 py-2.5">
                    <div className="flex items-center justify-between mb-1">
                      <div className="flex items-center gap-2">
                        <span className={`text-[13px] font-medium ${v.is_autosave ? 'text-gray-500' : 'text-gray-800'}`}>{v.name || `快照 #${v.version_number}`}</span>
                        {v.is_autosave && <span className="text-[9px] px-1.5 py-0.5 bg-gray-200 text-gray-500 rounded font-medium">自动</span>}
                      </div>
                      <span className="text-[11px] text-gray-400">#{v.version_number}</span>
                    </div>
                    {v.description && (
                      <div className="text-[11px] text-gray-500 mb-1">{v.description}</div>
                    )}
                    <div className="flex items-center justify-between">
                      <div className="text-[11px] text-gray-400">
                        {v.created_at ? new Date(v.created_at).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : ''}
                        {v.task_count != null && <span className="ml-2">{v.task_count} 个任务</span>}
                        {v.status_date && <span className="ml-2">{isMinute ? '状态时间' : '状态日期'}: {formatStatusDate(v.status_date)}</span>}
                        {v.changes?.stats && (
                          <span className="ml-2">
                            {v.changes.stats.added > 0 && <span className="text-green-600">+{v.changes.stats.added}</span>}
                            {v.changes.stats.changed > 0 && <span className="text-blue-600 ml-1">~{v.changes.stats.changed}</span>}
                            {v.changes.stats.removed > 0 && <span className="text-red-500 ml-1">-{v.changes.stats.removed}</span>}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1">
                        <button
                          onClick={() => handleCompareOnChart(v)}
                          title="在甘特图上对比此版本"
                          className={`px-1.5 py-0.5 text-[10px] rounded cursor-pointer ${
                            comparison?.versionName === (v.name || `快照 #${v.version_number}`)
                              ? 'text-orange-700 bg-orange-100 font-semibold'
                              : 'text-orange-600 hover:bg-orange-50'
                          }`}
                        >
                          对比
                        </button>
                        <button
                          onClick={() => handleDiffFilter(v)}
                          title="在甘特图中筛选变更的任务"
                          className={`px-1.5 py-0.5 text-[10px] rounded cursor-pointer ${
                            diffFilter?.versionName === (v.name || `快照 #${v.version_number}`)
                              ? 'text-purple-700 bg-purple-100 font-semibold'
                              : 'text-purple-600 hover:bg-purple-50'
                          }`}
                        >
                          差异
                        </button>
                        <button
                          onClick={() => handleView(v)}
                          title="查看此版本（只读浏览，不影响工作状态）"
                          className="px-1.5 py-0.5 text-[10px] text-green-600 hover:bg-green-50 rounded cursor-pointer"
                        >
                          查看
                        </button>
                        {!readOnly && (
                        <button
                          onClick={() => handleRollback(v)}
                          title="回退到此版本（本地预览，通过顶部工具栏保存后入库）"
                          className="px-1.5 py-0.5 text-[10px] text-blue-600 hover:bg-blue-50 rounded cursor-pointer"
                        >
                          回退
                        </button>
                        )}
                        {!readOnly && !v.is_autosave && (
                        <button
                          onClick={() => { setEditingId(v.id); setEditName(v.name); setEditDesc(v.description ?? '') }}
                          title="编辑"
                          className="px-1.5 py-0.5 text-[10px] text-gray-500 hover:bg-gray-100 rounded cursor-pointer"
                        >
                          编辑
                        </button>
                        )}
                        {!readOnly && (
                        <button
                          onClick={() => setManagementReview({ kind: 'delete', version: v })}
                          title="删除"
                          className="px-1.5 py-0.5 text-[10px] text-red-400 hover:bg-red-50 rounded cursor-pointer"
                        >
                          删除
                        </button>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        </>
      )}

      {/* ═══ Tab: 变更记录 ═══ */}
      {activeTab === 'changelog' && (
        <div className="flex flex-col" style={{ maxHeight: 430 }}>
          {/* Date range picker */}
          <div className="flex items-center gap-2 px-4 py-2.5 border-b border-gray-100 bg-gray-50/50">
            <input type="date" value={changelogFrom} onChange={e => setChangelogFrom(e.target.value)}
                   className="border border-gray-300 rounded px-2 py-1 text-[11px] focus:outline-none focus:border-blue-400" />
            <span className="text-[11px] text-gray-400">至</span>
            <input type="date" value={changelogTo} onChange={e => setChangelogTo(e.target.value)}
                   className="border border-gray-300 rounded px-2 py-1 text-[11px] focus:outline-none focus:border-blue-400" />
            <button onClick={fetchChangelog}
                    className="px-2.5 py-1 text-[11px] bg-blue-600 text-white rounded hover:bg-blue-700 cursor-pointer">
              查询
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-3 border-b px-4 py-2 text-[11px] text-gray-600">
            <label><input type="checkbox" checked={chronological} onChange={e => setChronological(e.target.checked)} /> 按发生顺序</label>
            <label><input type="checkbox" checked={selectedEventsOnly} onChange={e => setSelectedEventsOnly(e.target.checked)} /> 只看选中任务</label>
            <span>{visibleEvents.length} 条已保存记录</span>
          </div>
          {/* Events list */}
          <div className="overflow-y-auto flex-1">
            {changelogLoading && (
              <div className="py-8 text-center text-[12px] text-gray-400">加载中...</div>
            )}
            {!changelogLoading && visibleEvents.length === 0 && (
              <div className="py-8 text-center text-[12px] text-gray-400">该时段内无变更记录</div>
            )}
            {!changelogLoading && visibleEvents.map((ev, index) => (
              <div key={ev.id} className="px-4 py-2 border-b border-gray-50 hover:bg-gray-50 transition-colors">
                <div className="flex items-center gap-2 mb-0.5">
                  <span className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${
                    ev.event_type === 'created' ? 'bg-green-100 text-green-700' :
                    ev.event_type === 'deleted' ? 'bg-red-100 text-red-600' :
                    ev.event_type === 'moved' ? 'bg-purple-100 text-purple-600' :
                    'bg-blue-100 text-blue-600'
                  }`}>
                    {ev.event_type === 'created' ? '新建' :
                     ev.event_type === 'deleted' ? '删除' :
                     ev.event_type === 'moved' ? '移动' : '修改'}
                  </span>
                  <span className="text-[10px] text-gray-400">{index + 1}.</span>
                  <span className="text-[11px] font-medium text-gray-700">#{ev.task_code}</span>
                  <span className="text-[10px] text-gray-400 ml-auto">
                    {ev.created_by_name && <span className="mr-1.5">{ev.created_by_name}</span>}
                    {new Date(ev.created_at).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}
                  </span>
                </div>
                <div className="text-[11px] text-gray-600">{ev.description}</div>
                {ev.reason && <div className="text-[11px] text-gray-600">原因：{ev.reason}</div>}
                <details className="mt-1 text-[10px] text-gray-400"><summary className="cursor-pointer">任务标识</summary><span className="break-all">UID：{ev.task_id}</span></details>
                {ev.field_name && ev.field_name!=='assignee_invite' && (ev.old_value != null || ev.new_value != null) && (
                  <div className="mt-0.5 text-[10px] flex items-center gap-1">
                    <span className="text-red-500 line-through">{ev.old_value ?? '(空)'}</span>
                    <span className="text-gray-400">&rarr;</span>
                    <span className="text-green-600 font-medium">{ev.new_value ?? '(空)'}</span>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ═══ Tab: 版本对比 ═══ */}
      {activeTab === 'diff' && (
        <div className="flex flex-col" style={{ maxHeight: 430 }}>
          {/* Version selectors */}
          <div className="px-4 py-2.5 border-b border-gray-100 bg-gray-50/50 space-y-2">
            <div className="rounded border border-blue-100 bg-blue-50/70 px-2.5 py-2 space-y-2">
              <div className="flex items-center gap-2">
                <span className="text-[11px] text-blue-700 font-medium w-16 shrink-0">状态对比:</span>
                <select
                  value={weeklyCurrentId}
                  onChange={e => { setWeeklyCurrentId(e.target.value); setWeeklyResult(null) }}
                  className="flex-1 border border-blue-200 rounded px-2 py-1 text-[11px] focus:outline-none focus:border-blue-400 bg-white"
                >
                  <option value="">选择当前{isMinute ? '状态时间' : '状态日期'}...</option>
                  {statusVersions.map(v => (
                    <option key={v.id} value={v.id}>
                      {formatStatusDate(v.status_date)} #{v.version_number} {v.name ? ` ${v.name}` : ''}
                    </option>
                  ))}
                </select>
                <button
                  onClick={fetchWeeklyDiff}
                  disabled={!weeklyCurrentId || weeklyLoading}
                  className="px-2.5 py-1 text-[11px] bg-blue-600 text-white rounded hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
                >
                  {weeklyLoading ? '分析中...' : '前一次状态对比'}
                </button>
              </div>
              <div className="text-[10px] text-blue-700/70">
                自动选择当前{isMinute ? '状态时间' : '状态日期'}之前最近的正式状态版本作为基准；当天多次确认只看当天最终快照。
              </div>
            </div>
            <div className="rounded border border-gray-200 bg-white px-2.5 py-2 space-y-2">
              <div className="flex items-center gap-2">
                <span className="text-[11px] text-gray-700 font-medium w-16 shrink-0">版本对比:</span>
                <button
                  onClick={selectCurrentVsLatest}
                  disabled={comparableVersions.length === 0}
                  className="px-2.5 py-1 text-[11px] bg-gray-800 text-white rounded hover:bg-gray-900 disabled:opacity-50 cursor-pointer"
                >
                  当前 vs 最近版本
                </button>
                <select
                  value=""
                  onChange={e => {
                    const [olderId, newerId] = e.target.value.split('|')
                    if (!olderId || !newerId) return
                    setWeeklyResult(null)
                    setDiffBaseId(olderId)
                    setDiffCompareId(newerId)
                    void fetchDiffFor(olderId, newerId)
                  }}
                  className="flex-1 border border-gray-300 rounded px-2 py-1 text-[11px] focus:outline-none focus:border-blue-400"
                >
                  <option value="">选择相邻版本...</option>
                  {adjacentPairs.map(({ older, newer }) => (
                    <option key={`${older.id}-${newer.id}`} value={`${older.id}|${newer.id}`}>
                      {versionOptionLabel(older)} → {versionOptionLabel(newer)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="text-[10px] text-gray-500">
                可快速比对当前工作状态与最近版本，或比对任意两个相邻正式版本。
              </div>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-[11px] text-gray-500 w-10 shrink-0">基准:</span>
              <select value={diffBaseId ?? ''} onChange={e => { setDiffBaseId(e.target.value || null); setWeeklyResult(null) }}
                      className="flex-1 border border-gray-300 rounded px-2 py-1 text-[11px] focus:outline-none focus:border-blue-400">
                <option value="">选择基准版本...</option>
                {versions.map(v => (
                  <option key={v.id} value={v.id}>
                    {v.name || `快照 #${v.version_number}`}
                    {' '}({v.created_at ? new Date(v.created_at).toLocaleDateString('zh-CN') : ''})
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-[11px] text-gray-500 w-10 shrink-0">对比:</span>
              <select value={diffCompareId} onChange={e => { setDiffCompareId(e.target.value); setWeeklyResult(null) }}
                      className="flex-1 border border-gray-300 rounded px-2 py-1 text-[11px] focus:outline-none focus:border-blue-400">
                <option value="current">当前工作版本</option>
                {versions.map(v => (
                  <option key={v.id} value={v.id}>
                    {v.name || `快照 #${v.version_number}`}
                    {' '}({v.created_at ? new Date(v.created_at).toLocaleDateString('zh-CN') : ''})
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Diff results */}
          <div className="overflow-y-auto flex-1">
            {weeklyLoading && (
              <div className="py-8 text-center text-[12px] text-gray-400">状态对比中...</div>
            )}
            {!weeklyLoading && weeklyResult && (
              <>
                <div className="px-4 py-2 bg-blue-50 border-b border-blue-100">
                  <div className="text-[11px] text-blue-700 font-medium">
                    {formatStatusDate(weeklyResult.base.status_date)} &rarr; {formatStatusDate(weeklyResult.current.status_date)}
                    <span className="ml-2 text-blue-500">
                      #{weeklyResult.base.version_number} 到 #{weeklyResult.current.version_number}
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-[10px]">
                    <span className="text-green-700">任务新增 {weeklyResult.summary.task_added}</span>
                    <span className="text-red-600">任务删除 {weeklyResult.summary.task_removed}</span>
                    <span className="text-blue-700">任务修改 {weeklyResult.summary.task_changed}</span>
                    <span className="text-orange-700">延期 {weeklyResult.summary.task_delayed}</span>
                    <span className="text-emerald-700">缩短 {weeklyResult.summary.task_shortened}</span>
                    <span className="text-purple-700">依赖 +{weeklyResult.summary.dependency_added} / -{weeklyResult.summary.dependency_removed} / ~{weeklyResult.summary.dependency_changed}</span>
                  </div>
                </div>

                {weeklyResult.tasks.diffs.length === 0 && weeklyResult.dependencies.diffs.length === 0 && (
                  <div className="py-8 text-center text-[12px] text-gray-400">两个状态日期之间无任务或依赖变化</div>
                )}

                {weeklyResult.tasks.diffs.map((d, i) => (
                  <div key={`task-${i}`} className="px-4 py-2 border-b border-gray-50 hover:bg-gray-50 transition-colors">
                    <div className="flex items-center gap-2 mb-0.5">
                      <span className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${
                        d.type === 'added' ? 'bg-green-100 text-green-700' :
                        d.type === 'removed' ? 'bg-red-100 text-red-600' :
                        weeklyResult.tasks.delayed.some(x => x.task_code === d.task_code) ? 'bg-orange-100 text-orange-700' :
                        weeklyResult.tasks.shortened.some(x => x.task_code === d.task_code) ? 'bg-emerald-100 text-emerald-700' :
                        'bg-blue-100 text-blue-600'
                      }`}>
                        {d.type === 'added' ? '新增任务' : d.type === 'removed' ? '删除任务' :
                         weeklyResult.tasks.delayed.some(x => x.task_code === d.task_code) ? '延期' :
                         weeklyResult.tasks.shortened.some(x => x.task_code === d.task_code) ? '缩短' : '修改任务'}
                      </span>
                      <span className="text-[11px] font-medium text-gray-700">#{d.task_code}</span>
                      <span className="text-[11px] text-gray-500">{d.task_name}</span>
                    </div>
                    {d.changes && d.changes.length > 0 && (
                      <div className="mt-1 space-y-0.5 ml-4">
                        {d.changes.map((c, j) => (
                          <div key={j} className="text-[10px] flex items-center gap-1.5">
                            <span className="text-gray-500 w-12 shrink-0">{c.field}:</span>
                            <span className="text-red-500 line-through">{c.old}</span>
                            <span className="text-gray-400">&rarr;</span>
                            <span className="text-green-600 font-medium">{c.new}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))}

                {weeklyResult.dependencies.diffs.map((d, i) => (
                  <div key={`dep-${i}`} className="px-4 py-2 border-b border-gray-50 hover:bg-gray-50 transition-colors">
                    <div className="flex items-center gap-2 mb-0.5">
                      <span className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${
                        d.type === 'added' ? 'bg-green-100 text-green-700' :
                        d.type === 'removed' ? 'bg-red-100 text-red-600' :
                        'bg-purple-100 text-purple-700'
                      }`}>
                        {d.type === 'added' ? '新增依赖' : d.type === 'removed' ? '删除依赖' : '修改依赖'}
                      </span>
                      <span className="text-[11px] text-gray-600">
                        #{d.from_task_code} {d.from_task_name} &rarr; #{d.to_task_code} {d.to_task_name}
                      </span>
                    </div>
                    {d.changes && d.changes.length > 0 && (
                      <div className="mt-1 space-y-0.5 ml-4">
                        {d.changes.map((c, j) => (
                          <div key={j} className="text-[10px] flex items-center gap-1.5">
                            <span className="text-gray-500 w-14 shrink-0">{c.field}:</span>
                            <span className="text-red-500 line-through">{c.old}</span>
                            <span className="text-gray-400">&rarr;</span>
                            <span className="text-green-600 font-medium">{c.new}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </>
            )}
            {!weeklyLoading && !weeklyResult && diffLoading && (
              <div className="py-8 text-center text-[12px] text-gray-400">对比中...</div>
            )}
            {!weeklyLoading && !weeklyResult && !diffLoading && !diffBaseId && (
              <div className="py-8 text-center text-[12px] text-gray-400">请选择基准版本</div>
            )}
            {!weeklyLoading && !weeklyResult && !diffLoading && diffResult && (
              <>
                {/* Stats bar */}
                <div className="flex items-center gap-3 px-4 py-2 bg-gray-50 border-b border-gray-100">
                  <span className="text-[11px] text-gray-500">
                    {diffResult.base.name} &rarr; {diffResult.compare.name}
                  </span>
                  <div className="flex gap-2 ml-auto text-[10px]">
                    {diffResult.stats.added > 0 && <span className="text-green-600">+{diffResult.stats.added} 新增</span>}
                    {diffResult.stats.changed > 0 && <span className="text-blue-600">{diffResult.stats.changed} 修改</span>}
                    {diffResult.stats.removed > 0 && <span className="text-red-500">-{diffResult.stats.removed} 删除</span>}
                    {diffResult.diffs.length === 0 && <span className="text-gray-400">无差异</span>}
                  </div>
                </div>

                {/* Diff items */}
                {diffResult.diffs.map((d, i) => (
                  <div key={i} className="px-4 py-2 border-b border-gray-50 hover:bg-gray-50 transition-colors">
                    <div className="flex items-center gap-2 mb-0.5">
                      <span className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${
                        d.type === 'added' ? 'bg-green-100 text-green-700' :
                        d.type === 'removed' ? 'bg-red-100 text-red-600' :
                        'bg-blue-100 text-blue-600'
                      }`}>
                        {d.type === 'added' ? '新增' : d.type === 'removed' ? '删除' : '修改'}
                      </span>
                      <span className="text-[11px] font-medium text-gray-700">#{d.task_code}</span>
                      <span className="text-[11px] text-gray-500">{d.task_name}</span>
                    </div>
                    {d.changes && d.changes.length > 0 && (
                      <div className="mt-1 space-y-0.5 ml-4">
                        {d.changes.map((c, j) => (
                          <div key={j} className="text-[10px] flex items-center gap-1.5">
                            <span className="text-gray-500 w-12 shrink-0">{c.field}:</span>
                            <span className="text-red-500 line-through">{c.old}</span>
                            <span className="text-gray-400">&rarr;</span>
                            <span className="text-green-600 font-medium">{c.new}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
