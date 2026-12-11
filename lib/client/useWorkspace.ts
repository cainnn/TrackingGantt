'use client'
import { useCallback, useEffect, useRef, useState } from 'react'
import { authFetch } from './authFetch'
import { emptyWorkspace, type WorkspaceData, type ProjectHealth, type Resource, type TaskMeta } from '../projectWorkspace'
export type WorkspacePatch = {action:'people';taskId:string;virtual?:{id:string;quantity:number}[];resourceRevision?:number;people:{userId:string;hours:number}[]} | { action: 'health'; health: ProjectHealth } | { action: 'task'; taskId: string; patch: TaskMeta } | { action: 'resources'; resources: Resource[] }
export function useWorkspace(projectId: string, enabled: boolean) {
  const [data, setData] = useState<WorkspaceData>(emptyWorkspace)
  const [health, setHealth] = useState<ProjectHealth>('none')
  const [members, setMembers] = useState<{ id: string; username: string; role: string }[]>([])
  const [loading, setLoading] = useState(true), [saving, setSaving] = useState(false), [error, setError] = useState('')
  const ref = useRef(data), busy = useRef(false), loaded = useRef(false)
  const [reload, setReload] = useState(0)
  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    setLoading(true); loaded.current = false
    authFetch(`/api/projects/${projectId}/workspace`).then(async r => {
      const json = await r.json(); if (!r.ok || !json.ok) throw new Error(json.error ?? '加载工作区失败')
      if (!cancelled) { ref.current = json.value; setData(json.value); setHealth(json.value.health); setMembers(json.value.members ?? []); setError(''); loaded.current = true }
    }).catch(e => { if (!cancelled) setError(e.message) }).finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [projectId, enabled, reload])
  const save = useCallback(async (patch: WorkspacePatch) => {
    if (busy.current || !loaded.current) return false
    busy.current = true; setSaving(true); setError('')
    try {
      const response = await authFetch(`/api/projects/${projectId}/workspace`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...patch, revision: ref.current.revision }) })
      const json = await response.json(); if (!response.ok || !json.ok) throw new Error(json.error ?? '保存工作区失败')
      ref.current = json.value; setData(json.value); setHealth(json.value.health); return true
    } catch (e) { setError((e as Error).message); return false }
    finally { busy.current = false; setSaving(false) }
  }, [projectId])
  return { data, health, members, loading, saving, error, ready: loaded.current, save, reload: () => setReload(n => n + 1) }
}
