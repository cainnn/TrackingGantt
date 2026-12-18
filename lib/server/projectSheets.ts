import { createHash } from 'node:crypto'
import type { PoolClient } from 'pg'
import type { JwtPayload } from '../auth'
import { managesProjectPeople, projectMembers } from './projectMembers'
import { id, InputError, projectScope } from './teamApi'
import { changeTab,insertTab,listTabs,tabCommands,tabMissing } from './sheetTabs'
import { checkMergedWrite, emptyFormat, normalizeFormat, restructureFormat, type SheetFormat } from '../sheets/format'
import {
  address, canWriteCells, columnName, isInside, mergeChanges, position, restructure,
  sheetAccess, sheetAudience, sheetName, validateChanges, validateStructure,
  type Audience, type CellMap, type Grant, type GridData, type Peer, type SheetInfo,
  type SheetPermission, type SheetState,
} from '../sheets/model'

type Scope=Awaited<ReturnType<typeof projectScope>>
type Row=Omit<SheetInfo,'edit'|'manage'> & {creator:string|null;explicit:Grant|null;archived:boolean}
type Listed={info:SheetInfo;creator:string|null;archived:boolean}
const missing=()=>new InputError('表格不存在、已归档或没有访问权限',404)

async function catalog(db:PoolClient,user:JwtPayload,scope:Scope) {
  const result=await db.query<Row>(`SELECT s.id,s.name,s.audience,
    s.revision,s.updated_at AS updated,s.archived_at IS NOT NULL AS archived,
    s.creator_id AS creator,coalesce(nullif(trim(u.display_name),''),u.username,'已移除的成员') AS author,
    g.access AS explicit FROM project_sheets s LEFT JOIN users u ON u.id=s.updated_by
    LEFT JOIN project_sheet_grants g ON g.sheet_id=s.id AND g.user_id=$2
    WHERE s.project_id=$1 ORDER BY s.created_at,s.id`,[scope.id,user.userId])
  const manager=managesProjectPeople(user,scope)
  const items:Listed[]=[]
  for(const row of result.rows){
    const {creator,explicit,archived,...meta}=row
    const {read,edit,manage}=sheetAccess(user.role,scope,manager,user.userId===creator,row.audience,explicit)
    if(read&&(!archived||manage))items.push({creator,archived,info:{...meta,edit,manage}})
  }
  return items
}

async function readGrid(db:PoolClient,sheet:string):Promise<{cells:CellMap;format:SheetFormat}>{
  const result=await db.query('SELECT cells,formatting FROM project_sheet_tabs WHERE id=$1',[sheet])
  if(!result.rowCount)throw missing()
  return {cells:result.rows[0].cells,format:{...emptyFormat(),...result.rows[0].formatting}}
}

async function state(db:PoolClient,user:JwtPayload,scope:Scope,items:Listed[],requested:string|null,tabId?:string|null,since?:string|null):Promise<SheetState>{
  const sheets=items.filter(s=>!s.archived).map(s=>s.info)
  const active=requested?sheets.find(s=>s.id===requested):sheets[0]
  if(requested&&!active)throw missing()
  const result:SheetState={
    canCreate:user.role!=='view'&&scope.project_access==='edit',
    sheets,archived:items.filter(s=>s.archived).map(s=>s.info),active:active?.id??null,peers:[],tab:null,tabs:[],archivedTabs:[],
  }
  if(!active)return result
  const tabs=await listTabs(db,active.id)
  result.tabs=tabs.filter(t=>!t.archived)
  if(active.edit)result.archivedTabs=tabs.filter(t=>t.archived)
  const tab=tabId?result.tabs.find(t=>t.id===tabId):result.tabs[0]
  if(!tab)throw tabMissing()
  result.tab=tab.id
  if(!requested||since!==String(active.revision))Object.assign(result,await readGrid(db,tab.id))
  // Presence is advisory. A new permission check is still required on every write.
  result.peers=(await db.query<Peer>(`SELECT u.id,coalesce(nullif(trim(u.display_name),''),u.username) AS name,x.cell,x.tab_id AS tab
    FROM project_sheet_presence x JOIN users u ON u.id=x.user_id
    JOIN team_members m ON m.user_id=x.user_id AND m.team_id=$3
    LEFT JOIN project_memberships pm ON pm.project_id=$4 AND pm.user_id=x.user_id
    WHERE x.sheet_id=$1 AND u.id<>$2 AND u.disabled_at IS NULL AND m.role<>'viewer'
      AND (m.role='owner' OR pm.user_id IS NOT NULL) AND x.seen_at>now()-interval '30 seconds'
    ORDER BY u.id LIMIT 60`,[active.id,user.userId,user.teamId,scope.id])).rows
  return result
}

