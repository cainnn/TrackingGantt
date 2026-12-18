import { address, columnName, isInside, MAX_CELLS, MAX_DOCUMENT_BYTES, position, SheetError,
  type CellMap, type GridSize, type Position, type Structure } from './model'

export type Rect={top:number;left:number;bottom:number;right:number}
export const numberFormats={
  general:'常规',number:'数字',integer:'整数',percent:'百分比',currency:'人民币',date:'日期',text:'文本',
} as const
export const sizes=[10,11,12,13,14,15,16,18,20,22,24,28,32]
export type CellStyle={
  bold?:boolean;italic?:boolean;underline?:boolean;strike?:boolean;wrap?:boolean
  size?:number;color?:string;fill?:string;align?:'left'|'right'|'center'
  border?:number;number?:keyof typeof numberFormats
}
export type SheetFormat={
  labels:Record<number,string>
  widths:Record<number,number>
  heights:Record<number,number>
  styles:Record<string,CellStyle>
  merges:Rect[]
}
export const emptyFormat=():SheetFormat=>({labels:{},widths:{},heights:{},styles:{},merges:[]})
export const rangeLabel=(r:Rect)=>columnName(r.left)+r.top+':'+columnName(r.right)+r.bottom
export const contains=(r:Rect,p:Position)=>r.top<=p.row&&r.bottom>=p.row&&r.left<=p.col&&r.right>=p.col
export const intersects=(a:Rect,b:Rect)=>a.top<=b.bottom&&a.bottom>=b.top&&a.left<=b.right&&a.right>=b.left
export const start=(r:Rect)=>({row:r.top,col:r.left})
export const end=(r:Rect)=>({row:r.bottom,col:r.right})
export const single=(p:Position):Rect=>({top:p.row,bottom:p.row,left:p.col,right:p.col})
export const span=(r:Rect)=>(r.bottom-r.top+1)*(r.right-r.left+1)
export function eachCell(r:Rect,apply:(p:Position,key:string)=>void){
  for(let row=r.top;row<=r.bottom;row++)for(let col=r.left;col<=r.right;col++)apply({row,col},columnName(col)+row)
}

export function expandSelection(area:Rect,merges:Rect[]){
  let next=area
  let changed=true
  while(changed){
    changed=false
    for(const m of merges){
      if(!intersects(m,next)||contains(next,start(m))&&contains(next,end(m)))continue
      next={top:Math.min(m.top,next.top),bottom:Math.max(m.bottom,next.bottom),
        left:Math.min(m.left,next.left),right:Math.max(m.right,next.right)}
      changed=true
    }
  }
  return next
}

