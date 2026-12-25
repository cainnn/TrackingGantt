import type { Project } from '../types'
import { MIN_PER_HOUR } from './clientTime'
import { projectSettings, type ProjectSettings } from './projectSettings'
import { spanForWork } from './workCalendar'
import type { CreatedInvitation } from './projectEnrollment'

export type PersonalTaskProject = Pick<Project, 'id'|'name'|'project_settings'|'time_granularity'|'progress_mode'|'status_date'>
export type PersonalAssignee = {id:string; username:string; displayName?:string; pending?:boolean}
export type AssigneeChoice = PersonalAssignee & {invited?:true}
export type NewAssignee = {name:string;email:string}
export type PersonalSelection = {member:AssigneeChoice} | {invite:NewAssignee} | null
export type CreatedPersonalTask = {
  id:string; projectId:string; name:string; number?:string
  assignee?: PersonalAssignee
  invitation?: {name:string;link?:CreatedInvitation;mailReady:boolean}
}

export function assignmentMessage(task:CreatedPersonalTask) {
  if (task.invitation) return '，等待「'+task.invitation.name+'」接受邀请'
  return '并分配给'+(task.assignee ? '「'+(task.assignee.displayName||task.assignee.username)+'」' : '你')
}

/** Both the preview and the write use wall-clock hours on the saved work calendar. */
export function personalTaskSpan(start: unknown, hours: unknown, settings?: ProjectSettings | null) {
  if (typeof start !== 'string' || !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):00$/.test(start) ||
      typeof hours !== 'number' || !Number.isSafeInteger(hours) || hours < 1 || hours > 2147483647 / MIN_PER_HOUR) return null
  const span = spanForWork(start, hours * MIN_PER_HOUR, projectSettings(settings).calendar, true)
  return span && span.duration <= 2147483647 ? span : null
}
