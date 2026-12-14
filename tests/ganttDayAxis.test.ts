import test from 'node:test'
import assert from 'node:assert/strict'
import { civilDayNumber, civilOffset, workingDayAxis } from '../lib/ganttDayAxis'
import { fullWeek } from '../lib/projectSettings'
import { calendarDay, workdayCount } from '../lib/workCalendar'

const monday = civilDayNumber(new Date(2026, 11, 14))
const day = 1440

test('hiding weekends joins Saturday to Monday without adding work or changing exclusive ends', () => {
  const axis = workingDayAxis(monday)
  assert.deepEqual([4,4.5,5,5.5,6,7,7.5,8].map(axis.column), [4,4.5,5,5,5,5,5.5,6])
  assert.deepEqual([-1,0,4.5,5,5.5,6].map(axis.offset),[-3,0,4.5,7,7.5,8])
  assert.equal(axis.shiftMinutes(4,day),3*day)
  assert.equal(axis.shiftMinutes(7,-day),-3*day)
  assert.equal(axis.shiftMinutes(4,day,true),day)
  assert.equal(axis.shiftMinutes(5,day,true),3*day)
  assert.equal(axis.shiftMinutes(7,0,true),0)
  assert.equal(axis.shiftMinutes(4+23/24,60),2*day+60)
  assert.equal(axis.shiftMinutes(4+23/24,60,true),60)
  assert.equal(axis.shiftMinutes(7,-60),-2*day-60)
  assert.equal(civilOffset(new Date(2026,11,18,12),monday),4.5)
})
test('work columns round trip for custom weeks, exceptions on either side of origin, hours and long spans', () => {
  const exceptions = [
    {date:'2026-12-12',working:true}, {date:'2026-12-14',working:false}, {date:'2026-12-18',working:false},
    {date:'2026-12-19',working:true}, {date:'2026-12-20',working:true}, {date:'2026-12-25',working:false},
  ]
  for (const weekdays of [[1],[0,2,3,6],[1,2,3,4,5],[0,1,2,3,4,5,6]]) {
    const calendar = { ...fullWeek(), weekdays, exceptions }
    const axis = workingDayAxis(monday,calendar)
    for (const i of [-80000, ...Array.from({length:100},(_,i)=>i-50), 180000]) {
      const n = axis.column(i)
      assert.equal(n, workdayCount(calendar, monday, monday+i) - workdayCount(calendar, monday+i, monday))
      assert.equal(axis.column(i+1) - n, Number(calendarDay(calendar,monday+i)))
      assert.equal(axis.column(axis.offset(n)),n)
      assert.equal(axis.column(axis.offset(n+0.25)),n+0.25)
      assert.ok(calendarDay(calendar,monday+axis.offset(n)))
      if (calendarDay(calendar,monday+i)) assert.equal(axis.offset(n+0.5),i+0.5)
    }
  }
})
test('a long block of holidays at the origin collapses into one boundary, with no blank columns', () => {
  const exceptions = Array.from({length:366},(_,i)=>({date:new Date((monday+i)*86400000).toISOString().slice(0,10),working:false}))
  const axis = workingDayAxis(monday,{...fullWeek(),weekdays:[1],exceptions})
  assert.equal(axis.column(366),0)
  assert.equal(axis.offset(0),371)
  assert.equal(axis.offset(-1),-7)
  assert.equal(axis.offset(1),378)
})
