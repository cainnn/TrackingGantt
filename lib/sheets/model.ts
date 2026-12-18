import type { ProjectGrant, ProjectRight } from '../projectRights'
import { isUuid } from '../projectAccessPolicy'
import type { SheetFormat } from './format'

export const MAX_ROWS=2000, MAX_COLS=52, MAX_CELLS=20000, MAX_CHARS=4000
export const DEFAULT_ROWS=100, DEFAULT_COLS=26
export const MAX_DOCUMENT_BYTES=1_500_000
export type Audience='project'|'selected'
export type Grant='view'|'edit'
export type CellMap=Record<string,string>
export interface Position {row:number;col:number}
export interface GridSize {rows:number;cols:number}
export interface GridData extends GridSize {cells:CellMap;format?:SheetFormat}
export interface Change {cell:string;before:string;after:string}
export interface SheetInfo {
  id:string
  name:string
  audience:Audience
  revision:number
  updated:string
  author:string
  edit:boolean
  manage:boolean
}
export interface SheetTab extends GridSize {id:string;name:string;layout:number;design:number;revision:number}
export type SheetDocument=SheetInfo & GridSize & {tab:string;tabRevision:number;layout:number;design:number;cells:CellMap;format:SheetFormat}
export interface Peer {id:string;name:string;cell:string;tab:string}
export interface SheetState {
  canCreate:boolean
  sheets:SheetInfo[]
  archived:SheetInfo[]
  active:string|null
  tab:string|null
  tabs:SheetTab[]
  archivedTabs:SheetTab[]
  cells?:CellMap
  format?:SheetFormat
  peers:Peer[]
}
export interface SheetPermission {
  id:string
  name:string
  username:string
  right:ProjectRight|null
  editable:boolean
  inherited:Grant|null
  fixed:boolean
  access:Grant|null
}
export interface SheetEvent {revision:number;name:string;summary:string;created:string}
export type Structure={axis:'row'|'col';mode:'insert'|'remove'|'append';index:number;count:number}

export class SheetError extends Error {
  constructor(message:string,public status=400) {super(message)}
}
export function sheetName(value:unknown) {
  if(typeof value!=='string'||!value.trim()||value.trim().length>80||/[\x00-\x1f]/.test(value))
    throw new SheetError('请输入 1 至 80 个字符的表格名称')
  return value.trim()
}
export function tabName(value:unknown){
  const name=sheetName(value)
  if(name.length>31||/[\\/?*\[\]:]|^'|'$/.test(name)||/^history$/i.test(name))
    throw new SheetError('工作表名称最多 31 个字符，请避免使用 Excel 保留名称和特殊符号')
  return name
}
export function sheetAudience(value:unknown):Audience {
  if(value!=='project'&&value!=='selected')throw new SheetError('请选择共享范围')
  return value
}
export function canWriteCells(role:string,grant:ProjectGrant) {
  return role!=='view'&&(grant.project_access==='edit'||grant.project_right==='advanced'||grant.project_right==='limited')
}
export function sheetAccess(role:string,grant:ProjectGrant,manager:boolean,creator:boolean,audience:Audience,explicit?:Grant|null) {
  const create=role!=='view'&&grant.project_access==='edit'
  const manage=create&&(manager||creator)
  const inherited=audience==='project'&&grant.project_right!=='limited' ? (create?'edit':'view') : null
  const access=manage?'edit':explicit??inherited
  return {create,manage,read:!!access,edit:access==='edit'&&canWriteCells(role,grant)}
}

