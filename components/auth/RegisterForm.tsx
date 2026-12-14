'use client'

import AuthField from './AuthField'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { useAppDispatch } from '@/store/hooks'
import { setCredentials } from '@/store/slices/authSlice'
import type { User } from '@/types'

type AuthPayload = { user: Omit<User, 'created_at'>; token: string }
type ApiResult = { ok?: boolean; value?: unknown; error?: string }

function isAuthPayload(value: unknown): value is AuthPayload {
  if (!value || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  return typeof v.token === 'string' && !!v.user && typeof v.user === 'object'
}

export default function RegisterForm() {
  const dispatch = useAppDispatch()
  const router = useRouter()
  const [username, setUsername] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [localError, setLocalError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setLocalError(null)
    setLoading(true)

    const res = await fetch('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, email, password }),
    })
    const data = (await res.json()) as ApiResult
    setLoading(false)

    if (data.ok) {
      if (!isAuthPayload(data.value)) {
        setLocalError('注册响应格式错误')
        return
      }
      dispatch(setCredentials(data.value))
      router.push('/dashboard')
    } else {
      setLocalError(data.error ?? '注册失败')
    }
  }

  return (
    <form onSubmit={handleSubmit} className="auth-form">
      {localError && <div role="alert" className="auth-error">{localError}</div>}
      <AuthField name="username" label="用户名" value={username} onChange={setUsername} />
      <AuthField name="email" label="邮箱" value={email} onChange={setEmail} />
      <AuthField name="password" label="密码" value={password} onChange={setPassword} register />
      <button type="submit" disabled={loading} className="auth-submit">
        {loading ? '注册中…' : '注册'}
      </button>
    </form>
  )
}
