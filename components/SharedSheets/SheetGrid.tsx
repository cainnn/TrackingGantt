'use client'

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent, type PointerEvent } from 'react'
import { toast } from 'sonner'
import { address, bounds, clamp, columnName, isInside, MAX_CHARS, position, type Position, type SheetDocument, type Structure } from '@/lib/sheets/model'
import { cellCSS, FormatBar, LabelManager } from './SheetFormat'
import { contains, expandSelection, intersects, mergeIndex, single, start, styleSelection, type Rect } from '@/lib/sheets/format'
import { asNumber, formattedValue, sheetValues, translateFormula } from '@/lib/sheets/formulas'
import { extension, fillEdits, parseTableText, pasteEdits, rangeValues, tableText } from '@/lib/sheets/clipboard'
import type { useSharedSheets } from './useSharedSheets'
import WorkspaceIcon from '../WorkspaceIcon'

type Sync=ReturnType<typeof useSharedSheets>
type Draft={cell:string;layout:number;before:string;text:string;source:'cell'|'bar'}
const ROW=34, HEAD=30, SIDE=48
const home={row:1,col:1}
const numberRange=(start:number,end:number)=>Array.from({length:Math.max(0,end-start+1)},(_,i)=>i+start)
const warn=(e:unknown)=>toast.error(e instanceof Error?e.message:'请检查表格内容')

