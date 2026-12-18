import { eachCell, intersects, span, type Rect } from './format'
import { translateFormula } from './formulas'
import { address, bounds, DEFAULT_COLS, DEFAULT_ROWS, MAX_CELLS, MAX_CHARS, MAX_COLS, MAX_ROWS,
  newGrid, SheetError, validateChanges, validateSize, type CellMap, type Change, type GridData, type Position } from './model'

export function tableText(rows:string[][]) {
  return rows.map(row=>row.map(value=>/["\t\r\n]/.test(value)?'"'+value.replace(/"/g,'""')+'"':value).join('\t')).join('\n')
}

// Handle the quoted multiline cells and trailing line terminator from Excel.
export function parseTableText(input:string):string[][]{
  if(input.length>3_200_000)throw new SheetError('粘贴内容过大，请拆分后再试')
  const text=input.replace(/\r\n?/g,'\n')
  const rows:string[][]=[]
  let row:string[]=[],value='',quoted=false,total=0
  function push(){
    if(row.length>=MAX_COLS||++total>MAX_CELLS||value.length>MAX_CHARS)throw new SheetError('粘贴内容超出单元格或表格大小限制')
    row.push(value)
    value=''
  }
  for(let i=0;i<text.length;i++){
    const ch=text[i]
    if(quoted){
      if(ch==='"'){
        if(text[i+1]==='"'){value+='"';i++}else quoted=false
      }else value+=ch
    }else if(ch==='"'&&!value.length&&text.indexOf('"',i+1)!==-1)quoted=true
    else if(ch==='\t')push()
    else if(ch==='\n'){
      push()
      rows.push(row);row=[]
      if(rows.length>MAX_ROWS)throw new SheetError('粘贴行数过多')
    }else value+=ch
  }
  if(quoted)throw new SheetError('请检查粘贴内容中的引号')
  if(value||row.length||!rows.length||!text.endsWith('\n')){push();rows.push(row)}
  return rows
}
export function fromMatrix(rows:string[][]):GridData {
  const cells:CellMap={}
  let width=DEFAULT_COLS
  rows.forEach((values,i)=>{
    width=Math.max(width,values.length)
    values.forEach((value,j)=>{if(value)cells[address({row:i+1,col:j+1})]=value})
  })
  return newGrid({rows:Math.max(DEFAULT_ROWS,rows.length),cols:width,cells})
}

export function rangeValues(a:Position,b:Position,read:(key:string)=>string){
  const {top,left,bottom,right}=bounds(a,b)
  if((bottom-top+1)*(right-left+1)>MAX_CELLS)throw new SheetError('单次操作最多 '+MAX_CELLS+' 个单元格，请分批选择')
  const rows:string[][]=[]
  for(let row=top;row<=bottom;row++){
    const data:string[]=[]
    for(let col=left;col<=right;col++)data.push(read(address({row,col})))
    rows.push(data)
  }
  return rows
}
export function pasteEdits(cells:CellMap,a:Position,b:Position,input:string[][]) {
  const {top,left}=bounds(a,b)
  const data=input.length===1&&input[0].length===1?rangeValues(a,b,()=>input[0][0]):input
  const width=data.reduce((m,r)=>Math.max(m,r.length),0)
  validateSize({rows:top+data.length-1,cols:left+width-1})
  const changes:Change[]=[]
  data.forEach((values,i)=>values.forEach((after,j)=>{
    const cell=address({row:top+i,col:left+j}),before=cells[cell]??''
    if(before!==after)changes.push({cell,before,after})
  }))
  return {changes:changes.length?validateChanges(changes):[],end:{row:top+data.length-1,col:left+width-1}}
}

// Extend along one axis only. Source coordinates and the overwritten values
// are both taken from the same acknowledged grid. Destination styles stay put.
export function extension(area:Rect,to:Position):Rect|null{
  const {top,left,right,bottom}=area
  const dy=Math.max(to.row-bottom,top-to.row,0),dx=Math.max(to.col-right,left-to.col,0)
  if(!dy&&!dx)return null
  if(dy>=dx)return to.row>bottom?{top:bottom+1,bottom:to.row,left,right}:{top:to.row,bottom:top-1,left,right}
  return to.col>right?{top,bottom,left:right+1,right:to.col}:{top,bottom,left:to.col,right:left-1}
}

export function fillEdits(grid:GridData,source:Rect,dest:Rect):Change[]{
  if(span(dest)>MAX_CELLS)throw new SheetError('填充范围过大，请分批填充')
  if(grid.format?.merges.some(m=>intersects(m,source)||intersects(m,dest)))
    throw new SheetError('请先取消合并，再填充此区域')
  const changes:Change[]=[]
  function wrap(index:number,first:number,last:number){
    const size=last-first+1
    return first+((index-first)%size+size)%size
  }
  eachCell(dest,(p,key)=>{
    const row=wrap(p.row,source.top,source.bottom),col=wrap(p.col,source.left,source.right)
    const src=address({row,col}),text=grid.cells[src]??'',before=grid.cells[key]??''
    const after=grid.format?.styles[src]?.number==='text'&&text.startsWith('=')?"'"+text:translateFormula(text,p.row-row,p.col-col)
    if(before!==after)changes.push({cell:key,before,after})
  })
  return changes.length?validateChanges(changes):[]
}
