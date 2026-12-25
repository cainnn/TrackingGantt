'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { teamRequest } from '@/lib/client/teamRequest'
import { parseTaskNumber } from '@/lib/taskOutline'
import type { PersonalLocation } from '@/lib/personalTaskPlacement'
import { relationCodes, relationNames, type PersonalLink, type PersonalOptions, type PersonalRules } from '@/lib/personalTaskConditions'
import { CONSTRAINT_TYPES } from './GanttChart/constants'
import WorkspaceIcon from './WorkspaceIcon'
import './personal-task-rules.css'

type Direction=PersonalLink['direction']
type Picker=Direction|'parent'
const labels={pred:'前置任务',succ:'后续任务',parent:'父任务'}
interface Props {
  projectId:string
  rules:PersonalRules
  onChange:(rules:PersonalRules)=>void
  options:PersonalOptions|null
  onLoad:(options:PersonalOptions)=>void
  picker:Picker|null
  onPick:(picker:Picker|null)=>void
  location:PersonalLocation
  onPlace:(location:PersonalLocation)=>void
}

const short=(date:string|null)=>date?.slice(0,16).replace('T',' ')||'未设置'

export default function PersonalTaskRules({projectId,rules,onChange,options,onLoad,picker,onPick,location,onPlace}:Props) {
  const [query,setQuery]=useState('')
  const [error,setError]=useState('')
  const [retry,setRetry]=useState(0)
  const [dates,setDates]=useState(false)
  const [limit,setLimit]=useState(30)
  const input=useRef<HTMLInputElement>(null)
  const {links,constraintType,constraintDate,deadline}=rules
  const {parent,anchor,side}=location
  const targets=useMemo(()=>new Map(options?.tasks.map(t=>[t.id,t])),[options])
  const choices=useMemo(()=>{
    if(!picker)return []
    const skip=new Set(links.map(d=>d.taskId))
    if(parent && picker!=='parent')skip.add(parent.id)
    const q=query.trim().normalize('NFKC').toLocaleLowerCase()
    const number=parseTaskNumber(q)
    const source=picker==='parent'?options?.parents:options?.tasks
    const found=(source??[]).filter(t=>!skip.has(t.id) && (!q ||
      t.number.startsWith(number??q) || t.name.toLocaleLowerCase().includes(q) || ('code' in t && t.code?.toLocaleLowerCase()===q)))
    const exact=found.findIndex(t=>t.number===number)
    if(exact>0) found.unshift(...found.splice(exact,1))
    return found
  },[options,query,links,picker,parent])

  useEffect(()=>{
    if (!picker || options) return
    const controller=new AbortController()
    teamRequest<PersonalOptions>('/api/projects/'+projectId+'/personal-tasks',{signal:controller.signal})
      .then(value=>{if(!controller.signal.aborted)onLoad(value)})
      .catch(e=>{if(!controller.signal.aborted)setError(e.message)})
    return ()=>controller.abort()
  },[picker,options,projectId,retry,onLoad])

  useEffect(()=>{
    if(picker)input.current?.focus()
  },[picker])
  function open(direction:Picker|null) {
    setQuery('');setError('');setLimit(30)
    onPick(picker===direction?null:direction)
  }
  function add(taskId:string) {
    if(!picker) return
    if(picker==='parent') {
      const choice=options?.parents?.find(t=>t.id===taskId)??null
      if(choice?.id!==parent?.id)onPlace({parent:choice})
    } else onChange({...rules,links:[...links,{taskId,direction:picker,type:2,lag:0}]})
    open(null)
  }
  function update(link:PersonalLink,patch?:Partial<PersonalLink>) {
    onChange({...rules,links:patch?links.map(item=>item===link?{...item,...patch}:item):links.filter(item=>item!==link)})
  }
  const search=picker&&<div className="personal-picker" onKeyDown={e=>{
      if(e.key==='Escape'){e.preventDefault();e.stopPropagation();open(null)}
    }}>
      <div className="personal-picker-search">
        <input type="search" ref={input} aria-label={'搜索'+labels[picker]} value={query}
          placeholder={labels[picker]+'名称或编号，如 15.5'} onChange={e=>{setQuery(e.target.value);setLimit(30)}}
          onKeyDown={e=>{
            if(e.key!=='Enter'||e.nativeEvent.isComposing)return
            e.preventDefault()
            if(choices.length===1 || (choices.length && choices[0].number===parseTaskNumber(query)))add(choices[0].id)
          }}/>
        <button type="button" onClick={()=>open(null)}>取消</button>
      </div>
      {picker==='parent'&&!query&&<button type="button" className="personal-root" onClick={()=>add('')}>无父任务（项目顶层）</button>}
      {error?<div role="alert">{error} <button type="button" onClick={()=>{setError('');setRetry(n=>n+1)}}>重试</button></div>
        :!options?<p role="status">正在读取项目任务…</p>
        :!choices.length?<p role="status">{query?'没有匹配的任务，请检查名称或编号。':picker==='parent'?'当前项目暂无可用的父任务。':'当前项目暂无可关联的末级任务或里程碑。'}</p>
        :<div className="personal-candidates" role="group" aria-label={'选择'+labels[picker]}>
          {choices.slice(0,limit).map(t=><button type="button" key={t.id} data-candidate={t.id} onClick={()=>add(t.id)}>
            <span><b>{t.number}</b> {t.name}</span>
            {'summary' in t?<small>{t.summary?'任务组':'普通任务 · 添加后转为任务组'}</small>
              :<small>{short(t.start)} 至 {short(t.end)}</small>}
          </button>)}
          {choices.length>limit&&<button type="button" onClick={()=>setLimit(limit+30)}>显示更多任务</button>}
        </div>}
    </div>
  return <section className="personal-rules" aria-label="父任务与排期条件">
    <div className="personal-location">
      <div>父任务
        <button type="button" aria-label="选择父任务" data-choose="parent" aria-expanded={picker==='parent'}
          onClick={()=>open('parent')}>
          <span title={parent?.name}>{parent?parent.number+' '+parent.name:'无父任务（项目顶层）'}</span>
          <span aria-hidden="true">⌄</span>
        </button>
      </div>
      {anchor&&<label>插入位置<select name="insertSide" value={side} title={anchor.name}
        onChange={e=>onPlace({...location,side:e.target.value==='end'?'end':e.target.value==='before'?'before':'after'})}>
        <option value="after">在 {anchor.number} 下方</option>
        <option value="before">在 {anchor.number} 上方</option>
        <option value="end">{parent?'分组':'项目'}末尾</option>
      </select></label>}
    </div>
    {picker==='parent'&&search}
    {parent&&!parent.summary&&<small>添加子任务后，「{parent.name}」将成为任务组，起止时间由子任务汇总。</small>}
    <div className="personal-rule-tools">
      {(['pred','succ'] as const).map(dir=><button type="button" key={dir} data-choose={dir} aria-expanded={picker===dir}
        onClick={()=>open(dir)}><WorkspaceIcon name="plus" size={14}/>{labels[dir]}</button>)}
      <button type="button" className="personal-date-toggle" aria-expanded={dates} onClick={()=>setDates(!dates)}>
        日期限制{(constraintDate||deadline)?' · 已设':''}<span aria-hidden="true">{dates?'▴':'▾'}</span>
      </button>
    </div>
    {picker!=='parent'&&search}
    {!!links.length&&<div className="personal-links">
      {links.map(link=>{
        const t=targets.get(link.taskId)
        const title=labels[link.direction]+' '+(t?.number??'')+' '+(t?.name??'')
        return <div key={link.taskId} className="personal-link" data-link={link.direction}>
          <div className="personal-link-name">
            <b>{link.direction==='pred'?'前置':'后续'}</b>
            <span title={title}>{t?.number} {t?.name}</span>
            <button type="button" aria-label={'移除'+title} onClick={()=>update(link)}>移除</button>
          </div>
          <div className="personal-link-options">
            <select aria-label={title+'依赖类型'} value={link.type}
              onChange={e=>update(link,{type:Number(e.target.value)})}>
              {[2,0,3,1].map(type=><option key={type} value={type}>{relationCodes[type]} {relationNames[type]}</option>)}
            </select>
            <label>间隔<input type="number" name="lagHours" aria-label={title+'间隔（小时）'} required step="1"
              value={Number.isFinite(link.lag)?link.lag/60:''} onFocus={e=>e.currentTarget.select()}
              onChange={e=>update(link,{lag:e.target.valueAsNumber*60})}/>小时</label>
          </div>
        </div>
      })}
      <small>间隔填正数表示延后，负数表示提前。已有任务的排期保持不变。</small>
    </div>}
    {dates&&<div className="personal-limits">
      <label>限制类型<select value={constraintType} name="constraintType" onChange={e=>{
        const value=e.target.value
        onChange({...rules,constraintType:value,constraintDate:value==='asap'?null:constraintDate})
      }}>
        <option value="asap">无日期限制</option>
        {CONSTRAINT_TYPES.filter(c=>c.needsDate).map(c=><option key={c.value} value={c.value}>{c.label}</option>)}
      </select></label>
      {constraintType!=='asap'&&<label>限制时间（整点）<input type="datetime-local" name="constraintDate"
        step={3600} required value={constraintDate??''} onChange={e=>onChange({...rules,constraintDate:e.target.value||null})}/></label>}
      <label>截止时间（仅提醒）<input type="datetime-local" name="deadline" step={3600} value={deadline??''}
        onChange={e=>onChange({...rules,deadline:e.target.value||null})}/></label>
    </div>}
    {(!!links.length||constraintType!=='asap')&&<label className="personal-fit">
      <input type="checkbox" name="fit" checked={rules.fit} onChange={e=>onChange({...rules,fit:e.target.checked})}/>
      按关联任务和日期限制推算起止时间
    </label>}
  </section>
}
