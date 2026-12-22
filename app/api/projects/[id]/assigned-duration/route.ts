import { createHash } from 'node:crypto'
import type { NextRequest } from 'next/server'
import { body, id, InputError, projectScope, teamApi } from '@/lib/server/teamApi'
import { lockPlan, readPlanState } from '@/lib/server/planRevision'
import { persistCalibration } from '@/lib/server/statusCalibration'
import { isHourlyProject } from '@/lib/projectPrecision'
import { DurationError, durationBasis, reviewAssignedDuration } from '@/lib/assignedDuration'
import { canAdjustAssignedDuration, explicitlyAssigned } from '@/lib/projectRights'
import { addLifecycleBatch, type LifecycleInput } from '@/lib/taskLifecycle'
import { formatMinDuration, toDateTimeStr } from '@/lib/clientTime'
import { dueAt, progressDate, progressWindow } from '@/lib/projectProgress'

const labels = {start_date:'开始日期',end_date:'结束日期',duration:'工期'} as const
const allowed = new Set(['taskId','value','basis','confirmation','reason'])

export async function POST(req: NextRequest, {params}: {params: Promise<{id:string}>}) {
  const projectId = (await params).id
  return teamApi(req, async (db,user) => {
    const input = await body(req)
    if (Object.keys(input).some(key => !allowed.has(key)) || typeof input.basis !== 'string' ||
        (input.reason !== undefined && (typeof input.reason !== 'string' || input.reason.length > 500 || input.reason.includes('\0'))))
      throw new InputError('只接受工期、核对信息和修改说明。')
    const taskId = id(input.taskId)
    await lockPlan(db, id(projectId))
    const grant = await projectScope(db,user,projectId,true,'scoped')
    const entry = (await db.query('SELECT task_meta -> $2::text AS meta FROM project_workspace WHERE project_id=$1 FOR UPDATE',
      [projectId,taskId])).rows[0]?.meta
    if (!canAdjustAssignedDuration(grant,explicitlyAssigned(entry,user.userId)))
      throw new InputError('只能校正明确分配给自己的任务工期。',403)
    const plan = await readPlanState(db,projectId)
    const task = plan.tasks.find(t => t.id === taskId)
    if (!task) throw new InputError('任务不存在或已取消分配。',404)
    const hourly = isHourlyProject((await db.query('SELECT time_granularity FROM projects WHERE id=$1',[projectId])).rows[0].time_granularity)
    if (input.basis !== durationBasis(task,plan.projectSettings,hourly,plan.statusDate))
      throw new InputError('任务、工期单位或状态日期已变化，请刷新后重新核对。',409)
    let proposal
    try { proposal = reviewAssignedDuration(plan,taskId,hourly,input.value) }
    catch (error) {
      if (error instanceof DurationError) throw new InputError(error.message,409)
      throw error
    }
    const {review,updates} = proposal
    // Bind this task's preview to the actor and current saved plan.
    const confirmation = createHash('sha256').update(JSON.stringify([
      projectId,user.userId,taskId,plan.revision,input.value,review,
    ])).digest('hex')
    if (input.confirmation === undefined) return {...review,confirmation}
    if (input.confirmation !== confirmation) throw new InputError('计划已更新，请重新预览并核对工期。',409)
    const changed = await db.query(`UPDATE tasks AS t SET start_date=x.start_date,end_date=x.end_date,duration=x.duration,updated_at=NOW()
      FROM jsonb_to_recordset($2::jsonb) AS x(id uuid,start_date timestamp,end_date timestamp,duration integer)
      WHERE t.project_id=$1 AND t.id=x.id AND NOT t.is_deleted`, [projectId,
      JSON.stringify(updates.map(({id,start_date,end_date,duration})=>({id,start_date,end_date,duration})))])
    if (changed.rowCount !== updates.length) throw new InputError('计划已变化，请刷新后重新核对。',409)
    const before = new Map(plan.tasks.map(t => [t.id,t]))
    const cutoff = progressWindow(progressDate(plan.statusDate,hourly))
    await persistCalibration(db, projectId, plan.tasks, updates, plan.dependencies,
      dueAt(task.end_date, cutoff) ? undefined : new Set())
    const events: LifecycleInput[] = [], retro: LifecycleInput[] = []
    for (const t of updates) {
      const old = before.get(t.id)!
      for (const key of Object.keys(labels) as (keyof typeof labels)[]) {
        const format = (v:string|number|null) => typeof v === 'number' ? String(v) : toDateTimeStr(v)
        const oldValue = format(old[key]), newValue = format(t[key])
        if (oldValue === newValue) continue
        const show = (v:string|null) => !v ? '—' : key==='duration' ? formatMinDuration(Number(v)) : v
        const why = t.id === taskId ? '按实际工期校正计划' : '成员校正工期后汇总'
        const event:LifecycleInput = {
          taskId:t.id, taskCode:t.task_code || t.id.slice(0,8), projectId, userId:user.userId,
          event_type:'updated', field_name:key, old_value:oldValue, new_value:newValue,
          description:why+' · '+labels[key]+' '+show(oldValue)+' → '+show(newValue),
          reason:[why,input.reason?.trim()].filter(Boolean).join(' · '),
        }
        events.push(event)
        if (dueAt(old.end_date,cutoff) || dueAt(t.end_date,cutoff)) retro.push(event)
      }
    }
    for (let i=0;i<events.length;i+=500) await addLifecycleBatch(db,events.slice(i,i+500))
    if (retro.length) await db.query(`INSERT INTO task_change_log
      (project_id,task_id,status_date_at_change,field,old_value,new_value,reason,changed_by)
      SELECT $1,x."taskId",$2,x.field_name,x.old_value,x.new_value,x.reason,$3
      FROM jsonb_to_recordset($4::jsonb) AS x("taskId" uuid,field_name text,old_value text,new_value text,reason text)`,
    [projectId,plan.statusDate,user.userId,JSON.stringify(retro)])
    return {saved:true}
  })
}
