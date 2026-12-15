'use client'
import {useRef,useState} from 'react'
import WorkspaceIcon from '../WorkspaceIcon'

export interface LoadChoice {id:string; label:string; note?:string}
export type LoadSelection=string[]|null

export default function WorkloadFilter({title,choices,value,onChange,kind}:{
  title:string;choices:LoadChoice[];value:LoadSelection;onChange:(ids:LoadSelection)=>void;kind:'project'|'member'
}){
  const button=useRef<HTMLButtonElement>(null)
  const dialog=useRef<HTMLDialogElement>(null)
  const [query,setQuery]=useState('')
  const [draft,setDraft]=useState<LoadSelection>(null)
  const matches=choices.filter(c=>(c.label+' '+(c.note??'')).toLowerCase().includes(query.toLowerCase().trim()))
  const all=choices.map(c=>c.id)
  const current=new Set(draft??all)
  const label=value===null?title:value.length===1?choices.find(c=>c.id===value[0])?.label??'已选 1 项':
    (kind==='member'?'人员与资源':'项目')+' · '+value.length
  const prompt=kind==='member'?'筛选人员与资源':'筛选项目'
  function open(){
    setQuery('');setDraft(value)
    const node=dialog.current!,rect=button.current!.getBoundingClientRect()
    node.style.setProperty('--wl-x',Math.max(12,Math.min(rect.left,window.innerWidth-372))+'px')
    node.style.setProperty('--wl-y',Math.max(12,Math.min(rect.bottom+6,window.innerHeight-435))+'px')
    node.showModal()
    node.querySelector('input')?.focus()
  }
  return <>
    <button ref={button} type="button" aria-label={prompt} title={label} aria-haspopup="dialog"
      className={'wl-filter-trigger'+(value!==null?' is-set':'')} onClick={open}>
      <WorkspaceIcon name={kind==='project'?'folder':'people'} size={16}/>
      <span>{label}</span><i aria-hidden="true"/>
    </button>
    <dialog ref={dialog} className="wl-filter-menu" aria-label={prompt}
      onClick={e=>{if(e.target===dialog.current)dialog.current.close()}}>
      <div>
        <header><strong>{prompt}</strong>
          <button type="button" className="wl-link" onClick={()=>setDraft(null)}>全选</button>
          <button type="button" className="wl-link" onClick={()=>setDraft([])}>清空</button>
        </header>
        <input type="search" aria-label={kind==='project'?'搜索项目':'筛选列表搜索'} placeholder={kind==='project'?'搜索项目名称':'搜索姓名或资源'} value={query} onChange={e=>setQuery(e.target.value)}/>
        <div className="wl-options">
          {matches.map(c=><label key={c.id}>
            <input type="checkbox" value={c.id} checked={current.has(c.id)} aria-label={c.label}
              onChange={e=>{
                if(e.target.checked)current.add(c.id);else current.delete(c.id)
                setDraft([...current])
              }}/>
            <span>{c.label}{c.note&&<small>{c.note}</small>}</span>
          </label>)}
          {!matches.length&&<p>没有匹配项</p>}
        </div>
        <footer><span>已选 {current.size} 项</span>
          <button type="button" onClick={()=>dialog.current?.close()}>取消</button>
          <button type="button" className="wl-primary" disabled={!current.size} onClick={()=>{
            onChange(draft===null||all.every(id=>current.has(id))?null:[...current]);dialog.current?.close()
          }}>应用</button></footer>
      </div>
    </dialog>
  </>
}
