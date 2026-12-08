'use client'
import {useEffect,useState} from 'react'
import type {Project,Task} from '@/types'
import {teamRequest,postTeam} from '@/lib/client/teamRequest'
import {authFetch} from '@/lib/client/authFetch'
import {getTodayYmd} from '@/lib/statusDatePolicy'
interface Entry {id:string;project_id:string;project_name:string;task_name:string|null;username:string;entry_date:string;minutes:number;note:string;file_name:string;bytes:number;own:boolean;created_at:string}
type Kind='time'|'message'|'file'
export default function Activity({kind,projects,readOnly}:{kind:Kind;projects:Project[];readOnly:boolean}){
  const [project,setProject]=useState(''),[filter,setFilter]=useState(''),[task,setTask]=useState(''),[tasks,setTasks]=useState<Task[]>([])
  const [rows,setRows]=useState<Entry[]>([]),[note,setNote]=useState(''),[hours,setHours]=useState('1'),[date,setDate]=useState(getTodayYmd)
  const [file,setFile]=useState<File|null>(null),[busy,setBusy]=useState(false),[loading,setLoading]=useState(true),[error,setError]=useState(''),[revision,setRevision]=useState(0),[page,setPage]=useState(0)
  const target=project||filter||projects[0]?.id||''
  useEffect(()=>{
    let current=true;setLoading(true);setError('');setRows([])
    teamRequest<Entry[]>('/api/workspace/activity?'+new URLSearchParams({kind,project:filter,offset:String(page*50)}))
      .then(d=>current&&setRows(d)).catch(e=>current&&setError(e.message)).finally(()=>current&&setLoading(false))
    return()=>{current=false}
  },[kind,filter,page,revision])
  useEffect(()=>{
    let current=true;setTask('');setTasks([])
    if(target&&kind!=='file'&&!readOnly) teamRequest<{tasks:Task[]}>('/api/workspace/overview?view=choices&project='+target)
      .then(d=>current&&setTasks(d.tasks)).catch(e=>current&&setError(e.message))
    return()=>{current=false}
  },[target,kind,readOnly])
  async function publish(form:HTMLFormElement){
    if(busy)return
    setBusy(true);setError('')
    try{
      if(kind==='file'){
        if(!file||file.size>5242880)throw new Error('请选择不超过 5 MB 的附件')
        await teamRequest('/api/workspace/activity?'+new URLSearchParams({upload:'1',project:target,name:file.name}),{method:'POST',body:file})
        const input=form.querySelector<HTMLInputElement>('input[type=file]');if(input)input.value=''
        setFile(null)
      }else await postTeam('/api/workspace/activity',{kind,project:target,task,note,date,minutes:Math.round(Number(hours)*60)})
      setNote('');setFilter(target);setPage(0);setRevision(n=>n+1)
    }catch(e){setError((e as Error).message)}finally{setBusy(false)}
  }
  async function download(r:Entry){
    try{const res=await authFetch('/api/workspace/activity?download='+r.id);if(!res.ok)throw new Error('下载失败')
      const url=URL.createObjectURL(await res.blob()),a=document.createElement('a');a.href=url;a.download=r.file_name;a.click();setTimeout(()=>URL.revokeObjectURL(url),30000)
    }catch(e){setError((e as Error).message)}
  }
  async function remove(r:Entry){
    if(!confirm('删除这条记录？'))return
    setBusy(true)
    try{await postTeam('/api/workspace/activity',{action:'remove',id:r.id,project:r.project_id});setRevision(n=>n+1)}catch(e){setError((e as Error).message)}finally{setBusy(false)}
  }
  return <section><div className="resource-tools"><label>项目筛选 <select value={filter} onChange={e=>{setFilter(e.target.value);setProject('');setPage(0)}}><option value="">全部项目</option>{projects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label><button onClick={()=>setRevision(n=>n+1)}>刷新</button></div>
    {!readOnly&&projects.length>0&&<form className="resource-form" onSubmit={e=>{e.preventDefault();void publish(e.currentTarget)}}>
      <label>项目<select required value={target} onChange={e=>setProject(e.target.value)}>{projects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
      {kind!=='file'&&<label>任务<select value={task} onChange={e=>setTask(e.target.value)}><option value="">整个项目</option>{tasks.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</select></label>}
      {kind==='time'&&<><label>工作日期<input type="date" required value={date} onChange={e=>setDate(e.target.value)}/></label><label>工时（小时）<input type="number" min=".02" max="24" step=".01" required value={hours} onChange={e=>setHours(e.target.value)}/></label></>}
      {kind==='file'?<label>附件（最多 5 MB）<input type="file" required onChange={e=>setFile(e.target.files?.[0]??null)}/></label>:<label>{kind==='time'?'工作说明':'消息'}<textarea required={kind==='message'} maxLength={kind==='message'?4000:2000} value={note} onChange={e=>setNote(e.target.value)}/></label>}
      <button disabled={busy}>{kind==='time'?'记录工时':kind==='message'?'发布消息':'上传附件'}</button></form>}
    {error&&<p role="alert">{error}</p>}
    <table className="workspace-table"><thead><tr><th>项目 / 任务</th><th>{kind==='time'?'工时':kind==='file'?'文件':'消息'}</th><th>{kind==='time'?'日期':'发布人'}</th><th>操作</th></tr></thead>
      <tbody>{rows.slice(0,50).map(r=><tr key={r.id}><td>{r.project_name}{r.task_name&&' / '+r.task_name}</td><td>{kind==='file'?<button onClick={()=>download(r)}>{r.file_name}（{Math.ceil(r.bytes/1024)} KB）</button>:<>{kind==='time'&&<strong>{+(r.minutes/60).toFixed(2)} 小时　</strong>}{r.note}</>}</td><td>{kind==='time'?r.entry_date:r.username+' · '+new Date(r.created_at).toLocaleString()}</td><td>{r.own&&!readOnly&&<button disabled={busy} onClick={()=>remove(r)}>删除</button>}</td></tr>)}</tbody></table>
    {!rows.length&&<p className="workspace-empty">{loading?'正在读取…':'暂无记录'}</p>}
    {(page>0||rows.length>50)&&<div className="resource-tools"><button disabled={!page} onClick={()=>setPage(n=>n-1)}>上一页</button><button disabled={rows.length<=50} onClick={()=>setPage(n=>n+1)}>下一页</button></div>}
  </section>
}
