'use client'

import { useEffect, useState } from 'react'
import { downloadWorkspaceFile, postTeam, teamRequest } from '@/lib/client/teamRequest'
import { getTodayYmd } from '@/lib/statusDatePolicy'
import { useAppSelector } from '@/store/hooks'
import WorkspaceIcon from '../WorkspaceIcon'

export const activityTitles = {time:'记录时间', file:'附加文件', message:'任务评论'}
export type ActivityKind=keyof typeof activityTitles
type Entry = {
  id:string; task_id:string; project_id:string; note:string; username:string; created_at:string
  file_name:string; minutes:number; entry_date:string
}
const endpoint='/api/workspace/activity'

// The workspace only exposes the signed-in person's time records. Group on
// the server so that the display also includes entries beyond the first page.
export function TaskRecordedTime({project,task}:{project:string;task:string}) {
  const [minutes,setMinutes]=useState<number|null>(null)
  useEffect(()=>{
    const controller=new AbortController()
    const params=new URLSearchParams({kind:'time',group:'task',project,task})
    teamRequest<{minutes:number}[]>(endpoint+'?'+params,{signal:controller.signal})
      .then(rows=>{if(!controller.signal.aborted)setMinutes(rows[0]?.minutes??0)})
      .catch(()=>{if(!controller.signal.aborted)setMinutes(null)})
    return ()=>controller.abort()
  },[project,task])
  if(minutes==null)return null
  const hours=Math.floor(minutes/60), rest=minutes%60
  return <small className="detail-recorded">我已记录 {hours || !rest ? hours+' 小时' : ''}{rest ? ' '+rest+' 分钟' : ''}</small>
}

// Activity has a separate, explicit submit action from the plan draft.
export default function TaskDetailActivity({kind,project,task}:{kind:ActivityKind;project:string;task:string}) {
  const userId=useAppSelector(s=>s.auth.user?.id)
  const draftKey='discussion:'+userId+':'+project+'/'+task
  const [note,setNote]=useState(()=>{
    try{return kind==='message'?sessionStorage.getItem(draftKey)??'':''}catch{return ''}
  })
  const [hours,setHours]=useState('1')
  const [date,setDate]=useState(getTodayYmd)
  const [rows,setRows]=useState<Entry[]>([])
  const [offset,setOffset]=useState(0)
  const [version,setVersion]=useState(0)
  const [busy,setBusy]=useState(false)
  const [loading,setLoading]=useState(true)
  const [error,setError]=useState('')
  function updateNote(value:string) {
    setNote(value)
    if(kind==='message'){
      try{if(value)sessionStorage.setItem(draftKey,value);else sessionStorage.removeItem(draftKey)}catch{}
    }
  }
  useEffect(()=>{
    const controller=new AbortController()
    const params=new URLSearchParams({kind,task,project,offset:String(offset)})
    setLoading(true)
    setRows([])
    teamRequest<Entry[]>(endpoint+'?'+params,{signal:controller.signal})
      .then(entries=>{if(!controller.signal.aborted)setRows(entries)})
      .catch(e=>{if(!controller.signal.aborted)setError(e.message)})
      .finally(()=>{if(!controller.signal.aborted)setLoading(false)})
    return ()=>controller.abort()
  },[kind,task,project,offset,version])
  async function submit(form:HTMLFormElement) {
    if(busy)return
    setBusy(true)
    setError('')
    try {
      if(kind==='file'){
        const input=form.querySelector<HTMLInputElement>('input[type="file"]')!
        const file=input.files?.[0]
        if(!file || file.size>5*1024*1024)throw new Error('请选择不超过 5 MB 的附件')
        await teamRequest(endpoint+'?'+new URLSearchParams({upload:'1',project,task,name:file.name}),{method:'POST',body:file})
        input.value=''
      }else{
        const payload=kind==='time'?{date,minutes:Math.round(Number(hours)*60)}:{action:'publish'}
        await postTeam(endpoint,{kind,project,task,note,...payload})
        updateNote('')
      }
      setOffset(0)
      setVersion(v=>v+1)
    }catch(e){setError((e as Error).message)}finally{setBusy(false)}
  }
  return <section className="detail-activity">
    <h3>{activityTitles[kind]}</h3>
    <form onSubmit={e=>{e.preventDefault();void submit(e.currentTarget)}}>
      <fieldset disabled={busy}>
        {kind==='time' && <div>
          <label>日期<input type="date" required value={date} onChange={e=>setDate(e.target.value)}/></label>
          <label>工时（小时）<input type="number" required min="0.016666" max="24" step="any" value={hours} onChange={e=>setHours(e.target.value)}/></label>
        </div>}
        {kind==='file'? <label>选择附件（最多 5 MB）<input aria-label="选择附件" type="file" required/></label> :
          <textarea aria-label={kind==='time'?'工作说明':'任务评论'} placeholder={kind==='time'?'添加工作说明（选填）':'留下评论，使用 @用户名 提及成员'}
            rows={3} value={note} maxLength={kind==='time'?2000:4000} required={kind==='message'} onChange={e=>updateNote(e.target.value)} />}
        <button type="submit" disabled={kind==='message'&&!note.trim()}>{busy?'提交中…':kind==='file'?'上传附件':kind==='time'?'记录工时':'发送评论'}</button>
      </fieldset>
    </form>
    {error && <p role="alert">{error}</p>}
    {loading?<p>正在加载…</p>:!rows.length&&!error&&<p>暂无{kind==='file'?'附件':kind==='time'?'个人工时记录':'评论'}</p>}
    <ul>{rows.slice(0,50).map(row=><li key={row.id}>
      <small>{row.username || '已删除账号'}　{kind==='time' ? row.entry_date.slice(0,10) : new Date(row.created_at).toLocaleString('zh-CN')}</small>
      {kind==='file'? <button type="button" onClick={()=>void downloadWorkspaceFile(row).catch(e=>setError(e.message))}>
        <WorkspaceIcon name="file" size={16}/>{row.file_name}</button>
        : <p>{kind==='time'&&<strong>{row.minutes} 分钟　</strong>}{row.note}</p>}
    </li>)}</ul>
    <div className="detail-pager">
      {offset>0&&<button type="button" onClick={()=>setOffset(offset-50)}>上一页</button>}
      {rows.length>50&&<button type="button" onClick={()=>setOffset(offset+50)}>下一页</button>}
    </div>
  </section>
}
