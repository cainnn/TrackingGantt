import { useMemo, useRef, useState } from 'react'
import { changeImportColumn, columnLabel, dateColumn, included, type ImportColumn } from '@/lib/client/importColumns'
import type { FileRow } from '@/lib/client/importWorkbook'
import type { MappedPlan } from '@/lib/client/mapImportRows'
import type { TaskCustomField } from '@/types'
import { Icon, PAGE_SIZE, Pages } from './ImportControls'
import ColumnOptions from './ColumnOptions'
import { availableFields, FieldButton, FieldTarget, SheetFieldPicker } from './FieldPicker'

export type Mapping = {rows:FileRow[];columns:ImportColumn[];delimiter?:string}
type Props={mapping:Mapping;fields:TaskCustomField[];plan:MappedPlan;date:string;onChange:(v:Mapping)=>void}
function hint(c:ImportColumn) {
  if (c.excluded && c.key !== 'skip') return '已跳过 · ' + columnLabel(c)
  if (dateColumn(c)) return ({auto:'自动日期',mdy:'月/日/年',ymd:'年/月/日',dmy:'日/月/年'})[c.dateFormat]
  if (c.key==='duration' || c.key==='lag') return ({hour:'小时',day:'天',minute:'分钟'})[c.unit]
  if (c.key==='skip') return '忽略'
  if (c.field) return '自定义字段'
  if (c.key==='name') return '必填'
  return ''
}
export default function ColumnMapping({mapping,fields,plan,date,onChange}:Props) {
  const {rows,columns,delimiter}=mapping
  const [picking,setPicking]=useState(false)
  const [panel,setPanel]=useState<{index:number;create:boolean}|null>(null)
  const [onlyRows,setOnlyRows]=useState(false), [onlyCols,setOnlyCols]=useState(false)
  const [customSeparator,setCustomSeparator]=useState(delimiter!=null && !['',',',';','|','、','\n'].includes(delimiter))
  const [page,setPage]=useState(0)
  const table=useRef<HTMLDivElement>(null)
  const issues=plan.issues
  const {errors,badRows,badCols}=useMemo(()=>({
    errors:new Map(issues.map(i=>[i.row+':'+i.col,i.message])),
    badRows:new Set(issues.filter(e=>e.row).map(e=>e.row)), badCols:new Set(issues.filter(e=>e.col>=0).map(e=>e.col))
  }),[issues])
  const available=availableFields(fields,columns)
  const active=columns.filter(included)
  const names=active.filter(c=>c.key==='name')
  const assigned=active.some(c=>c.key==='assignee')
  const list=onlyRows && badRows.size ? rows.filter(r=>badRows.has(r.number)) : rows
  const visible=columns.map((_,i)=>i).filter(i=>!onlyCols || !badCols.size || badCols.has(i))
  const current=Math.max(0,Math.min(page,Math.ceil(list.length/PAGE_SIZE)-1))
  function changePage(n:number) { setPage(n); if (table.current) table.current.scrollTop=0 }
  function changeColumn(i:number,c:ImportColumn,data=rows) {
    onChange({...mapping,columns:changeImportColumn(columns,i,c),rows:data})
    setPanel(null)
  }
  function updateCell(row:FileRow,i:number,value:string) {
    if (row.cells[i]===value) return
    const cells=row.cells.slice()
    cells[i]=value
    onChange({...mapping,rows:rows.map(r=>r.number===row.number?{...row,cells,largeNumbers:row.largeNumbers?.filter(c=>c!==i)}:r)})
  }
  function locate() {
    const first=issues[0]
    changePage(Math.max(0,Math.floor(list.findIndex(r=>r.number===first.row)/PAGE_SIZE)))
    requestAnimationFrame(()=>{
      const input=table.current?.querySelector<HTMLElement>('[aria-invalid="true"]')
      input?.scrollIntoView({block:'center',inline:'center'})
      input?.focus({preventScroll:true})
    })
  }
  return <>
    <div className="pi-tools">
      <FieldButton count={active.length} total={columns.length} open={()=>setPicking(true)}/>
      {assigned && <label>分配分隔符
        <select value={customSeparator?'custom':delimiter ?? 'auto'} onChange={e=>{
          const v=e.target.value
          setCustomSeparator(v==='custom')
          onChange({...mapping,delimiter:v==='auto'?undefined:v==='custom'?'/' : v})
        }}>
          <option value="auto">自动（逗号、分号、顿号、换行）</option>
          <option value="">不拆分</option><option value=",">逗号 ,</option><option value=";">分号 ;</option>
          <option value="、">顿号 、</option><option value="|">竖线 |</option><option value={'\n'}>换行</option>
          <option value="custom">自定义</option>
        </select>
      </label>}
      {assigned && customSeparator && <input className="pi-short" maxLength={10} aria-label="自定义分隔符" value={delimiter ?? ''} onChange={e=>onChange({...mapping,delimiter:e.target.value})}/>}
      <label><input type="checkbox" checked={onlyCols && !!badCols.size} disabled={!badCols.size} onChange={e=>setOnlyCols(e.target.checked)}/>只看错误列</label>
      <label><input type="checkbox" checked={onlyRows && !!badRows.size} disabled={!badRows.size} onChange={e=>{setOnlyRows(e.target.checked);changePage(0)}}/>只看错误行</label>
      <span className="pi-muted">{rows.length} 行 · 跳过 {columns.length-active.length} 列</span>
    </div>
    {issues.length>0 && <div className="pi-error" role="alert"><span>{issues.length} 处需修正　{issues[0].row?`第 ${issues[0].row} 行 · `:''}{issues[0].message}</span>
      {badCols.size>0 && <button type="button" onClick={locate}>定位错误</button>}</div>}
    {plan.warnings.map(w=><p className="pi-tip" key={w}>{w}</p>)}
    <div ref={table} className="pi-scroll pi-mapping">
      <table><thead><tr><th><span>文件列</span><span>对应字段</span></th>
        {visible.map(i=>{
          const c=columns[i]
          return <th key={i} className={badCols.has(i)?'pi-bad':''}>
            <div className="pi-heading">
              <label title={c.key==='skip' ? '勾选以添加自定义字段' : c.title}>
                <input type="checkbox" checked={included(c)} aria-label={'导入 '+c.title} disabled={names.length===1 && names[0]===c}
                  onChange={e=>c.key==='skip' ? setPanel({index:i,create:true}) : changeColumn(i,{...c,excluded:!e.target.checked})}/>
                <strong>{c.title}</strong>
              </label>
              <button type="button" className="pi-icon" aria-label={c.title+' 列设置'} title="列设置 · 日期格式、单位、填充空值和清理数据" onClick={()=>setPanel({index:i,create:false})}><Icon name="gear" size={15}/></button>
            </div>
            <div className="pi-field"><div><Icon name="down" size={13}/><span>{hint(c)}</span></div>
              <FieldTarget column={c} available={available} error={errors.get('0:'+i)}
                change={v=>changeColumn(i,v)} create={()=>setPanel({index:i,create:true})}/>
            </div>
          </th>
        })}</tr></thead>
        <tbody>{list.slice(current*PAGE_SIZE,(current+1)*PAGE_SIZE).map(row=>
          <tr key={row.number}>
            <th><span>{row.number}</span><button type="button" title="从本次导入中移除该行" className="pi-icon" aria-label={`移除第 ${row.number} 行`}
              onClick={()=>onChange({...mapping,rows:rows.filter(r=>r.number!==row.number)})}><Icon name="trash"/></button></th>
            {visible.map(i=>{
              const message=errors.get(row.number+':'+i), c=columns[i], raw=row.cells[i]
              return <td key={i} className={message?'pi-bad':!included(c)?'pi-skip':''} title={message ?? raw}>
                {!included(c) ? raw : c.field?.type==='select' ?
                  <button type="button" className="pi-choice" aria-invalid={!!message} onClick={()=>setPanel({index:i,create:false})}>{c.choices?.[raw.trim()] ?? raw}</button> :
                  c.key==='note' || raw.includes('\n') ?
                  <textarea key={raw} aria-label={`第 ${row.number} 行 ${c.title}`} defaultValue={raw} aria-invalid={!!message}
                    rows={1} onBlur={e=>updateCell(row,i,e.currentTarget.value)}/> :
                  <input key={raw} aria-label={`第 ${row.number} 行 ${c.title}`} defaultValue={raw} aria-invalid={!!message}
                    onKeyDown={e=>{if(e.key==='Enter') e.currentTarget.blur()}}
                    onBlur={e=>updateCell(row,i,e.currentTarget.value)}/>}
                {message && <small>{message}</small>}
              </td>
            })}
          </tr>)}</tbody>
      </table>
      {!rows.length && <p className="pi-empty">没有任务行，请返回上一步重新选择表头。</p>}
    </div>
    <Pages page={current} count={list.length} change={changePage}/>
    {picking && <SheetFieldPicker initial={columns} fields={fields} rows={rows} date={date} close={()=>setPicking(false)}
      save={next=>{setPicking(false);if(next!==columns)onChange({...mapping,columns:next})}}/>}
    {panel && <ColumnOptions rows={rows} index={panel.index} column={columns[panel.index]} newField={panel.create} defaultDate={date}
      close={()=>setPanel(null)} save={(c,r)=>changeColumn(panel.index,c,r)}/>}
  </>
}
