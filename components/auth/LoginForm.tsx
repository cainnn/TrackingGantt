'use client'

import AuthField from './AuthField'
import {firstPasswordError} from '@/lib/firstPassword'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { sheetLoginTarget } from '@/lib/sheets/model'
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
  const [changing,setChanging]=useState(false)
  const [newPassword,setNewPassword]=useState('')
  const [confirmPassword,setConfirmPassword]=useState('')
  function resetForm(){
    setChanging(false)
    setNewPassword('')
    setConfirmPassword('')
    setPassword('')
    setLocalError(null)
  }
  const [localError, setLocalError] = useState<string | null>(null)
  const [loading, setLocalLoading] = useState(false)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if(loading)return
    if(changing){
      const invalid=firstPasswordError(login,password,newPassword)
      if(invalid||newPassword!==confirmPassword){
        setLocalError(invalid||'两次输入的新密码不一致')
        return
      }
    }
    setLocalError(null)
    setLocalLoading(true)

    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ login, password,...(changing&&{newPassword}) }),
      })
      const text = await res.text()
      setLocalLoading(false)

      let data: { ok?: boolean; value?: unknown; error?: string;mustChangePassword?:boolean }
      try {
        data = text ? JSON.parse(text) : {}
      } catch {
        setLocalError(res.ok ? '响应格式错误' : `请求失败 (${res.status})，请检查数据库是否已启动`)
        return
      }

      if(res.status===428&&data.mustChangePassword){
        setChanging(true)
        return
      }
      if (data.ok) {
        if (!isAuthPayload(data.value)) {
          setLocalError('登录响应格式错误')
          return
        }
        resetForm()
        dispatch(setCredentials(data.value))
        const project=data.value.user.viewProjectId
        router.replace(sheetLoginTarget(new URLSearchParams(window.location.search),project))
      } else {
        if(changing&&(res.status===401||res.status===409))resetForm()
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
      {changing?<div className="first-password-notice" role="status">
        <strong>首次登录，请修改密码</strong>
        <span>账号 {login} · 设置个人密码后即可进入工作区。请输入至少 12 个字符。</span>
      </div>:null}
      {changing?<div key="change" className="first-password-fields">
        <input type="hidden" name="username" autoComplete="username" value={login}/>
        <AuthField name="newPassword" label="新密码" register value={newPassword} onChange={setNewPassword}/>
        <AuthField name="confirmPassword" label="确认新密码" register value={confirmPassword} onChange={setConfirmPassword}/>
      </div>:<>
        <AuthField name="username" label="用户名或邮箱" value={login} onChange={setLogin} />
        <AuthField name="password" label="密码" value={password} onChange={setPassword} />
      </>}
      <button type="submit" disabled={loading} className="auth-submit">
        {loading ? '正在处理…' : changing?'修改密码并登录':'登录'}
      </button>
      {changing?<button type="button" disabled={loading} className="auth-demo" onClick={resetForm}>返回登录</button>:
        <button type="button" disabled={loading} className="auth-demo" onClick={() => { setLogin('view'); setPassword('view123') }}>填入只读体验账号</button>}
    </form>
  )
}
