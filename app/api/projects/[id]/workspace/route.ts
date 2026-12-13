import { NextRequest, NextResponse } from 'next/server'
import pool from '@/lib/db'
import { getAuthUser, requireProjectWrite } from '@/lib/middleware'
import { getAccessibleProject } from '@/lib/projectAccess'
import { isUuid, projectAccessSql } from '@/lib/projectAccessPolicy'
import { success, failure } from '@/lib/result'
import { acceptsStage, withStage, isProjectHealth, validateTaskMeta, validateResources } from '@/lib/projectWorkspace'
import { isHourlyProject } from '@/lib/projectPrecision'
import { progressDate } from '@/lib/projectProgress'
import { waitingForPredecessors } from '@/lib/statusScheduling'

import {saveTaskResources,withResourceNames} from '@/lib/server/taskResourceAssignments'
import {InputError} from '@/lib/server/teamApi'

import {projectMembers} from '@/lib/server/projectMembers'

type Params = { params: Promise<{ id: string }> }
export async function GET(req: NextRequest, { params }: Params) {
  const auth = await getAuthUser(req)
  if (!auth.ok) return NextResponse.json(auth, { status: auth.code ?? 401 })
  const { id } = await params
  try {
    const project = (await getAccessibleProject(id, auth.value)).rows[0]
    if (!project) return NextResponse.json(failure('项目不存在或无权访问', 404), { status: 404 })
    const state = (await pool.query('SELECT * FROM project_workspace WHERE project_id=$1', [id])).rows[0]
    const members = auth.value.shareProjectId ? [] : (await projectMembers(pool,id)).map(m=>({id:m.id,username:m.username,role:m.super?'administrator':m.access==='view'?'view':'admin'}))
    return NextResponse.json(success({ revision: state?.revision ?? 0, taskMeta: await withResourceNames(pool,id,state?.task_meta ?? {}), resources: state?.resources ?? [], health: project.health_status ?? 'none', members }))
  } catch (error) { console.error('Load project workspace failed:', error); return NextResponse.json(failure('加载工作区失败，请确认数据库迁移已执行', 500), { status: 500 }) }
}
export async function PATCH(req: NextRequest, { params }: Params) {
  const auth = await getAuthUser(req)
  if (!auth.ok) return NextResponse.json(auth, { status: auth.code ?? 401 })
  const block = await requireProjectWrite(auth,(await params).id); if (block) return block
  if (auth.value.shareProjectId) return NextResponse.json(failure('分享会话不可修改工作区', 403), { status: 403 })
  const { id } = await params
  const body = await req.json().catch(() => null)
  if (!isUuid(id) || !body || !Number.isSafeInteger(body.revision) || body.revision < 0) return NextResponse.json(failure('无效的工作区版本', 400), { status: 400 })
  let patch: ReturnType<typeof validateTaskMeta> | undefined, resources: ReturnType<typeof validateResources> | undefined
  try {
    if (!['health', 'task', 'resources','people'].includes(body.action)) throw new Error('未知工作区操作')
    if (body.action === 'health' && !isProjectHealth(body.health)) throw new Error('无效的项目状态')
    if (body.action === 'task') { if (!isUuid(body.taskId)) throw new Error('无效任务'); patch = validateTaskMeta(body.patch) }
    if(body.action==='people'){
      if(!isUuid(body.taskId)||!Array.isArray(body.people)||body.people.length>500||body.people.some((p:{userId?:string;hours?:number})=>
        !p||!isUuid(p.userId)||typeof p.hours!=='number'||!Number.isFinite(p.hours)||p.hours<0||p.hours>100000||
        Math.abs(p.hours*100-Math.round(p.hours*100))>0.00001))throw new Error('成员或分配工时无效')
      if(new Set(body.people.map((p:{userId:string})=>p.userId)).size!==body.people.length)throw new Error('成员重复')
    }
    if (body.action === 'resources') resources = validateResources(body.resources)
  } catch (e) { return NextResponse.json(failure((e as Error).message, 400), { status: 400 }) }
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const access = projectAccessSql(auth.value, 2)
    const project = (await client.query(`SELECT p.id, p.status_date, p.progress_mode, p.time_granularity
      FROM projects p WHERE p.id=$1 AND (${access.sql}) FOR UPDATE`, [id, ...access.values])).rows[0]
    if (!project) { await client.query('ROLLBACK'); return NextResponse.json(failure('项目不存在或无权访问', 404), { status: 404 }) }
    await client.query('INSERT INTO project_workspace(project_id) VALUES($1) ON CONFLICT DO NOTHING', [id])
    const current = (await client.query('SELECT * FROM project_workspace WHERE project_id=$1 FOR UPDATE', [id])).rows[0]
    if (current.revision !== body.revision) { await client.query('ROLLBACK'); return NextResponse.json(failure('工作区已被其他人修改，请重新加载后重试', 409), { status: 409 }) }
    if (body.action === 'task') {
      const task = (await client.query('SELECT id, end_date FROM tasks WHERE id=$1 AND project_id=$2 AND is_deleted=false', [body.taskId, id])).rows[0]
      if (!task) { await client.query('ROLLBACK'); return NextResponse.json(failure('请先保存新建任务，或重新加载已删除的任务', 409), { status: 409 }) }
      const hourly = isHourlyProject(project.time_granularity)
      const cutoff = progressDate(project.status_date, hourly)
      if (patch?.stage && !acceptsStage(task, patch.stage, cutoff, project.progress_mode)) {
        await client.query('ROLLBACK')
        return NextResponse.json(failure('完成状态由状态日期决定。请调整任务完成日期，或在「状态日期版本」中为未完成的任务填写剩余工期。', 409), { status: 409 })
      }
      if (patch?.stage && patch.stage !== 'open' && project.progress_mode !== 'manual' && cutoff) {
        const links = await client.query(`SELECT from_task_id, to_task_id, type, lag FROM dependencies
          WHERE project_id = $1 AND active IS DISTINCT FROM false AND type = 2`, [id])
        if (links.rowCount) {
          const tasks = await client.query(`SELECT id, name, parent_id, end_date, inactive FROM tasks
            WHERE project_id = $1 AND NOT is_deleted`, [id])
          const waiting = waitingForPredecessors(tasks.rows, links.rows, cutoff, hourly).get(body.taskId)
          if (waiting) {
            await client.query('ROLLBACK')
            return NextResponse.json(failure('请等待前置「' + waiting.join('、') + '」完成并满足间隔后，再更新后续任务状态。', 409), { status: 409 })
          }
        }
      }
      const prior = current.task_meta[body.taskId]
      const entry = patch?.stage ? withStage(prior, patch.stage, project.progress_mode) : prior
      current.task_meta[body.taskId] = { ...entry, ...patch }
    }
    if(body.action==='people'){
      const task=await client.query(`SELECT id FROM tasks WHERE id=$1 AND project_id=$2 AND NOT is_deleted
        AND NOT EXISTS(SELECT 1 FROM tasks c WHERE c.parent_id=$1 AND NOT c.is_deleted) FOR SHARE`,[body.taskId,id])
      const allowed=new Map((await projectMembers(client,id)).map(m=>[m.id,m.username]))
      if(!task.rowCount||body.people.some((p:{userId:string})=>!allowed.has(p.userId))){
        await client.query('ROLLBACK')
        return NextResponse.json(failure('请选择已保存的叶子任务和本项目成员',409),{status:409})
      }
      if(body.virtual!==undefined) await saveTaskResources(client,id,body.taskId,body.resourceRevision,body.virtual)
      current.task_meta[body.taskId]={...current.task_meta[body.taskId],people:body.people.map((p:{userId:string;hours:number})=>({userId:p.userId,username:allowed.get(p.userId),hours:p.hours}))}
    }
    if (body.action === 'health') await client.query('UPDATE projects SET health_status=$2 WHERE id=$1', [id, body.health])
    const updated = (await client.query(`UPDATE project_workspace SET revision=revision+1, task_meta=$2::jsonb, resources=$3::jsonb, updated_at=NOW() WHERE project_id=$1 RETURNING *`, [id, JSON.stringify(current.task_meta), JSON.stringify(resources ?? current.resources)])).rows[0]
    const health = (await client.query('SELECT health_status FROM projects WHERE id=$1', [id])).rows[0].health_status
    const taskMeta=await withResourceNames(client,id,updated.task_meta)
    await client.query('COMMIT')
    return NextResponse.json(success({ revision: updated.revision, taskMeta, resources: updated.resources, health }))
  } catch (error) { await client.query('ROLLBACK').catch(() => {}); if(error instanceof InputError)return NextResponse.json(failure(error.message,error.status),{status:error.status}); console.error('Save project workspace failed:', error); return NextResponse.json(failure('保存工作区失败，请重试', 500), { status: 500 }) }
  finally { client.release() }
}
