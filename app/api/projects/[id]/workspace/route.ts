import { annotateAssignmentStatus } from '@/lib/server/assignmentStatus'
import { allowed, requireBenefit, omitBudget } from '@/lib/server/benefits'
import { NextRequest, NextResponse } from 'next/server'
import pool from '@/lib/db'
import { getAuthUser, requireWrite } from '@/lib/middleware'
import { visibleMeta, checkParticipation } from '@/lib/server/scopedProject'
import { canSeeBudget } from '@/lib/projectRights'
import { validReportedPercent } from '@/lib/projectProgress'
import { getAccessibleProject, projectAccessModeSql } from '@/lib/projectAccess'
import { isUuid, projectAccessSql } from '@/lib/projectAccessPolicy'
import { success, failure } from '@/lib/result'
import { isViewerAssignmentError, viewerAssignmentError } from '@/lib/projectViewer'
import { acceptsStage, withStage, isProjectHealth, validateTaskMeta, validateResources, reportedPercent, BOARD_STAGES, type PersonAllocation } from '@/lib/projectWorkspace'
import { addLifecycleBatch } from '@/lib/taskLifecycle'
import { lockAndCheckPlan, PlanSaveConflict } from '@/lib/server/planRevision'
import { isHourlyProject } from '@/lib/projectPrecision'
import { progressDate } from '@/lib/projectProgress'
import { waitingForPredecessors } from '@/lib/statusScheduling'

import {dailySplit,saveTaskResources,withResourceNames} from '@/lib/server/taskResourceAssignments'
import {InputError} from '@/lib/server/teamApi'

import {projectMembers,managesProjectPeople} from '@/lib/server/projectMembers'
import {enrollProjectMember} from '@/lib/server/pendingMembers'
import {validMemberHours,type EnrollmentResult} from '@/lib/projectEnrollment'

type RosterEntry=Awaited<ReturnType<typeof projectMembers>>[number]
function allocationMember(m:RosterEntry) {
  return {id:m.id,username:m.username,...(m.displayName&&{displayName:m.displayName}),...(m.calendar&&{calendar:m.calendar}),role:m.super?'administrator':m.access==='view'?'view':'admin',
    ...(m.pending&&{pending:true}),...(m.project_right&&m.role!=='viewer'&&{project_right:m.project_right})}
}

