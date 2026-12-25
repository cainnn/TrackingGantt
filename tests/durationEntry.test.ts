import test from 'node:test'
import assert from 'node:assert/strict'
import { convertEntry, durationEntry, enteredHours, ganttDurationLabel } from '../lib/durationEntry'
import { durationSettings, projectSettings } from '../lib/projectSettings'
import { durationValue, spanForDuration } from '../lib/workCalendar'
import { personalTaskSpan } from '../lib/personalTask'

const allDay = durationSettings()
const office = durationSettings({...projectSettings(), durationStep:'week', calendar:{
  weekdays:[1,2,3,4,5], startHour:9, endHour:18, breakStart:12, breakEnd:13, exceptions:[],
}},true)

test('Gantt rows and filters show whole working days, otherwise the full duration in hours',()=>{
  for(const [hours,label] of [[192,'8天'],[120,'5天'],[4272,'178天'],[2064,'86天'],[25,'25小时'],[1,'1小时'],[0,'0天']] as const)
    assert.equal(ganttDurationLabel(hours*60,allDay),label)
  assert.equal(ganttDurationLabel(16*60,office),'2天')
  assert.equal(ganttDurationLabel(10*60,office),'10小时')
  assert.equal(ganttDurationLabel(2*60+30,office),'2.5小时')
})

test('whole working days open as days but sub-day work reopens as exact hours',()=>{
  assert.equal(allDay.durationStep,'hour')
  assert.equal(office.durationStep,'hour')
  assert.deepEqual(durationEntry('48',allDay),{unit:'day',value:'2'})
  assert.deepEqual(durationEntry('16',office),{unit:'day',value:'2'})
  assert.deepEqual(durationEntry('3',office),{unit:'hour',value:'3'})
  assert.deepEqual(durationEntry('10',office),{unit:'hour',value:'10'})
  assert.deepEqual(durationEntry('',allDay),{unit:'day',value:''})
  assert.deepEqual(durationEntry('0.333333',{...allDay,durationStep:'day'}),{unit:'hour',value:'8'})
  const pinned={...office,durationStep:'week' as const}
  assert.deepEqual(durationEntry('0.6',pinned),{unit:'week',value:'0.6'})
  assert.equal(enteredHours({unit:'week',value:'0.6'},pinned),24)
})

test('a change of project recalculates a number of days, while explicit hours stay fixed',()=>{
  const days = {unit:'day' as const,value:'1.5'}
  const hours = convertEntry(days,'hour',office)
  assert.deepEqual(hours,{unit:'hour',value:'12'})
  assert.equal(enteredHours(days,allDay),36)
  assert.equal(enteredHours(days,office),12)
  assert.equal(enteredHours(hours,allDay),12)
  assert.equal(enteredHours(hours,office),12)
  assert.deepEqual(convertEntry(hours,'day',office),days)
  for (const value of ['','0','-1','0.1','0.5625','NaN','Infinity','1e100'])
    assert.equal(enteredHours({value,unit:'day'},office),null)
  for (const value of ['','0','-1','0.5','2.1','2.00001'])
    assert.equal(enteredHours({value,unit:'hour'},office),null)
})

test('converting between hours and repeating fractions of a day preserves every whole hour',()=>{
  for (let day=1;day<=24;day++) {
    const config={...allDay,calendar:{...allDay.calendar,endHour:day}}
    for (let h=1;h<=50;h++) {
      const original={unit:'hour' as const,value:String(h)}
      const entry=convertEntry(original,'day',config)
      assert.equal(enteredHours(entry,config),h)
      assert.deepEqual(convertEntry(entry,'hour',config),original)
      const reopened=durationEntry(entry.value,{...config,durationStep:'day'})
      assert.equal(enteredHours(reopened,config),h)
    }
  }
})

test('same-day and multi-day scheduling round-trip through work hours, including reverse anchoring',()=>{
  const start='2026-12-18T09:00'
  for (const [days,finish] of [['0.5','2026-12-18T14:00:00'],['2','2026-12-21T18:00:00']]) {
    const hours=enteredHours({unit:'day',value:days},office)!
    const span=personalTaskSpan(start,hours,office)!
    assert.equal(span.end_date,finish)
    assert.equal(durationValue(span,office),String(hours))
    assert.deepEqual(spanForDuration(start,hours*60,office.calendar,false),span)
    assert.deepEqual(spanForDuration(finish,hours*60,office.calendar,false,true),span)
  }
  assert.deepEqual(spanForDuration('2026-12-18',480,office.calendar,false),{
    start_date:'2026-12-18T00:00:00',end_date:'2026-12-19T00:00:00',duration:1440,
  })
})
