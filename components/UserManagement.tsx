'use client'

import WorkspaceIcon from './WorkspaceIcon'
import { useState, useEffect, useCallback } from 'react'
import { authFetch, authFetchHeaders } from '@/lib/client/authFetch'
import {useAppDispatch} from '@/store/hooks'
import {setCredentials} from '@/store/slices/authSlice'
import {setProjects} from '@/store/slices/projectSlice'
import {postTeam,teamRequest} from '@/lib/client/teamRequest'
import type {User} from '@/types'
import UserProjectAccess from './UserProjectAccess'
import TeamMailSettings from './TeamWorkspace/TeamMailSettings'
import AccountMigration from './AccountMigration'
import type {AccountRow as UserRow} from '@/lib/accountMigration'

type AdminTab = 'users' | 'projects' | 'mail'

const ROLE_LABELS: Record<string, string> = {
  administrator: '超级管理员',
  admin: '普通用户',
  view: '只读',
}

export default function UserManagement({teamId,teamName,projects,onProjects}:{
  teamId:string; teamName:string; projects:number; onProjects:()=>void
}) {
  const dispatch=useAppDispatch()
  const [teams,setTeams]=useState<{id:string;name:string}[]>([])
  const [switching,setSwitching]=useState(false)
  const [search,setSearch]=useState('')
  useEffect(()=>{
    teamRequest<{teams:{id:string;name:string}[]}>('/api/teams').then(d=>setTeams(d.teams)).catch(e=>setError(e.message))
  },[])
  async function selectTeam(team:string) {
    setSwitching(true)
    try {
      const session=await postTeam<{user:User;token:string}>('/api/teams',{action:'switch',team})
      dispatch(setProjects([]))
      dispatch(setCredentials(session))
    } catch(error) { setError((error as Error).message);setSwitching(false) }
  }
  const [activeTab, setActiveTab] = useState<AdminTab>('projects')
  useEffect(()=>{
    function readTab(){
      const tab=new URLSearchParams(window.location.search).get('tab')
      setActiveTab(tab==='mail'||tab==='users'?tab:'projects')
      setShowCreate(false)
    }
    readTab()
    window.addEventListener('popstate',readTab)
    return ()=>window.removeEventListener('popstate',readTab)
  },[])
  function changeTab(tab:AdminTab){
    setShowCreate(false)
    setActiveTab(tab)
    const url=new URL(window.location.href)
    if(tab==='projects')url.searchParams.delete('tab')
    else url.searchParams.set('tab',tab)
    if(url.href!==window.location.href)window.history.replaceState(null,'',url)
  }
  const [newRole, setNewRole] = useState('admin')
  const [users, setUsers] = useState<UserRow[]>([])
  const [migration,setMigration]=useState<UserRow|null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  // Create form
  const [showCreate, setShowCreate] = useState(false)
  const [newUsername, setNewUsername] = useState('')
  const [newEmail, setNewEmail] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [creating, setCreating] = useState(false)

  // Password change
  const [editingPwdId, setEditingPwdId] = useState<string | null>(null)
  const [newPwd, setNewPwd] = useState('')
  const [savingPwd, setSavingPwd] = useState(false)

  const fetchUsers = useCallback(async () => {
    try {
      const res = await authFetch('/api/users?scope=all')
      const data = await res.json()
      if (!res.ok || !data.ok) throw new Error(data.error ?? '加载用户失败')
      setUsers(data.value)
    } catch (err) { setError(err instanceof Error ? err.message : '加载用户失败') }
    finally { setLoading(false) }
  }, [])

  useEffect(() => { fetchUsers() }, [fetchUsers])

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)
    if (!newUsername.trim() || !newEmail.trim() || !newPassword) return
    setCreating(true)
    try {
      const res = await authFetch('/api/users', {
        method: 'POST',
        headers: authFetchHeaders(true),
        body: JSON.stringify({ username: newUsername.trim(), email: newEmail.trim(), password: newPassword, role: newRole }),
      })
      const data = await res.json()
      if (data.ok) {
        await fetchUsers()
        setNewUsername(''); setNewEmail(''); setNewPassword(''); setNewRole('admin')
        setShowCreate(false)
        changeTab('projects')
      } else {
        setError(data.error ?? '创建失败')
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建失败')
    } finally { setCreating(false) }
  }

  const handleDelete = async (u: UserRow) => {
    if (!confirm(`确定删除用户「${u.username}」？该操作不可恢复。`)) return
    try {
      const res = await authFetch('/api/users', {
        method: 'DELETE',
        headers: authFetchHeaders(true),
        body: JSON.stringify({ userId: u.id }),
      })
      const data = await res.json()
      if (data.ok) {
        setUsers(prev => prev.filter(x => x.id !== u.id))
      } else {
        alert(data.error ?? '删除失败')
      }
    } catch { alert('删除失败') }
  }

  const handleChangePwd = async (userId: string) => {
    if (!newPwd) { alert('密码不能为空'); return }
    setSavingPwd(true)
    try {
      const res = await authFetch('/api/users', {
        method: 'PUT',
        headers: authFetchHeaders(true),
        body: JSON.stringify({ userId, password: newPwd }),
      })
      const data = await res.json()
      if (data.ok) {
        setEditingPwdId(null); setNewPwd('')
        alert('密码已更新')
      } else {
        alert(data.error ?? '修改失败')
      }
    } catch { alert('修改失败') }
    finally { setSavingPwd(false) }
  }

  if (loading) return <div className="text-gray-500 text-sm py-4">加载中...</div>

  return (
    <section className="system-console" aria-label="超级管理员控制台">
      <div className="system-console-summary">
        <label>管理团队<select value={teamId} disabled={switching} onChange={e=>void selectTeam(e.target.value)}>
          {teams.length?teams.map(t=><option key={t.id} value={t.id}>{t.name}</option>):<option value={teamId}>{teamName}</option>}
        </select></label>
        <div><WorkspaceIcon name="folder" size={21} /><span>当前团队项目</span><strong>{projects}</strong></div>
        <div><WorkspaceIcon name="people" size={21} /><span>全站账号</span><strong>{users.length}</strong></div>
      </div>
      <div className="system-console-toolbar">
        <div role="tablist" aria-label="管理内容">
          {([{id:'projects',label:'项目管理'},{id:'users',label:'人员管理'},{id:'mail',label:'邮箱设置'}] as const).map(t=><button key={t.id} role="tab" aria-selected={activeTab===t.id} onClick={()=>changeTab(t.id)}>{t.label}</button>)}
        </div>
        {activeTab==='projects'?<button className="console-action" onClick={onProjects}>管理团队项目 <WorkspaceIcon name="right" size={15} /></button>:
        activeTab==='users'&&<button className="console-action" onClick={()=>setShowCreate(true)}><WorkspaceIcon name="plus" size={16} />新建用户</button>}
      </div>
      {error && (
        <div className="mb-4 bg-red-50 text-red-700 p-3 rounded text-sm">{error}</div>
      )}

      {showCreate && (
        <form onSubmit={handleCreate} className="mb-4 p-4 bg-white rounded-lg border border-gray-200 shadow-sm space-y-3">
          <div className="text-sm font-medium text-gray-700 mb-1">创建新用户</div>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            <input
              autoFocus
              type="text"
              placeholder="用户名" aria-label="新用户用户名" required maxLength={50}
              value={newUsername}
              onChange={e => setNewUsername(e.target.value)}
              className="border border-gray-300 rounded px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
            <input
              type="email"
              placeholder="邮箱" aria-label="新用户邮箱" required maxLength={255}
              value={newEmail}
              onChange={e => setNewEmail(e.target.value)}
              className="border border-gray-300 rounded px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
            <input
              type="password" autoComplete="new-password" required
              placeholder="密码" aria-label="新用户密码"
              value={newPassword}
              onChange={e => setNewPassword(e.target.value)}
              className="border border-gray-300 rounded px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
            <select aria-label="新用户角色" value={newRole} onChange={e => setNewRole(e.target.value)} className="border border-gray-300 rounded px-3 py-2 text-sm">
              <option value="admin">普通用户（可编辑项目）</option>
              <option value="view">只读用户</option>
            </select>
          </div>
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={creating}
              className="px-4 py-2 bg-blue-600 text-white text-sm rounded hover:bg-blue-700 disabled:opacity-50"
            >
              {creating ? '创建中...' : '创建'}
            </button>
            <button
              type="button"
              onClick={() => { setShowCreate(false); setError(null) }}
              className="px-4 py-2 bg-gray-200 text-gray-700 text-sm rounded hover:bg-gray-300"
            >
              取消
            </button>
          </div>
        </form>
      )}

      {activeTab === 'mail' ? <TeamMailSettings key={teamId}/> :
       activeTab === 'projects' ? <UserProjectAccess users={users.filter(u=>!u.disabled&&(u.team_role || u.role==='administrator'))} /> : (
      <div className="bg-white rounded-lg border border-gray-200 shadow-sm overflow-x-auto">
        <input className="console-search" type="search" aria-label="搜索全站账号" placeholder="按用户名、姓名或邮箱搜索" value={search} onChange={e=>setSearch(e.target.value)}/>
        <p className="am-caption">选择当前团队的账号，点击「账号迁移」可移交项目、转移任务或修改个人资料。</p>
        <table className="w-full text-sm">
          <thead className="bg-gray-50 border-b border-gray-200">
            <tr>
              <th className="text-left px-4 py-2.5 font-medium text-gray-600">用户名</th>
              <th className="text-left px-4 py-2.5 font-medium text-gray-600">邮箱</th>
              <th className="text-left px-4 py-2.5 font-medium text-gray-600">角色</th>
              <th className="text-left px-4 py-2.5 font-medium text-gray-600">创建时间</th>
              <th className="text-right px-4 py-2.5 font-medium text-gray-600">操作</th>
            </tr>
          </thead>
          <tbody>
            {users.filter(u=>(u.username+' '+u.email+' '+(u.displayName||'')).toLowerCase().includes(search.trim().toLowerCase())).map(u => (
              <tr key={u.id} className="border-b border-gray-100 hover:bg-gray-50">
                <td className="px-4 py-2.5 font-medium text-gray-900">{u.username}{u.displayName&&<span className="am-realname">{u.displayName}</span>}{u.pending&&<span className="enroll-badge">待激活</span>}
                  {u.firstLogin&&<span className="enroll-badge">首次登录待改密</span>}
                  {u.disabled&&<span className="am-badge">{u.mergedInto?'已合并':'已停用'}</span>}</td>
                <td className="px-4 py-2.5 text-gray-600">{u.email||'未绑定'}</td>
                <td className="px-4 py-2.5">
                  <span className={`inline-block px-2 py-0.5 rounded text-xs font-medium ${
                    u.role === 'administrator' ? 'bg-purple-100 text-purple-700'
                    : u.role === 'admin' ? 'bg-blue-100 text-blue-700'
                    : 'bg-gray-100 text-gray-600'
                  }`}>
                    {ROLE_LABELS[u.role] ?? u.role}
                  </span>
                </td>
                <td className="px-4 py-2.5 text-gray-500">
                  {new Date(u.created_at).toLocaleDateString('zh-CN')}
                </td>
                <td className="px-4 py-2.5 text-right">
                  {
                    <div className="flex items-center justify-end gap-2">
                      {editingPwdId === u.id ? (
                        <div className="flex items-center gap-1">
                          <input
                            autoFocus
                            type="password" autoComplete="new-password"
                            placeholder="新密码"
                            value={newPwd}
                            onChange={e => setNewPwd(e.target.value)}
                            onKeyDown={e => { if (e.key === 'Enter') handleChangePwd(u.id); if (e.key === 'Escape') { setEditingPwdId(null); setNewPwd('') } }}
                            className="border border-gray-300 rounded px-2 py-1 text-xs w-28 focus:outline-none focus:ring-1 focus:ring-blue-500"
                          />
                          <button
                            onClick={() => handleChangePwd(u.id)}
                            disabled={savingPwd}
                            className="text-xs text-blue-600 hover:text-blue-800 disabled:opacity-50"
                          >
                            确定
                          </button>
                          <button
                            onClick={() => { setEditingPwdId(null); setNewPwd('') }}
                            className="text-xs text-gray-500 hover:text-gray-700"
                          >
                            取消
                          </button>
                        </div>
                      ) : (
                        <>
                          {u.team_role&&!u.pending&&u.role!=='administrator'&&<button type="button" className="am-open"
                            aria-label={u.username+'的账号迁移'} onClick={()=>setMigration(u)}>{u.mergedInto?'迁移记录':'账号迁移'}</button>}
                          <button
                            disabled={u.pending||u.disabled} title={u.pending?'待激活成员需先通过邀请设置密码':undefined}
                            onClick={() => { setEditingPwdId(u.id); setNewPwd('') }}
                            className="text-xs text-blue-600 hover:text-blue-800 disabled:opacity-50"
                          >
                            改密码
                          </button>
                          {u.role !== 'administrator' && !u.disabled && <button
                            onClick={() => handleDelete(u)}
                            className="text-xs text-red-600 hover:text-red-800"
                          >
                            删除
                          </button>}
                        </>
                      )}
                    </div>
                  }
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      )}
      {migration&&<AccountMigration key={migration.id} source={migration} users={users} teamName={teamName}
        onSaved={fetchUsers} onClose={()=>setMigration(null)}/>}
    </section>
  )
}
