'use client'

import { useId, useState } from 'react'
import WorkspaceIcon from '../WorkspaceIcon'

type Props = {
  label: string
  name: 'username' | 'email' | 'password' | 'newPassword' | 'confirmPassword'
  value: string
  onChange: (value: string) => void
  register?: boolean
}

export default function AuthField({ label, name, value, onChange, register }: Props) {
  const id = useId()
  const [visible, setVisible] = useState(false)
  const password = name === 'password' || name === 'newPassword' || name === 'confirmPassword'
  return <div className="auth-field">
    <label htmlFor={id}>{label}</label>
    <div>
      <WorkspaceIcon name={password ? 'lock' : name === 'email' ? 'mail' : 'user'} />
      <input id={id} required type={password && !visible ? 'password' : name === 'email' ? 'email' : 'text'}
        autoComplete={password ? register ? 'new-password' : 'current-password' : name}
        name={name} value={value} onChange={e => onChange(e.target.value)} placeholder={'请输入' + label} />
      {password && <button type="button" aria-label={visible ? '隐藏密码' : '显示密码'}
        aria-controls={id} onClick={() => setVisible(prev => !prev)}>
        <WorkspaceIcon name={visible ? 'eyeOff' : 'eye'} />
      </button>}
    </div>
  </div>
}
