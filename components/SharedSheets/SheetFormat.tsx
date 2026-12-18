'use client'

import { useEffect, useRef, useState, type CSSProperties, type ClipboardEvent } from 'react'
import { toast } from 'sonner'
import { columnName, type SheetDocument } from '@/lib/sheets/model'
import { parseTableText } from '@/lib/sheets/clipboard'
import { intersects, numberFormats, sizes, span, styleSelection, toggleMerge, withBorders, type Border,
  type CellStyle, type Rect, type SheetFormat } from '@/lib/sheets/format'
import type { useSharedSheets } from './useSharedSheets'
import { Modal } from './SheetDialogs'
import WorkspaceIcon from '../WorkspaceIcon'

type Sync=ReturnType<typeof useSharedSheets>
type Props={doc:SheetDocument;sync:Sync}
const swatches=['#152b40','#475569','#64748b','#94a3b8','#cbd5e1','#e2e8f0','#f1f5f9','#ffffff',
  '#991b1b','#9a3412','#854d0e','#166534','#0f766e','#1d4ed8','#6b21a8','#9d174d',
  '#ef4444','#f97316','#eab308','#16a34a','#0d9488','#3b82f6','#a855f7','#ec4899',
  '#fca5a5','#fdba74','#fde047','#86efac','#5eead4','#93c5fd','#d8b4fe','#f9a8d4',
  '#fee2e2','#ffedd5','#fef9c3','#dcfce7','#ccfbf1','#dbeafe','#f3e8ff','#fce7f3']

export function LabelManager({sync,doc,focus,close}:Props&{focus:number;close:()=>void}){
  const [draft,change]=useState(()=>({...doc.format.labels}))
  const [base,reset]=useState(doc.design)
  const [error,setError]=useState('')
  const ref=useRef<HTMLInputElement>(null)
  const stale=base!==doc.design
  useEffect(()=>{ref.current?.focus();ref.current?.select()},[])
  async function submit(){
    if(sync.busy||stale)return
    try{
      await sync.setFormat({...doc.format,labels:draft},base)
      close()
    }catch(e){setError(e instanceof Error?e.message:'列名保存失败')}
  }
  function paste(e:ClipboardEvent,col:number){
    const text=e.clipboardData.getData('text/plain')
    if(!/[\t\n\r]/.test(text))return
    e.preventDefault()
    try{
      const values=parseTableText(text)
      if(values.length>1&&values.some(row=>row.length>1))throw Error('请复制一行或一列作为列名')
      if(values.flat().length+col-1>doc.cols)throw Error('列数不足，请先添加更多列')
      const next={...draft}
      values.flat().forEach((label,i)=>{next[col+i]=label})
      change(next);setError('')
    }catch(err){setError(err instanceof Error?err.message:'无法粘贴列名')}
  }
  function refresh(){change({...doc.format.labels});reset(doc.design);setError('')}
  return <Modal title="自定义列名" close={close} busy={sync.busy} footer={<>
    <button disabled={sync.busy} onClick={close}>取消</button>
    <button form="ss-labels" className="ss-primary" disabled={sync.busy||stale}>保存列名</button></>}>
    <p>输入列名，或粘贴 Excel 中的一行标题。留空时显示默认字母。公式仍使用 A1、B2 等坐标。</p>
    <form id="ss-labels" onSubmit={e=>{e.preventDefault();void submit()}}>
      <div className="ss-label-list">
        {Array.from({length:doc.cols},(_,i)=>{
          const col=i+1,letter=columnName(col)
          return <label key={col}><b>{letter}</b>
            <input ref={focus===col?ref:undefined} maxLength={64} aria-label={letter+' 列名称'} value={draft[col]??''}
              placeholder={col===1?'例如 设备名称':col===2?'例如 到货数量':'默认显示 '+letter}
              onPaste={e=>paste(e,col)} onChange={e=>change({...draft,[col]:e.target.value})}/>
          </label>
        })}
      </div>
    </form>
    <small>列名不占用数据行。导出 Excel 时，已命名的工作表会在首行写入列名，数据顺延一行。</small>
    {stale&&<p role="alert">其他成员已更改排版，请重新核对。<button onClick={refresh}>载入最新列名</button></p>}
    {error&&<p role="alert">{error}</p>}
  </Modal>
}

function Icon({name}:{name:'left'|'right'|'center'|'wrap'|'merge'|'border'|'clear'|'fill'}){
  const path={
    left:'M3 5h18M3 10h12M3 15h18M3 20h12',
    center:'M3 5h18M6 10h12M3 15h18M6 20h12',
    right:'M3 5h18M9 10h12M3 15h18M9 20h12',
    wrap:'M3 5h18M3 10h14a4 4 0 1 1 0 8h-5m3-3-3 3 3 3M3 15h5M3 20h5',
    merge:'M10 5H3v4m18 0V5h-7M3 15v4h7m4 0h7v-4M1 12h8m-3-3 3 3-3 3m17-3h-8m3-3-3 3 3 3',
    border:'M3 3h18v18H3zM12 3v18M3 12h18',
    clear:'m3 13 10-10 8 8-10 10H9l-6-6Zm4-4 8 8m-4 4h10',
    fill:'m3 12 9-9 8 8-9 9-8-8ZM6 2l7 7M4 12h14m2 4q-4 5 0 5t0-5Z',
  }
  return <svg aria-hidden width="16" height="16" viewBox="0 0 24 24" stroke="currentColor" fill="none" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d={path[name]}/></svg>
}

