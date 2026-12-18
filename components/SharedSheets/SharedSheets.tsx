'use client'

import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { ProgressMode, Task } from '@/types'
import type { ProjectSettings } from '@/lib/projectSettings'
import { buildTaskOutline } from '@/lib/taskOutline'
import { assignedNames, workspaceProgress, type WorkspaceData } from '@/lib/projectWorkspace'
import { fromMatrix } from '@/lib/sheets/clipboard'
import { columnName, type Position, type SheetDocument, type Structure } from '@/lib/sheets/model'
import WorkspaceIcon from '../WorkspaceIcon'
import { SheetTabs, WorkbookList } from './SheetTabs'
import type { WorkbookExport } from '@/lib/sheets/files'
import { requestSheet, SheetRequestError, useSharedSheets } from './useSharedSheets'
import { ArchiveList, CreateSheet, History, Modal, Rename, ResolveEdits, ShareSheet, timestamp, type Source } from './SheetDialogs'
import SheetGrid from './SheetGrid'
import './sheets.css'

type Props={
  project:string;visible:boolean;tasks:Task[];meta:WorkspaceData['taskMeta']
  statusDate:string|null;progressMode:ProgressMode;settings?:ProjectSettings|null;hourly:boolean;ready:boolean
}
type Dialog=Source|'books'|'rename'|'share'|'history'|'archives'
type Confirmation={sheet:string;revision:number;tab?:string;tabRevision?:number;label:string;op?:Structure}

function Blank({canCreate,open}:{canCreate:boolean;open:(source:Source)=>void}){
  return <div className="ss-empty">
    <svg width="162" height="102" viewBox="0 0 162 102" fill="none" aria-hidden="true">
      <rect x="24" y="6" width="126" height="84" rx="9" fill="#e5effd" transform="rotate(5 85 52)"/>
      <rect x="13" y="12" width="126" height="84" rx="7" fill="#fff" stroke="#bfd2e6"/>
      <path d="M14 19q0-6 6-6h112q6 0 6 6v9H14Z" fill="#d5ede7"/>
      <path d="M45 13v82M94 13v82M14 28h124M14 45h124M14 62h124M14 79h124" stroke="#d6e3ee"/>
      <path d="M22 37h15m-15 16h15m-15 17h15m-15 17h15" stroke="#bdcde2" strokeWidth="3" strokeLinecap="round"/>
      <rect x="45" y="45" width="49" height="17" fill="#e4efff" stroke="#2470da" strokeWidth="2"/>
      <rect x="94" y="62" width="45" height="17" fill="#daf7ec" stroke="#0b9376" strokeWidth="2"/>
      <path d="m86 56 4 20 5-8 9-3Z" fill="#2470da" stroke="white" strokeLinejoin="round"/>
      <path d="m142 75 6 20 4-9 9-3Z" fill="#0b9376" stroke="white" strokeLinejoin="round"/>
    </svg>
    <h2>{canCreate?'和项目成员一起填表':'暂无可查看的工作簿'}</h2>
    {canCreate?<><p>共同记录到货、验收或问题跟进情况。工作簿独立保存，不会更改甘特图。</p>
      <div><button className="ss-primary" onClick={()=>open('blank')}><WorkspaceIcon name="plus"/>新建工作簿</button>
        <button onClick={()=>open('tasks')}>从项目任务生成</button>
        <button onClick={()=>open('file')}>导入 Excel / CSV</button></div></>:
      <p>项目成员分享工作簿后，会在这里显示。你也可以联系项目管理员申请访问。</p>}
  </div>
}

