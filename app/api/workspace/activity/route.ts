import {checkUploadSpace} from '@/lib/server/subscriptionStorage'
import { requireBenefit } from '@/lib/server/benefits'
import type { NextRequest } from 'next/server'
import { teamApi, body, InputError, id, label, projectScope } from '@/lib/server/teamApi'
import { projectAccessSql } from '@/lib/projectAccessPolicy'
import { checkParticipation, visibleActivitySql } from '@/lib/server/scopedProject'
import { isCalendarDate } from '@/lib/taskDateFilter'

const maxFile = 5 * 1024 * 1024
export function GET(req: NextRequest) {
  return teamApi(req,async (db,user) => {
    const params=req.nextUrl.searchParams
    const download=params.get('download')
    if (download) {
      const access=projectAccessSql(user,3,'scoped')
      const result=await db.query(`SELECT e.file_name,e.content FROM workspace_entries e JOIN projects p ON p.id=e.project_id
        WHERE e.id=$1 AND e.kind='file' AND (${access.sql}) AND ${visibleActivitySql(user,2,'e.task_id')}`,[id(download),user.userId,...access.values])
      if (!result.rowCount) throw new InputError('附件不存在',404)
      const file=result.rows[0]
      return new Response(new Uint8Array(file.content),{headers:{'Content-Type':'application/octet-stream','X-Content-Type-Options':'nosniff',
        'Cache-Control':'private, no-store','Content-Disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(file.file_name)}})
    }
    const kind=params.get('kind'), offset=Number(params.get('offset')||0), project=params.get('project')
    if(kind==='time')requireBenefit(user,'time')
    if (!['time','message','file'].includes(kind||'') || !Number.isSafeInteger(offset) || offset<0) throw new InputError('无效查询')
    const from=params.get('from')||null,to=params.get('to')||null
    if ((from&&!isCalendarDate(from))||(to&&!isCalendarDate(to))||(from&&to&&from>to)) throw new InputError('日期范围无效')
    const search=(params.get('q')||'').trim().slice(0,200)
    const ext=(params.get('extension')||'').toLowerCase().slice(0,16)
    const task=params.get('task')
    const access=projectAccessSql(user,9,'scoped')
    const source=`FROM workspace_entries e JOIN projects p ON p.id=e.project_id LEFT JOIN users u ON u.id=e.user_id LEFT JOIN tasks t ON t.id=e.task_id
      WHERE e.kind=$1 AND (e.kind<>'time' OR e.user_id=$2) AND ($3::uuid IS NULL OR p.id=$3) AND (${access.sql})
      AND ($4::date IS NULL OR e.entry_date>=$4) AND ($5::date IS NULL OR e.entry_date<=$5)
      AND ($6='' OR strpos(lower(concat_ws(' ',e.file_name,e.note,t.name,p.name,u.username)),lower($6))>0)
      AND ($7='' OR right(lower(e.file_name),length($7)+1)='.'||$7)
      AND ($8::uuid IS NULL OR e.task_id=$8) AND ${visibleActivitySql(user,2,'e.task_id')}`
    const values=[kind,user.userId,project?id(project):null,from,to,search,ext,task?id(task):null,...access.values]
    const group=params.get('group')
    if(group && kind==='time'){
      const field=({project:'p.name',date:'e.entry_date::text',task:"coalesce(t.name,'整个项目')"} as Record<string,string>)[group]
      if(!field||!['project','date','task'].includes(group)) throw new InputError('分组无效')
      return (await db.query(`SELECT ${field} AS label,sum(e.minutes)::int AS minutes,count(*)::int AS count ${source}
        GROUP BY ${field}${group==='project'?',p.id':group==='task'?',t.id,p.id':''} ORDER BY ${field}`,values)).rows
    }
    const paging=params.get('export')==='1' && kind==='time' ? '' : ` LIMIT 51 OFFSET $${values.length+1}`
    return (await db.query(`SELECT e.id,e.project_id,p.name AS project_name,u.username,e.task_id,t.name AS task_name,
      e.note,e.entry_date,e.minutes,e.file_name,octet_length(e.content) AS bytes,e.created_at,(e.user_id=$2) AS own
      ${source} ORDER BY e.entry_date DESC,e.created_at DESC,e.id DESC ${paging}`,paging?[...values,offset]:values)).rows
  })
}

export function POST(req:NextRequest) {
  return teamApi(req,async(db,user)=>{
    if (req.nextUrl.searchParams.has('upload')) {
      const project=id(req.nextUrl.searchParams.get('project'))
      const grant=await projectScope(db,user,project,true,'scoped')
      const rawTask=req.nextUrl.searchParams.get('task')
      const task=rawTask?id(rawTask):null
      if(task && !(await db.query('SELECT 1 FROM tasks WHERE id=$1 AND project_id=$2 AND NOT is_deleted FOR KEY SHARE',[task,project])).rowCount) throw new InputError('请选择该项目中的任务')
      await checkParticipation(db,user,grant,task,'file')
      const name=label(req.nextUrl.searchParams.get('name'),255)
      if (Number(req.headers.get('content-length'))>maxFile) throw new InputError('单个附件最多 5 MB',413)
      const reader=req.body?.getReader()
      if (!reader) throw new InputError('缺少附件')
      const chunks:Uint8Array[]=[]
      let size=0
      while (true) {
        const next=await reader.read()
        if (next.done) break
        size+=next.value.length
        if (size>maxFile) {await reader.cancel(); throw new InputError('单个附件最多 5 MB',413)}
        chunks.push(next.value)
      }
      await checkUploadSpace(db,id(user.teamId),size)
      const result=await db.query("INSERT INTO workspace_entries(project_id,user_id,kind,file_name,content,task_id) VALUES($1,$2,'file',$3,$4,$5) RETURNING id",[project,user.userId,name,Buffer.concat(chunks),task])
      return result.rows[0]
    }
    const data=await body(req), project=id(data.project)
    const grant=await projectScope(db,user,project,true,'scoped')
    if(data.kind==='time')requireBenefit(user,'time')
    // Editing or deleting an entry must check its original task, never a client-selected one.
    if (data.action==='edit' || data.action==='remove') {
      const item=(await db.query('SELECT task_id,kind FROM workspace_entries WHERE id=$1 AND project_id=$2 AND user_id=$3 FOR UPDATE',
        [id(data.id),project,user.userId])).rows[0]
      if (!item || (data.action==='edit' && (data.kind!==item.kind || item.kind==='file'))) throw new InputError('记录不存在或无权修改',404)
      if(item.kind==='time')requireBenefit(user,'time')
      await checkParticipation(db,user,grant,item.task_id,item.kind)
    }
    if (data.action==='remove') {
      const removed=await db.query('DELETE FROM workspace_entries WHERE id=$1 AND project_id=$2 AND user_id=$3',[id(data.id),project,user.userId])
      if (!removed.rowCount) throw new InputError('记录不存在或无权删除',404)
      return true
    }
    const kind=data.kind
    if (kind!=='time' && kind!=='message') throw new InputError('无效的记录类型')
    const task=data.task?id(data.task):null
    if (task && !(await db.query('SELECT id FROM tasks WHERE id=$1 AND project_id=$2 AND NOT is_deleted',[task,project])).rowCount) throw new InputError('任务已删除或不属于项目')
    if(data.action!=='edit') await checkParticipation(db,user,grant,task,kind)
    const note=kind==='message'?label(data.note,4000):(data.note?label(data.note,2000):'')
    if (kind==='time' && (!isCalendarDate(data.date)||!Number.isInteger(data.minutes)||data.minutes<1||data.minutes>1440)) throw new InputError('请选择有效日期，工时范围为 1–1440 分钟')
    if (data.action==='edit') {
      const changed=await db.query(`UPDATE workspace_entries SET note=$1,minutes=$2,entry_date=coalesce($3::date,entry_date)
        WHERE id=$4 AND project_id=$5 AND user_id=$6 AND kind=$7 RETURNING id`,
        [note,kind==='time'?data.minutes:null,kind==='time'?data.date:null,id(data.id),project,user.userId,kind])
      if(!changed.rowCount) throw new InputError('记录不存在或无权编辑',404)
      return changed.rows[0]
    }
    return (await db.query(`INSERT INTO workspace_entries(project_id,user_id,task_id,kind,note,entry_date,minutes)
      VALUES($1,$2,$3,$4,$5,COALESCE($6::date,CURRENT_DATE),$7) RETURNING id`,[project,user.userId,task,kind,note,kind==='time'?data.date:null,kind==='time'?data.minutes:null])).rows[0]
  })
}
