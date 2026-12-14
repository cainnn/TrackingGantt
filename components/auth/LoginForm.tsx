'use client'

import AuthField from './AuthField'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { useAppDispatch } from '@/store/hooks'
import { setCredentials } from '@/store/slices/authSlice'
import type { User } from '@/types'

type AuthPayload = { user: Omit<User, 'created_at'>; token: string }

function isAuthPayload(value: unknown): value is AuthPayload {
  if (!value || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  return typeof v.token === 'string' && !!v.user && typeof v.user === 'object'
}

export default function LoginForm() {
  const dispatch = useAppDispatch()
  const router = useRouter()
  const [login, setLogin] = useState('')
  const [password, setPassword] = useState('')
  const [localError, setLocalError] = useState<string | null>(null)
  const [loading, setLocalLoading] = useState(false)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setLocalError(null)
    setLocalLoading(true)

    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ login, password }),
      })
      const text = await res.text()
      setLocalLoading(false)

      let data: { ok?: boolean; value?: unknown; error?: string }
      try {
        data = text ? JSON.parse(text) : {}
      } catch {
        setLocalError(res.ok ? '响应格式错误' : `请求失败 (${res.status})，请检查数据库是否已启动`)
        return
      }

      if (data.ok) {
        if (!isAuthPayload(data.value)) {
          setLocalError('登录响应格式错误')
          return
        }
        dispatch(setCredentials(data.value))
        router.push(data.value.user.role==='administrator'?'/dashboard?view=users':'/dashboard?view=mine')
      } else {
        setLocalError(data.error ?? '登录失败')
      }
    } catch (err) {
      setLocalLoading(false)
      setLocalError(err instanceof Error ? err.message : '网络错误，请检查服务是否运行')
    }
  }

  return (
    <form onSubmit={handleSubmit} className="auth-form">
      {localError && <div role="alert" className="auth-error">{localError}</div>}
      <AuthField name="username" label="用户名或邮箱" value={login} onChange={setLogin} />
      <AuthField name="password" label="密码" value={password} onChange={setPassword} />
      <button type="submit" disabled={loading} className="auth-submit">
        {loading ? '登录中…' : '登录'}
      </button>
      <button type="button" className="auth-demo" onClick={() => { setLogin('view'); setPassword('view123') }}>填入只读体验账号</button>
    </form>
  )
}