export function cellCSS(s:CellStyle):CSSProperties{
  const edge='1px solid #516175',bits=s.border??0
  return {
    fontWeight:s.bold?700:undefined,fontStyle:s.italic?'italic':undefined,fontSize:s.size,
    textDecoration:[s.underline?'underline':'',s.strike?'line-through':''].join(' ').trim()||undefined,
    color:s.color,backgroundColor:s.fill,textAlign:s.align,
    borderTop:bits&1?edge:undefined,borderRight:bits&2?edge:undefined,
    borderBottom:bits&4?edge:undefined,borderLeft:bits&8?edge:undefined,
  }
}

export function FormatBar({doc,sync,area,style,labels,visible}:Props&{
  area:Rect;style:CellStyle;labels:()=>void;visible:boolean
}){
  const [palette,pick]=useState<'color'|'fill'|null>(null)
  const [custom,color]=useState('#1264cb')
  const merged=doc.format.merges.some(m=>intersects(m,area))
  const busy=sync.busy||sync.writing||sync.paused
  function apply(update:()=>SheetFormat){
    if(busy)return
    const fail=(e:unknown)=>toast.error(e instanceof Error?e.message:'格式保存失败')
    try{void sync.setFormat(update(),doc.design).catch(fail)}catch(e){fail(e)}
  }
  const patch=(p:CellStyle)=>apply(()=>styleSelection(doc.format,area,s=>({...s,...p})))
  const choose=(value?:string)=>{
    if(palette)patch({[palette]:value})
    pick(null)
  }
  return <>
    <div className="ss-stylebar" role="toolbar" aria-label="单元格格式">
      <button className="ss-label-btn" onClick={labels} title="自定义列名" aria-label="自定义列名"><WorkspaceIcon name="fields" size={16}/>列名</button>
      <i/>
      <select title="字号" aria-label="字号" value={style.size??13} disabled={busy} onChange={e=>patch({size:Number(e.target.value)})}>
        {sizes.map(size=><option key={size}>{size}</option>)}
      </select>
      {([['bold','加粗','B'],['italic','斜体','I'],['underline','下划线','U'],['strike','删除线','S']] as const).map(([key,title,text])=>
        <button key={key} className={'ss-font ss-'+key} disabled={busy} title={title} aria-label={title}
          aria-pressed={!!style[key]} onClick={()=>patch({[key]:!style[key]})}>{text}</button>)}
      {(['color','fill'] as const).map(type=>{
        const name=type==='color'?'文字颜色':'填充颜色'
        return <button key={type} className="ss-color" title={name} aria-label={name} disabled={busy}
          onClick={()=>{color(style[type]??(type==='fill'?'#dbeafe':'#1264cb'));pick(type)}}>
          {type==='color'?'A':<Icon name="fill"/>}<i style={{background:style[type]??(type==='color'?'#263849':'#fde047')}}/>
        </button>
      })}
      <label className="ss-select" title="边框"><Icon name="border"/><WorkspaceIcon name="down" size={12}/>
        <select aria-label="边框" disabled={busy} value="" onChange={e=>apply(()=>withBorders(doc.format,area,e.target.value as Border))}>
          <option disabled value="">边框</option><option value="all">所有边框</option><option value="outside">外侧边框</option>
          <option value="bottom">下边框</option><option value="none">无边框</option>
        </select>
      </label>
      <i/>
      {([['left','左对齐'],['center','居中'],['right','右对齐']] as const).map(([key,title])=>
        <button key={key} title={title} aria-label={title} aria-pressed={style.align===key} disabled={busy} onClick={()=>patch({align:style.align===key?undefined:key})}>
          <Icon name={key}/>
        </button>)}
      <button title="自动换行" aria-label="自动换行" aria-pressed={!!style.wrap} disabled={busy} onClick={()=>patch({wrap:!style.wrap})}><Icon name="wrap"/></button>
      <button title={merged?'取消合并单元格':'合并单元格'} aria-label={merged?'取消合并单元格':'合并单元格'} aria-pressed={merged}
        disabled={busy||span(area)===1} onClick={()=>apply(()=>toggleMerge(doc.format,area))}>
        <Icon name="merge"/>{merged?'取消合并':'合并'}
      </button>
      <i/>
      <select title="数字格式" aria-label="数字格式" disabled={busy} value={style.number??'general'} onChange={e=>patch({number:e.target.value as CellStyle['number']})}>
        {Object.entries(numberFormats).map(([key,label])=><option value={key} key={key}>{label}</option>)}
      </select>
      <button className="ss-font" title="百分比" aria-label="百分比" disabled={busy} aria-pressed={style.number==='percent'}
        onClick={()=>patch({number:style.number==='percent'?'general':'percent'})}>%</button>
      <button title="清除格式" aria-label="清除格式" disabled={busy} onClick={()=>apply(()=>styleSelection(doc.format,area,()=>({})))}>
        <Icon name="clear"/>
      </button>
    </div>
    {visible&&palette&&<Modal title={palette==='color'?'文字颜色':'填充颜色'} close={()=>pick(null)} footer={<>
      <button onClick={()=>choose()}>{palette==='fill'?'无填充':'默认颜色'}</button>
      <button onClick={()=>pick(null)}>取消</button>
      <button className="ss-primary" onClick={()=>choose(custom)}>应用颜色</button>
    </>}>
      <div className="ss-swatches">{swatches.map(value=><button key={value} style={{background:value}}
        title={value} aria-label={value} onClick={()=>choose(value)}/>)}</div>
      <label className="ss-custom-color">自定义颜色<input aria-label="自定义颜色" type="color" value={custom} onChange={e=>color(e.target.value)}/>{custom}</label>
    </Modal>}
  </>
}
