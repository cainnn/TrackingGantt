'use client'
import {useEffect,useState} from 'react'
import type {Project,Task} from '@/types'
import {teamRequest,postTeam,downloadWorkspaceFile} from '@/lib/client/teamRequest'
import {exportWorkspaceTable} from '@/lib/client/exportWorkspaceTable'
import {mayParticipate,isContributor} from '@/lib/projectRights'
import {getTodayYmd} from '@/lib/statusDatePolicy'
interface Entry {task_id:string|null;id:string;project_id:string;project_name:string;task_name:string|null;username:string;entry_date:string;minutes:number;note:string;file_name:string;bytes:number;own:boolean;created_at:string}
type Kind='time'|'file'
export default function Activity({kind,projects,readOnly}:{kind:Kind;projects:Project[];readOnly:boolean}){
  const [project,setProject]=useState(''),[filter,setFilter]=useState(''),[task,setTask]=useState(''),[tasks,setTasks]=useState<Task[]>([])
  const [rows,setRows]=useState<Entry[]>([]),[note,setNote]=useState(''),[hours,setHours]=useState('1'),[date,setDate]=useState(getTodayYmd)
  const [file,setFile]=useState<File|null>(null),[busy,setBusy]=useState(false),[loading,setLoading]=useState(true),[error,setError]=useState(''),[revision,setRevision]=useState(0),[page,setPage]=useState(0)
  const [query,setQuery]=useState(''),[from,setFrom]=useState(''),[to,setTo]=useState(''),[extension,setExtension]=useState('')
  const [group,setGroup]=useState(''),[groups,setGroups]=useState<{label:string;minutes:number;count:number}[]>([])
  const [edit,setEdit]=useState<Entry|null>(null),[editDate,setEditDate]=useState(''),[editHours,setEditHours]=useState(''),[editNote,setEditNote]=useState('')
  const writable=projects.filter(p=>mayParticipate(p,kind,true))
  const chosen=writable.find(p=>p.id===(project||filter))??writable[0]
  const target=chosen?.id??''
  const requiresTask=isContributor(chosen?.project_right)
  const canEdit=(r:Entry)=>!readOnly&&r.own&&writable.some(p=>p.id===r.project_id&&mayParticipate(p,kind,!!r.task_id))
  useEffect(()=>{
    let current=true;setLoading(true);setError('');setRows([])
    setGroups([])
    const params=new URLSearchParams({kind,project:filter,offset:String(page*50),q:query,from,to,extension,group})
    const request=group?teamRequest<typeof groups>('/api/workspace/activity?'+params).then(d=>current&&setGroups(d))
      :teamRequest<Entry[]>('/api/workspace/activity?'+params).then(d=>current&&setRows(d))
    request.catch(e=>current&&setError(e.message)).finally(()=>current&&setLoading(false))
    return()=>{current=false}
  },[kind,filter,page,revision,query,from,to,extension,group])
  useEffect(()=>{
    let current=true;setTask('');setTasks([])
    if(target&&!readOnly) teamRequest<{tasks:Task[]}>('/api/workspace/overview?view='+(requiresTask?'mine':'choices')+'&project='+target)
      .then(d=>current&&setTasks(d.tasks)).catch(e=>current&&setError(e.message))
    return()=>{current=false}
  },[target,kind,readOnly,requiresTask])
  async function publish(form:HTMLFormElement){
    if(busy)return
    setBusy(true);setError('')
    try{
      if(kind==='file'){
        if(!file||file.size>5242880)throw new Error('请选择不超过 5 MB 的附件')
        await teamRequest('/api/workspace/activity?'+new URLSearchParams({upload:'1',project:target,name:file.name,task}),{method:'POST',body:file})
        const input=form.querySelector<HTMLInputElement>('input[type=file]');if(input)input.value=''
        setFile(null)
      }else await postTeam('/api/workspace/activity',{kind,project:target,task,note,date,minutes:Math.round(Number(hours)*60)})
      setNote('');setFilter(target);setPage(0);setRevision(n=>n+1)
    }catch(e){setError((e as Error).message)}finally{setBusy(false)}
  }
  async function exportLogs(){
    try{
      if(group){await exportWorkspaceTable('我的工时汇总',['分组','记录数','分钟'],groups.map(g=>[g.label,g.count,g.minutes]));return}
      const records=await teamRequest<Entry[]>('/api/workspace/activity?'+new URLSearchParams({kind,project:filter,q:query,from,to,export:'1'}))
      await exportWorkspaceTable('我的时间记录',['日期','项目','任务','分钟','工作说明'],records.map(r=>[r.entry_date,r.project_name,r.task_name||'',r.minutes,r.note]))
    }catch(e){setError((e as Error).message)}
  }
  async function download(r:Entry){
    try{await downloadWorkspaceFile(r)}catch(e){setError((e as Error).message)}
  }
  async function remove(r:Entry){
    if(!confirm('删除这条记录？'))return
    setBusy(true)
    try{await postTeam('/api/workspace/activity',{action:'remove',id:r.id,project:r.project_id});setRevision(n=>n+1)}catch(e){setError((e as Error).message)}finally{setBusy(false)}
  }
  return <section><div className="resource-tools"><label>项目筛选 <select value={filter} onChange={e=>{setFilter(e.target.value);setProject('');setPage(0)}}><option value="">全部项目</option>{projects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label><input type="search" aria-label="搜索记录" placeholder={kind==='file'?'文件、任务或上传人':'任务或工作说明'} value={query} onChange={e=>{setQuery(e.target.value);setPage(0)}}/>
    <input type="date" aria-label="起始日期" value={from} max={to||undefined} onChange={e=>{setFrom(e.target.value);setPage(0)}}/><input type="date" aria-label="结束日期" value={to} min={from||undefined} onChange={e=>{setTo(e.target.value);setPage(0)}}/>
    {kind==='file'?<input aria-label="文件扩展名" placeholder="扩展名，例如 pdf" value={extension} onChange={e=>{setExtension(e.target.value.replace(/^\./,''));setPage(0)}}/>:
    <select aria-label="工时分组" value={group} onChange={e=>{setGroup(e.target.value);setPage(0)}}><option value="">明细</option><option value="project">按项目汇总</option><option value="date">按日期汇总</option><option value="task">按任务汇总</option></select>}
    {kind==='time'&&<button disabled={loading} onClick={()=>void exportLogs()}>导出 Excel</button>}<button onClick={()=>setRevision(n=>n+1)}>刷新</button></div>
    {!readOnly&&writable.length>0&&<form className="resource-form" onSubmit={e=>{e.preventDefault();void publish(e.currentTarget)}}>
      <label>项目<select required value={target} onChange={e=>setProject(e.target.value)}>{writable.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
      {<label>任务<select required={requiresTask} value={task} onChange={e=>setTask(e.target.value)}><option value="">{requiresTask?'请选择分配给自己的任务':'整个项目'}</option>{tasks.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</select></label>}
      {kind==='time'&&<><label>工作日期<input type="date" required value={date} onChange={e=>setDate(e.target.value)}/></label><label>工时（小时）<input type="number" min=".02" max="24" step=".01" required value={hours} onChange={e=>setHours(e.target.value)}/></label></>}
      {kind==='file'?<label>附件（最多 5 MB）<input type="file" required onChange={e=>setFile(e.target.files?.[0]??null)}/></label>:<label>工作说明<textarea maxLength={2000} value={note} onChange={e=>setNote(e.target.value)}/></label>}
      <button disabled={busy||requiresTask&&!task}>{kind==='time'?'记录工时':'上传附件'}</button></form>}
    {error&&<p role="alert">{error}</p>}
    {edit&&<form className="resource-form" onSubmit={async e=>{e.preventDefault();setBusy(true);try{
      await postTeam('/api/workspace/activity',{action:'edit',kind:'time',id:edit.id,project:edit.project_id,date:editDate,minutes:Math.round(Number(editHours)*60),note:editNote})
      setEdit(null);setRevision(n=>n+1)
    }catch(err){setError((err as Error).message)}finally{setBusy(false)}}}>
      <label>工作日期<input type="date" required value={editDate} onChange={e=>setEditDate(e.target.value)}/></label>
      <label>工时（小时）<input type="number" step="any" min="0.016666" max="24" required value={editHours} onChange={e=>setEditHours(e.target.value)}/></label>
      <label>工作说明<input value={editNote} maxLength={2000} onChange={e=>setEditNote(e.target.value)}/></label><button disabled={busy}>保存修改</button><button type="button" onClick={()=>setEdit(null)}>取消</button></form>}
    {group?<><p>合计 {+(groups.reduce((n,g)=>n+g.minutes,0)/60).toFixed(2)} 小时</p><table className="workspace-table"><thead><tr><th>分组</th><th>记录数</th><th>工时</th></tr></thead><tbody>{groups.map((g,i)=><tr key={i}><td>{g.label}</td><td>{g.count}</td><td>{+(g.minutes/60).toFixed(2)} 小时</td></tr>)}</tbody></table></>:
    <table className="workspace-table"><thead><tr><th>项目 / 任务</th><th>{kind==='time'?'工时':kind==='file'?'文件':'消息'}</th><th>{kind==='time'?'日期':'发布人'}</th><th>操作</th></tr></thead>
      <tbody>{rows.slice(0,50).map(r=><tr key={r.id}><td>{r.project_name}{r.task_name&&' / '+r.task_name}</td><td>{kind==='file'?<button onClick={()=>download(r)}>{r.file_name}（{Math.ceil(r.bytes/1024)} KB）</button>:<>{kind==='time'&&<strong>{+(r.minutes/60).toFixed(2)} 小时　</strong>}{r.note}</>}</td><td>{kind==='time'?r.entry_date:r.username+' · '+new Date(r.created_at).toLocaleString()}</td><td>{r.task_id&&<a href={'/projects/'+r.project_id+'?task='+r.task_id}>打开任务　</a>}{kind==='time'&&canEdit(r)&&<button onClick={()=>{setEdit(r);setEditDate(r.entry_date);setEditHours(String(r.minutes/60));setEditNote(r.note)}}>编辑　</button>}{canEdit(r)&&<button disabled={busy} onClick={()=>remove(r)}>删除</button>}</td></tr>)}</tbody></table>}
    {!group&&!rows.length&&<p className="workspace-empty">{loading?'正在读取…':'暂无记录'}</p>}
    {(page>0||rows.length>50)&&<div className="resource-tools"><button disabled={!page} onClick={()=>setPage(n=>n-1)}>上一页</button><button disabled={rows.length<=50} onClick={()=>setPage(n=>n+1)}>下一页</button></div>}
  </section>
}
