'use client'

import { useEffect, useState } from 'react'
import { useAppDispatch, useAppSelector } from '@/store/hooks'
import { logout } from '@/store/slices/authSlice'
import { setProjects } from '@/store/slices/projectSlice'
import { PROJECT_SCOPE_HEADER, WORKSPACE_HEADER, workspaceKey } from '../projectVisibility'
import { authFetch } from './authFetch'

/** Refresh all mounted project selectors together when a grant changes. */
export function useVisibleProjects(refresh:number) {
  const {user,token}=useAppSelector(s=>s.auth)
  const dispatch=useAppDispatch()
  const [loading,setLoading]=useState(true)
  const [error,setError]=useState('')
  const [generation,setGeneration]=useState(0)
  useEffect(()=>{
    if(!user || user.subscription?.expired) {
      dispatch(setProjects([]))
      setLoading(false)
      return
    }
    const identity=workspaceKey(user)
    let busy=false, closed=false, scope:string|null=null
    const controller=new AbortController()
    function invalidate() {
      scope=null
      dispatch(setProjects([]))
      // Discard any search results, report details, open threads and filters
      // from the previous scope before rendering new ones.
      setGeneration(n=>n+1)
    }
    async function read(check:boolean) {
      const response=await authFetch('/api/projects'+(check?'?fields=scope':''),{
        cache:'no-store',signal:controller.signal,
      })
      if(closed)return
      if(response.status===401) { dispatch(logout()); return }
      if(response.status===402 || response.status===403)invalidate()
      if(!response.ok)throw new Error('项目加载失败，请刷新重试')
      const who=response.headers.get(WORKSPACE_HEADER)
      if(who && who!==identity) {
        invalidate()
        window.location.reload()
        return
      }
      const revision=response.headers.get(PROJECT_SCOPE_HEADER)
      if(check) {
        if(revision===scope)return
        invalidate()
        setLoading(true)
        await read(false)
        return
      }
      const data=await response.json()
      if(closed)return
      if(!data.ok || !Array.isArray(data.value))throw new Error('无法加载项目，请检查网络后刷新重试')
      scope=revision
      dispatch(setProjects(data.value))
    }
    async function update() {
      if(closed || busy)return
      busy=true
      try {
        await read(!!scope)
        if(!closed)setError('')
      } catch {
        if(!closed) {
          if(!scope)dispatch(setProjects([]))
          setError('暂时无法核对项目权限，请检查网络。连接恢复后会自动重试。')
        }
      } finally {
        busy=false
        if(!closed)setLoading(false)
      }
    }
    const check=()=>{if(!document.hidden)void update()}
    setLoading(true)
    setError('')
    void update()
    const timer=window.setInterval(check,15000)
    window.addEventListener('focus',check)
    window.addEventListener('pageshow',check)
    window.addEventListener('online',check)
    window.addEventListener('project-scope-check',check)
    document.addEventListener('visibilitychange',check)
    return ()=>{
      closed=true
      controller.abort()
      window.clearInterval(timer)
      window.removeEventListener('focus',check)
      window.removeEventListener('pageshow',check)
      window.removeEventListener('online',check)
      window.removeEventListener('project-scope-check',check)
      document.removeEventListener('visibilitychange',check)
    }
  },[user,token,dispatch,refresh])
  return {loading,error,generation}
}
