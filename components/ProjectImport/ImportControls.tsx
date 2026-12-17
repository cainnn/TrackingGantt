import { useState } from 'react'
import type { ImportSheet } from '@/lib/client/importWorkbook'
import type { ImportDirectory, ParseResult } from '@/lib/importPlan'
import { resourceRows, type ResourceMap } from '@/lib/client/importOptions'

const paths = {
  import:'M12 3v12m-5-5 5 5 5-5M4 13H2v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6h-2',
  upload:'M7 19H5a4 4 0 1 1 0-8 7 7 0 0 1 14 0 4 4 0 1 1 0 8h-2M8 14l4-4 4 4m-4-4v11',
  close:'M5 5l14 14M5 19 19 5', back:'M20 12H4m7-7-7 7 7 7',
  forward:'M4 12h16m-7 7 7-7-7-7', right:'M9 5l7 7-7 7', down:'M12 3v17m-6-6 6 6 6-6',
  trash:'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7',
  file:'M5 2h9l5 5v15H5zM14 2v6h5M8 12h8m-8 5h8',
  gear:'M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7ZM10 2h4l.6 2.6 2 .9 2.3-1.3 2.7 3-1.5 2.4.5 1.8L23 12l-.6 3.9-2.4.3-1.3 1.8.4 2.4-3.5 1.5-1.7-1.9h-3.8l-1.7 1.9-3.5-1.5.4-2.4L4 16.2l-2.4-.3L1 12l2.4-.6.5-1.8-1.5-2.4 2.7-3 2.3 1.3 2-.9Z',
  refresh:'M21 10a9 9 0 1 0-2 8M21 4v6h-6', check:'M4 12l5 5L20 6',
  fields:'M3 3h18v18H3zM3 9h18M9 9v12M15 9v12',
  search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0ZM15 15l6 6',
}
export function Icon({name,size=16}:{name:keyof typeof paths;size?:number}) {
  return <svg aria-hidden="true" viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]}/></svg>
}

export const PAGE_SIZE = 50
export function Pages({page,count,change}:{page:number;count:number;change:(value:number)=>void}) {
  const max=Math.ceil(count/PAGE_SIZE)
  if (max<=1) return null
  return <div className="pi-pages"><span>共 {count} 行</span>
    <button type="button" disabled={!page} onClick={()=>change(page-1)}>上一页</button>
    <select aria-label="跳至页" value={page} onChange={e=>change(+e.target.value)}>
      {Array.from({length:max},(_,i)=><option key={i} value={i}>{i+1} / {max}</option>)}
    </select>
    <button type="button" disabled={page>=max-1} onClick={()=>change(page+1)}>下一页</button>
  </div>
}

export function SheetPreview({sheet,header,select}:{sheet:ImportSheet;header:number|null;select?:(value:number)=>void}) {
  const [page,setPage]=useState(()=>select ? Math.max(0,Math.floor(sheet.rows.findIndex(r=>r.number===header)/PAGE_SIZE)) : 0)
  const data = select ? sheet.rows.slice(page*PAGE_SIZE,(page+1)*PAGE_SIZE) : sheet.rows.slice(0,12)
  return <>
    <div className={select ? 'pi-scroll pi-headers' : 'pi-scroll pi-preview'} key={page}>
      <table><tbody>{data.map(r=><tr key={r.number} className={r.number===header?'pi-chosen':header && r.number<header?'pi-faded':''}
        onClick={()=>select?.(r.number)}>
        <th scope="row">{select ? <button type="button" aria-pressed={header===r.number} aria-label={`将第 ${r.number} 行设为表头`} onClick={e=>{e.stopPropagation();select(r.number)}}>{r.number}</button> : r.number}</th>
        {r.cells.map((v,i)=><td title={v} key={i}>{v}</td>)}
        {select && <td className="pi-select-header"><button type="button" tabIndex={-1}>{header===r.number?'已选表头':'设为表头'}</button></td>}
      </tr>)}</tbody></table>
    </div>
    {select && <Pages count={sheet.rows.length} page={page} change={setPage}/>}
  </>
}

