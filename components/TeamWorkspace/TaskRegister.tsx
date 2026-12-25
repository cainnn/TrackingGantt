'use client'
import { useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import type { TaskMeta } from '@/lib/projectWorkspace'
import { LIST_STAGES } from '@/lib/projectTaskList'
import { getNowYmdHm } from '@/lib/statusDatePolicy'
import { assignmentRows, arrangeAssignments, assignmentGroups, assignmentSorts, type GroupBy, type SortBy,
  type RegisterProject, type RegisterTask } from '@/lib/assignmentRegister'
import { exportWorkspaceTable } from '@/lib/client/exportWorkspaceTable'
import { useAppSelector } from '@/store/hooks'
import WorkspaceIcon from '../WorkspaceIcon'
import TaskOwnerLabel from '../TaskOwnerLabel'
import AssignedDurationDialog from '../AssignedDurationDialog'
import './task-register.css'

interface Props {
  projects:RegisterProject[]
  tasks:RegisterTask[]
  meta:Record<string,TaskMeta>
  personal?:boolean
  createdId?:string
  onCreate?:()=>void
  onShowAllProjects?:()=>void
  refresh:()=>void
}
const size=50
const options={incomplete:'未完成任务',all:'全部状态',finished:'已完成及已关闭',...LIST_STAGES}

export default function TaskRegister({projects,tasks,meta,personal=false,createdId,onCreate,onShowAllProjects,refresh}:Props) {
  const user=useAppSelector(s=>s.auth.user)
  const now=getNowYmdHm()
  const items=useMemo(()=>assignmentRows(tasks,projects,meta,user?.id??'',!!user&&user.role!=='view',now),
    [tasks,projects,meta,user,now])
  // A status cutoff can complete an assignment before its assignee first opens it.
  const [selectedState,setState]=useState('')
  const state=selectedState||(personal&&!items.some(row=>row.p.progress_mode==='auto')?'incomplete':'all')
  const [search,setSearch]=useState(''),[milestones,setMilestones]=useState(false),[overdue,setOverdue]=useState(false)
  const [group,setGroup]=useState<GroupBy>('project'),[sort,setSort]=useState<SortBy>('start')
  const [reverse,setReverse]=useState(false),[page,setPage]=useState(0)
  const [editing,setEditing]=useState(''),[notice,setNotice]=useState('')
  const [folded,setFolded]=useState<string[]>([])
  const active=items.find(r=>r.t.id===editing&&r.adjustable)
  const found=useMemo(()=>items.filter(r=>{
    if (milestones&&!r.t.is_milestone || overdue&&!r.overdue) return false
    return [r.t.name,r.p.name,r.assignee,r.t.task_code,r.t.outline].join(' ').toLowerCase().includes(search.trim().toLowerCase())
  }),[items,milestones,overdue,search])
  const finished=found.filter(r=>r.finished).length
  const rows=useMemo(()=>arrangeAssignments(found.filter(r=>state==='all'||(state==='incomplete'?!r.finished:
    state==='finished'?r.finished:r.stage===state)),group,sort,reverse),[found,state,group,sort,reverse])
  const current=Math.min(page,Math.max(0,Math.ceil(rows.length/size)-1))
  const revealed=useRef('')
  useEffect(()=>{
    if(!createdId || revealed.current===createdId || !items.some(item=>item.t.id===createdId)) return
    const index=rows.findIndex(row=>row.t.id===createdId)
    if(index<0){
      setSearch('');setState('all');setMilestones(false);setOverdue(false)
      return
    }
    revealed.current=createdId
    setPage(Math.floor(index/size))
    setFolded(keys=>keys.filter(key=>key!==rows[index].groupKey))
    const frame=requestAnimationFrame(()=>document.querySelector('[data-register-task="'+createdId+'"]')?.scrollIntoView({block:'nearest'}))
    return ()=>cancelAnimationFrame(frame)
  },[createdId,items,rows])
  const fields=['任务名称','项目','已分配','开始日期','结束日期','计划工期','状态','完成比例（%）']
  function status(key:string) {setState(key);setPage(0);setFolded([])}
  function changeOrder(key:SortBy) {
    setReverse(sort===key&&!reverse);setSort(key);setPage(0)
    if (group==='wbs') setGroup('project')
  }
  function header(key:SortBy) {
    const selected=sort===key&&group!=='wbs'
    return <th scope="col" aria-sort={selected?reverse?'descending':'ascending':'none'}>
      <button type="button" onClick={()=>changeOrder(key)}>{assignmentSorts[key]}{selected&&(reverse?' ↓':' ↑')}</button></th>
  }
  const quick=[['all',personal?'全部分配':'全部任务',found.length],['incomplete','未完成',found.length-finished],['finished','已完成',finished]] as const
  const clear=()=>{setSearch('');status('all');setMilestones(false);setOverdue(false)}
  return <section className="task-register" aria-label={personal?'分配给我的任务':'可访问任务列表'}>
    <div className="register-heading">
      <nav aria-label="完成情况">{quick.map(([key,title,count])=><button key={key} type="button"
        aria-pressed={state===key} onClick={()=>status(key)}>{title} <b>{count}</b></button>)}</nav>
      <button type="button" disabled={!rows.length} onClick={()=>void exportWorkspaceTable('任务列表',
        group==='wbs'?['WBS',...fields]:fields,rows.map(r=>[...(group==='wbs'?[r.t.outline??'']:[]),
        r.t.name,r.p.name,r.assignee,r.start,r.end,r.duration,r.label,r.progress]))}>导出 Excel</button>
    </div>
    <div className="resource-tools">
      <input type="search" aria-label="搜索任务" placeholder="任务、项目、编号或成员" value={search}
        onChange={e=>{setSearch(e.target.value);setPage(0);setFolded([])}}/>
      <select aria-label="任务状态" value={state} onChange={e=>status(e.target.value)}>
        {Object.entries(options).map(([key,v])=><option key={key} value={key}>{v}</option>)}</select>
      <select aria-label="任务分组" value={group} onChange={e=>{setGroup(e.target.value as GroupBy);setPage(0);setFolded([])}}>
        {Object.entries(assignmentGroups).map(([key,v])=><option key={key} value={key}>{v}</option>)}</select>
      {group!=='wbs'&&<div className="register-sort"><select aria-label="任务排序" value={sort}
        onChange={e=>changeOrder(e.target.value as SortBy)}>
        {Object.entries(assignmentSorts).map(([key,v])=><option key={key} value={key}>{v}</option>)}</select>
        <button type="button" aria-label={reverse?'改为升序':'改为降序'} onClick={()=>changeOrder(sort)}>{reverse?'↓':'↑'}</button></div>}
      <label><input type="checkbox" checked={milestones} onChange={e=>{setMilestones(e.target.checked);setPage(0)}}/> 仅里程碑</label>
      <label><input type="checkbox" checked={overdue} onChange={e=>{setOverdue(e.target.checked);setPage(0)}}/> 仅逾期</label>
      <button type="button" onClick={clear}>清除筛选</button>
      <span>{rows.length} 项任务</span>
    </div>
    {notice&&<p className="register-notice" role="status">{notice}<button type="button" onClick={()=>setNotice('')}>关闭</button></p>}
    {rows.length>0&&<div className="load-table-scroll"><table className="workspace-table"><thead><tr>
      {header('name')}{header('project')}{header('person')}{header('start')}{header('end')}<th>计划工期</th>{header('stage')}{header('progress')}
    </tr></thead><tbody>{rows.slice(current*size,current*size+size).flatMap((r,i)=>{
      const {t,p,groupKey:key}=r, foldedGroup=folded.includes(key)
      const row=[]
      if (group!=='flat' && (!i || rows[current*size+i-1].groupKey!==key)) row.push(
        <tr className="register-group" key={'group:'+key}><th colSpan={8}>
          <button type="button" aria-expanded={!foldedGroup} onClick={()=>setFolded(foldedGroup?folded.filter(v=>v!==key):[...folded,key])}>
            <span aria-hidden="true">{foldedGroup?'▸':'▾'}</span> {r.groupName} <b>{r.groupCount}</b>
          </button>
          {(group==='project'||group==='wbs')&&p.progress_mode==='auto'&&
            <small>状态{r.hourly?'时间':'日期'} {r.cutoff?.slice(0,16).replace('T',' ')||'未设置'}</small>}
        </th></tr>)
      if (!foldedGroup) row.push(<tr key={t.id} data-register-task={t.id} data-created={t.id===createdId||undefined} data-overdue={r.overdue||undefined}>
        <td className="register-title"><Link href={'/projects/'+p.id+'?task='+t.id}>
          {group==='wbs'&&<b>{t.outline} </b>}{t.is_milestone?'◇ ':''}{t.name}</Link>{r.overdue&&<em>逾期</em>}</td>
        <td className="register-project">{p.name}</td>
        <td className="register-person"><TaskOwnerLabel names={r.assignee==='未分配'?'':r.assignee}/></td>
        <td data-label="开始">{r.start||'—'}</td><td data-label="结束">{r.end||'—'}</td>
        <td data-label="计划工期">{r.adjustable?<button type="button" aria-label={'校正计划工期 · '+t.name}
          className="duration-trigger" onClick={()=>{setNotice('');setEditing(t.id)}}>{r.duration} <span>校正</span></button>:r.duration}</td>
        <td><span className="register-stage" data-stage={r.waiting?'waiting':r.stage}>{r.label}</span></td>
        <td data-label="完成比例">{r.progress}%</td>
      </tr>)
      return row
    })}</tbody></table></div>}
    {!rows.length&&<div className="project-gallery-empty" role="status"><WorkspaceIcon name="mine" size={34}/>
      {items.length>0?<><p>没有符合条件的任务</p>
        <button type="button" onClick={clear}>清除任务筛选</button></>
      :onShowAllProjects?<><p>{personal?'这个项目还没有分配给你的任务':'这个项目暂无可查看的任务'}</p>
        <button type="button" onClick={onShowAllProjects}>查看全部项目的任务</button></>
      :personal?<><p>目前没有分配给你的任务</p>
        <small>{onCreate?'点击下方「新增任务」，可以给自己安排工作，也可以指定或邀请其他责任人。':'请核对当前工作区和登录账号。项目管理员可在「人员」中添加你的账号，再把任务分配给你。'}</small></>
      :<p>目前没有可查看的任务</p>}
    </div>}
    {onCreate&&<button type="button" className="personal-task-add" aria-haspopup="dialog" onClick={onCreate}>
      <WorkspaceIcon name="plus" size={16}/>新增任务
    </button>}
    {rows.length>size&&<div className="resource-tools"><button disabled={!current} onClick={()=>setPage(current-1)}>上一页</button>
      <span>{current+1} / {Math.ceil(rows.length/size)}</span><button disabled={(current+1)*size>=rows.length}
        onClick={()=>setPage(current+1)}>下一页</button></div>}
    {active&&<AssignedDurationDialog key={active.t.id} task={active.t} projectName={active.p.name} hourly={active.hourly}
      statusDate={active.cutoff} settings={active.p.project_settings} onClose={()=>setEditing('')}
      onSaved={()=>{setEditing('');setNotice('已按实际工期更新「'+active.t.name+'」');refresh()}}/>}
  </section>
}
