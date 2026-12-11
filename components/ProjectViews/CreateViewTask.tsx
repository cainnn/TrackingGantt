'use client'
import { useState } from 'react'
export default function CreateViewTask({label,disabled,onCreate,onCancel}:{label:string;disabled:boolean;onCreate:(name:string)=>void;onCancel:()=>void}) {
  const [name,setName]=useState('')
  return <form className="view-create-task" onSubmit={e=>{e.preventDefault();if(name.trim()&&!disabled){onCreate(name.trim());onCancel()}}}>
    <label>{label}<input autoFocus required maxLength={255} aria-label="新任务名称" value={name} onChange={e=>setName(e.target.value)}
      onKeyDown={e=>{if(e.key==='Escape')onCancel()}}/></label>
    <button className="view-primary" disabled={disabled||!name.trim()}>添加到计划</button><button type="button" onClick={onCancel}>取消</button>
  </form>
}