export function ResourceTable({plan,directory,matches,onChange}:{plan:ParseResult;directory:ImportDirectory;matches:ResourceMap;onChange:(v:ResourceMap)=>void}) {
  const sources=resourceRows(plan.tasks)
  const [page,setPage]=useState(0)
  const [search,setSearch]=useState('')
  const visible=sources.filter(s=>s.name.toLowerCase().includes(search.trim().toLowerCase()))
  const names=new Set(directory.resources.map(r=>r.name.toLowerCase()))
  const candidates=sources.filter(r=>!names.has(r.name.toLowerCase()) && ['skip','new'].includes(matches.get(r.name) ?? 'skip'))
  const create=candidates.length>0 && candidates.every(r=>matches.get(r.name)==='new')
  const members=[...matches.values()].some(m=>m.startsWith('member:'))
  return <>
    <div className="pi-tools">
      <label><input type="checkbox" checked={create} disabled={!candidates.length} onChange={e=>{
        const next=new Map(matches)
        for (const r of candidates) next.set(r.name,e.target.checked?'new':'skip')
        onChange(next)
      }}/>将未匹配的名称建为虚拟资源</label>
      <span className="pi-muted">共 {sources.length} 个 · 跳过 {sources.filter(r=>matches.get(r.name)==='skip').length} 个</span>
      <input type="search" placeholder="查找资源" aria-label="查找资源" value={search} onChange={e=>{setSearch(e.target.value);setPage(0)}}/>
    </div>
    {members && <p className="pi-tip">仅匹配已注册的成员。新项目会为所选成员授予查看权限，不发送邀请邮件。</p>}
    <div className="pi-scroll pi-resources" key={page}>
      <table><thead><tr><th>#</th><th>文件中的名称</th><th></th><th>匹配到</th><th>关联任务</th><th>处理方式</th></tr></thead>
        <tbody>{visible.slice(page*PAGE_SIZE,(page+1)*PAGE_SIZE).map(({name,count},i)=>{
          const choice=matches.get(name) ?? 'skip'
          return <tr key={name}><th>{i+1+page*PAGE_SIZE}</th><td title={name}>{name}</td><td><Icon name="forward" size={13}/></td><td>
            <select aria-label={'匹配 '+name} value={choice} onChange={e=>onChange(new Map(matches).set(name,e.target.value))}>
              <option value="skip">不分配</option>
              {!names.has(name.toLowerCase()) && <option value="new">＋ 新建虚拟资源 · {name}</option>}
              <optgroup label="成员">{directory.members.map(m=><option key={m.id} value={'member:'+m.id}>{m.username}</option>)}</optgroup>
              <optgroup label="虚拟资源">{directory.resources.map(r=><option key={r.id} value={'resource:'+r.id}>{r.name}{r.linked?' · 本项目':''}</option>)}</optgroup>
            </select>
          </td><td>{count}</td><td>{choice==='skip'?'跳过':choice==='new'?'新建虚拟资源':choice.startsWith('member:')?'分配给成员':'使用虚拟资源'}</td></tr>
        })}</tbody>
      </table>
      {!visible.length && <p className="pi-empty">{sources.length?'没有匹配的资源':'文件里没有需要分配的名称，可以继续。'}</p>}
    </div>
    <Pages count={visible.length} page={page} change={setPage}/>
  </>
}

export function PlanSummary({plan,milestones}:{plan:ParseResult;milestones:Set<string>}) {
  const inactive=plan.dependencies.filter(d=>d.active===false).length
  return <div className="pi-counts">
    <span><b>{plan.tasks.length}</b> 个任务</span><span><b>{plan.dependencies.length}</b> 条依赖{inactive>0 && `（${inactive} 条停用）`}</span>
    <span><b>{milestones.size}</b> 个里程碑</span><span><b>{resourceRows(plan.tasks).length}</b> 个资源</span>
  </div>
}

export function MilestoneTable({plan,eligible,value,change}:{plan:ParseResult;eligible:Set<string>;value:Set<string>;change?:(v:Set<string>)=>void}) {
  const [page,setPage]=useState(0), [only,setOnly]=useState(false)
  const rows=only ? plan.tasks.filter(t=>eligible.has(t.task_code)) : plan.tasks
  const dates=(v?:string|null)=>v?.replace('T',' ').replace(/ 00:00:00$/,'').replace(/(\d\d:\d\d):00$/,'$1') || '—'
  return <>
    {change && <div className="pi-tools">
      <label><input type="checkbox" checked={only} onChange={e=>{setPage(0);setOnly(e.target.checked)}}/>只看可选任务（{eligible.size}）</label>
      <span className="pi-muted">已选择 {value.size} 个里程碑</span>
    </div>}
    <div className="pi-scroll pi-milestones" key={page}>
      <table><thead><tr><th>{change ? <input type="checkbox" aria-label="全选可设为里程碑的任务" disabled={!eligible.size}
        checked={eligible.size>0 && [...eligible].every(code=>value.has(code))}
        onChange={e=>change(e.target.checked ? new Set(eligible) : new Set())}/> : '里程碑'}</th>
        <th>任务名称</th><th>分配</th><th>开始日期</th><th>完成日期</th><th>工期</th><th>完成比例</th></tr></thead>
        <tbody>{rows.slice(page*PAGE_SIZE,(page+1)*PAGE_SIZE).map(t=>{
          const code=t.task_code
          return <tr key={code}><th title={eligible.has(code)?'设为里程碑':'保留当前排期和任务类型'}>
            {change ? <input type="checkbox" aria-label={'里程碑 '+t.name} disabled={!eligible.has(code)} checked={value.has(code)}
              onChange={e=>{const next=new Set(value); if (e.target.checked) next.add(code); else next.delete(code); change(next)}}/>
              : value.has(code) ? '是' : '—'}
          </th><td title={t.name}>{t.name}</td><td title={t.assignee ?? ''}>{t.assignee || '未分配'}</td><td>{dates(t.start_date)}</td>
            <td>{dates(t.end_date)}</td><td>{(t.duration ?? 0)%1440 ? (t.duration ?? 0)/60+' 小时' : (t.duration ?? 0)/1440+' 天'}</td>
            <td>{t.percent_done!=null ? t.percent_done+'%' : '—'}</td></tr>
        })}</tbody></table>
      {!rows.length && <p className="pi-empty">没有可选的里程碑</p>}
    </div>
    <Pages count={rows.length} page={page} change={setPage}/>
  </>
}
