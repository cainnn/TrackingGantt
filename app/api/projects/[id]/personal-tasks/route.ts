import type { NextRequest } from 'next/server'
import { body, id, InputError, label, teamApi } from '@/lib/server/teamApi'
import { lockPlan } from '@/lib/server/planRevision'
import { nextTaskCode } from '@/lib/server/taskCode'
import { addPersonalLinks, personalLinksMatch, personalContext, personalTaskMember } from '@/lib/server/personalTaskLinks'
import { applyPersonalLayout, movePersonalTasks } from '@/lib/server/personalTaskLayout'
import { readPlacement, planInsertion, PlacementError } from '@/lib/personalTaskPlacement'
import { PersonalRuleError, planPersonalTask, readPersonalRules } from '@/lib/personalTaskConditions'
import { personalTaskSpan } from '@/lib/personalTask'
import { addLifecycle } from '@/lib/taskLifecycle'
import { pendingChoices, personalRoster } from '@/lib/server/taskInvitations'
import { assignmentFor, repeatAssignment, taskTarget } from '@/lib/server/personalTaskAssignee'

const allowed = new Set(['requestId', 'name', 'start', 'hours', 'expectedEnd', 'note', 'rules', 'placement', 'assigneeId', 'invite'])
type Params = {params: Promise<{id:string}>}

export async function GET(req:NextRequest,{params}:Params) {
  const {id:projectId}=await params
  return teamApi(req,async(db,user)=>{
    await personalTaskMember(db,user,projectId,false)
    if(req.nextUrl.searchParams.get('assignees')==='1')return {
      members:await personalRoster(db,projectId),invitations:await pendingChoices(db,projectId,user.userId),
    }
    return (await personalContext(db,projectId,user.userId)).options
  })
}

export async function PATCH(req:NextRequest,{params}:Params) {
  const {id:projectId}=await params
  return teamApi(req,async(db,user)=>{
    const input=await body(req)
    await lockPlan(db,id(projectId))
    await personalTaskMember(db,user,projectId,true)
    return movePersonalTasks(db,projectId,user.userId,input)
  })
}

/** Insert one task, its account assignment and direct links in the same transaction.
 * Never run an editor's full-plan save, hierarchy repair or cascade here. */
