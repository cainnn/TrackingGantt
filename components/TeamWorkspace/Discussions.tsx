'use client'

import {useCallback,useEffect,useState} from 'react'
import Link from 'next/link'
import type {Project} from '@/types'
import {mayParticipate} from '@/lib/projectRights'
import {postTeam,teamRequest} from '@/lib/client/teamRequest'

type Thread={project_id:string; project_name:string; task_id:string|null; name:string; parent_name:string|null; unread:number; count:number}
type Comment={unread:boolean;id:string; note:string; username:string|null; own:boolean; created_at:string}
const endpoint='/api/workspace/discussions'
const threadKey=(t:Pick<Thread,'project_id'|'task_id'>)=>t.project_id+'/'+(t.task_id||'project')

export function Conversation({thread,userId,readOnly,onChange,inline=false}:{thread:Omit<Thread,'unread'|'count'>;inline?:boolean;userId:string;readOnly:boolean;onChange:()=>void}){
  const [rows,setRows]=useState<Comment[]>([]),[page,setPage]=useState(0),[revision,setRevision]=useState(0)
  const [error,setError]=useState(''),[busy,setBusy]=useState(false),[editing,setEditing]=useState<Comment|null>(null)
  const draftKey='discussion:'+userId+':'+threadKey(thread)
  const [draft,setDraft]=useState(()=>{try{return sessionStorage.getItem(draftKey)||''}catch{return ''}})
  const [replacement,setReplacement]=useState('')
  function typeDraft(value:string){
    setDraft(value)
    try{if(value)sessionStorage.setItem(draftKey,value);else sessionStorage.removeItem(draftKey)}catch{}
  }
  useEffect(()=>{
    let current=true
    const params=new URLSearchParams({project:thread.project_id,thread:thread.task_id||'',offset:String(page*50)})
    async function refresh(){
      try{
        const entries=await teamRequest<Comment[]>(endpoint+'?'+params)
        if(!current)return
        setRows(entries);setError('')
        const ids=entries.slice(0,50).filter(e=>e.unread).map(e=>e.id)
        if(ids.length){await postTeam(endpoint,{action:'read',entries:ids,projects:[thread.project_id]});if(current)onChange()}
      }catch(err){if(current)setError((err as Error).message)}
    }
    void refresh()
    const timer=window.setInterval(refresh,15000)
    return()=>{current=false;clearInterval(timer)}
  },[thread.project_id,thread.task_id,page,revision,onChange])
  async function save(action:'publish'|'edit'|'remove',entry?:Comment){
    if(busy || (action==='remove'&&!confirm('删除这条评论？')))return
    setBusy(true);setError('')
    try{
      await postTeam('/api/workspace/activity',{kind:'message',action,project:thread.project_id,task:thread.task_id,
        id:entry?.id,note:action==='edit'?replacement:draft})
      if(action==='publish'){typeDraft('');setPage(0)}
      setEditing(null);setRevision(n=>n+1);onChange()
    }catch(err){setError((err as Error).message)}finally{setBusy(false)}
  }
  return <article className="conversation">{!inline&&<header><small>{thread.project_name}{thread.parent_name&&' / '+thread.parent_name}</small><h3>{thread.name}</h3>
    <Link href={'/projects/'+thread.project_id+(thread.task_id?'?task='+thread.task_id:'')}>{thread.task_id?'打开任务':'打开项目'} ↗</Link></header>}
    {error&&<p role="alert">{error}</p>}
    {(!inline||page>0||rows.length>50)&&<div className="discussion-pages"><button disabled={rows.length<=50} onClick={()=>setPage(n=>n+1)}>更早评论</button>
      {page>0&&<button onClick={()=>setPage(n=>n-1)}>较新评论</button>}</div>}
    <ul>{rows.slice(0,50).reverse().map(r=><li key={r.id}><strong>{r.username||'已删除账号'}</strong><time>{new Date(r.created_at).toLocaleString()}</time>
      {editing?.id===r.id?<div><textarea aria-label="修改评论" maxLength={4000} value={replacement} onChange={e=>setReplacement(e.target.value)}/>
        <button disabled={busy||!replacement.trim()} onClick={()=>void save('edit',r)}>保存</button><button onClick={()=>setEditing(null)}>取消</button></div>:<p>{r.note}</p>}
      {r.own&&!readOnly&&editing?.id!==r.id&&<div><button onClick={()=>{setEditing(r);setReplacement(r.note)}}>编辑</button><button disabled={busy} onClick={()=>void save('remove',r)}>删除</button></div>}</li>)}</ul>
    {!rows.length&&!error&&<p className="workspace-empty">还没有评论</p>}
    {!readOnly&&<form onSubmit={e=>{e.preventDefault();void save('publish')}}><textarea aria-label="任务评论" placeholder="写评论，使用 @用户名 提及成员" maxLength={4000} value={draft} onChange={e=>typeDraft(e.target.value)}/>
      <button className="console-action" disabled={busy||!draft.trim()}>发送评论</button></form>}
  </article>
}

