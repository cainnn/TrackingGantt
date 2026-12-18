'use client'

import { useEffect,useRef,useState } from 'react'
import { toast } from 'sonner'
import { uuid } from '@/lib/uuid'
import { tabName,type SheetDocument,type SheetTab } from '@/lib/sheets/model'
import WorkspaceIcon from '../WorkspaceIcon'
import { Modal,timestamp } from './SheetDialogs'
import type { useSharedSheets } from './useSharedSheets'

type Sync=ReturnType<typeof useSharedSheets>
type Props={sync:Sync;doc:SheetDocument}
type TabAction='addTab'|'duplicateTab'|'renameTab'|'archiveTab'|'restoreTab'|'moveTab'

export function WorkbookList({sync,close,create,archives,choose}:{
  sync:Sync;close:()=>void;create:()=>void;archives:()=>void;choose:(id:string)=>void
}){
  const {sheets,active,archived,canCreate}=sync.data!.page
  const [query,search]=useState('')
  const matches=sheets.filter(s=>s.name.toLowerCase().includes(query.trim().toLowerCase()))
  return <Modal title="项目工作簿" close={close} footer={<>
    {archived.length>0&&<button onClick={archives}>已归档的工作簿 ({archived.length})</button>}
    <button onClick={close}>关闭</button>
    {canCreate&&<button className="ss-primary" onClick={create}><WorkspaceIcon name="plus" size={15}/>新建工作簿</button>}
  </>}>
    {sheets.length>5&&<input type="search" aria-label="搜索工作簿" placeholder="搜索工作簿名称" value={query} onChange={e=>search(e.target.value)}/>}
    <div className="ss-books-list">
      {matches.map(book=><button key={book.id} aria-current={book.id===active?'page':undefined} onClick={()=>choose(book.id)}>
        <WorkspaceIcon name="sheet" size={22}/>
        <span><strong>{book.name}</strong>
          <small>{book.author} · {timestamp(book.updated)} · {book.manage?'可管理':book.edit?'可编辑':'只读'}</small>
        </span>
        {book.audience==='selected'&&<WorkspaceIcon name="lock" size={14}/>}
        {book.id===active&&<WorkspaceIcon name="check" size={17}/>}
      </button>)}
      {!matches.length&&<small>没有匹配的工作簿</small>}
    </div>
  </Modal>
}