type Params = { params: Promise<{ id: string }> }
export async function GET(req: NextRequest, { params }: Params) {
  const auth = await getAuthUser(req)
  if (!auth.ok) return NextResponse.json(auth, { status: auth.code ?? 401 })
  const { id } = await params
  try {
    const project = (await getAccessibleProject(id, auth.value, 'scoped')).rows[0]
    if (!project) return NextResponse.json(failure('项目不存在或无权访问', 404), { status: 404 })
    const state = (await pool.query('SELECT * FROM project_workspace WHERE project_id=$1', [id])).rows[0]
    const members = auth.value.shareProjectId ? [] : (await projectMembers(pool,id)).filter(m=>project.project_right!=='limited'||m.id===auth.value.userId).map(allocationMember)
    const taskMeta = visibleMeta(await withResourceNames(pool,id,state?.task_meta ?? {}),project,auth.value.userId)
    if (project.project_right==='limited') await annotateAssignmentStatus(pool,[{...project,task_meta:taskMeta}],new Set(Object.keys(taskMeta)))
    if(auth.value.shareProjectId || !allowed(auth.value,'budget'))omitBudget(taskMeta)
    return NextResponse.json(success({ revision: state?.revision ?? 0, taskMeta, resources: project.project_right==='limited'?[]:state?.resources ?? [], health: project.health_status ?? 'none', members }))
  } catch (error) { console.error('Load project workspace failed:', error); return NextResponse.json(failure('加载工作区失败，请确认数据库迁移已执行', 500), { status: 500 }) }
}
export async function PATCH(req: NextRequest, { params }: Params) {
  const auth = await getAuthUser(req)
  if (!auth.ok) return NextResponse.json(auth, { status: auth.code ?? 401 })
  const block = requireWrite(auth); if (block) return block
  if (auth.value.shareProjectId) return NextResponse.json(failure('分享会话不可修改工作区', 403), { status: 403 })
  const { id } = await params
  const body = await req.json().catch(() => null)
  if (!isUuid(id) || !body || !Number.isSafeInteger(body.revision) || body.revision < 0) return NextResponse.json(failure('无效的工作区版本', 400), { status: 400 })
  let patch: ReturnType<typeof validateTaskMeta> | undefined, resources: ReturnType<typeof validateResources> | undefined
  try {
    if (!['health', 'task', 'resources','people'].includes(body.action)) throw new Error('未知工作区操作')
    if (body.action === 'health' && !isProjectHealth(body.health)) throw new Error('无效的项目状态')
    if (body.action === 'task') { if (!isUuid(body.taskId)) throw new Error('无效任务'); patch = validateTaskMeta(body.patch) }
    if (body.reportPercent!==undefined && (!patch?.stage || !validReportedPercent(body.reportPercent) ||
      reportedPercent(patch.stage,body.reportPercent)!==body.reportPercent)) throw new Error('进度需为 0 到 100 的整数并与所选任务状态一致')
    if(body.enrollment!==undefined && (body.action!=='people'||!validMemberHours(body.enrollment?.hours))) {
      throw new Error('新成员的分配工时无效')
    }
    if(body.action==='people'){
      if(!isUuid(body.taskId)||!Array.isArray(body.people)||body.people.length>500||body.people.some((p:{userId?:string;hours?:number})=>
        !p||!isUuid(p.userId)||!validMemberHours(p.hours)))throw new Error('成员或分配工时无效')
      if(new Set(body.people.map((p:{userId:string})=>p.userId)).size!==body.people.length)throw new Error('成员重复')
    }
    if (body.action === 'resources') resources = validateResources(body.resources)
  } catch (e) { return NextResponse.json(failure((e as Error).message, 400), { status: 400 }) }
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    let enrollment:EnrollmentResult|undefined
    let members:ReturnType<typeof allocationMember>[]|undefined
    if(body.enrollment!==undefined) {
      if(auth.value.shareProjectId||!auth.value.teamId)throw new InputError('需要项目人员管理权限',403)
      // Keep the same lock order as invitations and seat changes.
      await client.query('SELECT id FROM teams WHERE id=$1 FOR UPDATE',[auth.value.teamId])
    }
    // A manual stage change writes both the board and the plan. Use the same
    // lock order as plan saves and compare the exact percent seen by the editor.
    if (patch?.stage) await lockAndCheckPlan(client, id, req.headers, true)
    const access = projectAccessSql(auth.value, 2, 'scoped')
    const mode=projectAccessModeSql(auth.value,access.values.length+2)
    const project = (await client.query(`SELECT p.id, p.user_id, p.status_date, p.progress_mode, p.project_settings, p.time_granularity, ${mode.sql}
      FROM projects p WHERE p.id=$1 AND (${access.sql}) FOR UPDATE OF p`, [id, ...access.values, ...mode.values])).rows[0]
    if (!project) { await client.query('ROLLBACK'); return NextResponse.json(failure('项目不存在或无权访问', 404), { status: 404 }) }
    if(body.enrollment!==undefined&&!managesProjectPeople(auth.value,project))throw new InputError('需要项目人员管理权限',403)
    if (project.project_access!=='edit') {
      if (!patch?.stage || Object.keys(patch).length!==1) throw new InputError('此角色不能修改排期、预算或分配',403)
      await checkParticipation(client,auth.value,project,body.taskId,'progress')
    }
    if (body.reportPercent!==undefined && project.progress_mode!=='manual') throw new InputError('自动进度由状态日期计算，不能手动填写比例',409)
    if(patch && Object.hasOwn(patch,'budgetCents'))requireBenefit(auth.value,'budget')
    if(patch && Object.hasOwn(patch,'effortHours'))requireBenefit(auth.value,'time')
    if(body.action==='resources' || (Array.isArray(body.people) && body.people.some((v:PersonAllocation)=>v?.dailyHours!=null)) ||
      (Array.isArray(body.virtual)&&body.virtual.some((v:PersonAllocation)=>v?.dailyHours!=null)))requireBenefit(auth.value,'workload')
    if (!canSeeBudget(project.project_right) && (body.action==='resources'||body.virtual!==undefined||patch && Object.hasOwn(patch,'budgetCents'))) {
      throw new InputError('此角色不能修改资源与成本',403)
    }
    await client.query('INSERT INTO project_workspace(project_id) VALUES($1) ON CONFLICT DO NOTHING', [id])
    const current = (await client.query('SELECT * FROM project_workspace WHERE project_id=$1 FOR UPDATE', [id])).rows[0]
    if (current.revision !== body.revision) { await client.query('ROLLBACK'); return NextResponse.json(failure('工作区已被其他人修改，请重新加载后重试', 409), { status: 409 }) }
    let progress: { taskId: string; previous: number; percent: number } | undefined
    if (body.action === 'task') {
      const task = (await client.query(`SELECT id, end_date, percent_done, name, task_code FROM tasks
        WHERE id=$1 AND project_id=$2 AND NOT is_deleted FOR UPDATE`, [body.taskId, id])).rows[0]
      if (!task) { await client.query('ROLLBACK'); return NextResponse.json(failure('请先保存新建任务，或重新加载已删除的任务', 409), { status: 409 }) }
      if (patch && Object.hasOwn(patch, 'budgetCents') && project.project_settings?.autoBudget !== false) {
        throw new InputError('当前项目使用自动预算，请先关闭自动预算计算并保存计划。', 409)
      }
      if (patch?.stage && body.progressMode !== undefined && body.progressMode !== project.progress_mode) {
        throw new InputError('项目的进度模式已更改，请刷新后再更新状态。', 409)
      }
      if (patch?.stage && project.progress_mode === 'manual') {
        const previous = task.percent_done ?? 0
        if (body.expectedPercent !== previous) throw new InputError('任务进度已更新，请刷新后重新确认。', 409)
        const children = await client.query('SELECT 1 FROM tasks WHERE project_id=$1 AND parent_id=$2 AND NOT is_deleted LIMIT 1', [id, task.id])
        if (children.rowCount) throw new InputError('汇总任务的进度由子任务决定。', 409)
        const percent = body.reportPercent ?? reportedPercent(patch.stage, previous)
        if (percent !== previous) {
          await client.query('UPDATE tasks SET percent_done=$1, updated_at=NOW() WHERE id=$2 AND project_id=$3', [percent, task.id, id])
          await addLifecycleBatch(client, [{
            taskId: task.id, taskCode: task.task_code || task.id.slice(0, 8), projectId: id, userId: auth.value.userId,
            event_type: 'updated', field_name: 'percent_done', old_value: String(previous), new_value: String(percent),
            description: `任务「${task.name}」完成度 ${previous}% → ${percent}%`, reason: '调整流程状态为' + BOARD_STAGES[patch.stage],
          }])
          progress = { taskId: task.id, previous, percent }
        }
      }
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
            return NextResponse.json(failure(project.project_right==='limited'?'请等待前置任务完成并满足间隔后，再更新状态。':'请等待前置「' + waiting.join('、') + '」完成并满足间隔后，再更新后续任务状态。', 409), { status: 409 })
          }
        }
      }
      const prior = current.task_meta[body.taskId]
      const entry = patch?.stage ? withStage(prior, patch.stage, project.progress_mode) : prior
      current.task_meta[body.taskId] = { ...entry, ...patch }
    }
    const canSplit=allowed(auth.value,'workload')
    if(body.action==='people'){
      const task=await client.query(`SELECT id,start_date,end_date,is_milestone,assignee FROM tasks WHERE id=$1 AND project_id=$2 AND NOT is_deleted
        AND NOT EXISTS(SELECT 1 FROM tasks c WHERE c.parent_id=$1 AND NOT c.is_deleted) FOR SHARE`,[body.taskId,id])
      if(body.enrollment!==undefined) {
        if(!task.rowCount)throw new InputError('请先保存任务，再为此任务添加成员',409)
        enrollment=await enrollProjectMember(client,auth.value,project,body.enrollment)
        if(!body.people.some((person:PersonAllocation)=>person.userId===enrollment!.member.id)){
          if(body.people.length>=500)throw new InputError('单个任务最多分配 500 名成员')
          body.people.push({userId:enrollment.member.id,hours:body.enrollment.hours})
        }
      }
      const roster=await projectMembers(client,id)
      if(enrollment)members=roster.map(allocationMember)
      const allowed=new Map(roster.map(m=>[m.id,m]))
      if(!task.rowCount||body.people.some((p:{userId:string})=>!allowed.has(p.userId))){
        await client.query('ROLLBACK')
        return NextResponse.json(failure('请选择已保存的叶子任务和本项目成员',409),{status:409})
      }
      if(body.keepLegacyName!==undefined && (!body.keepLegacyName||body.people.length||
        current.task_meta[body.taskId]?.people||body.keepLegacyName!==task.rows[0].assignee?.trim())){
        throw new InputError('任务责任人已变化，请先保存任务并重新打开分配面板',409)
      }
      const automatic=project.project_settings?.workloadMode==='duration'
      if(body.virtual!==undefined) await saveTaskResources(client,id,task.rows[0],body.resourceRevision,body.virtual,automatic,canSplit)
      const previous:PersonAllocation[]=current.task_meta[body.taskId]?.people??[]
      const people=body.people.map((p:{userId:string;hours:number;dailyHours?:unknown})=>{
        const prior=previous.find(v=>v.userId===p.userId)
        if(!canSplit && prior?.dailyHours && prior.hours!==p.hours)requireBenefit(auth.value,'workload')
        const dailyHours=(automatic||!canSplit)&&p.dailyHours==null&&prior?.hours===p.hours
          ?prior.dailyHours:dailySplit(p.dailyHours,p.hours,task.rows[0],automatic)
        const cost=prior?.convertedCostCents
        const member=allowed.get(p.userId)!
        const displayName=member.displayName||prior?.displayName
        return {userId:p.userId,username:member.username,hours:p.hours,...(displayName&&{displayName}),
          ...(prior?.unestimated&&!p.hours&&!dailyHours&&{unestimated:true}),
          ...(dailyHours&&{dailyHours}),...(cost!==undefined && {convertedCostCents:cost})}
      })
      if(!body.keepLegacyName)current.task_meta[body.taskId]={...current.task_meta[body.taskId],people}
    }
    if (body.action === 'health') await client.query('UPDATE projects SET health_status=$2 WHERE id=$1', [id, body.health])
    const updated = (await client.query(`UPDATE project_workspace SET revision=revision+1, task_meta=$2::jsonb, resources=$3::jsonb, updated_at=NOW() WHERE project_id=$1 RETURNING *`, [id, JSON.stringify(current.task_meta), JSON.stringify(resources ?? current.resources)])).rows[0]
    const health = (await client.query('SELECT health_status FROM projects WHERE id=$1', [id])).rows[0].health_status
    const taskMeta=visibleMeta(await withResourceNames(client,id,updated.task_meta),project,auth.value.userId)
    if(auth.value.shareProjectId || !allowed(auth.value,'budget'))omitBudget(taskMeta)
    if (project.project_right==='limited') await annotateAssignmentStatus(client,[{...project,task_meta:taskMeta}],new Set(Object.keys(taskMeta)))
    await client.query('COMMIT')
    return NextResponse.json(success({ revision: updated.revision, taskMeta, resources: project.project_right==='limited'?[]:updated.resources, health, progress, ...(enrollment&&{enrollment,members}) }),{headers:{'Cache-Control':'private, no-store'}})
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    if (isViewerAssignmentError(error)) return NextResponse.json(failure(viewerAssignmentError,409),{status:409})
    if (error instanceof InputError) return NextResponse.json(failure(error.message, error.status), { status: error.status })
    if ((error as {constraint?:string}).constraint==='team_seats_limit')return NextResponse.json(failure('团队可用席位不足，未创建账号或修改分配',409),{status:409})
    if (error instanceof PlanSaveConflict) return NextResponse.json(failure(error.message, 409), { status: 409 })
    console.error('Save project workspace failed:', error)
    return NextResponse.json(failure('保存工作区失败，请重试', 500), { status: 500 })
  }
  finally { client.release() }
}