export function columnName(col:number):string {
  let label=''
  for(let n=col;n>0;n=Math.floor((n-1)/26))label=String.fromCharCode(65+(n-1)%26)+label
  return label
}
export function address(p:Position){return columnName(p.col)+p.row}
export function position(key:unknown):Position|null {
  if(typeof key!=='string')return null
  const m=/^([A-Z]{1,2})([1-9]\d{0,3})$/.exec(key)
  if(!m)return null
  const col=[...m[1]].reduce((v,c)=>v*26+c.charCodeAt(0)-64,0)
  const row=Number(m[2])
  return row<=MAX_ROWS&&col<=MAX_COLS?{row,col}:null
}
export function isInside(p:Position,s:GridSize){
  return p.row>=1&&p.row<=s.rows&&p.col>=1&&p.col<=s.cols
}
export function clamp(p:Position,s:GridSize):Position {
  return {row:Math.max(1,Math.min(p.row,s.rows)),col:Math.max(1,Math.min(p.col,s.cols))}
}
export function bounds(a:Position,b:Position) {
  return {top:Math.min(a.row,b.row),bottom:Math.max(a.row,b.row),left:Math.min(a.col,b.col),right:Math.max(a.col,b.col)}
}

export function validateSize({rows,cols}:GridSize) {
  if(!Number.isSafeInteger(rows)||rows<1||rows>MAX_ROWS||!Number.isSafeInteger(cols)||cols<1||cols>MAX_COLS)
    throw new SheetError('表格需要保留至少一行一列，最多支持 '+MAX_ROWS+' 行、'+MAX_COLS+' 列')
}
function textValue(value:unknown):string {
  if(typeof value!=='string'||value.length>MAX_CHARS||/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value)||/[\uD800-\uDFFF]/u.test(value))
    throw new SheetError('单元格需要有效文本，最多 '+MAX_CHARS+' 个字符')
  return value
}
function checkSize(cells:CellMap) {
  if(Object.keys(cells).length>MAX_CELLS)throw new SheetError('单张表格最多保存 '+MAX_CELLS+' 个非空单元格')
  if(new TextEncoder().encode(JSON.stringify(cells)).length>MAX_DOCUMENT_BYTES)
    throw new SheetError('表格内容超过 1.5 MB，请拆分到新表格')
}
export function newGrid(data:GridData):GridData {
  validateSize(data)
  if(!data.cells||typeof data.cells!=='object'||Array.isArray(data.cells))throw new SheetError('表格数据无效')
  const cells:CellMap={}
  for(const [key,value] of Object.entries(data.cells)){
    const p=position(key)
    if(!p||!isInside(p,data))throw new SheetError('单元格超出表格范围')
    if(textValue(value))cells[key]=value
  }
  checkSize(cells)
  return {rows:data.rows,cols:data.cols,cells}
}
export function validateChanges(input:unknown):Change[] {
  if(!Array.isArray(input)||!input.length||input.length>MAX_CELLS)throw new SheetError('请选择需要修改的单元格，单次最多 '+MAX_CELLS+' 个')
  const seen=new Set<string>()
  return input.map(v=>{
    if(!position(v?.cell)||seen.has(v.cell))throw new SheetError('单元格坐标无效或重复')
    seen.add(v.cell)
    return {cell:v.cell,before:textValue(v.before),after:textValue(v.after)}
  })
}

// Compare the actual values users started editing, not a whole-document version.
// A paste either applies completely or reports every colliding cell.
export function mergeChanges(grid:GridData,changes:Change[]) {
  const conflicts:string[]=[]
  const cells={...grid.cells}
  let {rows,cols}=grid
  for(const {cell,before,after} of changes){
    const p=position(cell)!
    const current=cells[cell]??''
    if(current===after)continue
    if(current!==before){conflicts.push(cell);continue}
    if(after){
      cells[cell]=after
      rows=Math.max(rows,p.row)
      cols=Math.max(cols,p.col)
    }else delete cells[cell]
  }
  if(conflicts.length)return {grid,conflicts}
  checkSize(cells)
  return {grid:{rows,cols,cells},conflicts}
}

