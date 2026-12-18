'use client'

import {useEffect,useRef,useState} from 'react'
import {createPortal} from 'react-dom'
import {postTeam,teamRequest} from '@/lib/client/teamRequest'
import {validViewerUsername,type ProjectViewer,type ViewerAction,type ViewerReceipt} from '@/lib/projectViewer'
import WorkspaceIcon from '../WorkspaceIcon'
import './project-viewer.css'

const endpoint='/api/team-directory/project-viewer'
const labels={create:'创建查看账号',disable:'停用账号',enable:'重新启用',reset:'重置密码'}
const warnings={
  disable:'停用后该账号将立即失去访问权限，所有已登录会话都会失效。',
  enable:'重新启用会生成新的随机密码，原密码无法再使用。',
  reset:'原密码和已登录会话将立即失效。请将新密码交给需要查看项目的人。',
}

export default function ProjectViewerDialog({project,projectName,onClose}:{
  project:string;projectName:string;onClose:()=>void
}){
  const dialog=useRef<HTMLDialogElement>(null)
  const [viewer,setViewer]=useState<ProjectViewer|null>()
  const [refresh,reload]=useState(0)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [name,setName]=useState('')
  const [password,setPassword]=useState('')
  const [copied,setCopied]=useState(false)
  const [confirmation,confirm]=useState<Exclude<ViewerAction,'create'>|null>(null)
  const [notice,setNotice]=useState('')
  useEffect(()=>{
    const el=dialog.current!
    el.showModal()
    return ()=>el.close()
  },[])
  useEffect(()=>{
    const controller=new AbortController()
    setError('');setViewer(undefined);confirm(null);setNotice('');setPassword('')
    teamRequest<ProjectViewer|null>(endpoint+'?project='+encodeURIComponent(project),{cache:'no-store',signal:controller.signal})
      .then(value=>{if(!controller.signal.aborted)setViewer(value)})
      .catch(e=>{if(!controller.signal.aborted)setError(e.message)})
    return ()=>controller.abort()
  },[project,refresh])
  const loginUrl=typeof window!=='undefined'?window.location.origin+'/login':''
  async function change(action:ViewerAction){
    if(busy||viewer===undefined)return
    if(action==='create'&&!validViewerUsername(name.trim())){
      setError('请输入 2 至 50 个字符的登录名，首位使用汉字、字母或数字。')
      return
    }
    setBusy(true);setError('');setNotice('');setCopied(false)
    try{
      const result=await postTeam<ViewerReceipt>(endpoint,{action,project,
        ...(action==='create'?{username:name.trim()}:{revision:viewer?.revision})})
      setViewer(result.viewer);setPassword(result.password??'');confirm(null)
      setNotice(action==='disable'?'账号已停用，原有登录已失效。':action==='create'?'查看账号已创建。':'新密码已生效。')
    }catch(e){setError((e as Error).message)}
    finally{setBusy(false)}
  }
  async function copy(){
    if(!viewer||!password)return
    try{
      await navigator.clipboard.writeText([projectName,loginUrl,'登录名　'+viewer.username,'密码　'+password].join('\n'))
      setCopied(true);setError('')
    }catch{setError('无法访问剪贴板，请选中登录信息手动复制。')}
  }
  const waiting=viewer===undefined
  return createPortal(<dialog ref={dialog} className="pv-dialog" aria-labelledby="pv-title"
    onCancel={e=>{e.preventDefault();if(!busy)onClose()}}>
    <header><span><WorkspaceIcon name="eye" size={20}/></span>
      <h2 id="pv-title">项目查看账号</h2>
      <button className="pv-close" onClick={onClose} disabled={busy} aria-label="关闭查看账号"><WorkspaceIcon name="close"/></button>
    </header>
    <div className="pv-content">
      <div className="pv-project"><WorkspaceIcon name="project" size={17}/><strong>{projectName}</strong></div>
      <p className="pv-hint">登录后直接打开本项目，可查看全部任务、进度和仪表盘。账号只读，不能作为任务负责人，也不计入工作负载。</p>
      {waiting&&!error&&<p role="status">正在读取账号…</p>}
      {viewer===null&&<form id="pv-create" onSubmit={e=>{e.preventDefault();void change('create')}}>
        <label htmlFor="pv-login">登录名</label>
        <input autoComplete="off" autoCapitalize="none" spellCheck={false} disabled={busy} id="pv-login"
          placeholder="例如 project_view" value={name} maxLength={50} required
          onChange={e=>{setName(e.target.value);setError('')}}/>
        <small>每个项目可创建一个查看账号。系统将生成随机密码，仅显示一次。</small>
      </form>}
      {viewer&&<>
        <div className="pv-account">
          <div><span>登录名</span><b>{viewer.username}</b>
            <span className="pv-state" data-disabled={viewer.disabled}>{viewer.disabled?'已停用':'已启用'}</span></div>
          {password?<><div><span>登录地址</span><code>{loginUrl}</code></div>
            <div><span>密码</span><code className="pv-secret">{password}</code></div></>:
            <div><span>最近登录</span><span>{viewer.lastLogin??'尚未登录'}</span></div>}
        </div>
        {notice&&<p role="status" className="pv-notice">{notice}{password?'请保存登录信息并妥善转交，关闭后无法再查看密码。':''}</p>}
        {confirmation&&<p role="alert" className="pv-confirm">{warnings[confirmation]}</p>}
      </>}
      {error&&<div role="alert" className="pv-error">{error}{!password&&<button disabled={busy} onClick={()=>reload(n=>n+1)}>刷新</button>}</div>}
    </div>
    <footer>
      {waiting?<button onClick={onClose}>关闭</button>:!viewer?<><button disabled={busy} onClick={onClose}>取消</button>
        <button type="submit" form="pv-create" className="pv-primary" disabled={busy||!name.trim()}>{busy?'创建中…':labels.create}</button></>:
        password?<><button onClick={copy}>{copied?'已复制':'复制登录信息'}</button><button className="pv-primary" onClick={onClose}>完成</button></>:
        confirmation?<><button disabled={busy} onClick={()=>confirm(null)}>取消</button>
          <button disabled={busy} className={confirmation==='disable'?'pv-danger':'pv-primary'} onClick={()=>change(confirmation)}>{busy?'处理中…':'确认'+labels[confirmation]}</button></>:
        viewer.disabled?<><button onClick={onClose}>关闭</button><button className="pv-primary" onClick={()=>confirm('enable')}>{labels.enable}</button></>:
        <><button className="pv-disable" onClick={()=>confirm('disable')}>{labels.disable}</button>
          <button onClick={()=>confirm('reset')}>{labels.reset}</button><button className="pv-primary" onClick={onClose}>完成</button></>}
    </footer>
  </dialog>,document.body)
}
