'use client'

import {useCallback,useEffect,useRef,useState} from 'react'
import {authFetch} from '@/lib/client/authFetch'
import {uuid} from '@/lib/uuid'
import {isUuid} from '@/lib/projectAccessPolicy'
import {toast} from 'sonner'
import {checkMergedWrite,emptyFormat,normalizeFormat,type SheetFormat} from '@/lib/sheets/format'
import {mergeChanges,position,sheetPath,validateChanges,type Change,type SheetDocument,type SheetState} from '@/lib/sheets/model'

type Pending={action:'cells';sheet:string;tab:string;layout:number;changes:Change[];requestId:string}
type Conflict={current:SheetState;conflicts:string[];changes:Change[]}
type LocalInput=Pick<Change,'cell'|'after'>
type Problem={message:string;conflict?:Conflict;retryable:boolean;recovery?:LocalInput[]}
type Data={page:SheetState;doc:SheetDocument|null}
type Command=Change[]|{from:SheetFormat;to:SheetFormat}
type Undo={past:Command[];future:Command[]}

export class SheetRequestError extends Error {
  constructor(message:string,readonly status:number,readonly conflict?:Omit<Conflict,'changes'>){super(message)}
}
export async function requestSheet<T>(url:string,body?:object,signal?:AbortSignal):Promise<T>{
  const response=await authFetch(url,{
    method:body?'POST':'GET',cache:'no-store',signal:signal??AbortSignal.timeout(25000),
    ...(body?{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{}),
  })
  const data=await response.json().catch(()=>null)
  if(!response.ok||!data?.ok)throw new SheetRequestError(data?.error||'无法读取表格，请重试',response.status,
    data?.conflict?{current:data.current,conflicts:data.conflicts}:undefined)
  return data.value
}
function unavailable(e:unknown){return e instanceof SheetRequestError&&[401,402,403,404].includes(e.status)}
function message(e:unknown){return e instanceof SheetRequestError?e.message:'连接中断，请检查网络并重试'}
function initialLink(field='sheet'){
  const key=new URLSearchParams(window.location.search).get(field)
  return isUuid(key)?key:null
}
function snapshot(page:SheetState,previous?:SheetDocument|null):Data {
  const info=page.sheets.find(item=>item.id===page.active)
  const sheet=page.tabs.find(t=>t.id===page.tab)
  const same=info?.id===previous?.id&&sheet?.id===previous?.tab
  const cells=page.cells??(same?previous?.cells:undefined)
  if(info&&(!cells||!sheet))throw new Error('未收到工作表内容')
  const format=page.format??(same?previous?.format:undefined)??emptyFormat()
  return {page,doc:info&&cells&&sheet?{...info,cells,format,tab:sheet.id,rows:sheet.rows,cols:sheet.cols,
    layout:sheet.layout,design:sheet.design,tabRevision:sheet.revision}:null}
}
function invert(changes:Change[]){return changes.map(c=>({cell:c.cell,before:c.after,after:c.before}))}
const empty:Undo={past:[],future:[]}

// One ordered queue per mounted project. Only acknowledged snapshots advance
// the polling watermark. Edits after the in-flight batch stay visible locally.
export function useSharedSheets(project:string,visible:boolean){
  const api='/api/projects/'+project+'/sheets'
  const [data,setData]=useState<Data|null>(null)
  const [loading,setLoading]=useState(true)
  const [loadError,setLoadError]=useState('')
  const [problem,setProblem]=useState<Problem|null>(null)
  const [writing,setWriting]=useState(false)
  const [busy,setBusy]=useState(false)
  const [history,setHistory]=useState<Undo>(empty)
  const [dirty,setDirty]=useState(false)
  const input=useRef<LocalInput|null>(null)
  const trackDraft=useCallback((value:LocalInput|null)=>{
    input.current=value
    setDirty(!!value)
  },[])
  const [cursor,setCursor]=useState('A1')
  const [connected,setConnected]=useState(true)
  const queue=useRef<Pending[]>([])
  const mode=useRef<'normal'|'undo'|'redo'>('normal')
  const committed=useRef<Data|null>(null)
  const desired=useRef<string|null>(initialLink())
  const desiredTab=useRef<string|null>(initialLink()?initialLink('tab'):null)
  const saving=useRef(false),operating=useRef(false),paused=useRef(false)
  const reading=useRef<AbortController|null>(null)
  const operation=useRef<{key:string;requestId:string}|null>(null)
  const active=useRef(true)
  const pending=writing||busy||dirty||!!problem

  const present=useCallback(()=>{
    const current=committed.current
    if(!current?.doc||!queue.current.length){setData(current);return}
    const doc=current.doc,cells={...doc.cells}
    let {rows,cols}=doc
    for(const batch of queue.current){
      if(batch.sheet!==doc.id||batch.tab!==doc.tab||batch.layout!==doc.layout)break
      for(const {cell,after} of batch.changes){
        if(after){
          cells[cell]=after
          const p=position(cell)!
          rows=Math.max(rows,p.row);cols=Math.max(cols,p.col)
        }else delete cells[cell]
      }
    }
    setData({...current,doc:{...doc,cells,rows,cols}})
  },[])

  // A role can change between typing and saving. Drop the remote snapshot
  // immediately on revocation, but allow copying the user's own pending input.
  const recoverLocal=useCallback((reason:string)=>{
    const recovery=queue.current.flatMap(batch=>batch.changes.map(({cell,after})=>({cell,after})))
    if(input.current)recovery.push(input.current)
    queue.current=[];mode.current='normal';trackDraft(null)
    paused.current=recovery.length>0
    setProblem(paused.current?{message:reason,retryable:false,recovery}:null)
  },[trackDraft])
  const accept=useCallback((page:SheetState)=>{
    const old=committed.current?.doc
    const current=snapshot(page,old)
    if(old?.edit&&old.id===current.doc?.id&&!current.doc.edit)recoverLocal('编辑权限已变更，请先复制尚未保存的内容')
    if(current.doc?.id!==old?.id||current.doc?.tab!==old?.tab||current.doc?.layout!==old?.layout||!current.doc?.edit){
      setHistory(empty)
      if(old?.id!==current.doc?.id||old?.tab!==current.doc?.tab)setCursor('A1')
    }else if(!operating.current&&old?.design!==current.doc.design){
      // Undo must never replace someone else's more recent formatting.
      setHistory(h=>({past:h.past.filter(Array.isArray),future:h.future.filter(Array.isArray)}))
    }
    desired.current=page.active
    desiredTab.current=page.tab
    committed.current=current
    setLoading(false);setLoadError('');setConnected(true)
    present()
  },[present,recoverLocal])

  const forget=useCallback((e:unknown)=>{
    committed.current=null;setData(null);setHistory(empty)
    recoverLocal(message(e))
    setLoadError(message(e));setLoading(false)
  },[recoverLocal])
  const refresh=useCallback(async(force=false)=>{
    if(saving.current||operating.current||paused.current||queue.current.length)return
    if(reading.current&&!force)return
    reading.current?.abort()
    const controller=new AbortController()
    reading.current=controller
    const params=new URLSearchParams()
    const doc=committed.current?.doc
    if(desired.current)params.set('sheet',desired.current)
    if(desiredTab.current)params.set('tab',desiredTab.current)
    if(!force&&doc&&doc.id===desired.current)params.set('since',String(doc.revision))
    const timeout=window.setTimeout(()=>controller.abort('timeout'),15000)
    try{
      const state=await requestSheet<SheetState>(api+'?'+params,undefined,controller.signal)
      if(!controller.signal.aborted&&active.current)accept(state)
    }catch(e){
      if(!active.current||(controller.signal.aborted&&controller.signal.reason!=='timeout'))return
      if(unavailable(e)){forget(e);return}
      setConnected(false)
      if(!committed.current){setLoadError(message(e));setLoading(false)}
    }finally{
      window.clearTimeout(timeout)
      if(reading.current===controller)reading.current=null
    }
  },[api,accept,forget])
  useEffect(()=>{
    active.current=true
    return ()=>{active.current=false;reading.current?.abort()}
  },[])
  useEffect(()=>{
    if(!visible)return
    const check=()=>{if(!document.hidden)void refresh()}
    void refresh(true)
    const timer=window.setInterval(check,2500)
    document.addEventListener('visibilitychange',check)
    window.addEventListener('focus',check)
    window.addEventListener('online',check)
    return ()=>{
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange',check)
      window.removeEventListener('focus',check)
      window.removeEventListener('online',check)
      reading.current?.abort()
      reading.current=null
    }
  },[visible,refresh])

  const sheet=data?.doc?.id,tab=data?.doc?.tab, editable=data?.doc?.edit
  useEffect(()=>{
    if(!visible||!sheet||!editable)return
    const send=()=>{
      if(!document.hidden&&!paused.current)void requestSheet(api,{action:'presence',sheet,tab,cell:cursor})
        .catch(e=>{if(unavailable(e))void refresh(true)})
    }
    const timeout=window.setTimeout(send,450)
    const timer=window.setInterval(send,12000)
    return ()=>{window.clearTimeout(timeout);window.clearInterval(timer)}
  },[api,visible,sheet,tab,editable,cursor,refresh])
  useEffect(()=>{
    if(!visible)return
    const url=new URL(window.location.href)
    if(sheet&&sheetPath(project,sheet))url.searchParams.set('sheet',sheet)
    else if(!loading&&!loadError)url.searchParams.set('sheet','all')
    if(tab&&(tab!==sheet||(data?.page.tabs.length??0)>1))url.searchParams.set('tab',tab)
    else if(!loading&&!loadError)url.searchParams.delete('tab')
    if(url.href!==window.location.href)window.history.replaceState(window.history.state,'',url)
  },[visible,project,sheet,tab,loading,loadError,data?.page.tabs.length])
  useEffect(()=>{
    if(!pending)return
    const warn=(event:BeforeUnloadEvent)=>event.preventDefault()
    window.addEventListener('beforeunload',warn)
    return ()=>window.removeEventListener('beforeunload',warn)
  },[pending])

  async function drain(){
    if(saving.current||paused.current)return
    reading.current?.abort()
    saving.current=true;setWriting(true)
    try{
      while(queue.current.length){
        const batch=queue.current[0]
        const result=await requestSheet<SheetState>(api,batch)
        queue.current.shift()
        if(!active.current)continue
        const intent=mode.current
        mode.current='normal'
        accept(result)
        setHistory(h=>intent==='undo'?{past:h.past.slice(0,-1),future:[...h.future,invert(batch.changes)]}:
          {past:[...h.past.slice(-24),batch.changes],future:intent==='redo'?h.future.slice(0,-1):[]})
      }
    }catch(e){
      if(unavailable(e)){forget(e);return}
      paused.current=true
      const conflict=e instanceof SheetRequestError?e.conflict:undefined
      setProblem({message:message(e),retryable:!(e instanceof SheetRequestError)||e.status>=500||e.status<400||[408,429].includes(e.status),
        ...(conflict&&{conflict:{...conflict,changes:queue.current[0].changes}})})
    }finally{saving.current=false;setWriting(false)}
  }

  function enqueue(changes:Change[],layout:number,intent:'normal'|'undo'|'redo'='normal'){
    if(!changes.length)return
    if(!data?.doc?.edit||operating.current||paused.current)throw new Error('当前无法编辑，请先处理待保存的内容')
    const batch:Pending={action:'cells',sheet:data.doc.id,tab:data.doc.tab,layout,changes:validateChanges(changes),requestId:uuid()}
    checkMergedWrite(data.doc.format,batch.changes.map(c=>c.cell))
    // Check text and total document limits synchronously so the editor keeps its draft on error.
    mergeChanges(data.doc,batch.changes.map(c=>({...c,before:data.doc!.cells[c.cell]??''})))
    if(intent!=='normal')mode.current=intent
    queue.current.push(batch)
    present()
    void drain()
  }
  function resolve(useMine:boolean){
    const c=problem?.conflict
    if(!c)return
    const colliding=new Set(c.conflicts)
    const values=c.current.cells??{}
    const first=queue.current[0]
    first.changes=first.changes.filter(x=>useMine||!colliding.has(x.cell))
      .map(x=>colliding.has(x.cell)?{...x,before:values[x.cell]??''}:x)
    first.requestId=uuid()
    if(!first.changes.length)queue.current.shift()
    mode.current='normal';setHistory(empty)
    paused.current=false;setProblem(null)
    accept(c.current)
    void drain()
  }
  function discard(){
    queue.current=[];paused.current=false;setProblem(null);mode.current='normal'
    present()
    void refresh(true)
  }
  function retry(){
    paused.current=false;setProblem(null)
    void drain()
  }
  function choose(next:string|null,nextTab:string|null=null){
    if(saving.current||operating.current||paused.current||queue.current.length||input.current)return false
    desired.current=next;desiredTab.current=nextTab;setLoading(true);setLoadError('');trackDraft(null)
    committed.current=null;setData(null);setHistory(empty)
    void refresh(true)
    return true
  }
  async function mutate(payload:Record<string,unknown>){
    if(saving.current||operating.current||paused.current||queue.current.length||input.current)
      throw new Error('请等当前修改保存后再操作')
    operating.current=true;setBusy(true);reading.current?.abort()
    if(payload.sheet===data?.doc?.id)payload={tab:data?.doc?.tab,...payload}
    const key=JSON.stringify(payload)
    if(operation.current?.key!==key)operation.current={key,requestId:uuid()}
    try{
      const result=await requestSheet<SheetState>(api,{...payload,requestId:operation.current.requestId})
      operation.current=null
      accept(result)
      return result
    }catch(e){
      if(unavailable(e)||e instanceof SheetRequestError&&e.status===409)queueMicrotask(()=>void refresh(true))
      throw new Error(message(e))
    }finally{operating.current=false;setBusy(false)}
  }

  async function setFormat(raw:SheetFormat,design:number,intent:'normal'|'undo'|'redo'='normal'){
    const doc=data?.doc
    if(!doc?.edit)throw new Error('表格仅可查看')
    if(design!==doc.design)throw new Error('表格格式已更新，请核对后重试')
    const format=normalizeFormat(raw,doc,doc.cells)
    const result=await mutate({action:'format',sheet:doc.id,layout:doc.layout,design,format})
    const saved=result.format!
    // Use the server-normalized snapshots. Never restore cell values as part of a formatting undo.
    setHistory(h=>intent==='undo'?{past:h.past.slice(0,-1),future:[...h.future,{from:saved,to:doc.format}]}:
      {past:[...h.past.slice(-24),{from:doc.format,to:saved}],future:intent==='redo'?h.future.slice(0,-1):[]})
  }
  function restore(intent:'undo'|'redo'){
    const doc=data?.doc,undoing=intent==='undo'
    const c=(undoing?history.past:history.future).at(-1)
    if(!c||!doc||pending)return
    const fail=(e:unknown)=>toast.error(e instanceof Error?e.message:'无法撤销或重做')
    if(Array.isArray(c)){
      try{enqueue(undoing?invert(c):c,doc.layout,intent)}catch(e){fail(e)}
    }else if(JSON.stringify(doc.format)!==JSON.stringify(undoing?c.to:c.from)){
      toast.error('其他成员已调整表格格式，无法撤销旧格式')
    }else void setFormat(undoing?c.from:c.to,doc.design,intent).catch(fail)
  }
  const undo=()=>restore('undo'),redo=()=>restore('redo')
  return {api,data,loading,loadError,connected,problem,pending,writing,busy,choose,mutate,enqueue,setFormat,
    paused:!!problem,resolve,discard,retry,refresh:()=>refresh(true),cursor,setCursor,trackDraft,
    unsaved:()=>problem?.recovery??queue.current.flatMap(item=>item.changes),
    undo:history.past.length&&!pending?undo:null,redo:history.future.length&&!pending?redo:null}
}
