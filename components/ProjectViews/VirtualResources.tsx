'use client'
import {useState} from 'react'
import ResourceLoadLink from '../TeamWorkspace/ResourceLoadLink'
import ConvertResource from './ConvertResource'
import type {Task} from '@/types'
import { useScheduleOptions } from '@/lib/client/useScheduleOptions'
import { resourceQuantity } from '@/lib/projectBudget'
import {useResourceDirectory} from '@/lib/client/useResourceDirectory'
import {RESOURCE_KINDS,costUnit,quantityUnit,resourceCost,type ResourceKind,type VirtualResource} from '@/lib/teamWorkspace'

export default function VirtualResources({project,tasks,readOnly:locked,onResourcesChanged}:{project:string;tasks:Task[];readOnly:boolean;onResourcesChanged?:(ids:string[])=>void}) {
  const {data,error,busy,reload,save:persist}=useResourceDirectory(project,true)
  const { settings } = useScheduleOptions()
  const readOnly=locked||!data?.canManage
  const [conversion,setConversion]=useState<VirtualResource|null>(null)
  const [notice,setNotice]=useState('')
  async function save(patch: Record<string, unknown>) {
    if (!await persist(patch)) return false
    const ids = typeof patch.task === 'string' ? [patch.task] : data?.assignments.filter(a =>
      patch.action === 'edit' ? a.resource_id === patch.resource : Array.isArray(patch.ids) && patch.ids.includes(a.resource_id)).map(a => a.task_id) ?? []
    onResourcesChanged?.(ids)
    return true
  }
  const [search,setSearch]=useState(''),[selected,setSelected]=useState<string[]>([])
  const [form,setForm]=useState<'create'|'link'|'edit'|null>(null),[resource,setResource]=useState('')
  const [name,setName]=useState(''),[kind,setKind]=useState<ResourceKind>('labor'),[rate,setRate]=useState('0'),[capacity,setCapacity]=useState('8')
  const [detail,setDetail]=useState(''),[task,setTask]=useState(''),[quantity,setQuantity]=useState('1')
  const active=data?.resources.find(r=>r.id===detail)
  const automatic = active?.kind === 'labor' && settings?.workloadMode === 'duration'
  const effective = active && automatic ? resourceQuantity(active,Number(quantity),tasks.find(t=>t.id===task),settings) : Number(quantity)
  const rows=data?.resources.filter(r=>r.name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()))??[]
  const allocations=data?.assignments.filter(a=>a.resource_id===detail)??[]
  function values(r?:VirtualResource) {
    setResource(r?.id??'');setName(r?.name??'');setKind(r?.kind??'labor');setRate(String(r?.rate??0));setCapacity(String(r?.capacity??8))
  }
  function open(action:typeof form,r?:VirtualResource){values(r);setForm(action)}
  return <div className="resource-directory">
    <p>虚拟资源仅用于排期、工作负载和成本，不可登录、不占席位，也不会收到任务通知。</p>
    {notice&&<p className="conversion-success" role="status">{notice}</p>}
    {conversion&&data?.canConvert&&<ConvertResource key={conversion.id} source={conversion} project={project} revision={data.revision}
      count={data.assignments.filter(a=>a.resource_id===conversion.id).length}
      onClose={()=>setConversion(null)} onSuccess={(ids,username)=>{
        setNotice('已将「'+conversion.name+'」的 '+ids.length+' 项任务转交给 '+username)
        setSelected(items=>items.filter(id=>id!==conversion.id));setConversion(null);setDetail('');reload()
        onResourcesChanged?.(ids)
      }}/>}
    <div className="resource-tools"><input type="search" aria-label="按资源名称搜索" placeholder="按资源名称搜索" value={search} onChange={e=>setSearch(e.target.value)} />
      {!readOnly&&<><button disabled={!data||busy} onClick={()=>open('create')}>＋ 创建资源</button>
      <button disabled={!data||busy} onClick={()=>open('link',data?.catalog[0])}>从团队选择</button>
      {selected.length>0&&<button disabled={busy} onClick={async()=>{if(confirm('从本项目移除所选资源及其任务分配？')&&await save({action:'remove',ids:selected})){setSelected([]);setDetail('')}}}>移除所选（{selected.length}）</button>}</>}
    </div>
    {error&&<p role="alert">{error} <button onClick={reload}>重新加载</button></p>}
    {!data&&!error&&<p role="status">正在读取资源…</p>}
    {!readOnly&&form&&<form className="resource-form" onSubmit={async e=>{e.preventDefault();if(await save({action:form,resource,name,kind,rate:Number(rate),capacity:Number(capacity)}))setForm(null)}}>
      {form==='link'?<label>团队资源<select required value={resource} onChange={e=>values(data?.catalog.find(r=>r.id===e.target.value))}>
        <option value="">选择可用资源</option>{data?.catalog.map(r=><option key={r.id} value={r.id}>{r.name}</option>)}</select></label>:
        <label>资源名称<input required maxLength={100} disabled={form==='edit'} value={name} onChange={e=>setName(e.target.value)} /></label>}
      <label>类型<select value={kind} disabled={form==='edit'} onChange={e=>setKind(e.target.value as ResourceKind)}>{Object.entries(RESOURCE_KINDS).filter(([k])=>data?.showCost||k!=='fixed').map(([k,l])=><option key={k} value={k}>{l}</option>)}</select></label>
      {data?.showCost&&<label>{kind==='fixed'?'默认金额':'单价'}（{costUnit[kind]}）<input type="number" required min="0" max="100000000" step=".01" value={rate} onChange={e=>setRate(e.target.value)} /></label>}
      {kind==='labor'&&<label>每日容量（小时）<input type="number" required min="0" max="24" step=".01" value={capacity} onChange={e=>setCapacity(e.target.value)} /></label>}
      <button disabled={busy||form==='link'&&!resource}>保存资源</button><button type="button" onClick={()=>setForm(null)}>取消</button>
      {form==='link'&&!data?.catalog.length&&<p>暂无可添加的团队资源。</p>}
    </form>}
    <div className="load-table-scroll"><table className="workspace-table"><thead><tr>
      {!readOnly&&<th><input type="checkbox" aria-label="全选当前资源" checked={!!rows.length&&rows.every(r=>selected.includes(r.id))} onChange={e=>setSelected(e.target.checked?rows.map(r=>r.id):[])} /></th>}
      <th>资源</th><th>类型</th>{data?.showCost&&<th>成本</th>}<th>已分配任务</th><th>操作</th></tr></thead>
      <tbody>{rows.map(r=><tr key={r.id}>{!readOnly&&<td><input type="checkbox" aria-label={'选择'+r.name} checked={selected.includes(r.id)} onChange={e=>setSelected(e.target.checked?[...selected,r.id]:selected.filter(v=>v!==r.id))} /></td>}
        <td>{r.name}{r.kind==='labor'&&<ResourceLoadLink kind="virtual" id={r.id} name={r.name}/>}</td><td>{RESOURCE_KINDS[r.kind]}</td>{data?.showCost&&<td>{r.rate} {costUnit[r.kind]}</td>}<td>{data?.assignments.filter(a=>a.resource_id===r.id).length}</td><td>
          <button onClick={()=>{setDetail(r.id);setTask('');setQuantity(String(r.kind==='fixed'?r.rate:1))}}>任务分配</button>
          {!readOnly&&data?.showCost&&<button onClick={()=>open('edit',r)}>设置成本</button>}
          {!readOnly&&data?.canConvert&&r.kind==='labor'&&<button className="convert-trigger" disabled={busy}
            onClick={()=>{setForm(null);setNotice('');setConversion(r)}}>转换为真实用户</button>}</td></tr>)}</tbody></table></div>
    {data&&!rows.length&&<p className="workspace-empty">{search?'没有匹配的资源':'项目中还没有虚拟资源'}</p>}
    {active&&<section className="resource-assignments"><div className="view-heading"><h3>{active.name} · 任务分配</h3><button onClick={()=>setDetail('')}>关闭</button></div>
      {!readOnly&&<form className="resource-form" onSubmit={async e=>{e.preventDefault();if(await save({action:'assign',resource:active.id,task,quantity:automatic ? allocations.find(a=>a.task_id===task)?.quantity ?? effective : effective}))setTask('')}}>
        <label>任务<select required value={task} onChange={e=>{setTask(e.target.value);const existing=allocations.find(a=>a.task_id===e.target.value);setQuantity(String(existing?.quantity??(active.kind==='fixed'?active.rate:1)))}}>
          <option value="">选择任务</option>{tasks.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
        <label>{active.kind==='fixed'?'固定金额':'分配量'}（{quantityUnit[active.kind]}）<input required type="number" min="0" max="100000000" step=".01" disabled={automatic} value={automatic?effective:quantity} onChange={e=>setQuantity(e.target.value)} /></label><button disabled={!task||busy}>保存分配</button></form>}
      {!automatic&&allocations.some(a=>a.task_id===task&&a.dailyHours)&&
        <p className="view-note">此任务已按天分配。更改总量会恢复自动分摊，调整各天工时请前往工作负载中的「设置人员工时」。</p>}
      {allocations.map(a=>{const t=tasks.find(t=>t.id===a.task_id);const qty=resourceQuantity(active,a.quantity,t,settings);return t&&<div className="resource-allocation" key={a.task_id}><strong>{t.name}</strong><span>{qty} {quantityUnit[active.kind]}{automatic?'（按工期计算）':a.dailyHours?'（按天分配）':''}{data?.showCost&&' · '+resourceCost(active.kind,active.rate,qty)+' 元'}</span>
        {!readOnly&&<button disabled={busy} onClick={()=>save({action:'unassign',resource:active.id,task:a.task_id})}>取消分配</button>}</div>})}
      {!allocations.length&&<p>尚未分配任务</p>}</section>}
  </div>
}
