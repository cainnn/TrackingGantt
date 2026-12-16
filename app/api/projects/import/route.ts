import { requireBenefit } from '@/lib/server/benefits'
import { importScheduleIssues } from '@/lib/importSchedule'
import { createHash, randomUUID } from 'node:crypto'
import type { NextRequest } from 'next/server'
import { body, InputError, label, projectScope, teamApi } from '@/lib/server/teamApi'
import { applyImportedDetails, importDirectory } from '@/lib/server/importWorkspace'
import { CustomFieldError, normalizeCustomFields, normalizeCustomValues } from '@/lib/taskCustomFields'
import { invalidScheduleField } from '@/lib/projectPrecision'
import { isUuid, projectAccessSql } from '@/lib/projectAccessPolicy'
import { MAX_IMPORT_LINKS, MAX_IMPORT_TASKS, validPlanDate, validateImportData, type ImportTask, type ImportDep, type ImportProjectLine } from '@/lib/importPlan'

export function GET(req: NextRequest) {
  return teamApi(req, async (db,user) => {
    if (user.role==='view') throw new InputError('只读用户不能导入项目',403)
    const project = req.nextUrl.searchParams.get('project') || undefined
    if (project) await projectScope(db,user,project)
    return importDirectory(db,user,project)
  })
}

// A retry of the same wizard submission must find the committed project, even
// when the first HTTP response was lost. A new wizard generates a fresh nonce.
// Scope the UUID to the actor and the full payload (including team and nonce).
function importedProjectId(userId:string,input:Record<string,unknown>) {
  if (input.requestId===undefined) return randomUUID()
  if (!isUuid(input.requestId)) throw new InputError('导入请求编号无效')
  const bytes=createHash('sha256').update(JSON.stringify([userId,input])).digest().subarray(0,16)
  bytes[6]=(bytes[6]&0x0f)|0x80 // application-defined UUID v8
  bytes[8]=(bytes[8]&0x3f)|0x80
  return bytes.toString('hex') // PostgreSQL accepts the compact UUID form.
}

function optionalText(value:unknown,max:number) {
  return value == null || typeof value==='string' && !value.includes('\0') && value.length<=max
}
function readTask(t:ImportTask, i:number) {
  const error = `第 ${i+1} 项任务的字段无效`
  if (!t || typeof t.task_code!=='string' || typeof t.name!=='string' ||
      !optionalText(t.parent_task_code,50) || !optionalText(t.assignee,100) ||
      !optionalText(t.note,100000) || !optionalText(t.constraint_type,40) ||
      !optionalText(t.status,20) || !optionalText(t.project_boundary,20) ||
      [t.auto_schedule,t.is_milestone,t.inactive,t.rollup].some(v=>v!=null && typeof v!=='boolean') ||
      [t.start_date,t.end_date,t.deadline,t.constraint_date,t.baseline_end_date].some(v=>v!=null && !validPlanDate(v))) {
    throw new InputError(error)
  }
  const precision = invalidScheduleField({...t})
  if (precision) throw new InputError(`第 ${i+1} 项任务，${precision}`)
  const custom_fields = normalizeCustomFields(t.custom_fields ?? [])
  const custom_values = normalizeCustomValues(t.custom_values ?? {},custom_fields)
  return {
    id:randomUUID(), order_index:i, task_code:label(t.task_code,50), name:label(t.name,255),
    parent_task_code:t.parent_task_code || '', assignee:t.assignee ?? null,
    start_date:t.start_date, end_date:t.end_date, duration:t.duration,
    is_milestone:t.is_milestone ?? false, auto_schedule:t.auto_schedule ?? true,
    percent_done:t.percent_done ?? 0, note:t.note, constraint_type:t.constraint_type || 'asap',
    constraint_date:t.constraint_date, rollup:t.rollup ?? false, inactive:t.inactive ?? false,
    project_boundary:t.project_boundary || 'ask', status:t.status, deadline:t.deadline,
    baseline_end_date:t.baseline_end_date, custom_values, custom_fields, imported:t.imported,
  }
}

function readLink(d:ImportDep):ImportDep {
  if (!d || typeof d.from_task_code!=='string' || typeof d.to_task_code!=='string' ||
      (d.active!==undefined && typeof d.active!=='boolean')) throw new InputError('依赖关系格式无效')
  const precision = invalidScheduleField({lag:d.lag})
  if (precision) throw new InputError(precision)
  return {from_task_code:d.from_task_code,to_task_code:d.to_task_code,type:d.type,lag:d.lag,active:d.active ?? true}
}

function readLine(line:ImportProjectLine) {
  if (!line || !validPlanDate(line.line_date) || !/^#[0-9a-f]{6}$/i.test(line.color) || typeof line.visible!=='boolean') {
    throw new InputError('文件中的项目线无效')
  }
  return {name:label(line.name,255),line_date:line.line_date.slice(0,10),color:line.color,visible:line.visible}
}