export default function SheetGrid({doc,sync,structure,visible,jump}:{
  doc:SheetDocument;sync:Sync;structure:(op:Structure)=>void;visible:boolean;jump?:Position
}){
  const editable=doc.edit&&!sync.busy&&!sync.paused
  const scroll=useRef<HTMLDivElement>(null),field=useRef<HTMLTextAreaElement>(null)
  const [anchor,setAnchor]=useState(home),[end,setEnd]=useState(home)
  const [target,setTarget]=useState<string|null>(null)
  const [preview,setPreview]=useState<Rect|null>(null)
  const gesture=useRef<{revision:number;source:Rect}|null>(null)
  const [viewport,setViewport]=useState({top:0,height:720})
  const [draft,setDraft]=useState<Draft|null>(null)
  const draftRef=useRef<Draft|null>(null),dragging=useRef(false)
  const [pin,setFreeze]=useState(false)
  const [labels,setLabels]=useState<number|null>(null)
  const [resize,setResize]=useState<{axis:'widths'|'heights';index:number;size:number}|null>(null)
  const fmt=doc.format
  const freezeAllowed=!fmt.merges.some(m=>m.top===1&&m.bottom>1),freeze=pin&&freezeAllowed
  const merged=useMemo(()=>mergeIndex(fmt.merges),[fmt.merges])
  useEffect(()=>{if(!visible||!doc.edit)setLabels(null)},[visible,doc.edit])
  const [query,setQuery]=useState('')
  const find=useRef<HTMLInputElement>(null)
  const busy=sync.writing||sync.busy||sync.paused
  const rawCell=clamp(anchor,doc),to=clamp(end,doc)
  const region=merged.get(address(rawCell))??single(rawCell)
  const selected=start(region)
  const key=address(selected),area=expandSelection(bounds(selected,to),fmt.merges)
  const {top,left,right,bottom}=area
  const value=doc.cells[key]??''
  const values=useMemo(()=>sheetValues({rows:doc.rows,cols:doc.cols,cells:doc.cells,format:fmt}),[doc.rows,doc.cols,doc.cells,fmt])
  const display=useMemo(()=>(k:string)=>formattedValue(values(k),fmt.styles[k]?.number),[values,fmt])
  const columns=numberRange(1,doc.cols)
  const width=(col:number)=>resize?.axis==='widths'&&resize.index===col?resize.size:fmt.widths[col]??144
  const offsets=useMemo(()=>{
    const heights=Array<number>(doc.rows+1).fill(ROW)
    for(const [k,s] of Object.entries(fmt.styles)){
      if(!s.wrap&&!s.size)continue
      const p=position(k)!,m=merged.get(k),font=s.size??13
      if(m&&m.top!==m.bottom)continue
      const w=m?numberRange(m.left,m.right).reduce((n,c)=>n+width(c),0):width(p.col)
      const lines=s.wrap?display(k).split('\n').reduce((n,l)=>
        n+Math.max(1,Math.ceil(l.replace(/[^\x00-\xff]/g,'aa').length*font*.56/(w-18))),0):1
      heights[p.row]=Math.max(heights[p.row],Math.min(240,Math.ceil(lines*font*1.45)+10))
    }
    const tops=[0,HEAD]
    for(let i=1;i<=doc.rows;i++)
      tops.push(tops[i]+(resize?.axis==='heights'&&resize.index===i?resize.size:fmt.heights[i]??heights[i]))
    return tops
  },[doc.rows,fmt,merged,resize,display])
  const height=(row:number)=>offsets[row+1]-offsets[row]
  const tracks=SIDE+'px '+columns.map(c=>width(c)+'px').join(' ')
  const total=columns.reduce((acc,c)=>acc+width(c),SIDE)
  const peers=sync.data?.page.peers.filter(peer=>peer.tab===doc.tab)??[]
  const matches=useMemo(()=>{
    if(!query.trim())return []
    return Object.keys(doc.cells).filter(k=>display(k).toLowerCase().includes(query.trim().toLowerCase()))
      .sort((a,b)=>{const p=position(a)!,q=position(b)!;return p.row-q.row||p.col-q.col})
  },[query,doc.cells,display])
  const hits=new Set(matches)
  const stats=useMemo(()=>{
    let count=0,sum=0,numbers=0
    if(top===bottom&&left===right)return null
    for(const label of Object.keys(doc.cells)){
      const p=position(label)!
      if(p.row<top||p.row>bottom||p.col<left||p.col>right)continue
      count++
      const n=fmt.styles[label]?.number==='text'?null:asNumber(values(label))
      if(n!==null){numbers++;sum+=n}
    }
    return {count,sum:Number(sum.toPrecision(12)),numbers}
  },[doc.cells,values,fmt,top,left,right,bottom])
  useLayoutEffect(()=>{
    if(!visible||!scroll.current)return
    const host=scroll.current
    const update=()=>setViewport({top:host.scrollTop,height:host.clientHeight})
    const observer=new ResizeObserver(update)
    observer.observe(host);update()
    const stop=()=>{dragging.current=false;gesture.current=null;setPreview(null)}
    window.addEventListener('pointerup',stop);window.addEventListener('blur',stop)
    return ()=>{observer.disconnect();window.removeEventListener('pointerup',stop);window.removeEventListener('blur',stop)}
  },[visible])
  useEffect(()=>{sync.setCursor(key)},[key,sync.setCursor])
  useEffect(()=>{
    if(!doc.edit){draftRef.current=null;setDraft(null);sync.trackDraft(null)}
  },[doc.edit,sync.trackDraft])
  useEffect(()=>()=>{
    sync.trackDraft(null)
  },[sync.trackDraft])

  function updateDraft(next:Draft|null){
    draftRef.current=next;setDraft(next)
    sync.trackDraft(next&&next.text!==next.before?{cell:next.cell,after:next.text}:null)
  }
  function begin(source:Draft['source'],text=value){
    if(!editable)return
    updateDraft({source,layout:doc.layout,cell:key,before:value,text})
    if(source==='cell')field.current?.focus({preventScroll:true})
  }
  function change(source:Draft['source'],text:string){
    const current=draftRef.current
    if(current)updateDraft({...current,text})
    else begin(source,text)
  }
  function commit(){
    const d=draftRef.current
    if(!d)return true
    if(d.before!==d.text){
      try{sync.enqueue([{cell:d.cell,before:d.before,after:d.text}],d.layout)}
      catch(e){warn(e);return false}
    }
    updateDraft(null)
    return true
  }
  function reveal(p:Position){
    const host=scroll.current
    if(!host)return
    const x=columns.slice(0,p.col-1).reduce((v,c)=>v+width(c),SIDE)
    const y=offsets[p.row]
    const pinned=HEAD+(freeze&&p.row!==1?height(1):0)
    if(x<host.scrollLeft+SIDE)host.scrollLeft=x-SIDE
    else if(x+width(p.col)>host.scrollLeft+host.clientWidth)host.scrollLeft=x+width(p.col)-host.clientWidth
    if(y<host.scrollTop+pinned)host.scrollTop=y-pinned
    else if(y+height(p.row)>host.scrollTop+host.clientHeight)host.scrollTop=y+height(p.row)-host.clientHeight
  }
  function focusGrid(){
    const host=scroll.current
    if(!host)return
    if(matchMedia('(pointer: coarse)').matches||!editable)host.focus({preventScroll:true})
    else field.current?.focus({preventScroll:true})
  }
  function select(p:Position,extend=false,follow=true){
    if(!commit())return
    const next=clamp(p,doc)
    if(!extend)setAnchor(next)
    setEnd(next)
    if(follow)reveal(next)
    requestAnimationFrame(focusGrid)
  }
  const lastJump=useRef(jump)
  useLayoutEffect(()=>{
    if(jump&&jump!==lastJump.current){
      lastJump.current=jump
      select(jump)
    }
  },[jump])
  function go(){
    const [from,to,extra]=(target??'').toUpperCase().replaceAll('$','').split(':')
    const a=position(from.trim()),b=to===undefined?a:position(to.trim())
    if(!a||!b||extra!==undefined||!isInside(a,doc)||!isInside(b,doc)){
      toast.error('请输入表内坐标，例如 B3 或 A1:D8')
      return
    }
    setTarget(null)
    select(a)
    setEnd(b)
  }
  function repeat(source:Rect,dest:Rect|null){
    if(!dest||!editable)return
    try{
      const changes=fillEdits(doc,source,dest)
      sync.enqueue(changes,doc.layout)
      setAnchor({row:Math.min(source.top,dest.top),col:Math.min(source.left,dest.left)})
      setEnd({row:Math.max(source.bottom,dest.bottom),col:Math.max(source.right,dest.right)})
      requestAnimationFrame(focusGrid)
    }catch(e){warn(e)}
  }
  function dragDestination(e:PointerEvent,source:Rect){
    const host=scroll.current
    if(!host)return null
    const rect=host.getBoundingClientRect()
    const x=Math.max(rect.left+SIDE+1,Math.min(rect.right-14,e.clientX))
    const y=Math.max(rect.top+HEAD+1,Math.min(rect.bottom-14,e.clientY))
    const cell=document.elementFromPoint(x,y)?.closest<HTMLElement>('[data-cell]')
    const to=cell&&host.contains(cell)?position(cell.dataset.cell):null
    if(e.type==='pointermove'){
      if(e.clientY>rect.bottom)host.scrollTop+=ROW
      if(e.clientY<rect.top+HEAD)host.scrollTop-=ROW
      if(e.clientX>rect.right)host.scrollLeft+=32
      if(e.clientX<rect.left+SIDE)host.scrollLeft-=32
    }
    return to?extension(source,to):null
  }
  function dragHandle(){
    return <i className="ss-fill" title="拖动填充内容，保留目标格式"
      onClick={e=>e.stopPropagation()} onDoubleClick={e=>e.stopPropagation()}
      onPointerDown={e=>{
        e.preventDefault();e.stopPropagation()
        if(e.button!==0||busy)return
        e.currentTarget.setPointerCapture(e.pointerId)
        gesture.current={revision:doc.tabRevision,source:area}
      }}
      onPointerMove={e=>{
        if(!gesture.current||!e.currentTarget.hasPointerCapture(e.pointerId))return
        setPreview(dragDestination(e,gesture.current.source))
      }}
      onPointerCancel={()=>{setPreview(null);gesture.current=null}}
      onPointerUp={e=>{
        const drag=gesture.current
        gesture.current=null;setPreview(null)
        if(!drag)return
        if(drag.revision!==doc.tabRevision){toast.error('工作表已更新，请核对后重新填充');return}
        repeat(drag.source,dragDestination(e,drag.source))
      }}/>
  }
  function fill(matrix:string[][]){
    if(!editable)return
    try{
      const singleCell=contains(region,to)&&matrix.length===1&&matrix[0]?.length===1
      const next=pasteEdits(doc.cells,start(area),singleCell?selected:{row:bottom,col:right},matrix)
      sync.enqueue(next.changes,doc.layout)
      setAnchor({row:top,col:left});setEnd(next.end)
    }catch(e){warn(e)}
  }
  function copy(e:ClipboardEvent,cut=false){
    if(draftRef.current)return
    e.preventDefault();e.stopPropagation()
    try{
      const raw=rangeValues(start(area),{row:bottom,col:right},k=>doc.cells[k]??'')
      const shown=rangeValues(start(area),{row:bottom,col:right},k=>{
        const v=display(k)
        return /^\s*[=+@-]/.test(v)&&asNumber(v)===null?"'"+v:v
      })
      e.clipboardData.setData('text/plain',tableText(shown))
      e.clipboardData.setData('application/x-gantt-sheet',JSON.stringify({raw,top,left,cut}))
      if(cut&&editable)fill([['']])
    }catch(error){warn(error)}
  }
  function paste(e:ClipboardEvent){
    if(draftRef.current)return
    e.preventDefault();e.stopPropagation()
    if(!editable)return
    try{
      const local=e.clipboardData.getData('application/x-gantt-sheet')
      if(local&&local.length<=3_200_000){
        const data=JSON.parse(local)
        const rows=Array.isArray(data)?data:data?.raw
        if(Array.isArray(rows)&&rows.length&&rows.every(r=>Array.isArray(r)&&r.length&&r.every(v=>typeof v==='string'))){
          const offset=!data.cut&&Number.isSafeInteger(data.top)&&Number.isSafeInteger(data.left)
          fill(offset?rows.map((row:string[])=>row.map(v=>translateFormula(v,top-data.top,left-data.left))):rows)
          return
        }
      }
      const text=e.clipboardData.getData('text/plain')
      if(text)fill(parseTableText(text))
    }catch(error){warn(error)}
  }
  function keys(e:KeyboardEvent){
    e.stopPropagation()
    if(e.nativeEvent.isComposing||e.keyCode===229)return
    const command=e.ctrlKey||e.metaKey,k=e.key
    if(command&&k.toLowerCase()==='s'){e.preventDefault();commit();return}
    if(draftRef.current){
      if(k==='Escape'){e.preventDefault();updateDraft(null);focusGrid();return}
      if((k==='Enter'&&!e.altKey&&!command)||k==='Tab'){
        e.preventDefault()
        const step=e.shiftKey?-1:1
        select({row:k==='Enter'?(step>0?region.bottom:region.top)+step:selected.row,
          col:k==='Tab'?(step>0?region.right:region.left)+step:selected.col})
      }
      return
    }
    if(command){
      const lower=k.toLowerCase()
      if(lower==='g'){e.preventDefault();setTarget(rangeLabel);return}
      if(lower==='d'||lower==='r'){
        e.preventDefault()
        if(!editable||busy)return
        if(lower==='d'&&bottom>top)repeat({...area,bottom:top},{...area,top:top+1})
        if(lower==='r'&&right>left)repeat({...area,right:left},{...area,left:left+1})
        return
      }
      if(lower==='f'){e.preventDefault();find.current?.focus();return}
      if(lower==='a'){e.preventDefault();setAnchor(home);setEnd({row:doc.rows,col:doc.cols});return}
      if(lower==='b'||lower==='i'||lower==='u'){
        e.preventDefault()
        if(editable&&!busy){
          const prop=lower==='b'?'bold':lower==='i'?'italic':'underline'
          try{
            const next=styleSelection(fmt,area,s=>({...s,[prop]:!fmt.styles[key]?.[prop]}))
            void sync.setFormat(next,doc.design).catch(warn)
          }catch(err){warn(err)}
        }
        return
      }
      if(lower==='z'||lower==='y'){
        e.preventDefault()
        if(editable){try{if(e.shiftKey||lower==='y')sync.redo?.();else sync.undo?.()}catch(e){warn(e)}}
        return
      }
    }
    if(k==='Escape'){e.preventDefault();select(selected);return}
    if(k==='Enter'||k==='F2'){e.preventDefault();if(editable)begin('cell');return}
    if(k==='Delete'||k==='Backspace'){e.preventDefault();fill([['']]);return}
    const p={...(e.shiftKey?to:selected)}
    if(k==='ArrowLeft')p.col=command?1:p.col-1
    else if(k==='ArrowRight')p.col=command?doc.cols:(merged.get(address(p))?.right??p.col)+1
    else if(k==='ArrowUp')p.row=command?1:p.row-1
    else if(k==='ArrowDown')p.row=command?doc.rows:(merged.get(address(p))?.bottom??p.row)+1
    else if(k==='Tab'){p.col=e.shiftKey?p.col-1:region.right+1}
    else if(k==='Home'){p.col=1;if(command)p.row=1}
    else if(k==='End'){p.col=doc.cols;if(command)p.row=doc.rows}
    else if(k==='PageDown'||k==='PageUp')p.row+=(k==='PageDown'?1:-1)*Math.max(1,Math.floor(viewport.height/ROW)-2)
    else {
      if(!command&&!e.altKey&&editable&&k.length===1&&e.target===scroll.current){
        e.preventDefault();begin('cell',k)
      }
      return
    }
    e.preventDefault();select(p,e.shiftKey&&k!=='Tab')
  }
  function navigateMatch(direction:number){
    if(!matches.length)return
    const i=matches.indexOf(key)
    const idx=i<0?(direction>0?0:matches.length-1):(i+direction+matches.length)%matches.length
    select(position(matches[idx])!)
  }
  function rowAt(y:number){
    const i=offsets.findIndex(value=>value>=y)
    return i===-1?doc.rows:Math.max(1,i-1)
  }
  const first=Math.max(1,rowAt(viewport.top)-5)
  const last=Math.min(doc.rows,rowAt(viewport.top+viewport.height)+6)
  const rendered=new Set(numberRange(first,last))
  for(const m of fmt.merges)if(m.bottom>=first&&m.top<first)rendered.add(m.top)
  rendered.add(selected.row)
  if(freeze)rendered.add(1)
  const rangeLabel=top===bottom&&left===right?key:columnName(left)+top+':'+columnName(right)+bottom
  const canFill=editable&&!draft&&!busy&&!fmt.merges.some(m=>intersects(area,m))
  const operation=(axis:'row'|'col',mode:Structure['mode'],index:number,count=1)=>structure({axis,mode,index,count})
  function edge(axis:'widths'|'heights',index:number){
    if(!doc.edit)return null
    const col=axis==='widths'
    const sizes=fmt[axis]
    const measure=(e:{clientX:number;clientY:number},from:number,old:number)=>
      Math.max(col?76:24,Math.min(col?540:320,Math.round(old+(col?e.clientX:e.clientY)-from)))
    return <span className={col?'ss-col-handle':'ss-row-handle'}
      title={col?'拖动调整列宽，双击恢复':'拖动调整行高，双击恢复'}
      onClick={e=>e.stopPropagation()}
      onDoubleClick={e=>{
        e.stopPropagation()
        if(busy||!sizes[index])return
        const next={...sizes}
        delete next[index]
        void sync.setFormat({...fmt,[axis]:next},doc.design).catch(warn)
      }}
      onPointerDown={e=>{
        e.stopPropagation();e.preventDefault()
        if(busy||e.button!==0)return
        e.currentTarget.setPointerCapture(e.pointerId)
        e.currentTarget.dataset.start=[col?e.clientX:e.clientY,col?width(index):height(index),doc.design].join(',')
      }}
      onPointerMove={e=>{
        if(!e.currentTarget.hasPointerCapture(e.pointerId))return
        const [from,old]=e.currentTarget.dataset.start!.split(',').map(Number)
        const size=measure(e,from,old)
        setResize({axis,index,size})
      }}
      onPointerCancel={()=>setResize(null)}
      onPointerUp={e=>{
        if(!e.currentTarget.hasPointerCapture(e.pointerId))return
        const [from,old,design]=e.currentTarget.dataset.start!.split(',').map(Number)
        const size=measure(e,from,old)
        if(size===old){setResize(null);return}
        if(design!==doc.design){setResize(null);toast.error('排版已经更新，请重新调整');return}
        setResize({axis,index,size})
        void sync.setFormat({...fmt,[axis]:{...sizes,[index]:size}},doc.design)
          .catch(warn).finally(()=>setResize(null))
      }}/>
  }
  function rowView(row:number){
    const frozen=freeze&&row===1
    return <div key={row} role="row" aria-rowindex={row+1} className={'ss-line'+(frozen?' ss-frozen':'')}
      style={{gridTemplateColumns:tracks,height:height(row),top:offsets[row]}}>
      <button type="button" role="rowheader" className="ss-row-num" data-highlight={row>=top&&row<=bottom}
        onClick={()=>{select({row,col:1});setEnd({row,col:doc.cols})}}>{row}{edge('heights',row)}</button>
      {columns.map(col=>{
        const p={row,col},name=address(p),text=display(name),current=name===key
        const m=merged.get(name),style=fmt.styles[name]??{}
        if(m&&(m.top!==row||m.left!==col))return <span key={col} aria-hidden/>
        const peer=peers.find(person=>person.cell===name)
        const active=current&&draft?.source==='cell'
        const inside=row>=top&&row<=bottom&&col>=left&&col<=right
        return <div role="gridcell" key={col} aria-colindex={col+1} aria-selected={inside} data-cell={name}
          style={{...cellCSS(style),...m&&{
            width:numberRange(m.left,m.right).reduce((v,c)=>v+width(c),0),
            height:offsets[m.bottom+1]-offsets[m.top],zIndex:current?2:1,
          }}}
          aria-rowspan={m?m.bottom-m.top+1:undefined} aria-colspan={m?m.right-m.left+1:undefined}
          data-filling={preview&&contains(preview,p)||undefined}
          data-wrap={style.wrap||undefined} data-current={current||undefined} data-peer={peer?.name} data-hit={hits.has(name)||undefined}
          data-number={style.number!=='text'&&asNumber(values(name))!==null||undefined} data-error={text.startsWith('#')&&doc.cells[name]?.startsWith('=')||undefined}
          className={'ss-cell'+(active?' editing':'')} title={peer?peer.name+' · '+text:text}
          onPointerDown={e=>{
            if(e.button!==0||active||e.pointerType==='touch')return
            e.preventDefault();dragging.current=true;select(p,e.shiftKey,false)
          }}
          onPointerEnter={e=>{if(dragging.current&&e.buttons===1&&e.pointerType!=='touch')setEnd(p)}}
          onClick={e=>{
            if(active)return
            if(e.detail>1&&current&&editable){begin('cell');return}
            if(matchMedia('(pointer: coarse)').matches||e.detail===0)select(p,e.shiftKey,false)
          }}
          onDoubleClick={()=>{if(current&&!active)begin('cell')}}>
          {!active&&<span>{text}</span>}
          {canFill&&row===bottom&&col===right&&dragHandle()}
          {current&&editable&&<textarea ref={field} className="ss-input" value={active?draft.text:''}
            aria-label={'编辑 '+name} rows={1} maxLength={MAX_CHARS} autoComplete="off" spellCheck={false}
            onCompositionStart={()=>{if(!draftRef.current)begin('cell','')}}
            onChange={e=>change('cell',e.target.value)} onBlur={()=>{if(draftRef.current?.source==='cell')commit()}}/>}
        </div>
      })}
    </div>
  }
  return <>
    <div className="ss-tools">
      {doc.edit&&<>
        <button title="撤销" disabled={!sync.undo} onClick={()=>sync.undo?.()}><WorkspaceIcon name="undo" size={16}/></button>
        <button title="重做" disabled={!sync.redo} onClick={()=>sync.redo?.()}><WorkspaceIcon name="redo" size={16}/></button>
        <i/>
        <button title="在表格末尾添加一行" disabled={busy} onClick={()=>operation('row','append',doc.rows+1)}><WorkspaceIcon name="plus" size={15}/>加行</button>
        <button title="在表格末尾添加一列" disabled={busy} onClick={()=>operation('col','append',doc.cols+1)}><WorkspaceIcon name="plus" size={15}/>加列</button>
        <label className="ss-select">行列<WorkspaceIcon name="down" size={14}/>
          <select aria-label="行列操作" value="" disabled={busy} onChange={e=>{
            const action=e.target.value
            if(action==='row')operation('row','insert',top,bottom-top+1)
            if(action==='col')operation('col','insert',left,right-left+1)
            if(action==='rows')operation('row','append',doc.rows+1,20)
            if(action==='remove-row')operation('row','remove',top,bottom-top+1)
            if(action==='remove-col')operation('col','remove',left,right-left+1)
          }}>
            <option value="" disabled>行列操作</option>
            <option value="row">向上插入 {bottom-top+1} 行</option>
            <option value="col">向左插入 {right-left+1} 列</option>
            <option value="rows">末尾添加 20 行</option>
            <option value="remove-row">删除选中的 {bottom-top+1} 行</option>
            <option value="remove-col">删除选中的 {right-left+1} 列</option>
          </select>
        </label><i/>
      </>}
      <button type="button" aria-pressed={freeze} disabled={!freezeAllowed} title={freezeAllowed?"冻结首行":"请先取消跨首行的合并"} onClick={()=>setFreeze(v=>!v)}>
        <WorkspaceIcon name="fields" size={15}/><span>冻结首行</span>
      </button>
      <div className="ss-search">
        <WorkspaceIcon name="search" size={15}/>
        <input ref={find} value={query} aria-label="查找单元格" placeholder="查找内容" onChange={e=>setQuery(e.target.value)}
          onKeyDown={e=>{if(e.key==='Enter')navigateMatch(e.shiftKey?-1:1);if(e.key==='Escape')setQuery('')}}/>
        {query&&<><small>{matches.length} 项</small><button title="下一项" onClick={()=>navigateMatch(1)}><WorkspaceIcon name="down" size={14}/></button>
        <button title="清除查找" onClick={()=>setQuery('')}><WorkspaceIcon name="close" size={13}/></button></>}
      </div>
      {stats&&<small className="ss-stats">{stats.count} 项{stats.numbers>0?' · 求和 '+stats.sum.toLocaleString('zh-CN',{maximumFractionDigits:4}):''}</small>}
    </div>
    {doc.edit&&<FormatBar doc={doc} sync={sync} area={area} style={fmt.styles[key]??{}} visible={visible}
      labels={()=>setLabels(selected.col)}/>}
    {doc.edit&&labels&&visible&&<LabelManager sync={sync} doc={doc} focus={labels} close={()=>setLabels(null)}/>}
    <div className="ss-formula">
      <output>{target!==null?<input autoFocus aria-label="定位单元格或区域" value={target} maxLength={20}
        onFocus={e=>e.target.select()} onChange={e=>setTarget(e.target.value)} onBlur={()=>setTarget(null)}
        onKeyDown={e=>{
          if(e.key==='Enter'){e.preventDefault();go()}
          if(e.key==='Escape'){e.preventDefault();setTarget(null);focusGrid()}
        }}/>:<button onClick={()=>setTarget(rangeLabel)} title="定位单元格或区域（Ctrl + G）">{rangeLabel}</button>}</output><i title="支持四则运算、SUM、AVERAGE、MIN、MAX、COUNT">fx</i>
      <input aria-label="单元格内容" placeholder={editable?'输入文字、数字或公式':'选择单元格查看内容'} maxLength={MAX_CHARS}
        readOnly={!editable} value={draft?.text??value} autoComplete="off" spellCheck={false}
        onFocus={()=>{if(editable)begin('bar')}} onKeyDown={keys}
        onChange={e=>change('bar',e.target.value)} onBlur={()=>{if(draftRef.current?.source==='bar')commit()}}/>
      {draft&&draft.before!==value&&<small>此格已被更新</small>}
      {editable&&<button title="确认输入" onMouseDown={e=>e.preventDefault()} onClick={()=>{if(commit())focusGrid()}}><WorkspaceIcon name="check" size={17}/></button>}
    </div>
    <div className="ss-grid" role="grid" ref={scroll} tabIndex={0} aria-label={doc.name} aria-readonly={!editable}
      aria-rowcount={doc.rows+1} aria-colcount={doc.cols+1} onKeyDown={keys}
      onScroll={e=>{const host=e.currentTarget;setViewport({top:host.scrollTop,height:host.clientHeight})}}
      onCopy={e=>copy(e)} onCut={e=>copy(e,true)} onPaste={paste}>
      <div className="ss-canvas" style={{width:total,height:offsets[doc.rows+1]}}>
        <div role="row" aria-rowindex={1} className="ss-line ss-letters" style={{gridTemplateColumns:tracks}}>
          <button title="选择整张表格" className="ss-row-num" onClick={()=>{select(home);setEnd({row:doc.rows,col:doc.cols})}}>◢</button>
          {columns.map(col=><div key={col} role="columnheader" data-highlight={col>=left&&col<=right}>
            <button title={(fmt.labels[col]??columnName(col))+(doc.edit?' · 双击更改列名':'')}
              onClick={()=>{select({row:1,col});setEnd({row:doc.rows,col})}}
              onDoubleClick={()=>{if(doc.edit)setLabels(col)}}
              onContextMenu={e=>{if(doc.edit){e.preventDefault();setLabels(col)}}}>
              {fmt.labels[col]?<><small>{columnName(col)}</small><span>{fmt.labels[col]}</span></>:columnName(col)}
            </button>
            {edge('widths',col)}
          </div>)}
        </div>
        {[...rendered].sort((a,b)=>a-b).map(rowView)}
      </div>
    </div>
  </>
}
