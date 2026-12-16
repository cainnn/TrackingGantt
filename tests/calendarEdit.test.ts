import assert from 'node:assert/strict'
import test from 'node:test'
import type { Task } from '../types'
import { calendarEdit } from '../lib/calendarEdit'
import { fullWeek } from '../lib/projectSettings'
import { taskDays } from '../lib/workloadDays'

const task = { id:'1', name:'安装', start_date:'2026-11-04T00:00:00', end_date:'2026-11-06T00:00:00',
  duration:2880, auto_schedule:true, is_deleted:false, is_milestone:false } as Task
const week = {...fullWeek(), weekdays:[1,2,3,4,5], startHour:9, endHour:18, breakStart:12, breakEnd:13}

test('calendar moves preserve work across weekends, leave the original untouched and respect direction',()=>{
  const moved=calendarEdit(task,'move',2,false,week)!
  assert.equal(moved.start_date,'2026-11-06T00:00:00')
  assert.equal(moved.end_date,'2026-11-10T00:00:00')
  assert.equal(moved.duration,4*1440)
  assert.equal(moved.auto_schedule,false)
  assert.equal(calendarEdit(moved,'move',-1,false,week)!.end_date,'2026-11-07T00:00:00')
  assert.equal(calendarEdit(task,'move',3,false,week)!.start_date,'2026-11-09T00:00:00')
  assert.equal(calendarEdit(task,'move',-3,false,week)!.start_date,'2026-10-30T00:00:00')
  assert.equal(task.auto_schedule,true)
  assert.equal(calendarEdit(task,'move',1,false,undefined,false)!.auto_schedule,true)
})
test('calendar finish snaps back to Friday and counts the final visible day once',()=>{
  const extended=calendarEdit(task,'end',3,false,week)!
  assert.equal(extended.start_date,task.start_date)
  assert.equal(extended.end_date,'2026-11-07T00:00:00')
  assert.equal(extended.duration,3*1440)
  assert.equal(extended.auto_schedule,true)
  assert.equal(taskDays(extended)!.end,taskDays(task)!.end+1)
  assert.equal(calendarEdit(task,'end',-2,false,week),null)
  assert.equal(calendarEdit(task,'end',-1,false,week)!.duration,1440)
})
test('hourly calendar respects work shifts, breaks and exceptional days off',()=>{
  const hours = {...task,start_date:'2026-11-04T10:00:00',end_date:'2026-11-04T15:00:00',duration:300}
  const cal={...week,exceptions:[{date:'2026-11-05',working:false}]}
  const moved=calendarEdit(hours,'move',1,true,cal)!
  assert.equal(moved.start_date,'2026-11-06T10:00:00')
  assert.equal(moved.end_date,'2026-11-06T15:00:00')
  assert.equal(calendarEdit(hours,'end',4,true,cal)!.end_date,'2026-11-06T18:00:00')
  assert.equal(calendarEdit(hours,'end',1,true,cal)!.end_date,'2026-11-04T18:00:00')
})
test('calendar refuses inert drags, deleted work, invalid edges and milestone resizing',()=>{
  for(const delta of [0,0.5,NaN,Infinity]) assert.equal(calendarEdit(task,'move',delta,false),null)
  assert.equal(calendarEdit({...task,is_deleted:true},'move',1,false),null)
  assert.equal(calendarEdit({...task,inactive:true},'move',1,false),null)
  const ms={...task,is_milestone:true,end_date:task.start_date,duration:0}
  assert.equal(calendarEdit(ms,'end',1,false),null)
  const next=calendarEdit(ms,'move',1,false,week)!
  assert.equal(next.start_date,next.end_date)
  assert.equal(next.duration,0)
})