function suggestName(tabs:SheetTab[],base?:string){
  const names=new Set(tabs.map(t=>t.name.toLowerCase()))
  for(let i=1;;i++){
    const suffix=i===1?' 副本':' 副本 '+i
    const name=base?base.slice(0,31-suffix.length).replace(/[\ud800-\udbff]$/,'')+suffix:'工作表'+i
    if(!names.has(name.toLowerCase()))return name
  }
}
function EditTab({sync,doc,tab,close}:Props&{tab?:SheetTab;close:()=>void}){
  const {tabs,archivedTabs}=sync.data!.page
  const index=tabs.findIndex(t=>t.id===tab?.id)
  const [name,change]=useState(()=>tab?.name??suggestName([...tabs,...archivedTabs]))
  const [newId]=useState(()=>uuid())
  const [confirm,setConfirm]=useState(false)
  const [error,setError]=useState('')
  const field=useRef<HTMLInputElement>(null)
  const busy=sync.busy||sync.writing||sync.paused
  const stale=!!tab&&tabs[index]?.name!==tab.name
  useEffect(()=>{field.current?.select()},[confirm])
  async function submit(action:TabAction,other:Record<string,unknown>={}){
    if(busy||stale)return
    try{
      const next=action==='duplicateTab'?suggestName([...tabs,...archivedTabs],tab?.name):
        action==='addTab'||action==='renameTab'?tabName(name):undefined
      const nextTab=action==='addTab'||action==='duplicateTab'?newId:undefined
      await sync.mutate({sheet:doc.id,tab:tab?.id??doc.tab,revision:doc.revision,action,name:next,nextTab,...other})
      close()
    }catch(e){setError(e instanceof Error?e.message:'工作表操作失败，请重试')}
  }
  const disabled=busy||stale
  return <Modal title={confirm?'归档工作表':tab?'工作表操作':'新建工作表'} close={close} busy={busy} footer={<>
    <button disabled={busy} onClick={()=>confirm?setConfirm(false):close()}>{confirm?'返回':'取消'}</button>
    {confirm?<button className="ss-warning" disabled={disabled} onClick={()=>void submit('archiveTab')}>确认归档</button>:
      <button className="ss-primary" form="ss-tab-name" disabled={disabled||!name.trim()||name.trim()===tab?.name}>
        {tab?'保存名称':'添加工作表'}</button>}
  </>}>
    {confirm?<p>归档「{tab?.name}」后，成员将看不到这张工作表。有编辑权限的成员可在工作表操作中恢复。</p>:<>
      <form id="ss-tab-name" onSubmit={e=>{e.preventDefault();void submit(tab?'renameTab':'addTab')}}>
        <label className="ss-label">工作表名称<input ref={field} aria-label="工作表名称" value={name} required maxLength={31} onChange={e=>change(e.target.value)}/></label>
      </form>
      {tab?<div className="ss-tab-actions">
        <button disabled={disabled||index===0} onClick={()=>void submit('moveTab',{step:-1})}>← 左移</button>
        <button disabled={disabled||index===tabs.length-1} onClick={()=>void submit('moveTab',{step:1})}>右移 →</button>
        <button disabled={disabled||tabs.length>=50} onClick={()=>void submit('duplicateTab')}>复制工作表</button>
        <button disabled={disabled||tabs.length===1} title={tabs.length===1?'需要保留至少一张工作表':'归档工作表'} onClick={()=>setConfirm(true)}>
          <WorkspaceIcon name="archive" size={15}/>归档工作表</button>
      </div>:<small>这张工作表将与「{doc.name}」中的其他工作表共享相同的访问权限。</small>}
      {archivedTabs.length>0&&<><h3>已归档的工作表</h3>
        {archivedTabs.map(t=><div className="ss-archived" key={t.id}><span>{t.name}</span>
          <button disabled={disabled} onClick={()=>void submit('restoreTab',{tab:t.id})}>恢复工作表</button></div>)}</>}
    </>}
    {stale&&<p role="alert">该工作表已变更，请关闭后重新打开。</p>}
    {error&&<p role="alert">{error}</p>}
  </Modal>
}

export function SheetTabs({sync,doc,visible}:Props&{visible:boolean}){
  const {tabs,peers}=sync.data!.page
  const strip=useRef<HTMLDivElement>(null)
  const [target,setTarget]=useState<SheetTab|'new'|null>(null)
  const active=tabs.find(t=>t.id===doc.tab)!
  const busy=sync.busy||sync.writing||sync.paused
  const index=tabs.indexOf(active)
  useEffect(()=>{
    if(!visible||!doc.edit)setTarget(null)
    const el=strip.current?.querySelector<HTMLElement>('[aria-current=page]')
    if(el&&visible)el.scrollIntoView({block:'nearest',inline:'nearest'})
  },[doc.tab,visible,doc.edit,index])
  return <>
    {doc.edit&&<button className="ss-add-tab" title="新建工作表" aria-label="新建工作表" disabled={busy||tabs.length>=50}
      onClick={()=>setTarget('new')}><WorkspaceIcon name="plus" size={18}/></button>}
    <div ref={strip} className="ss-tabs" role="navigation" aria-label="工作表">
      {tabs.map(t=>{
        const current=t.id===doc.tab
        const people=peers.filter(p=>p.tab===t.id).map(p=>p.name)
        return <div className="ss-tab" key={t.id}>
          <button title={t.name+(people.length?' · '+people.join('、')+' 正在编辑':'')} aria-current={current?'page':undefined}
            disabled={busy&&!current} onClick={()=>{
              if(!current&&!sync.choose(doc.id,t.id))toast.info('请等当前工作表保存完成')
            }}
            onDoubleClick={()=>{if(current&&doc.edit&&!busy)setTarget(t)}}
            onContextMenu={e=>{if(doc.edit&&!busy){e.preventDefault();setTarget(t)}}}>
            {people.length>0&&<i/>}<span>{t.name}</span>
          </button>
          {current&&doc.edit&&<button className="ss-tab-menu" title="工作表操作" aria-label="工作表操作" disabled={busy}
            onClick={()=>setTarget(t)}><WorkspaceIcon name="down" size={14}/></button>}
        </div>
      })}
    </div>
    {target&&visible&&doc.edit&&!sync.problem&&<EditTab doc={doc} sync={sync} tab={target==='new'?undefined:target} close={()=>setTarget(null)}/>}
  </>
}