function bad(message='表格格式无效'):never{throw new SheetError(message)}
function record(v:unknown):Record<string,unknown>{
  if(v===null||typeof v!=='object'||Array.isArray(v))bad()
  return v as Record<string,unknown>
}
function between(n:unknown,low:number,high:number){
  if(typeof n!=='number'||!Number.isSafeInteger(n)||n<low||n>high)bad()
  return n
}
function validIndex(key:string,max:number){
  if(!/^[1-9]\d{0,3}$/.test(key))bad()
  return between(Number(key),1,max)
}
function safeStyle(input:unknown):CellStyle{
  const raw=record(input),out:CellStyle={}
  for(const [field,value] of Object.entries(raw)){
    switch(field){
      case 'bold':case 'italic':case 'underline':case 'strike':case 'wrap':
        if(typeof value!=='boolean')bad()
        if(value)out[field]=true
        break
      case 'color':case 'fill':
        if(typeof value!=='string'||!/^#[0-9a-f]{6}$/i.test(value))bad('颜色值无效')
        out[field]=value.toLowerCase()
        break
      case 'align':
        if(value!=='left'&&value!=='center'&&value!=='right')bad()
        out.align=value
        break
      case 'size':
        if(typeof value!=='number'||!sizes.includes(value))bad()
        if(value!==13)out.size=value
        break
      case 'number':
        if(typeof value!=='string'||!Object.hasOwn(numberFormats,value))bad()
        if(value!=='general')out.number=value as CellStyle['number']
        break
      case 'border':
        if(between(value,0,15))out.border=Number(value)
        break
      default:bad()
    }
  }
  return out
}

export function normalizeFormat(value:unknown,size:GridSize,cells:CellMap):SheetFormat{
  const fmt=emptyFormat()
  if(value===undefined)return fmt
  const input=record(value)
  for(const field of Object.keys(input))if(!Object.hasOwn(fmt,field))bad()
  for(const [key,label] of Object.entries(record(input.labels??{}))){
    const col=validIndex(key,size.cols)
    if(typeof label!=='string'||label.trim().length>64||/[\x00-\x1f]|[\uD800-\uDFFF]/u.test(label))bad('列名最多 64 个字符，不能包含换行')
    if(label.trim())fmt.labels[col]=label.trim()
  }
  for(const [key,w] of Object.entries(record(input.widths??{})))fmt.widths[validIndex(key,size.cols)]=between(w,76,540)
  for(const [key,h] of Object.entries(record(input.heights??{})))fmt.heights[validIndex(key,size.rows)]=between(h,24,320)
  for(const [key,style] of Object.entries(record(input.styles??{}))){
    const p=position(key)
    if(!p||!isInside(p,size))bad('样式超出表格范围')
    const item=safeStyle(style)
    if(Object.keys(item).length)fmt.styles[key]=item
  }
  const merges=input.merges??[]
  if(!Array.isArray(merges)||merges.length>500)bad('每张表最多 500 个合并区域')
  let area=0
  const occupied=new Set<string>()
  for(const raw of merges){
    const obj=record(raw)
    const top=between(obj.top,1,size.rows),left=between(obj.left,1,size.cols)
    const bottom=between(obj.bottom,top,size.rows),right=between(obj.right,left,size.cols)
    const m={top,left,bottom,right}
    if(span(m)<2)bad('请选择多个单元格进行合并')
    area+=span(m)
    if(area>MAX_CELLS)bad('合并区域过大，请缩小选择范围')
    eachCell(m,(p,key)=>{
      if(occupied.has(key))bad('合并区域不能重叠')
      if((p.row!==top||p.col!==left)&&cells[key])bad(key+' 有内容，请移到左上角或清空后再合并')
      occupied.add(key)
    })
    fmt.merges.push(m)
  }
  fmt.merges.sort((a,b)=>a.top-b.top||a.left-b.left)
  if(Object.keys(fmt.styles).length>MAX_CELLS||new TextEncoder().encode(JSON.stringify(fmt)).length>MAX_DOCUMENT_BYTES)
    bad('格式过多，请缩小选择范围或清除部分格式')
  return fmt
}

export function mergeIndex(merges:Rect[]){
  const index=new Map<string,Rect>()
  for(const r of merges)eachCell(r,(_,key)=>index.set(key,r))
  return index
}
export function checkMergedWrite(format:SheetFormat,keys:string[]){
  if(!format.merges.length)return
  const index=mergeIndex(format.merges)
  for(const key of keys){
    const m=index.get(key)
    if(m&&address(start(m))!==key)bad('请先取消合并 '+rangeLabel(m)+'，再粘贴或编辑其中的单元格')
  }
}

export function styleSelection(fmt:SheetFormat,area:Rect,update:(old:CellStyle,p:Position)=>CellStyle):SheetFormat{
  if(span(area)>MAX_CELLS)bad('请选择不超过 '+MAX_CELLS+' 个单元格')
  const styles={...fmt.styles}
  eachCell(area,(p,key)=>{
    const style=update(styles[key]??{},p)
    for(const attr of Object.keys(style) as (keyof CellStyle)[])if(style[attr]===undefined)delete style[attr]
    if(Object.keys(style).length)styles[key]=style
    else delete styles[key]
  })
  return {...fmt,styles}
}
// Edge flags follow top, right, bottom, left. A merged cell has one perimeter.
export type Border='all'|'outside'|'bottom'|'none'
export function withBorders(fmt:SheetFormat,area:Rect,mode:Border){
  const merges=mergeIndex(fmt.merges)
  return styleSelection(fmt,area,(old,p)=>{
    const rect=merges.get(address(p))??single(p)
    const border=mode==='none'?0:mode==='all'?15:mode==='bottom'?4:
      (rect.top===area.top?1:0)|(rect.right===area.right?2:0)|(rect.bottom===area.bottom?4:0)|(rect.left===area.left?8:0)
    return {...old,border}
  })
}
export function toggleMerge(fmt:SheetFormat,area:Rect){
  const others=fmt.merges.filter(m=>!intersects(m,area))
  if(others.length===fmt.merges.length)others.push(area)
  return {...fmt,merges:others}
}

export function restructureFormat(fmt:SheetFormat,op:Structure){
  if(op.mode==='append')return fmt
  const out=emptyFormat()
  const change=(i:number)=>i<op.index?i:op.mode==='insert'?i+op.count:i<op.index+op.count?0:i-op.count
  for(const field of ['labels','widths','heights'] as const){
    const shift=op.axis===(field==='heights'?'row':'col')
    for(const key of Object.keys(fmt[field])){
      const dest=shift?change(+key):+key
      if(dest){
        if(field==='labels')out.labels[dest]=fmt.labels[+key]
        else out[field][dest]=fmt[field][+key]
      }
    }
  }
  for(const [key,style] of Object.entries(fmt.styles)){
    const p=position(key)!
    p[op.axis]=change(p[op.axis])
    if(p[op.axis])out.styles[address(p)]=style
  }
  for(const m of fmt.merges){
    const a=start(m),b=end(m)
    a[op.axis]=change(a[op.axis])||op.index
    b[op.axis]=change(b[op.axis])||op.index-1
    const next={top:a.row,bottom:b.row,left:a.col,right:b.col}
    if(span(next)>1)out.merges.push(next)
  }
  return out
}
