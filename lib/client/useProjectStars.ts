'use client'

import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { useAppSelector } from '@/store/hooks'

function readStars(key: string): Set<string> {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
    if (Array.isArray(ids)) return new Set(ids.filter(id => typeof id === 'string'))
  } catch { /* Private browsing or a corrupt preference should not block opening the project. */ }
  return new Set()
}

/** Personal browser preference, never included in shared project data or undo history. */
export function useProjectStars() {
  const userId = useAppSelector(s => s.auth.user?.id)
  const key = 'gantt-starred-projects-v1-' + userId
  const [stars, setStars] = useState<Set<string>>(new Set())
  useEffect(() => {
    setStars(readStars(key))
    const sync = (event: StorageEvent) => {
      if (event.key === null || event.key === key) setStars(readStars(key))
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [key])

  function toggleStar(id: string) {
    if (!userId) return
    const next = readStars(key)
    if (!next.delete(id)) next.add(id)
    try {
      localStorage.setItem(key, JSON.stringify([...next]))
      setStars(next)
    } catch {
      toast.error('浏览器无法保存星标，请检查本地存储权限。')
    }
  }
  return { stars, toggleStar }
}
