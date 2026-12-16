'use client'
import { useEffect, useRef, useState } from 'react'
import WorkspaceIcon from '../WorkspaceIcon'

// The group footer keeps its unfinished name outside the plan. Enter adds
// another row of the same type, while clicking the checkmark ends entry.
export default function ListAddRow({label,kind,add}:{
  label:string
  kind:'task'|'milestone'|'both'
  add:(name:string,milestone:boolean)=>void
}) {
  const [milestone,setKind]=useState<boolean|null>(null)
  const [name,setName]=useState('')
  const input=useRef<HTMLInputElement>(null)
  const root=useRef<HTMLDivElement>(null)
  const show=()=>input.current?.scrollIntoView({block:'nearest',inline:'nearest'})
  useEffect(()=>{ if (milestone!=null) { input.current?.focus({preventScroll:true}); show() } },[milestone])
  const finish=()=>{
    const selector=milestone?'[data-new=milestone]':'[data-new=task]'
    setKind(null)
    setName('')
    requestAnimationFrame(()=>root.current?.querySelector<HTMLButtonElement>(selector)?.focus({preventScroll:true}))
  }
  const submit=(again:boolean)=>{
    if(milestone===null || !name.trim())return
    add(name.trim(),milestone)
    if(again){setName('');requestAnimationFrame(show)}
    else finish()
  }
  const what=milestone?'里程碑':'任务'
  return <div className="list-quick-add" role="group" aria-label={label+'末尾新增'} ref={root}>
    {milestone==null?<>
      {kind!=='milestone'&&<button type="button" data-new="task" onClick={()=>setKind(false)}>
        <WorkspaceIcon name="plus" size={14}/>添加任务</button>}
      {kind==='both'&&<span aria-hidden="true"/>}
      {kind!=='task'&&<button type="button" data-new="milestone" onClick={()=>setKind(true)}>
        {kind==='milestone'&&<WorkspaceIcon name="plus" size={14}/>}添加里程碑</button>}
    </>:<form onSubmit={e=>{e.preventDefault();submit(false)}} onKeyDown={e=>{
      e.stopPropagation()
      if(e.nativeEvent.isComposing||e.keyCode===229)return
      if(e.key==='Escape'){e.preventDefault();finish()}
      if(e.key==='Enter'&&e.target===input.current) {
        e.preventDefault()
        if(name.trim())submit(true)
        else finish()
      }
    }}>
      <input ref={input} value={name} onChange={e=>setName(e.target.value)} maxLength={255} autoComplete="off"
        aria-label={label+' · '+what+'名称'} placeholder={what+'名称'} title="回车连续添加，留空回车或按 Esc 结束"/>
      <button type="submit" disabled={!name.trim()} aria-label={'确认添加'+what}><WorkspaceIcon name="check" size={15}/></button>
      <button type="button" aria-label="取消新增" onClick={finish}><WorkspaceIcon name="close" size={15}/></button>
    </form>}
  </div>
}