export function POST(req: NextRequest) {
  return teamApi(req, async (db,user) => {
    if (!user.teamId || user.role!=='administrator') throw new InputError('仅超级管理员可导入新项目',403)
    const input = await body(req)
    if (input.teamId!==user.teamId) throw new InputError('当前工作区已改变，请重新打开导入向导',409)
    const name = label(input.name,255)
    const mode = input.progress_mode ?? 'auto'
    if (!['auto','manual'].includes(mode) || !['day','hour'].includes(input.time_granularity)) throw new InputError('进度模式或时间单位无效')
    if (!validPlanDate(input.statusDate) || invalidScheduleField({status_date:input.statusDate})) throw new InputError('请选择有效的状态日期和整点时间')
    if (!Array.isArray(input.tasks) || input.tasks.length<1 || input.tasks.length>MAX_IMPORT_TASKS ||
        !Array.isArray(input.dependencies) || input.dependencies.length>MAX_IMPORT_LINKS ||
        input.projectLines!=null && (!Array.isArray(input.projectLines) || input.projectLines.length>1000)) {
      throw new InputError('请检查文件内容，最多导入 1 万个任务和 5 万条依赖')
    }

    let tasks: ReturnType<typeof readTask>[]
    try { tasks = input.tasks.map(readTask) }
    catch(e) { if (e instanceof CustomFieldError) throw new InputError(e.message); throw e }
    if(tasks.some(t=>t.custom_fields.length))requireBenefit(user,'customFields')
    const deps:ImportDep[] = input.dependencies.map(readLink)
    const lines = (input.projectLines ?? []).map(readLine)
    const [invalid] = validateImportData(tasks,deps)
    if (invalid) throw new InputError(invalid.message)
    const [conflict]=importScheduleIssues({tasks:tasks.map(t=>({...t,level:1})),dependencies:deps})
    if (conflict) throw new InputError(conflict.message)

    // A single transaction creates the project, tree, links, assignments and first version.
    // Do not run automatic scheduling here: the file's dates are the reference for this import.
    const dates = tasks.flatMap(t => [t.start_date,t.end_date]).filter((d):d is string=>!!d).sort()
    const projectId=importedProjectId(user.userId,input)
    const {rows:[project]} = await db.query(`INSERT INTO projects(user_id,team_id,name,start_date,end_date,status_date,time_granularity,progress_mode,id)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (id) DO NOTHING RETURNING *`,[user.userId,user.teamId,name,dates[0]?.slice(0,10) ?? null,
      dates.at(-1)?.slice(0,10) ?? null,input.statusDate,input.time_granularity,mode,projectId])
    if (!project) {
      const access=projectAccessSql(user,3,'manage')
      const existing=await db.query(`SELECT p.* FROM projects p WHERE p.id=$1 AND p.user_id=$2 AND (${access.sql})`,
        [projectId,user.userId,...access.values])
      if (!existing.rowCount) throw new InputError('导入请求冲突，请重新打开向导',409)
      return existing.rows[0]
    }
    const ids = new Map(tasks.map(t=>[t.task_code,t.id]))
    const records = tasks.map(({parent_task_code,imported:_,...t}) => ({...t,parent_id:ids.get(parent_task_code) ?? null}))
    await db.query(`INSERT INTO tasks(id,project_id,parent_id,task_code,name,assignee,start_date,end_date,duration,
        duration_unit,is_milestone,auto_schedule,note,order_index,percent_done,constraint_type,constraint_date,
        rollup,inactive,project_boundary,status,deadline,baseline_end_date,custom_values,custom_fields)
      SELECT id,$1,parent_id,task_code,name,assignee,start_date,end_date,duration,'minute',is_milestone,
        auto_schedule,note,order_index,percent_done,constraint_type,constraint_date,rollup,inactive,project_boundary,
        status,deadline,baseline_end_date,custom_values,custom_fields
      FROM jsonb_to_recordset($2::jsonb) AS t(id uuid,parent_id uuid,task_code text,name text,assignee text,
        start_date timestamp,end_date timestamp,duration integer,is_milestone boolean,auto_schedule boolean,
        note text,order_index integer,percent_done integer,constraint_type text,constraint_date timestamp,
        rollup boolean,inactive boolean,project_boundary text,status text,deadline timestamp,baseline_end_date timestamp,
        custom_values jsonb,custom_fields jsonb)`,[project.id,JSON.stringify(records)])
    if (deps.length) await db.query(`INSERT INTO dependencies(project_id,from_task_id,to_task_id,type,lag,active)
      SELECT $1,src,dst,type,lag,active FROM jsonb_to_recordset($2::jsonb) AS d(src uuid,dst uuid,type int,lag int,active boolean)`,
      [project.id,JSON.stringify(deps.map(d=>({src:ids.get(d.from_task_code),dst:ids.get(d.to_task_code),type:d.type,lag:d.lag,active:d.active})))])
    if (lines.length) await db.query(`INSERT INTO project_lines(project_id,name,line_date,color,visible)
      SELECT $1,name,line_date,color,visible FROM jsonb_to_recordset($2::jsonb) AS l(name text,line_date date,color text,visible boolean)`,
      [project.id,JSON.stringify(lines)])
    await applyImportedDetails(db,project.id,user,tasks,true)
    await db.query(`INSERT INTO project_versions(project_id,version_number,name,description,snapshot,status_date,created_by)
      SELECT p.id,1,'导入 #1',$2,jsonb_build_object(
        'tasks',(SELECT jsonb_agg(to_jsonb(t) ORDER BY t.order_index) FROM tasks t WHERE t.project_id=p.id),
        'dependencies',coalesce((SELECT jsonb_agg(to_jsonb(d)) FROM dependencies d WHERE d.project_id=p.id),'[]'::jsonb),
        'lines',coalesce((SELECT jsonb_agg(to_jsonb(l)) FROM project_lines l WHERE l.project_id=p.id),'[]'::jsonb),
        'project_settings',p.project_settings,'progress_mode',p.progress_mode,'planning_status',p.planning_status,'custom_fields',p.custom_fields
      ),p.status_date,$3 FROM projects p WHERE p.id=$1`,[project.id,`从文件导入 ${tasks.length} 个任务、${deps.length} 条依赖`,user.userId])
    return project
  })
}
