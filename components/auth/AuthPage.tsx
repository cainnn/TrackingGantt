import type { ReactNode } from 'react'
import Link from 'next/link'
import AppLogo from '../AppLogo'
import WorkspaceIcon from '../WorkspaceIcon'
import './auth.css'

/** Static example schedule. It never loads private projects on public pages. */
function SchedulePreview() {
  const rows = ['需求确认', '方案设计', '开发与联调', '测试验收', '版本发布']
  return <div className="auth-preview" aria-hidden="true">
    <div className="preview-title">
      <WorkspaceIcon name="folder" size={20} />版本发布计划
      <span><i />按计划进行</span>
    </div>
    <svg viewBox="0 0 540 268" fill="none" focusable="false">
      <path fill="#f6f9fe" d="M0 0h540v38H0z" />
      <path stroke="#e7edf6" d="M0 0h540M0 38h540M0 83h540M0 128h540M0 173h540M0 218h540M120 0v268" />
      {Array.from({length: 10}, (_, i) => <g key={i} transform={`translate(${120 + i * 42} 0)`}>
        <path d="M0 0v268" stroke="#e7edf6" />
        <text x="21" y="24" fontSize="12" textAnchor="middle" fill="#647d9e">{String(i + 8).padStart(2, '0')}</text>
      </g>)}
      <text x="21" y="24" fontSize="12" fill="#647d9e">任务名称</text>
      {rows.map((name, i) => <g key={name} transform={`translate(0 ${60 + 45 * i})`}>
        <circle cx="23" r="7" fill={i < 2 ? '#d3f6eb' : i === 2 ? '#d7e7ff' : '#f0f4fa'} />
        {i < 2 ? <path d="m20 0 2 2 4-4" stroke="#088667" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.6" />
          : <circle cx="23" r="3" fill={i === 2 ? '#3474e5' : '#bbc9dd'} />}
        <text fill="#36506f" x="40" y="4" fontSize="13">{name}</text>
      </g>)}
      <g stroke="#87a9de" strokeLinejoin="round" strokeWidth="1.6">
        <path d="M198 60h13v22h-16v23h14m-5-4 5 4-5 4M278 105h13v22h-14v23h18m-5-4 5 4-5 4" />
        <path d="M443 150h12v23h-14v22h12m-5-4 5 4-5 4M490 195h14v30" />
      </g>
      <rect x="131" y="49" width="70" height="22" rx="5" fill="#0e9e95"/>
      <rect x="210" y="94" width="70" height="22" rx="5" fill="#0e9e95"/>
      <rect x="296" y="139" width="149" height="22" rx="5" fill="#bcd7ff"/>
      <path fill="#276bed" d="M372 139v22h-71a5 5 0 0 1-5-5v-12a5 5 0 0 1 5-5z"/>
      <rect x="454" y="184" width="42" height="22" rx="5" fill="#9ddeda"/>
      <path d="m504 229 11 11-11 11-11-11z" fill="#f7b138" />
      <path d="M372 30v238" stroke="#ee5a6a" strokeWidth="1.7" />
      <rect x="338" y="6" width="68" height="26" rx="6" fill="#dc4056"/>
      <text x="372" y="23.5" textAnchor="middle" fontSize="12" fontWeight="550" fill="white">状态日期</text>
    </svg>
  </div>
}

export default function AuthPage({ children, register = false }: { children: ReactNode; register?: boolean }) {
  return <main className="auth-page">
    <section className="auth-intro">
      <AppLogo size="md" />
      <div className="auth-example">
        <h2>按<span>状态日期</span>跟踪项目进度</h2>
        <p>按排期自动计算完成比例，也可切换到普通模式，由团队填报。</p>
        <SchedulePreview />
      </div>
    </section>
    <section className="auth-entry">
      <div className="auth-form-panel">
        <h1>{register ? '创建账号' : '登录工作区'}</h1>
        <p>{register ? '新团队可免费试用全部功能 14 天，到期不扣款。加入已有团队请使用邀请链接。' : '使用用户名或邮箱登录，继续跟进项目。'}</p>
        {children}
        <div className="auth-next">
          {register ? '已有账号？' : '没有账号？'}
          <Link href={register ? '/login' : '/register'}>{register ? '返回登录' : '立即注册'}</Link>
        </div>
      </div>
    </section>
  </main>
}
