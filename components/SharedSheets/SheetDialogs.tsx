'use client'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { uuid } from '@/lib/uuid'
import { PROJECT_RIGHTS } from '@/lib/projectRights'
import { copyText } from '@/lib/client/projectLinks'
import { columnName, DEFAULT_ROWS, DEFAULT_COLS, sheetName, sheetPath, type SheetPermission, type SheetEvent,
  type GridData, type Audience, type SheetDocument, type SheetInfo, type Grant } from '@/lib/sheets/model'
import { tableText } from '@/lib/sheets/clipboard'
import type { openSheetFile } from '@/lib/sheets/files'
import { requestSheet, type useSharedSheets } from './useSharedSheets'
import WorkspaceIcon from '../WorkspaceIcon'

type Sync=ReturnType<typeof useSharedSheets>
type Base={close:()=>void;sync:Sync}
type WithDoc=Base&{doc:SheetDocument}
export type Source='blank'|'tasks'|'file'
function errorText(e:unknown){return e instanceof Error?e.message:'操作失败，请重试'}
export function timestamp(value:string){
  return new Intl.DateTimeFormat('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(value))
}
export function Modal({title,close,children,footer,busy=false}:{
  title:string;close?:()=>void;children:ReactNode;footer:ReactNode;busy?:boolean
}){
  const ref=useRef<HTMLDialogElement>(null)
  useEffect(()=>{
    const el=ref.current!
    el.showModal()
    return ()=>el.close()
  },[])
  return <dialog ref={ref} className="ss-modal" aria-label={title}
    onCancel={e=>{e.preventDefault();if(!busy)close?.()}}>
    <header><h2>{title}</h2>{close&&<button type="button" disabled={busy} onClick={close} aria-label="关闭窗口"><WorkspaceIcon name="close"/></button>}</header>
    <div className="ss-modal-body">{children}</div>
    <footer>{footer}</footer>
  </dialog>
}
function Scope({value,onChange}:{value:Audience;onChange:(v:Audience)=>void}){
  return <label className="ss-label">共享范围
    <select value={value} onChange={e=>onChange(e.target.value as Audience)}>
      <option value="project">项目内共享</option><option value="selected">仅指定成员</option>
    </select>
    <small>{value==='project'?'项目编辑者可编辑，其他有完整项目访问权的成员及项目查看账号可查看。受限成员需单独授权。':
      '工作簿创建者和项目管理员可以管理整本工作簿。其他人员只有获得单独授权后才能访问。'}</small>
  </label>
}
export function CreateSheet({sync,close,source,taskData,done}:Base&{source:Source;taskData:()=>GridData;done:(openShare:boolean)=>void}){
  const [sheet]=useState(()=>uuid())
  const [kind,setKind]=useState(source)
  const [name,setName]=useState(source==='tasks'?'项目任务快照':'')
  const [audience,setAudience]=useState<Audience>('project')
  const [error,setError]=useState(''),[reading,setReading]=useState(false)
  const [book,setBook]=useState<Awaited<ReturnType<typeof openSheetFile>>|null>(null)
  const [all,setAll]=useState(false),[labels,setLabels]=useState(false)
  const [ids,setIds]=useState<string[]>([])
  const [tab,setTab]=useState(''),[preview,setPreview]=useState<GridData|null>(null)
  function selectTab(workbook:NonNullable<typeof book>,key:string){
    setError('');setTab(key);setPreview(null)
    try{setPreview(workbook.read(key))}catch(e){setError(errorText(e))}
  }
  async function read(file:File){
    setReading(true);setError('');setBook(null);setPreview(null)
    try{
      const {openSheetFile}=await import('@/lib/sheets/files')
      const result=await openSheetFile(file)
      setAll(result.names.length>1&&result.names.length<=50);setLabels(false)
      setIds(result.names.slice(1,50).map(()=>uuid()))
      setBook(result);selectTab(result,result.names[0])
      setName(file.name.replace(/\.[^.]+$/,'').slice(0,80))
    }catch(e){setError(errorText(e))}
    finally{setReading(false)}
  }
  const busy=sync.busy||reading
  async function submit(){
    setError('')
    if(busy)return
    try{
      const label=sheetName(name)
      const grid=kind==='tasks'?taskData():kind==='file'?preview:{rows:DEFAULT_ROWS,cols:DEFAULT_COLS,cells:{}}
      if(!grid)throw new Error('请先选择要导入的工作表')
      let payload:object=grid
      if(kind==='file'&&book){
        const names=all?book.names:[tab]
        if(names.length>50)throw new Error('每本工作簿最多导入 50 张工作表')
        const [first,...rest]=names
        const readTab=(name:string)=>{
          try{return book.read(name,labels)}catch(e){throw new Error('「'+name+'」'+errorText(e))}
        }
        payload={...readTab(first),tabName:first,
          extraTabs:rest.map((name,index)=>({id:ids[index],name,...readTab(name)}))}
        if(new TextEncoder().encode(JSON.stringify(payload)).length>4_990_000)
          throw new Error('文件较大，请取消全部导入，选择单张工作表再试')
      }
      await sync.mutate({action:'create',sheet,name:label,audience,...payload})
      done(audience==='selected')
    }catch(e){setError(errorText(e))}
  }
  return <Modal title="新建共享工作簿" close={close} busy={busy} footer={<>
    <button disabled={busy} onClick={close}>取消</button>
    <button className="ss-primary" disabled={busy||!name.trim()||(kind==='file'&&!preview)} form="ss-create">
      {sync.busy?'创建中…':audience==='selected'?'创建并选择成员':'创建工作簿'}</button></>}>
    <div className="ss-types">
      {([['blank','空白工作簿'],['tasks','项目任务'],['file','导入文件']] as const).map(([id,text])=>
        <button key={id} aria-pressed={kind===id} disabled={busy} onClick={()=>{
          setKind(id);setError('')
          if(id==='tasks'&&!name)setName('项目任务快照')
        }}>{text}</button>)}
    </div>
    <form id="ss-create" onSubmit={e=>{e.preventDefault();void submit()}}>
      {kind==='file'&&<div className="ss-file">
        <label>Excel 或 CSV 文件<input type="file" accept=".xlsx,.xls,.csv" disabled={busy}
          onChange={e=>{const file=e.target.files?.[0];if(file)void read(file)}}/></label>
        {reading&&<p role="status">正在读取文件…</p>}
        {book&&book.names.length>1&&<label className="ss-check">
          <input type="checkbox" checked={all} disabled={book.names.length>50} onChange={e=>setAll(e.target.checked)}/>
          导入全部 {book.names.length} 张可见工作表{book.names.length>50&&'（超过 50 张，请单独选择）'}
        </label>}
        {book&&<label>{all?'预览工作表':'选择工作表'}<select value={tab} onChange={e=>selectTab(book,e.target.value)}>{book.names.map(n=><option key={n}>{n}</option>)}</select></label>}
        {preview&&<><label className="ss-check">
          <input type="checkbox" checked={labels} onChange={e=>setLabels(e.target.checked)}/>将首行作为列名
        </label>
        <small>当前表有 {Object.keys(preview.cells).length} 个非空单元格。仅导入值，包含隐藏行列，公式使用文件中保存的结果。</small>
          <div className="ss-sample"><table><tbody>{[1,2,3].map(row=><tr key={row}>{[1,2,3,4].map(col=>
            <td key={col}>{preview.cells[columnName(col)+row]||' '}</td>)}</tr>)}</tbody></table></div></>}
      </div>}
      {kind==='tasks'&&<p className="ss-note">复制当前全部任务的名称、负责人、起止日期、进度和备注。这是一份独立快照，后续编辑不会更改甘特图。请核对共享范围。</p>}
      <label className="ss-label">工作簿名称<input id="ss-name" autoComplete="off" maxLength={80} value={name} required
        placeholder="例如 设备到货跟踪表" onChange={e=>setName(e.target.value)}/></label>
      <Scope value={audience} onChange={setAudience}/>
      {error&&<p role="alert">{error}</p>}
    </form>
  </Modal>
}

type Permissions={accessVersion:string;members:SheetPermission[];audience:Audience;revision:number}
export function ShareSheet({doc,project,sync,close}:WithDoc&{project:string}){
  const [access,setAccess]=useState<Permissions|null>(null)
  const [error,setError]=useState(''),[search,setSearch]=useState('')
  const [copied,setCopied]=useState(false),[refresh,reload]=useState(0)
  const field=useRef<HTMLInputElement>(null)
  const path=sheetPath(project,doc.id,doc.id!==doc.tab||sync.data!.page.tabs.length>1?doc.tab:null)!
  const link=new URL(path,window.location.origin).href
  useEffect(()=>{
    if(!doc.manage)return
    const ctl=new AbortController()
    setAccess(null);setError('')
    requestSheet<Permissions>(sync.api+'?sheet='+doc.id+'&panel=permissions',undefined,ctl.signal)
      .then(v=>{if(!ctl.signal.aborted)setAccess(v)})
      .catch(e=>{if(!ctl.signal.aborted)setError(errorText(e))})
    return ()=>ctl.abort()
  },[sync.api,doc.id,doc.manage,refresh])
  async function copy(){
    if(await copyText(link,field.current?.closest('dialog'))){setCopied(true);toast.success('已复制表格链接')}
    else{field.current?.select();toast.info('请手动复制所选链接')}
  }
  async function save(){
    if(!access||sync.busy)return
    try{
      await sync.mutate({action:'share',sheet:doc.id,revision:access.revision,accessVersion:access.accessVersion,audience:access.audience,
        grants:access.members.filter(m=>m.access&&!m.fixed).map(({id,access})=>({id,access}))})
      close();toast.success('共享权限已保存')
    }catch(e){setError(errorText(e))}
  }
  const matching=access?.members.filter(m=>(m.name+' '+m.username).toLowerCase().includes(search.trim().toLowerCase()))
  return <Modal title="共享工作簿" close={close} busy={sync.busy} footer={<>
    <button onClick={close} disabled={sync.busy}>{doc.manage?'取消':'关闭'}</button>
    {doc.manage&&<button className="ss-primary" disabled={!access||sync.busy} onClick={save}>保存权限</button>}</>}>
    <h3>{doc.name}</h3>
    <div className="ss-link">
      <input ref={field} aria-label="表格链接" readOnly value={link} onFocus={e=>e.target.select()}/>
      <button type="button" onClick={copy}><WorkspaceIcon name="link" size={16}/>{copied?'已复制':'复制链接'}</button>
    </div>
    <small>链接定位到当前工作表。仅已登录且有权限的项目成员能打开，复制链接不会改变权限。</small>
    {error&&<p role="alert">{error} <button onClick={()=>reload(v=>v+1)}>重新载入权限</button></p>}
    {doc.manage&&!access&&!error&&<p role="status">正在读取权限…</p>}
    {doc.manage&&access&&<>
      <Scope value={access.audience} onChange={audience=>setAccess({...access,audience})}/>
      <div className="ss-person-search"><b>项目成员</b><input type="search" aria-label="查找项目成员" placeholder="姓名或登录名"
        value={search} onChange={e=>setSearch(e.target.value)}/></div>
      <div className="ss-people">
        {matching?.map(m=>{
          const inherited=access.audience==='project'?m.inherited:null
          const label=inherited==='view'?'可查看':inherited==='edit'?'可编辑':'无权限'
          return <div key={m.id}>
            <span className="ss-person">{m.name.slice(0,1)}</span>
            <div><strong>{m.name}</strong><small>{m.username}{m.right?' · '+PROJECT_RIGHTS[m.right].label:''}</small></div>
            {m.fixed?<span>可管理</span>:<select aria-label={m.name+'的表格权限'} value={m.access??''}
              onChange={e=>{const value=e.target.value as Grant|'';setAccess({...access,members:access.members.map(row=>row.id===m.id?{...row,access:value||null}:row)})}}>
              <option value="">默认 · {label}</option>
              <option value="view">可查看</option>
              {m.editable&&<option value="edit">可编辑</option>}
            </select>}
          </div>
        })}
        {!matching?.length&&<small>没有符合条件的项目成员。</small>}
      </div>
      <small>授权范围包括本工作簿的全部工作表。受限成员获准后能看到整本内容，原有任务权限保持不变。</small>
    </>}
  </Modal>
}

export function History({sync,doc,close}:WithDoc){
  const [items,setItems]=useState<SheetEvent[]>(),[error,setError]=useState('')
  useEffect(()=>{
    const ctl=new AbortController()
    requestSheet<SheetEvent[]>(sync.api+'?sheet='+doc.id+'&panel=history',undefined,ctl.signal)
      .then(v=>{if(!ctl.signal.aborted){setItems(v);setError('')}}).catch(e=>{if(!ctl.signal.aborted)setError(errorText(e))})
    return ()=>ctl.abort()
  },[sync.api,doc.id,doc.revision])
  return <Modal title="编辑记录" close={close} footer={<button onClick={close}>关闭</button>}>
    <h3>{doc.name}</h3><small>最近 50 次操作</small>
    {error?<p role="alert">{error}</p>:!items?<p role="status">读取中…</p>:<ol className="ss-history">{items.map(i=>
      <li key={i.revision}><b>{i.name}</b><span>{i.summary}</span><time dateTime={i.created}>{timestamp(i.created)}</time></li>)}</ol>}
  </Modal>
}

export function Rename({doc,sync,close}:WithDoc){
  const [name,setName]=useState(doc.name),[error,setError]=useState('')
  async function submit(){
    try{
      await sync.mutate({sheet:doc.id,action:'rename',name:sheetName(name),revision:doc.revision})
      close()
    }catch(e){setError(errorText(e))}
  }
  return <Modal title="重命名工作簿" close={close} busy={sync.busy} footer={<>
    <button onClick={close} disabled={sync.busy}>取消</button><button form="ss-rename" className="ss-primary" disabled={!name.trim()||sync.busy}>保存</button></>}>
    <form id="ss-rename" onSubmit={e=>{e.preventDefault();void submit()}}>
      <label className="ss-label">工作簿名称<input value={name} maxLength={80} required onChange={e=>setName(e.target.value)}/></label>
      {error&&<p role="alert">{error}</p>}
    </form>
  </Modal>
}

export function ArchiveList({sync,close}:Base){
  const [error,setError]=useState('')
  async function restore(sheet:SheetInfo){
    try{
      await sync.mutate({sheet:sheet.id,action:'restore',revision:sheet.revision})
      close();toast.success('工作簿已恢复',{position:'top-center'})
    }catch(e){setError(errorText(e))}
  }
  return <Modal title="已归档的工作簿" close={close} busy={sync.busy} footer={<button disabled={sync.busy} onClick={close}>关闭</button>}>
    {error&&<p role="alert">{error}</p>}
    {sync.data?.page.archived.map(s=><div className="ss-archived" key={s.id}><div><b>{s.name}</b>
      <small>{timestamp(s.updated)} · {s.author}</small></div><button disabled={sync.busy} onClick={()=>restore(s)}>恢复工作簿</button></div>)}
  </Modal>
}

export function ResolveEdits({sync}:{sync:Sync}){
  const problem=sync.problem!
  const c=problem.conflict
  const area=useRef<HTMLTextAreaElement>(null)
  if(!c)return <Modal title="表格尚未保存" footer={<>
    <button onClick={sync.discard}>舍弃待保存内容并刷新</button>
    {problem.retryable&&<button className="ss-primary" onClick={sync.retry}>重试保存</button>}</>}>
    <p role="alert">{problem.message}</p><p>可先复制单元格位置和输入内容，避免丢失修改。</p>
    <textarea aria-label="待保存内容" ref={area} readOnly value={tableText(sync.unsaved().map(v=>[v.cell,v.after]))}
      onFocus={e=>e.target.select()}/>
    <button onClick={async()=>{
      if(area.current&&await copyText(area.current.value,area.current.closest('dialog')))toast.success('已复制待保存内容')
      else area.current?.select()
    }}>复制待保存内容</button>
  </Modal>
  const updates=new Map(c.changes.map(item=>[item.cell,item]))
  return <Modal title="同一单元格有新修改" footer={<>
    <button onClick={()=>sync.resolve(false)}>保留线上内容</button>
    <button className="ss-primary" onClick={()=>sync.resolve(true)}>使用我的内容</button></>}>
    <p>有 {c.conflicts.length} 个单元格冲突。请核对双方内容后选择，其他单元格会继续保存。</p>
    <div className="ss-compare"><b>位置</b><b>线上内容</b><b>我的内容</b>
      {c.conflicts.slice(0,100).flatMap(key=>[
        <strong key={key}>{key}</strong>,<span key={key+'s'}>{c.current.cells?.[key]||'（空）'}</span>,
        <span key={key+'l'}>{updates.get(key)?.after||'（空）'}</span>])}
    </div>
    {c.conflicts.length>100&&<small>仅展示前 100 项，选择将应用到全部冲突。</small>}
  </Modal>
}