export async function POST(req: NextRequest, {params}: Params) {
  const {id: projectId} = await params
  return teamApi(req, async (db, user) => {
    const input = await body(req)
    if (Object.keys(input).some(key => !allowed.has(key))) throw new InputError('新增任务包含不支持的字段。')
    const target=taskTarget(input,user.userId)
    const taskId = id(input.requestId).toLowerCase()
    const name = label(input.name, 255)
    if (input.note !== undefined && (typeof input.note !== 'string' || input.note.length > 2000 || input.note.includes('\0')))
      throw new InputError('任务描述不能超过 2000 个字符。')
    const note = input.note?.trim() || null
    if(target.invite)await db.query('SELECT id FROM teams WHERE id=$1 FOR UPDATE',[user.teamId])
    await lockPlan(db, id(projectId))
    const member = await personalTaskMember(db,user,projectId,true)
    const initial = personalTaskSpan(input.start, input.hours, member.project_settings)
    if (!initial) throw new InputError('请填写有效的开始时间和正整数小时。')
    let rules, options, plan, placement, insertion, rows
    try {
      rules = readPersonalRules(input.rules)
      placement = readPlacement(input.placement)
      const {parentId}=placement
      if (rules.links.some(link=>link.taskId===parentId)) throw new InputError('父任务不能同时作为前置或后续。')
      const located = !!(placement.parentId || placement.anchorId)
      const context = located || rules.links.length ? await personalContext(db,projectId,user.userId,located)
        : {rows:[],options:{tasks:[],edges:[],parents:[]}}
      rows=context.rows
      options=context.options
      if(located) insertion=planInsertion(rows,placement,options.parents,taskId)
      plan = planPersonalTask(initial,input.hours,member.project_settings,options,rules,taskId)
    } catch(error) {
      if (error instanceof PersonalRuleError || error instanceof PlacementError) throw new InputError(error.message)
      throw error
    }
    const {span,autoSchedule}=plan
    if (span.start_date.slice(0,16) !== input.start || span.end_date !== input.expectedEnd)
      throw new InputError('工作日历或排期已变化，请刷新项目后重新核对。', 409)

    const code = await nextTaskCode(db, projectId)
    const inserted = await db.query(`INSERT INTO tasks
      (id,project_id,task_code,name,start_date,end_date,duration,duration_unit,note,order_index,auto_schedule,
       constraint_type,constraint_date,deadline,parent_id)
      SELECT $1,$2,$3,$4,$5,$6,$7,'hour',$8,COALESCE($14::int,COALESCE(MAX(order_index),-1)+1),$9,$10,$11,$12,$13
      FROM tasks WHERE project_id=$2 AND NOT is_deleted AND parent_id IS NULL ON CONFLICT (id) DO NOTHING RETURNING *`,
    [taskId, projectId, code, name, span.start_date, span.end_date, span.duration, note, autoSchedule,
      rules.constraintType,rules.constraintDate,rules.deadline,placement.parentId,insertion?.order??null])
    const result = {id:taskId, projectId, name, ...(insertion ? {number:insertion.number} : {})}
    if (!inserted.rowCount) {
      // A lost response may be retried. A collision never edits, reassigns or revives a task.
      const replay = await db.query(`SELECT w.task_meta->t.id::text AS meta,
          CASE WHEN l.field_name='assignee_invite' THEN l.new_value END AS invite
        FROM tasks t JOIN task_lifecycle l ON l.task_id=t.id
        JOIN project_workspace w ON w.project_id=t.project_id
        WHERE t.id=$1 AND t.project_id=$2 AND NOT t.is_deleted AND t.name=$3 AND t.start_date=$4 AND t.end_date=$5
          AND t.note IS NOT DISTINCT FROM $6 AND l.created_by=$7 AND l.event_type='created'
          AND t.auto_schedule=$8 AND t.constraint_type=$9
          AND t.constraint_date IS NOT DISTINCT FROM $10 AND t.deadline IS NOT DISTINCT FROM $11
          AND t.parent_id IS NOT DISTINCT FROM $12
          AND w.task_meta ? t.id::text`,
      [taskId, projectId, name, span.start_date, span.end_date, note, user.userId,autoSchedule,
        rules.constraintType,rules.constraintDate,rules.deadline,placement.parentId])
      if (!replay.rowCount || !await personalLinksMatch(db,projectId,taskId,rules.links))
        throw new InputError('新增请求已失效，请刷新后核对任务。', 409)
      return {...result,...await repeatAssignment(db,user,projectId,target,replay.rows[0].meta,replay.rows[0].invite)}
    }
    if(insertion) await applyPersonalLayout(db,projectId,user.userId,[...rows,inserted.rows[0]],insertion.shifts,[placement.parentId])
    // Duration does not constitute a labor estimate or a time entry.
    const {meta,recipient,result:assignment}=await assignmentFor(db,user,projectId,target,member)
    const assigned = await db.query(`INSERT INTO project_workspace (project_id,revision,task_meta) VALUES ($1,1,$2::jsonb)
      ON CONFLICT (project_id) DO UPDATE SET task_meta=project_workspace.task_meta || EXCLUDED.task_meta,
        revision=project_workspace.revision+1, updated_at=NOW() WHERE NOT (project_workspace.task_meta ? $3)`,
    [projectId, JSON.stringify({[taskId]:meta}), taskId])
    if (!assigned.rowCount) throw new InputError('任务分配已变化，请刷新后再试。', 409)
    await addLifecycle(db, {taskId, taskCode:code, projectId, userId:user.userId, event_type:'created',
      ...(meta.pendingAssignee&&{field_name:'assignee_invite',new_value:meta.pendingAssignee.inviteId}),
      description:`新增任务「${name}」${meta.pendingAssignee?'并邀请':'并分配给'}${recipient}（${input.hours} 小时）`})
    await addPersonalLinks(db,projectId,user.userId,{id:taskId,code,name},rules.links,options)
    return {...result,...assignment}
  })
}