async function permissions(db:PoolClient,scope:Scope,sheet:Listed):Promise<SheetPermission[]>{
  const members=await projectMembers(db,scope.id)
  const grants=await db.query('SELECT user_id,access FROM project_sheet_grants WHERE sheet_id=$1',[sheet.info.id])
  const selected=new Map(grants.rows.map(row=>[row.user_id,row.access]))
  return members.map(m=>{
    const role=m.role==='viewer'?'view':'admin'
    const grant={project_access:m.access,project_right:m.project_right}
    const editable=canWriteCells(role,grant)
    const fixed=m.access==='edit'&&(m.id===sheet.creator||m.role==='owner'||m.project_right==='admin'||
      (!m.project_right&&(m.owner||m.super||m.role==='manager')))
    const inherited=m.project_right==='limited'?null:m.access
    return {id:m.id,name:m.displayName||m.username,username:m.username,right:m.project_right,
      editable,inherited,fixed,access:selected.get(m.id)??null}
  })
}

// Sheet edits do not invalidate an open sharing dialog. Concurrent grant or
// membership changes still require reloading the roster before saving.
function accessVersion(audience:Audience,members:SheetPermission[]){
  return createHash('sha256').update(JSON.stringify([audience,members])).digest('hex')
}

export async function readProjectSheets(db:PoolClient,user:JwtPayload,project:string,params:URLSearchParams) {
  const scope=await projectScope(db,user,project,false,'scoped')
  const items=await catalog(db,user,scope)
  const requested=params.has('sheet')?id(params.get('sheet')):null
  if(!params.has('panel'))return state(db,user,scope,items,requested,params.has('tab')?id(params.get('tab')):null,params.get('since'))
  const sheet=items.find(i=>!i.archived&&i.info.id===requested)
  if(!sheet)throw missing()
  if(params.get('panel')==='workbook'){
    const tabs=(await listTabs(db,sheet.info.id)).filter(t=>!t.archived)
    const pages=[]
    let bytes=0
    for(const tab of tabs){
      const page={...tab,...await readGrid(db,tab.id)}
      bytes+=Buffer.byteLength(JSON.stringify(page))
      if(bytes>18_000_000)throw new InputError('工作簿过大，请分表导出',413)
      pages.push(page)
    }
    return {name:sheet.info.name,tabs:pages}
  }
  if(params.get('panel')==='permissions'){
    if(!sheet.info.manage)throw new InputError('需要表格管理权限',403)
    const members=await permissions(db,scope,sheet)
    return {revision:sheet.info.revision,audience:sheet.info.audience,members,accessVersion:accessVersion(sheet.info.audience,members)}
  }
  if(params.get('panel')==='history'){
    return (await db.query(`SELECT e.revision,e.summary,e.created_at AS created,
      coalesce(nullif(trim(u.display_name),''),u.username,'已移除的成员') AS name
      FROM project_sheet_events e LEFT JOIN users u ON u.id=e.actor_id
      WHERE e.sheet_id=$1 ORDER BY revision DESC LIMIT 50`,[sheet.info.id])).rows
  }
  throw new InputError('未知表格操作')
}

async function updatePermissions(db:PoolClient,scope:Scope,sheet:Listed,audience:Audience,input:unknown,expected:unknown) {
  if(!Array.isArray(input))throw new InputError('请选择表格成员')
  const members=await permissions(db,scope,sheet)
  if(expected!==undefined&&accessVersion(sheet.info.audience,members)!==expected)
    throw new InputError('项目成员或表格权限有更新，请重新载入权限并核对',409)
  const roster=new Map(members.map(m=>[m.id,m]))
  const seen=new Set<string>()
  const checked=input.map(g=>{
    const user=id(g?.id),m=roster.get(user)
    if(!m||m.fixed||seen.has(user))throw new InputError('项目人员已变化，请刷新后重新选择',409)
    if(g.access!=='view'&&g.access!=='edit')throw new InputError('无效的表格权限')
    if(g.access==='edit'&&!m.editable)throw new InputError('评论者和只读账号不能编辑表格',403)
    seen.add(user)
    return {id:user,access:g.access}
  })
  await db.query('DELETE FROM project_sheet_grants WHERE sheet_id=$1',[sheet.info.id])
  if(checked.length)await db.query(`INSERT INTO project_sheet_grants(project_id,sheet_id,user_id,access)
    SELECT $1,$2,m.id,m.access FROM jsonb_to_recordset($3) m(id uuid,access text)`,
    [scope.id,sheet.info.id,JSON.stringify(checked)])
  await db.query('UPDATE project_sheets SET audience=$2 WHERE id=$1',[sheet.info.id,audience])
  await db.query('DELETE FROM project_sheet_presence WHERE sheet_id=$1',[sheet.info.id])
}