export default function Discussions({projects,userId,readOnly}:{projects:Project[];userId:string;readOnly:boolean}){
  const [scope,setScope]=useState<string[]>([]),[filter,setFilter]=useState('all'),[query,setQuery]=useState('')
  const [selected,setSelected]=useState<Thread|null>(null),[rows,setRows]=useState<Thread[]>([]),[error,setError]=useState('')
  const [page,setPage]=useState(0),[revision,setRevision]=useState(0),[loading,setLoading]=useState(true)
  useEffect(()=>{
    let current=true
    const params=new URLSearchParams({q:query,filter,offset:String(page*50)})
    scope.forEach(id=>params.append('project',id))
    async function reload(){
      try{const list=await teamRequest<Thread[]>(endpoint+'?'+params)
        if(current){setRows(list);setError('')}
      }catch(err){if(current)setError((err as Error).message)}finally{if(current)setLoading(false)}
    }
    setLoading(true)
    const wait=setTimeout(reload,150),timer=setInterval(reload,15000)
    return()=>{current=false;clearTimeout(wait);clearInterval(timer)}
  },[scope,query,filter,page,revision])
  const refresh=useCallback(()=>{setRevision(n=>n+1);window.dispatchEvent(new Event('discussion-read'))},[])
  const reset=()=>{setPage(0);setSelected(null)}
  return <section aria-label="沟通中心"><div className="resource-tools">
    <details className="scope-picker"><summary>{scope.length?'已选 '+scope.length+' 个项目':'全部项目'}</summary><div><button onClick={()=>{reset();setScope([])}}>全部项目</button>
      {projects.map(p=><label key={p.id}><input type="checkbox" checked={scope.includes(p.id)} onChange={e=>{reset();setScope(e.target.checked?[...scope,p.id]:scope.filter(id=>id!==p.id))}}/>{p.name}</label>)}</div></details>
    <input type="search" aria-label="搜索任务或评论" placeholder="搜索任务或评论" value={query} onChange={e=>{reset();setQuery(e.target.value)}}/>
    <button onClick={async()=>{try{await postTeam(endpoint,{action:'readAll',projects:scope});refresh()}catch(e){setError((e as Error).message)}}}>全部标为已读</button></div>
    <nav className="portfolio-tabs" aria-label="讨论筛选">{Object.entries({all:'全部',unread:'未读',mentions:'提及我',mine:'分配给我',created:'我创建的'}).map(([key,label])=><button key={key} aria-current={key===filter?'page':undefined} onClick={()=>{reset();setFilter(key)}}>{label}</button>)}</nav>
    {error&&<p role="alert">{error}</p>}<div className="discussion-layout"><aside aria-label="任务讨论列表">
      {rows.slice(0,50).map(t=><button className="thread-row" key={threadKey(t)} aria-pressed={!!selected&&threadKey(t)===threadKey(selected)} onClick={()=>setSelected(t)}>
        <strong>{t.name}</strong>{t.unread>0&&<b aria-label={t.unread+' 条未读'}>{t.unread}</b>}<small>{t.project_name}{t.parent_name&&' / '+t.parent_name} · {t.count} 条评论</small></button>)}
      {!rows.length&&<p className="workspace-empty">{loading?'读取中…':'没有符合条件的讨论'}</p>}
      {(page>0||rows.length>50)&&<div className="discussion-pages"><button disabled={!page} onClick={()=>setPage(n=>n-1)}>上一页</button><button disabled={rows.length<=50} onClick={()=>setPage(n=>n+1)}>下一页</button></div>}</aside>
      {selected?<Conversation key={threadKey(selected)} thread={selected} userId={userId} readOnly={readOnly||!projects.some(p=>p.id===selected.project_id&&mayParticipate(p,'message',!!selected.task_id))} onChange={refresh}/>:<div className="workspace-empty">选择任务，查看或参与讨论</div>}
    </div></section>
}
