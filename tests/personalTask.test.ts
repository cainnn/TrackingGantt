import test from 'node:test'
import assert from 'node:assert/strict'
import { assignmentMessage, personalTaskSpan } from '../lib/personalTask'
import { assignedNames, validateTaskMeta } from '../lib/projectWorkspace'
import { canUseParent } from '../lib/personalTaskPlacement'
import type { Task } from '../types'
import { canCreatePersonalTask, grantFor, PROJECT_RIGHTS } from '../lib/projectRights'
import { projectSettings } from '../lib/projectSettings'
import { taskWorkMinutes } from '../lib/workCalendar'

test('the confirmation describes the actual recipient without showing mail or a link',()=>{
  const task={id:'t',projectId:'p',name:'移交'}
  assert.equal(assignmentMessage(task),'并分配给你')
  assert.equal(assignmentMessage({...task,assignee:{id:'u',username:'staff',displayName:'赵工'}}),'并分配给「赵工」')
  const invitation={name:'陈工',link:{email:'test@example.invalid',path:'/invite#private'},mailReady:false}
  assert.equal(assignmentMessage({...task,invitation}),'，等待「陈工」接受邀请')
})

test('a pending assignee has a visible name but cannot be patched in or made a summary',()=>{
  const pending={people:[],pendingAssignee:{name:'李工',inviteId:'pending'}}
  assert.deepEqual(assignedNames({assignee:null},pending),['李工（待接受）'])
  assert.throws(()=>validateTaskMeta({pendingAssignee:pending.pendingAssignee}))
  assert.equal(canUseParent({} as Task,false,false,pending,'creator'),false)
  assert.deepEqual(assignedNames({assignee:null},{...pending,people:[{userId:'id',username:'周工',hours:0}]}),['周工'])
})

const settings = {...projectSettings(), durationStep:'week' as const, calendar:{
  weekdays:[1,2,3,4,5], startHour:9, endHour:18, breakStart:12, breakEnd:13,
  exceptions:[{date:'2026-12-28', working:false}],
}}

test('personal creation uses a scoped grant and does not turn collaborators into plan editors', () => {
  for (const mode of [...Object.keys(PROJECT_RIGHTS), 'edit', 'view']) {
    const grant = grantFor(mode)!
    assert.equal(canCreatePersonalTask({project_right:grant.right, project_access:grant.mode}), !['commenter','view'].includes(mode))
    if (mode === 'limited' || mode === 'advanced') assert.equal(grant.mode, 'view')
  }
  assert.equal(canCreatePersonalTask({}), false)
})

test('one hour can start and end on the same day, with no time-zone conversion', () => {
  assert.deepEqual(personalTaskSpan('2026-12-24T16:00',1), {
    start_date:'2026-12-24T16:00:00', end_date:'2026-12-24T17:00:00', duration:60,
  })
  assert.equal(personalTaskSpan('2026-03-08T01:00',3)?.end_date,'2026-03-08T04:00:00')
})

test('the personal form uses working hours even in week units, skipping breaks, weekends and exceptions', () => {
  const span = personalTaskSpan('2026-12-25T11:00', 10, settings)!
  assert.equal(span.end_date, '2026-12-29T14:00:00')
  assert.equal(span.duration, 4*1440 + 180)
  assert.equal(taskWorkMinutes(span, settings.calendar), 600)
  assert.equal(personalTaskSpan('2026-12-25T12:00', 1, settings)?.start_date, '2026-12-25T13:00:00')
  assert.equal(personalTaskSpan('2026-12-26T10:00', 1, settings)?.start_date, '2026-12-29T09:00:00')
})

test('reject invalid wall-clock inputs and hours before creating a task', () => {
  for (const date of [null, 1, '', '2026-02-30T09:00', '2026-02-03T24:00', '2026-12-10T09:30', '2026-12-10T09:00Z','9999-12-31T23:00'])
    assert.equal(personalTaskSpan(date,1), null)
  for (const value of ['8', 0, -1, 0.5, null, NaN, true, Infinity, 2147483647])
    assert.equal(personalTaskSpan('2026-12-01T00:00',value), null)
})