function requireRevision(revision:unknown,info:SheetInfo){
  if(revision!==info.revision)throw new InputError('表格已更新，请刷新并核对后再操作',409)
}
async function saveGrid(db:PoolClient,id:string,grid:GridData,moved:boolean){
  await db.query(`UPDATE project_sheet_tabs SET cells=$2,row_count=$3,column_count=$4,
    layout_version=layout_version+$5 WHERE id=$1`,[id,JSON.stringify(grid.cells),grid.rows,grid.cols,moved?1:0])
  if(moved)await db.query('DELETE FROM project_sheet_presence WHERE tab_id=$1',[id])
}
async function saveFormat(db:PoolClient,id:string,format:SheetFormat){
  await db.query('UPDATE project_sheet_tabs SET formatting=$2,design_version=design_version+1 WHERE id=$1',[id,JSON.stringify(format)])
}

// Scoped writes only affect the separate sheet tables. The project lock
// serializes edits, membership changes, archive and explicit sharing decisions.
export async function changeProjectSheet(db:PoolClient,user:JwtPayload,project:string,data:Record<string,unknown>){
  if(user.role==='view'||user.shareProjectId||user.viewProjectId)throw new InputError('此账号仅可查看表格',403)
  const action=data.action, sheetId=id(data.sheet)
  const scope=await projectScope(db,user,project,action!=='presence','scoped')
  const items=await catalog(db,user,scope)
  const sheet=items.find(s=>s.info.id===sheetId)
  const info=sheet?.info
  const tabs=sheet?await listTabs(db,sheetId):[]
  const tabId=data.tab===undefined?null:id(data.tab)
  const tab=tabId?tabs.find(t=>t.id===tabId):tabs.find(t=>!t.archived)
  let nextTab=tab?.id??null
  if(action==='presence'){
    if(!info||sheet?.archived)throw missing()
    if(!info.edit)throw new InputError('当前只能查看表格',403)
    const p=position(data.cell)
    if(!tab||tab.archived)throw tabMissing()
    if(!p||!isInside(p,tab))throw new InputError('无效的单元格')
    await db.query("DELETE FROM project_sheet_presence WHERE seen_at<now()-interval '60 seconds'")
    await db.query(`INSERT INTO project_sheet_presence(sheet_id,user_id,cell,tab_id) VALUES($1,$2,$3,$4)
      ON CONFLICT(sheet_id,user_id) DO UPDATE SET cell=excluded.cell,tab_id=excluded.tab_id,seen_at=now()`,[sheetId,user.userId,address(p),tab.id])
    return true
  }

  const request=id(data.requestId), hash=createHash('sha256').update(JSON.stringify(data)).digest('hex')
  if(action==='create'&&scope.project_access!=='edit')throw new InputError('需要项目编辑权限才能新建表格',403)
  if(action!=='create'&&!sheet)throw missing()
  const response=async(active:string|null)=>state(db,user,scope,await catalog(db,user,scope),active,active?nextTab:null)
  // A retry after a lost response must not reapply a paste, insert or deletion.
  if(sheet){
    const replay=(await db.query('SELECT actor_id,request_hash FROM project_sheet_events WHERE sheet_id=$1 AND request_id=$2',[sheetId,request])).rows[0]
    if(replay){
      if(replay.actor_id!==user.userId||replay.request_hash!==hash)throw new InputError('操作已变化，请重新提交',409)
      const target=data.nextTab??tab?.id
      nextTab=tabs.find(t=>!t.archived&&t.id===target)?.id??null
      return response(sheet.archived?null:sheetId)
    }
  }
  let summary:string
  if(action==='create'){
    const name=sheetName(data.name), audience=sheetAudience(data.audience)
    const inserted=await db.query(`INSERT INTO project_sheets(id,project_id,name,audience,creator_id,updated_by)
      VALUES($1,$2,$3,$4,$5,$5) ON CONFLICT DO NOTHING`,[sheetId,scope.id,name,audience,user.userId])
    if(!inserted.rowCount)throw new InputError('工作簿已存在，请刷新',409)
    await insertTab(db,sheetId,sheetId,typeof data.tabName==='string'?data.tabName:'工作表1',0,data)
    nextTab=sheetId
    if(data.extraTabs!==undefined){
      if(!Array.isArray(data.extraTabs)||data.extraTabs.length>49)throw new InputError('每本工作簿最多导入 50 张工作表')
      for(const [index,other] of data.extraTabs.entries()){
        if(typeof other?.name!=='string')throw new InputError('请指定工作表名称')
        await insertTab(db,sheetId,id(other.id),other.name,index+1,other)
      }
    }
    summary='创建工作簿'
  }else{
    if(!info||!sheet||sheet.archived!==(action==='restore'))throw missing()
    if(!info.edit)throw new InputError('当前只能查看表格',403)
    if(!tab||tab.archived&&action!=='restoreTab')throw tabMissing()
    if(tabCommands.includes(String(action))){
      requireRevision(data.revision,info)
      const result=await changeTab(db,sheetId,tabs,tab,data)
      summary=result.summary
      nextTab=result.tab
    }else if(action==='cells'){
      if(data.layout!==tab.layout)throw new InputError('行列位置已变化，未写入旧坐标。请复制本次内容并重新选择位置',409)
      const edits=validateChanges(data.changes)
      const source=await readGrid(db,tab.id)
      checkMergedWrite(source.format,edits.map(e=>e.cell))
      const {grid,conflicts}=mergeChanges({...tab,cells:source.cells},edits)
      if(conflicts.length){
        return {conflict:true as const,conflicts,current:await state(db,user,scope,items,sheetId,tab.id)}
      }
      await saveGrid(db,tab.id,grid,false)
      summary=edits.length===1?'修改 '+edits[0].cell:'从 '+edits[0].cell+' 起修改 '+edits.length+' 个单元格'
    }else if(action==='format'){
      if(data.design!==tab.design||data.layout!==tab.layout)throw new InputError('其他成员已更新列名或格式，请核对最新表格后重试',409)
      if(!data.format)throw new InputError('请指定表格格式')
      const source=await readGrid(db,tab.id)
      const format=normalizeFormat(data.format,tab,source.cells)
      await saveFormat(db,tab.id,format)
      summary=JSON.stringify(source.format.labels)!==JSON.stringify(format.labels)?'修改列名':
        source.format.merges.length<format.merges.length?'合并单元格':source.format.merges.length>format.merges.length?'取消合并单元格':
        JSON.stringify(source.format.widths)!==JSON.stringify(format.widths)?'调整列宽':
        JSON.stringify(source.format.heights)!==JSON.stringify(format.heights)?'调整行高':'设置单元格格式'
    }else{
      if(action==='structure'&&data.tabRevision!==undefined){
        if(tab.revision!==data.tabRevision)throw new InputError('工作表已更新，请核对后再操作',409)
      }else if(action!=='share'||data.accessVersion===undefined)requireRevision(data.revision,info)
      if(action==='structure'){
        const op=validateStructure(data.op as Parameters<typeof validateStructure>[0],tab)
        const source=await readGrid(db,tab.id)
        const grid=restructure({...tab,cells:source.cells,format:source.format},op)
        await saveGrid(db,tab.id,grid,op.mode!=='append')
        if(op.mode!=='append')await saveFormat(db,tab.id,normalizeFormat(restructureFormat(source.format,op),grid,grid.cells))
        summary=(op.mode==='remove'?'删除':'插入')+op.count+(op.axis==='row'?' 行':' 列')+'（'+
          (op.axis==='row'?'第 '+op.index+' 行':columnName(op.index)+' 列')+'）'
      }else{
        if(!info.manage)throw new InputError('需要表格管理权限',403)
        if(action==='rename'){
          await db.query('UPDATE project_sheets SET name=$2 WHERE id=$1',[sheetId,sheetName(data.name)])
          summary='重命名表格'
        }else if(action==='share'){
          const audience=sheetAudience(data.audience)
          await updatePermissions(db,scope,sheet,audience,data.grants,data.accessVersion)
          summary='更新共享权限'
        }else if(action==='archive'||action==='restore'){
          await db.query('UPDATE project_sheets SET archived_at=CASE WHEN $2 THEN now() ELSE NULL END WHERE id=$1',[sheetId,action==='archive'])
          await db.query('DELETE FROM project_sheet_presence WHERE sheet_id=$1',[sheetId])
          summary=action==='archive'?'归档表格':'恢复表格'
        }else throw new InputError('未知表格操作')
      }
    }
    if(action==='cells'||action==='format'||action==='structure'){
      await db.query('UPDATE project_sheet_tabs SET revision=revision+1 WHERE id=$1',[tab.id])
      summary=tab.name+' · '+summary
    }
    await db.query('UPDATE project_sheets SET updated_by=$2,updated_at=now(),revision=revision+1 WHERE id=$1',[sheetId,user.userId])
  }
  await db.query(`INSERT INTO project_sheet_events(sheet_id,revision,actor_id,request_id,request_hash,summary)
    SELECT id,revision,$2,$3,$4,$5 FROM project_sheets WHERE id=$1`,[sheetId,user.userId,request,hash,summary])
  return response(action==='archive'?null:sheetId)
}
