import type { NextRequest } from 'next/server'
import { body, id, InputError, label, projectScope, teamApi } from '@/lib/server/teamApi'
import { lockPlan } from '@/lib/server/planRevision'
import { nextTaskCode } from '@/lib/server/taskCode'
import { canCreatePersonalTask } from '@/lib/projectRights'
import { personalTaskSpan } from '@/lib/personalTask'
import { addLifecycle } from '@/lib/taskLifecycle'

const allowed = new Set(['requestId', 'name', 'start', 'hours', 'expectedEnd', 'note'])

/** Append one independent task and its account assignment in the same transaction.
 * Never run an editor's full-plan save, hierarchy repair or cascade here. */
export async function POST(req: NextRequest, {params}: {params: Promise<{id:string}>}) {
  const {id: projectId} = await params
  return teamApi(req, async (db, user) => {
    const input = await body(req)
    if (Object.keys(input).some(key => !allowed.has(key))) throw new InputError('仅可为自己新增独立任务。')
    const taskId = id(input.requestId).toLowerCase()
    const name = label(input.name, 255)
    if (input.note !== undefined && (typeof input.note !== 'string' || input.note.length > 2000 || input.note.includes('\0')))
      throw new InputError('任务描述不能超过 2000 个字符。')
    const note = input.note?.trim() || null
    await lockPlan(db, id(projectId))
    const grant = await projectScope(db, user, projectId, true, 'scoped')
    if (!canCreatePersonalTask(grant)) throw new InputError('当前项目权限不能新增任务。', 403)
    // Owners can inspect projects without being on the assignment roster.
    const member = (await db.query(`SELECT u.username, u.display_name, p.project_settings
      FROM projects p JOIN project_memberships m ON m.project_id=p.id
      JOIN users u ON u.id=m.user_id WHERE p.id=$1 AND m.user_id=$2 AND u.disabled_at IS NULL
      FOR SHARE OF m`, [projectId, user.userId])).rows[0]
    if (!member) throw new InputError('请先加入项目，再给自己新增任务。', 403)
    const span = personalTaskSpan(input.start, input.hours, member.project_settings)
    if (!span) throw new InputError('请填写有效的开始时间和正整数小时。')
    if (span.start_date.slice(0,16) !== input.start || span.end_date !== input.expectedEnd)
      throw new InputError('工作日历或排期已变化，请刷新项目后重新核对。', 409)

    const code = await nextTaskCode(db, projectId)
    const inserted = await db.query(`INSERT INTO tasks
      (id,project_id,task_code,name,start_date,end_date,duration,duration_unit,note,order_index,auto_schedule)
      SELECT $1,$2,$3,$4,$5,$6,$7,'hour',$8,COALESCE(MAX(order_index),-1)+1,false
      FROM tasks WHERE project_id=$2 AND NOT is_deleted ON CONFLICT (id) DO NOTHING`,
    [taskId, projectId, code, name, span.start_date, span.end_date, span.duration, note])
    const result = {id:taskId, projectId, name}
    if (!inserted.rowCount) {
      // A lost response may be retried. A collision never edits, reassigns or revives a task.
      const replay = await db.query(`SELECT 1 FROM tasks t JOIN task_lifecycle l ON l.task_id=t.id
        JOIN project_workspace w ON w.project_id=t.project_id
        WHERE t.id=$1 AND t.project_id=$2 AND NOT t.is_deleted AND t.name=$3 AND t.start_date=$4 AND t.end_date=$5
          AND t.note IS NOT DISTINCT FROM $6 AND l.created_by=$7 AND l.event_type='created'
          AND (w.task_meta->t.id::text->'people') @> jsonb_build_array(jsonb_build_object('userId',$7::uuid::text))`,
      [taskId, projectId, name, span.start_date, span.end_date, note, user.userId])
      if (!replay.rowCount) throw new InputError('新增请求已失效，请刷新后核对任务。', 409)
      return result
    }
    // Duration does not constitute a labor estimate or a time entry.
    const person = {userId:user.userId, username:member.username, hours:0, unestimated:true,
      ...(member.display_name && {displayName:member.display_name})}
    const assigned = await db.query(`INSERT INTO project_workspace (project_id,revision,task_meta) VALUES ($1,1,$2::jsonb)
      ON CONFLICT (project_id) DO UPDATE SET task_meta=project_workspace.task_meta || EXCLUDED.task_meta,
        revision=project_workspace.revision+1, updated_at=NOW() WHERE NOT (project_workspace.task_meta ? $3)`,
    [projectId, JSON.stringify({[taskId]:{people:[person]}}), taskId])
    if (!assigned.rowCount) throw new InputError('任务分配已变化，请刷新后再试。', 409)
    await addLifecycle(db, {taskId, taskCode:code, projectId, userId:user.userId, event_type:'created',
      description:`新增任务「${name}」并分配给自己（${input.hours} 小时）`})
    return result
  })
}
