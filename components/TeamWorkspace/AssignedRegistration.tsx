'use client'

import {useEffect,useRef,useState} from 'react'
import {createPortal} from 'react-dom'
import {postTeam} from '@/lib/client/teamRequest'
import {suggestedRow,type RegistrationPreview,type RegistrationReceipt} from '@/lib/assignedRegistration'
import WorkspaceIcon from '../WorkspaceIcon'
import './assigned-registration.css'

const api='/api/team-directory/assigned'
type Props={project:string;onClose:()=>void;onChanged:()=>void}

export default function AssignedRegistration({project,onClose,onChanged}:Props){
  const dialog=useRef<HTMLDialogElement>(null)
  const list=useRef<HTMLDivElement>(null)
  const [revision,refresh]=useState(0)
  const [preview,setPreview]=useState<RegistrationPreview|null>(null)
  const [selection,setSelection]=useState<Set<string>>(new Set())
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [receipt,setReceipt]=useState<RegistrationReceipt|null>(null)
  const [copied,setCopied]=useState(false)
  useEffect(()=>{
    const el=dialog.current!
    el.showModal()
    return ()=>el.close()
  },[])
  useEffect(()=>{
    let canceled=false
    setError('');setPreview(null);setSelection(new Set())
    postTeam<RegistrationPreview>(api,{action:'preview',project}).then(data=>{
      if(canceled)return
      setPreview(data)
      setSelection(new Set(data.rows.filter(suggestedRow).map(row=>row.name)))
    }).catch(e=>{if(!canceled)setError(e.message)})
    return ()=>{canceled=true}
  },[project,revision])
  const all=receipt?.rows??preview?.rows??[]
  const rows=all.filter(r=>r.action!=='skip')
  const skipped=all.filter(r=>r.action==='skip')
  const suggested=rows.filter(suggestedRow)
  const checked=rows.filter(r=>selection.has(r.name))
  const created=checked.filter(r=>r.action==='create').length
  const taskCount=checked.reduce((n,r)=>n+r.tasks,0)
  const exceeds=preview?.availableSeats!=null&&created>preview.availableSeats
  async function submit(){
    if(!preview||busy||!checked.length||receipt||exceeds)return
    setError('');setBusy(true)
    try{
      const result=await postTeam<RegistrationReceipt>(api,{action:'apply',project,proof:preview.proof,names:checked.map(r=>r.name)})
      setReceipt(result)
      list.current?.scrollTo({top:0})
      onChanged()
    }catch(e){setError((e as Error).message)}finally{setBusy(false)}
  }
  async function copy(){
    if(!receipt)return
    try{
      const lines=receipt.rows.map(r=>[r.name,r.username,r.tasks,r.action==='create'?'使用初始密码':'沿用原密码'].join('\t'))
      await navigator.clipboard.writeText(['姓名\t用户名\t任务数\t登录方式',...lines].join('\n'))
      setCopied(true);setError('')
    }catch{setError('复制失败，请直接选择列表中的用户名。')}
  }
  return createPortal(<dialog ref={dialog} className="assigned-registration" aria-labelledby="ar-title"
    onCancel={e=>{e.preventDefault();if(!busy)onClose()}}>
    <header><h2 id="ar-title">{receipt?'任务成员已关联':'从任务注册成员'}</h2>
      <button type="button" disabled={busy} onClick={onClose} aria-label="关闭成员注册"><WorkspaceIcon name="close" size={18}/></button>
    </header>
    {preview&&<section className="ar-summary">
      <div className="ar-totals" role="status">
        <span>新建账号 <b>{receipt?.created??created}</b></span>
        <span>复用账号 <b>{receipt?.reused??checked.length-created}</b></span>
        <span>关联任务 <b>{receipt?.linked??taskCount}</b></span>
      </div>
      <p>{receipt?'新成员可用初始密码直接登录，在「账户设置」自行修改。已有账号沿用原密码和原项目权限。':
        '按已保存的末级任务去重。新成员可查看全部任务，仅能在本人任务上协作，已有成员的密码和权限不变。'}</p>
      {!receipt&&rows.some(r=>r.action==='confirm')&&<p className="ar-warn">仅拼音相同的账号未预选，确认是同一人后再勾选。</p>}
    </section>}
    <div className="ar-list" ref={list}>
      {!preview&&!error&&<p className="ar-empty" role="status">正在核对任务分配和工作区成员…</p>}
      {preview&&!rows.length&&<p className="ar-empty">没有可自动关联的任务成员</p>}
      {!!rows.length&&<>
        <div className="ar-row ar-heading">
          <span>任务负责人</span><span>登录用户名</span><span>任务数</span><span>处理方式</span>
        </div>
        {rows.map(row=><label key={row.name} className="ar-row" data-kind={row.action}>
          <span className="ar-person">{!receipt&&<input type="checkbox" aria-label={'关联'+row.name} disabled={busy}
            checked={selection.has(row.name)} onChange={e=>{
              const next=new Set(selection)
              if(e.target.checked)next.add(row.name);else next.delete(row.name)
              setSelection(next)
            }}/>}<strong>{row.name}</strong></span>
          <span className="ar-login">{row.username}</span>
          <span className="ar-count">{row.tasks}<i> 项任务</i></span>
          <span className="ar-reason">{receipt?(row.action==='create'?'已注册 · 可直接登录':'已关联 · 沿用原账号'):row.reason}</span>
        </label>)}
      </>}
      {!!skipped.length&&<details><summary>保留原名称 · {skipped.length} 个名称，{skipped.reduce((n,r)=>n+r.tasks,0)} 项任务</summary>
        {skipped.map(r=><div className="ar-skip" key={r.name}><span>{r.name} · {r.tasks} 项</span><span>{r.reason}</span></div>)}
      </details>}
    </div>
    {(error||exceeds)&&<p className="ar-error" role="alert">{error||'可用席位仅剩 '+preview?.availableSeats+' 个，请减少新建账号数量。'}</p>}
    <footer>
      {receipt?<><button onClick={copy}>{copied?'已复制':'复制账号清单'}</button><button className="ar-action" onClick={onClose}>完成</button></>:<>
        {!!rows.length&&<button type="button" className="ar-link" disabled={busy} onClick={()=>{
          setSelection(selection.size?new Set():new Set(suggested.map(r=>r.name)))
        }}>{selection.size?'清空选择':'选择推荐项'}</button>}
        <button type="button" disabled={busy} onClick={()=>refresh(n=>n+1)}>刷新</button>
        <button type="button" disabled={!preview||busy||!checked.length||exceeds} className="ar-action" onClick={submit}>
          {busy?'正在关联…':'确认关联 '+checked.length+' 人'}
        </button></>}
    </footer>
  </dialog>,document.body)
}
