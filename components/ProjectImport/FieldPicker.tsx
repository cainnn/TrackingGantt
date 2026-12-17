import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  changeImportColumn, columnLabel, FIELD_LABELS, included, setImportKey, type ColumnKey, type ImportColumn,
} from '@/lib/client/importColumns'
import type { FileRow } from '@/lib/client/importWorkbook'
import type { MppField } from '@/lib/client/mppFields'
import type { TaskCustomField } from '@/types'
import ColumnOptions from './ColumnOptions'
import { Icon } from './ImportControls'

export function availableFields(fields: TaskCustomField[], columns: ImportColumn[]) {
  return new Map([...fields,...columns.flatMap(c => c.field ? [c.field] : [])]
    .filter(f => !f.archived).map(f => [f.id,f]))
}

type TargetProps = {
  column: ImportColumn
  available: Map<string,TaskCustomField>
  error?: string
  change: (c: ImportColumn) => void
  create: () => void
  inPicker?: boolean
}

export function FieldTarget({column,available,error,change,create,inPicker}: TargetProps) {
  const target = column.key === 'custom' ? column.field?.id : column.key
  function choose(value: string) {
    if (value === 'add') return create()
    if (value === 'skip') return change({...column,excluded:true})
    if (value === target) return change({...column,excluded:false})
    const field = available.get(value)
    change(setImportKey(column,field ? 'custom' : value as ColumnKey,field))
  }
  return <select aria-label={(inPicker ? '目标字段 ' : '映射 ') + column.title} aria-invalid={!!error}
    value={included(column) ? target : 'skip'} title={error ?? columnLabel(column)} onChange={e => choose(e.target.value)}>
    <option value="skip">不导入</option>
    <optgroup label="常用字段">
      {Object.entries(FIELD_LABELS).map(([key,label]) => <option key={key} value={key}>{label}</option>)}
    </optgroup>
    <optgroup label="自定义字段">
      {[...available].map(([id,f]) => <option key={id} value={id}>{f.name}</option>)}
      <option value="add">＋ 添加自定义字段</option>
    </optgroup>
  </select>
}

export function FieldButton({count,total,open}: {count:number;total:number;open:()=>void}) {
  return <button type="button" className="pi-secondary pi-pick" aria-label="选择字段" aria-haspopup="dialog" onClick={open}>
    <Icon name="fields" size={17}/>选择字段 <span>{count} / {total}</span>
  </button>
}

type FieldRow = {
  title: string
  sample: string
  target: string
  control?: ReactNode
  checked: boolean
  required: boolean
}
type DialogProps = {
  rows: FieldRow[]
  sheet?: boolean
  toggle: (index:number) => void
  bulk: (all:boolean) => void
  save: () => void
  close: () => void
}