export default function SharedSheets({project,visible,tasks,meta,statusDate,progressMode,settings,hourly,ready}:Props){
  const sync=useSharedSheets(project,visible)
  const [dialog,open]=useState<Dialog|null>(null)
  const [confirm,setConfirm]=useState<Confirmation|null>(null)
  const [jump,setJump]=useState<Position>()
  const [exporting,setExporting]=useState(false)
  const [error,setError]=useState('')
  const menu=useRef<HTMLDetailsElement>(null)
  const doc=sync.data?.doc, page=sync.data?.page
  const blocked=sync.busy||sync.writing||sync.paused
  const close=()=>{open(null);setConfirm(null);setError('')}
  useEffect(()=>{
    const hide=(e:Event)=>{if(menu.current&&!menu.current.contains(e.target as Node))menu.current.open=false}
    document.addEventListener('pointerdown',hide)
    document.addEventListener('focusin',hide)
    return ()=>{document.removeEventListener('pointerdown',hide);document.removeEventListener('focusin',hide)}
  },[])
  useEffect(()=>{
    if(!visible||!page){open(null);setConfirm(null);setError('')}
  },[visible,!!page])
  function taskData(){
    if(!ready)throw new Error('请等项目任务和成员信息载入后再试')
    const date=(v:string|null)=>(v||'').slice(0,hourly?16:10).replace('T',' ')
    const {rows,numbers}=buildTaskOutline(tasks)
    const ordered=rows.map(r=>r.task).concat(tasks.filter(t=>!numbers.has(t.id)))
    const literal=(v:string)=>/^[=']/.test(v)?"'"+v:v
    return fromMatrix([['编号','任务名称','负责人','开始日期','结束日期','完成比例','备注','任务编码'],
      ...ordered.map(t=>[
        // Outline 1.10 must remain distinct from 1.1 in both the sheet and Excel.
        numbers.has(t.id)?"'"+numbers.get(t.id):'',literal(t.name),literal(assignedNames(t,meta[t.id]).join('、')),
        date(t.start_date),date(t.end_date),workspaceProgress(t,meta,statusDate,progressMode,settings)+'%',
        literal(t.note||''),t.task_code?"'"+t.task_code:'',
      ])])
  }
  async function download(sheet:SheetDocument){
    try{
      setExporting(true)
      const {exportWorkbook}=await import('@/lib/sheets/files')
      try{
        const book=await requestSheet<WorkbookExport>(sync.api+'?sheet='+sheet.id+'&panel=workbook')
        await exportWorkbook(book)
      }catch(e){
        if(!(e instanceof SheetRequestError&&e.status===413))throw e
        const name=page?.tabs.find(t=>t.id===sheet.tab)?.name??'工作表'
        await exportWorkbook({name:sheet.name+'-'+name,tabs:[{...sheet,name}]})
        toast.info('工作簿较大，本次仅导出当前工作表')
      }
    }catch(e){
      console.error('Failed to export shared sheet',e instanceof Error?e.name:'unknown error')
      toast.error('导出表格失败，请稍后重试')
    }
    finally{setExporting(false)}
  }
  async function apply({op,sheet,revision,tab,tabRevision}:Confirmation){
    try{
      await sync.mutate({action:op?'structure':'archive',sheet,revision,op,...(op&&{tab,tabRevision})})
      if(op){
        const index=op.mode==='remove'?Math.min(op.index,Math.max(1,(op.axis==='row'?doc!.rows:doc!.cols)-op.count)):op.index
        setJump(op.axis==='row'?{row:index,col:1}:{row:1,col:index})
      }else toast.success('已归档，可在窗口底部恢复',{position:'top-center'})
      close()
    }catch(e){
      const message=e instanceof Error?e.message:'操作失败，请重试'
      if(confirm)setError(message)
      else toast.error(message)
    }
  }
  function structure(op:Structure){
    if(!doc?.edit||blocked)return
    const label=op.axis==='row'?'第 '+op.index+' 行':'第 '+columnName(op.index)+' 列'
    const next={sheet:doc.id,revision:doc.revision,tab:doc.tab,tabRevision:doc.tabRevision,op,label:op.count===1?label:'从'+label+'开始的 '+op.count+(op.axis==='row'?' 行':' 列')}
    if(op.mode==='remove')setConfirm(next)
    else void apply(next)
  }
  function choose(sheet:string){
    if(sheet===doc?.id)return close()
    if(sync.choose(sheet)){setJump(undefined);close()}
    else toast.info('请等当前表格保存完成')
  }
  const peers=page?.peers??[]
  const state=!sync.connected?'连接中断':sync.paused?'保存中断':sync.writing||sync.busy?'保存中…':sync.pending?'正在编辑':doc?.edit?'已保存':'只读'
  return <section className="shared-sheets" aria-label="共享表格" onKeyDown={e=>{
    e.stopPropagation()
    if(e.key==='Escape'&&menu.current)menu.current.open=false
  }}>
    {!page?<div className="ss-empty" role="status">{sync.loading?'正在载入表格…':<>
      <h2>{sync.loadError||'暂时无法打开表格'}</h2>
      <div><button onClick={()=>void sync.refresh()}>重新加载</button><button className="ss-primary" onClick={()=>sync.choose(null)}>返回工作簿列表</button></div>
    </>}</div>:doc?<>
      <div className="ss-top">
        <div className="ss-name">
          <WorkspaceIcon name="sheet" size={21}/>
          <h2 title={doc.name}>{doc.name}</h2>
          {doc.manage&&<details ref={menu}>
            <summary aria-label="工作簿操作" title="工作簿操作"><WorkspaceIcon name="down" size={16}/></summary>
            <div onClick={()=>{if(menu.current)menu.current.open=false}}>
              <button disabled={blocked} onClick={()=>open('rename')}><WorkspaceIcon name="edit" size={16}/>重命名</button>
              <button disabled={blocked} onClick={()=>setConfirm({sheet:doc.id,revision:doc.revision,label:doc.name})}><WorkspaceIcon name="archive" size={16}/>归档工作簿</button>
            </div>
          </details>}
          <button className="ss-state" title={sync.connected?doc.author+' · '+timestamp(doc.updated):'重新连接'}
            data-offline={!sync.connected||sync.paused} disabled={sync.connected} onClick={()=>void sync.refresh()}>
            <i/>{state}</button>
        </div>
        {!!peers.length&&<div className="ss-peers" aria-label="正在协作">
          {peers.slice(0,4).map(p=><span key={p.id} title={p.name+' · '+(page.tabs.find(t=>t.id===p.tab)?.name??'')+' · '+p.cell}>{p.name.slice(0,1)}</span>)}
          {peers.length>4&&<span title={peers.slice(4).map(p=>p.name).join('、')}>+{peers.length-4}</span>}
        </div>}
        <button className="ss-history-button" aria-label="编辑记录" title="编辑记录" onClick={()=>open('history')}><WorkspaceIcon name="history" size={17}/><span>编辑记录</span></button>
        <button aria-label="导出 Excel" title="导出 Excel 工作簿（公式将保存为计算结果）" disabled={blocked||exporting} onClick={()=>void download(doc)}>
          <WorkspaceIcon name="export" size={16}/><span>{exporting?'导出中':'导出'}</span></button>
        <button className="ss-primary" onClick={()=>open('share')}><WorkspaceIcon name="link" size={17}/>共享</button>
      </div>
      <SheetGrid key={doc.tab} doc={doc} sync={sync} structure={structure} visible={visible} jump={jump}/>
    </>:<Blank canCreate={page.canCreate} open={open}/>}
    {page&&(doc||page.archived.length>0)&&<div className="ss-bottom">
      {doc&&<>
        <button disabled={blocked} className="ss-books-btn" aria-label="切换工作簿" title="切换工作簿" onClick={()=>open('books')}>
          <WorkspaceIcon name="sheet" size={17}/><span>工作簿</span><WorkspaceIcon name="down" size={13}/>
        </button>
        <SheetTabs key={doc.id} doc={doc} sync={sync} visible={visible}/>
      </>}
      {page.canCreate&&<button className="ss-add" disabled={blocked} onClick={()=>open('blank')} title="新建工作簿" aria-label="新建工作簿">
        <WorkspaceIcon name="plus"/><span>新建工作簿</span></button>}
      {!!page.archived.length&&<button disabled={blocked} onClick={()=>open('archives')} title="已归档的工作簿" aria-label="已归档的工作簿">
        <WorkspaceIcon name="archive" size={16}/><span>已归档 ({page.archived.length})</span></button>}
    </div>}
    {visible&&page&&!sync.problem&&<>
      {dialog==='books'&&<WorkbookList sync={sync} close={close} choose={choose} create={()=>open('blank')} archives={()=>open('archives')}/>}
      {dialog==='archives'&&<ArchiveList sync={sync} close={close}/>}
      {page.canCreate&&(dialog==='blank'||dialog==='tasks'||dialog==='file')&&<CreateSheet source={dialog} sync={sync} close={close}
        taskData={taskData} done={share=>{setJump(undefined);open(share?'share':null)}}/>}
      {doc&&dialog==='history'&&<History sync={sync} doc={doc} close={close}/>}
      {doc&&dialog==='share'&&<ShareSheet project={project} sync={sync} doc={doc} close={close}/>}
      {doc?.manage&&dialog==='rename'&&<Rename sync={sync} doc={doc} close={close}/>}
      {doc&&confirm&&confirm.sheet===doc.id&&<Modal title={confirm.op?'删除选中的行列':'归档工作簿'} close={close} busy={sync.busy} footer={<>
        <button disabled={sync.busy} onClick={close}>取消</button>
        <button className="ss-warning" disabled={sync.busy} onClick={()=>void apply(confirm)}>{confirm.op?'确认删除':'确认归档'}</button></>}>
        <p>{confirm.op?'确定删除'+confirm.label+'？其中的内容会被删除，引用这些位置的公式可能失效。此操作无法撤销。':
          '归档「'+confirm.label+'」后，成员将无法查看或编辑整本工作簿。工作簿管理员可随时恢复。'}</p>
        {error&&<p role="alert">{error}</p>}
      </Modal>}
    </>}
    {visible&&sync.problem&&<ResolveEdits sync={sync}/>}
  </section>
}
