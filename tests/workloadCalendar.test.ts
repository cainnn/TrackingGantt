import test from 'node:test'
import assert from 'node:assert/strict'
import type {Task} from '../types'
import {validateAvailability,validateDailyHours,sumDailyHours,mergeDailyHours,usableDistribution} from '../lib/workloadCalendar'
const task={id:'a',start_date:'2026-12-14T09:00:00',end_date:'2026-12-16T00:00:00'} as Task
const split={'2026-12-14':1.1,'2026-12-15':2.2}

test('member availability accepts part time, days off and a reset to the team default',()=>{
  assert.deepEqual(validateAvailability({hoursPerDay:6.25,workdays:[5,1,6]}),{hoursPerDay:6.25,workdays:[1,5,6]})
  assert.equal(validateAvailability({hoursPerDay:0,workdays:[1]})?.hoursPerDay,0)
  assert.equal(validateAvailability(null),null)
  for(const workdays of [[],[1,1],['1'],[-1,2],[7],undefined])assert.throws(()=>validateAvailability({hoursPerDay:8,workdays}))
  for(const hoursPerDay of [-2,24.01,NaN,1.234,'3'])assert.throws(()=>validateAvailability({hoursPerDay,workdays:[1]}))
})
test('manual day splits use exact hundredths, canonical date keys and an exclusive midnight finish',()=>{
  assert.equal(sumDailyHours(split),3.3)
  assert.deepEqual(validateDailyHours(split,3.3,task),split)
  assert.equal(validateDailyHours(null,2,task),undefined)
  for(const dates of [{},{'2026-12-14':-2},{'2026-12-14':'2'},{'2026-12-14':2.004},{'2026-12-13':2},
    {'2026-12-14T00:00':2},{'2026-12-14':1},{'2026-12-16':2},{'2026-11-31':2},[2]])assert.throws(()=>validateDailyHours(dates,2,task))
  assert.throws(()=>validateDailyHours({'2026-12-14':25},25,task))
  assert.throws(()=>validateDailyHours(split,3.3,{...task,is_milestone:true}))
  assert.equal(usableDistribution(split,3.3,{...task,start_date:'2026-12-15'}),false)
  assert.equal(usableDistribution(split,3.3,task),true)
})
test('joining two assignments preserves their explicitly split hours without rounding drift',()=>{
  assert.deepEqual(mergeDailyHours(split,{'2026-12-14':2.2}),{'2026-12-14':3.3,'2026-12-15':2.2})
  assert.throws(()=>mergeDailyHours(split,{'2026-12-15':23}))
})
