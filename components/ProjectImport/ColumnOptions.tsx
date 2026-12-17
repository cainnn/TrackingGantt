import { useEffect, useRef, useState } from 'react'
import { dateColumn, type ImportColumn } from '@/lib/client/importColumns'
import { suggestExcelAttribute } from '@/lib/client/excelCustomFields'
import { type FileRow } from '@/lib/client/importWorkbook'
import { CUSTOM_FIELD_TYPES, normalizeCustomFields } from '@/lib/taskCustomFields'
import { uuid } from '@/lib/uuid'
import type { TaskCustomFieldType } from '@/types'
import { Icon } from './ImportControls'

type Props={
  rows: FileRow[]
  column: ImportColumn
  index: number
  newField: boolean
  defaultDate: string
  close:()=>void
  save:(column:ImportColumn,rows:FileRow[])=>void
}
function defaultValue(c:ImportColumn, date:string) {
  if (dateColumn(c)) return date
  if (c.key==='startTime') return '09:00'
  if (c.key==='endTime') return '18:00'
  if (c.key==='stage') return '待处理'
  if (c.key==='priority') return '普通'
  if (c.key==='duration') return '1'
  if (c.key==='percent' || c.key==='effort') return '0'
  return ''
}

export default function ColumnOptions({rows,column,index,newField,defaultDate,close,save}:Props) {
  const ref=useRef<HTMLDialogElement>(null)
  useEffect(()=>{const d=ref.current!;d.showModal();return ()=>d.close()},[])
  const [error,setError]=useState('')
  const suggestion=suggestExcelAttribute(column.title).field
  const [name,setName]=useState(suggestion.name)
  const [type,setType]=useState<TaskCustomFieldType>(suggestion.type)
  const [unit,setUnit]=useState(suggestion.unit ?? '')
  const distinct=[...new Set(rows.map(r=>r.cells[index].trim()).filter(Boolean))]
  const [options,setOptions]=useState(()=>distinct.slice(0,100).join('\n'))
  const [edited,setEdited]=useState(column)
  const [fill,setFill]=useState(false), [value,setValue]=useState(()=>defaultValue(column,defaultDate))
  const [trim,setTrim]=useState(false), [remove,setRemove]=useState('')
  const [search,setSearch]=useState('')
  const visible=distinct.filter(s=>s.toLowerCase().includes(search.toLowerCase()))
  function submit() {
    try {
      if (newField) {
        const field=normalizeCustomFields([{id:uuid(),name:name.trim(),type,unit:unit.trim(),
          options:type==='select' ? options.split(/\r?\n/).map(s=>s.trim()).filter(Boolean) : undefined}])[0]
        save({...column,key:'custom',field,choices:undefined,excluded:false},rows)
        return
      }
      if (fill && !value.trim()) throw new Error('请填写默认值')
      const data=rows.map(row=>{
        let raw=row.cells[index]
        if (remove) raw=raw.replaceAll(remove,'')
        if (trim) raw=raw.trim().replace(/[ \t]{2,}/g,' ')
        if (fill && !raw.trim()) raw=value.trim()
        if (raw===row.cells[index]) return row
        const cells=row.cells.slice()
        cells[index]=raw
        return {...row,cells}
      })
      save(edited,data)
    } catch(e) { setError((e as Error).message) }
  }
  return <dialog className="pi-column-dialog" ref={ref} onCancel={e=>{e.preventDefault();e.stopPropagation();close()}} aria-label={newField?'添加自定义字段':'列设置'}>
    <form onSubmit={e=>{e.preventDefault();submit()}}>
      <div className="pi-modal-title"><h3>{newField?'添加自定义字段':'列设置'}</h3><button type="button" className="pi-icon" aria-label="关闭列设置" onClick={close}><Icon name="close"/></button></div>
      <p className="pi-muted">文件列 · {column.title}</p>
      {newField ? <>
        <label className="pi-stack">字段名称<input autoFocus value={name} onChange={e=>setName(e.target.value)} required maxLength={60}/></label>
        <label className="pi-stack">字段类型<select value={type} onChange={e=>setType(e.target.value as TaskCustomFieldType)}>
          {Object.entries(CUSTOM_FIELD_TYPES).map(([key,text])=><option key={key} value={key}>{text}</option>)}
        </select></label>
        {(type==='money' || type==='number') && <label className="pi-stack">单位（可选）<input placeholder={type==='money'?'元':'台'} value={unit} onChange={e=>setUnit(e.target.value)}/></label>}
        {type==='select' && <label className="pi-stack">选项，每行一项<textarea value={options} required rows={5} onChange={e=>setOptions(e.target.value)}/></label>}
      </> : <>
        {dateColumn(column) && <label className="pi-stack">日期格式
          <select value={edited.dateFormat} onChange={e=>setEdited({...edited,dateFormat:e.target.value as ImportColumn['dateFormat']})}>
            <option value="auto">自动识别 · 年在末尾时优先日/月/年</option>
            <option value="ymd">年/月/日 · 2026/12/31</option><option value="mdy">月/日/年 · 12/31/2026</option>
            <option value="dmy">日/月/年 · 31/12/2026</option>
          </select>
        </label>}
        {(column.key==='lag' || column.key==='duration') && <label className="pi-stack">未标单位的数值按以下单位读取
          <select value={edited.unit} onChange={e=>setEdited({...edited,unit:e.target.value as ImportColumn['unit']})}>
            <option value="day">天</option><option value="hour">小时</option><option value="minute">分钟（须能换算为整小时）</option>
          </select></label>}
        {column.field?.type==='select' && <div className="pi-choices">
          <h4>高级匹配 · {column.field.name}</h4>
          <input type="search" aria-label="搜索原值" placeholder="搜索原值" value={search} onChange={e=>setSearch(e.target.value)}/>
          {visible.slice(0,100).map(v=><label key={v}><span title={v}>{v}</span><Icon name="forward"/>
            <select value={edited.choices?.[v] ?? v} onChange={e=>setEdited({...edited,choices:{...edited.choices,[v]:e.target.value}})}>
              {!column.field?.options?.includes(v) && <option value={v}>尚未匹配</option>}
              <option value="">不导入此值</option>
              {column.field?.options?.map(o=><option key={o} value={o}>{o}</option>)}
            </select>
          </label>)}
          {visible.length>100 && <p>显示前 100 个值，请搜索以查找其他值。</p>}
        </div>}
        <label className="pi-check"><input type="checkbox" checked={fill} onChange={e=>setFill(e.target.checked)}/>用默认值填充空单元格（{rows.filter(r=>!r.cells[index].trim()).length}）</label>
        {fill && <label className="pi-stack">默认值<input aria-label="默认值" value={value} onChange={e=>setValue(e.target.value)}/></label>}
        <label className="pi-check"><input type="checkbox" checked={trim} onChange={e=>setTrim(e.target.checked)}/>移除首尾空格，合并连续空格</label>
        <label className="pi-stack">要移除的字符或文字（可选）<input value={remove} onChange={e=>setRemove(e.target.value)}/></label>
      </>}
      {error && <p role="alert" className="pi-error">{error}</p>}
      <div className="pi-actions"><button type="button" className="pi-secondary" onClick={close}>取消</button>
        <button type="submit" className="pi-primary">{newField?'创建并匹配':'应用'}</button></div>
    </form>
  </dialog>
}
