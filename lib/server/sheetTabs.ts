import type { PoolClient } from 'pg'
import { id,InputError } from './teamApi'
import { DEFAULT_ROWS,DEFAULT_COLS,newGrid,tabName,type SheetTab,type CellMap } from '../sheets/model'
import { normalizeFormat } from '../sheets/format'

export type TabRow=SheetTab&{archived:boolean}
export const tabMissing=()=>new InputError('工作表不存在、已归档或没有访问权限',404)
export async function listTabs(db:PoolClient,sheet:string){
  const {rows}=await db.query<TabRow>(`SELECT id,name,row_count AS rows,column_count AS cols,
    layout_version AS layout, design_version AS design,revision,archived_at IS NOT NULL AS archived
    FROM project_sheet_tabs WHERE sheet_id=$1 ORDER BY sort_index,id`,[sheet])
  return rows
}
export async function insertTab(db:PoolClient,sheet:string,tab:string,name:string,index:number,data:Record<string,unknown>){
  const grid=newGrid({rows:data.rows as number,cols:data.cols as number,cells:data.cells as CellMap})
  const format=normalizeFormat(data.format,grid,grid.cells)
  const result=await db.query(`INSERT INTO project_sheet_tabs(id,sheet_id,name,sort_index,row_count,column_count,cells,formatting)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING`,
    [tab,sheet,tabName(name),index,grid.rows,grid.cols,JSON.stringify(grid.cells),JSON.stringify(format)])
  if(!result.rowCount)throw new InputError('工作表名称已存在，请换一个名称',409)
}
export const tabCommands=['addTab','duplicateTab','renameTab','archiveTab','restoreTab','moveTab']
export async function changeTab(db:PoolClient,sheet:string,tabs:TabRow[],tab:TabRow,data:Record<string,unknown>){
  const action=data.action
  const active=tabs.filter(t=>!t.archived)
  if(tab.archived!==(action==='restoreTab'))throw tabMissing()
  if(action==='addTab'||action==='duplicateTab'||action==='restoreTab'){
    if(active.length>=50)throw new InputError('每本工作簿最多打开 50 张工作表')
  }
  if(action==='addTab'||action==='duplicateTab'){
    const name=tabName(data.name),next=id(data.nextTab)
    if(action==='duplicateTab'){
      const result=await db.query(`INSERT INTO project_sheet_tabs(id,sheet_id,name,sort_index,row_count,column_count,cells,formatting)
        SELECT $1,$2,$3,$4,row_count,column_count,cells,formatting FROM project_sheet_tabs WHERE id=$5 AND sheet_id=$2
        ON CONFLICT DO NOTHING`,[next,sheet,name,tabs.length,tab.id])
      if(!result.rowCount)throw new InputError('工作表名称已存在，请换一个名称',409)
    }else await insertTab(db,sheet,next,name,tabs.length,
      data.grid?data.grid as Record<string,unknown>:{rows:DEFAULT_ROWS,cols:DEFAULT_COLS,cells:{}})
    return {tab:next,summary:(action==='addTab'?'添加工作表 ':'复制为工作表 ')+name}
  }
  if(action==='renameTab'){
    const name=tabName(data.name)
    const duplicate=await db.query('SELECT 1 FROM project_sheet_tabs WHERE sheet_id=$1 AND lower(name)=lower($2) AND id<>$3',[sheet,name,tab.id])
    if(duplicate.rowCount)throw new InputError('已有同名工作表，请换一个名称',409)
    await db.query('UPDATE project_sheet_tabs SET name=$2 WHERE id=$1',[tab.id,name])
    return {tab:tab.id,summary:'重命名工作表为 '+name}
  }
  if(action==='archiveTab'||action==='restoreTab'){
    const archive=action==='archiveTab'
    if(archive&&active.length<=1)throw new InputError('工作簿至少要保留一张工作表')
    await db.query('UPDATE project_sheet_tabs SET archived_at=CASE WHEN $2 THEN now() ELSE NULL END,layout_version=layout_version+1 WHERE id=$1',[tab.id,archive])
    await db.query('DELETE FROM project_sheet_presence WHERE tab_id=$1',[tab.id])
    return {tab:archive?active.find(t=>t.id!==tab.id)!.id:tab.id,summary:(archive?'归档工作表 ':'恢复工作表 ')+tab.name}
  }
  if(action==='moveTab'){
    const i=active.indexOf(tab)
    if(data.step!==1&&data.step!==-1)throw new InputError('请选择移动方向')
    const target=active[i+data.step]
    if(!target)throw new InputError('工作表已在最外侧')
    await db.query(`UPDATE project_sheet_tabs SET sort_index=CASE WHEN id=$1 THEN $2::int ELSE $3::int END
      WHERE id IN ($1,$4) AND sheet_id=$5`,[tab.id,tabs.indexOf(target),tabs.indexOf(tab),target.id,sheet])
    return {tab:tab.id,summary:'移动工作表 '+tab.name}
  }
  throw new InputError('未知工作表操作')
}