function FieldDialog({rows,sheet,toggle,bulk,save,close}: DialogProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  },[])
  const [search,setSearch] = useState('')
  const query = search.trim().toLocaleLowerCase()
  const matches = rows.map((r,i) => ({...r,i})).filter(r =>
    !query || [r.title,r.target,r.sample].some(text => text.toLocaleLowerCase().includes(query)))
  const count = rows.filter(r => r.checked).length
  return <dialog className="pi-picker" ref={dialog} aria-label="选择导入字段" onCancel={e => {
    e.preventDefault();e.stopPropagation();close()
  }}>
    <div className="pi-modal-title">
      <h3>选择导入字段</h3>
      <button type="button" className="pi-icon" aria-label="关闭字段选择" onClick={close}><Icon name="close" size={19}/></button>
    </div>
    <p className="pi-muted">{sheet ? '只需匹配任务名称。勾选未匹配的列可新建自定义字段，也可以直接选择目标字段。'
      : '任务名称必填。取消勾选即可跳过相应的 MS Project 字段。'}</p>
    <div className="pi-picker-tools">
      <label><Icon name="search"/><input type="search" aria-label="搜索导入字段" placeholder="搜索字段或示例值"
        value={search} onChange={e => setSearch(e.target.value)}/></label>
      <button type="button" onClick={() => bulk(true)}>{sheet ? '全选已匹配' : '全选'}</button>
      <button type="button" onClick={() => bulk(false)}>仅任务名称</button>
    </div>
    <div className="pi-picker-head" aria-hidden="true">
      <span>{sheet ? '文件列' : '字段名称'}</span><span>示例值</span><span>{sheet ? '目标字段' : '导入内容'}</span>
    </div>
    <div className="pi-picker-list">
      {matches.map(({i,checked,title,target,sample,control,required}) =>
        <div className="pi-picker-row" data-selected={checked} key={i}>
          <label title={title}>
            <input type="checkbox" aria-label={'选择 '+title} checked={checked} disabled={required} onChange={() => toggle(i)}/>
            {sheet && <small>{i+1}</small>}<span>{title}</span>{required && <em>必填</em>}
          </label>
          <span className="pi-example" title={sample}>{sample || '—'}</span>
          {control ?? <span className="pi-description" title={target}>{target}</span>}
        </div>)}
      {!matches.length && <p className="pi-empty">没有匹配的字段，试试其他关键词</p>}
    </div>
    <div className="pi-actions">
      <span aria-live="polite">已选 <b>{count}</b> / {rows.length} 项</span>
      <button type="button" className="pi-secondary" onClick={close}>取消</button>
      <button type="button" className="pi-primary" onClick={save}>确定</button>
    </div>
  </dialog>
}

export function SheetFieldPicker({initial,rows,fields,date,close,save}: {
  initial:ImportColumn[];rows:FileRow[];fields:TaskCustomField[];date:string;close:()=>void;save:(cols:ImportColumn[])=>void
}) {
  const [columns,setColumns] = useState(initial)
  const [create,setCreate] = useState<number>()
  const available = availableFields(fields,columns)
  const samples = useMemo(() => initial.map((_,i) =>
    rows.find(r => r.cells[i]?.trim())?.cells[i].trim().slice(0,200) ?? ''),[initial,rows])
  const names = columns.filter(c => included(c) && c.key === 'name')
  function change(i:number,c:ImportColumn) {
    setColumns(changeImportColumn(columns,i,c))
    setCreate(undefined)
  }
  return <>
    <FieldDialog sheet rows={columns.map((c,i) => ({
      title:c.title, sample:samples[i], target:columnLabel(c), checked:included(c), required:names.length===1 && names[0]===c,
      control:<FieldTarget column={c} available={available} change={v => change(i,v)} create={() => setCreate(i)} inPicker/>,
    }))} toggle={i => {
      const c = columns[i]
      if (c.key === 'skip') setCreate(i)
      else change(i,{...c,excluded:included(c)})
    }} bulk={all => {
      const name = names[0] ?? columns.find(c => c.key === 'name')
      setColumns(columns.map(c => ({...c,excluded:all ? c.key==='skip' : c !== name})))
    }} save={() => save(columns)} close={close}/>
    {create !== undefined && <ColumnOptions rows={rows} index={create} column={columns[create]} newField
      defaultDate={date} close={() => setCreate(undefined)} save={c => change(create,c)}/>}
  </>
}

export function MppFieldPicker({fields,selected,close,save}: {
  fields:MppField[];selected:MppField[];close:()=>void;save:(v:MppField[])=>void
}) {
  const [checked,setChecked] = useState(() => new Set(selected.map(f => f.key)))
  return <FieldDialog rows={fields.map(f => ({
    title:f.title, sample:f.sample.slice(0,200), target:f.detail, checked:checked.has(f.key), required:f.key==='name',
  }))} toggle={i => {
    const next = new Set(checked), key = fields[i].key
    if (next.has(key)) next.delete(key)
    else next.add(key)
    setChecked(next)
  }} bulk={all => setChecked(new Set(all ? fields.map(f => f.key) : ['name']))}
    save={() => save(fields.filter(f => checked.has(f.key)))} close={close}/>
}