export function validateStructure(input:Structure,size:GridSize):Structure {
  if(!input||!['row','col'].includes(input.axis)||!['insert','remove','append'].includes(input.mode))
    throw new SheetError('请选择行列操作')
  const {axis,mode,count}=input
  const length=axis==='row'?size.rows:size.cols
  const index=mode==='append'?length+1:input.index
  if(!Number.isSafeInteger(index)||index<1||index>length+1||!Number.isSafeInteger(count)||count<1||
    (mode==='remove'&&index+count-1>length))throw new SheetError('行列范围无效')
  const next=length+(mode==='remove'?-count:count)
  validateSize(axis==='row'?{rows:next,cols:size.cols}:{rows:size.rows,cols:next})
  return {axis,mode,index,count}
}
function shift(p:Position,s:Structure):Position|null {
  if(p[s.axis]<s.index)return p
  if(s.mode==='remove'&&p[s.axis]<s.index+s.count)return null
  return {...p,[s.axis]:p[s.axis]+(s.mode==='remove'?-s.count:s.count)}
}
// Removing an edge of a range should shorten it. Removing a direct reference
// (or the whole range) invalidates it, even if another cell slides into place.
export function referenceText(p:Position,source:string){
  if(p.row<1||p.col<1||p.row>MAX_ROWS||p.col>MAX_COLS)return '#REF!'
  return (source.startsWith('$')?'$':'')+columnName(p.col)+(/\$\d/.test(source)?'$':'')+p.row
}
function adjustReferences(value:string,s:Structure){
  const reference=/(?<![\w$])(\$?[A-Z]{1,2}\$?[1-9]\d{0,3})(?:\s*:\s*(\$?[A-Z]{1,2}\$?[1-9]\d{0,3}))?\b/gi
  function moved(p:Position,source:string){
    const next=shift(p,s)
    return next?referenceText(next,source):'#REF!'
  }
  return value.replace(reference,(_,left:string,right?:string)=>{
    const a=position(left.toUpperCase().replaceAll('$',''))
    if(!a)return '#REF!'
    if(!right)return moved(a,left)
    const b=position(right.toUpperCase().replaceAll('$',''))
    if(!b)return '#REF!'
    if(s.mode==='remove'){
      const {axis,index,count}=s
      const [lo,hi]=a[axis]<=b[axis]?[a,b]:[b,a]
      if(lo[axis]>=index&&lo[axis]<index+count)lo[axis]=index+count
      if(hi[axis]>=index&&hi[axis]<index+count)hi[axis]=index-1
      if(lo[axis]>hi[axis])return '#REF!'
    }
    return moved(a,left)+':'+moved(b,right)
  })
}
export function restructure(grid:GridData,op:Structure):GridData {
  const s=validateStructure(op,grid)
  const inc=s.mode==='remove'?-s.count:s.count
  const cells:CellMap={}
  for(const [key,value] of Object.entries(grid.cells)){
    const to=shift(position(key)!,s)
    if(!to)continue
    cells[address(to)]=s.mode!=='append'&&value.startsWith('=')&&grid.format?.styles[key]?.number!=='text'?adjustReferences(value,s):value
  }
  return newGrid({rows:grid.rows+(s.axis==='row'?inc:0),cols:grid.cols+(s.axis==='col'?inc:0),cells})
}

// Links are identifiers, never access tokens or arbitrary return URLs.
export function isSheetTarget(value:unknown):value is string{
  return value==='all'||isUuid(value)
}
export function sheetPath(project:string,sheet:string,tab?:string|null){
  return isUuid(project)&&isSheetTarget(sheet)?'/projects/'+project+'?sheet='+sheet+
    (isUuid(sheet)&&isUuid(tab)?'&tab='+tab:''):null
}
export function sheetLoginTarget(query:URLSearchParams,boundProject?:string|null){
  const project=query.get('project')??''
  const path=sheetPath(project,query.get('sheet')??'',query.get('tab'))
  return path&&(!boundProject||boundProject===project)?path:boundProject?'/projects/'+boundProject:'/dashboard'
}
