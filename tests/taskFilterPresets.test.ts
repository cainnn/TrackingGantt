import test from 'node:test'
import assert from 'node:assert/strict'
import type { Task } from '../types'
import { emptyFilters, matchesWorkspaceFilters, normalizeWorkspaceFilters, workspaceFilterCount } from '../lib/workspaceFilters'
import { normalizeFilterPreferences, MAX_TASK_PRESETS } from '../lib/taskFilterPresets'
import { resolveTaskDateFilter } from '../lib/taskDateFilter'

const preset = {
  name: '  周会  ', query: ' 桂林 采购 ', filters:{...emptyFilters(),priority:'high', onlyMine:true}, dateFilter:{kind:'week'},
}

test('personal presets round-trip only validated filter conditions, not the plan or layout', () => {
  const value=normalizeFilterPreferences({revision:2,presets:[{...preset,tasks:['private'],chart:{colW:40}}]})
  assert.deepEqual(value,{revision:2,presets:[{...preset,name:'周会',query:'桂林 采购'}]})
  const date=value!.presets[0].dateFilter
  assert.equal(resolveTaskDateFilter(date,'2026-12-10')?.to,'2026-12-10')
  assert.equal(resolveTaskDateFilter(date,'2026-12-18')?.to,'2026-12-18')
  assert.equal(workspaceFilterCount(value!.presets[0].filters),2)
  assert.deepEqual(normalizeFilterPreferences({revision:0,presets:[]}),{revision:0,presets:[]})
})

test('personal presets reject empty, ambiguous, invalid or oversized submissions', () => {
  const invalid = (presets:unknown[],revision=0) => assert.equal(normalizeFilterPreferences({revision,presets}),null)
  invalid([preset],-1)
  invalid([preset,{...preset,name:'周会'}])
  invalid([{...preset,query:'',filters:emptyFilters(),dateFilter:null}])
  invalid([{...preset,name:' '}])
  invalid([{...preset,name:'A'.repeat(49)}])
  invalid([{...preset,query:'A'.repeat(201)}])
  invalid([{...preset,filters:{...preset.filters,priority:'__proto__'}}])
  invalid([{...preset,filters:{...preset.filters,assignee:'bad\0data'}}])
  invalid([{...preset,dateFilter:{kind:'custom',field:'start',from:'2026-12-11',to:'2026-12-10'}}])
  invalid(Array.from({length:MAX_TASK_PRESETS+1},(_,i)=>({...preset,name:String(i)})))
})

test('filter priority follows task settings, imported priority and normal default in that order', () => {
  const item={id:'own',name:'任务',percent_done:25,initialPriority:'high'} as Task
  const filter=normalizeWorkspaceFilters({...emptyFilters(),priority:'high'})!
  assert.equal(matchesWorkspaceFilters(item,filter,{},null,'manual'),true)
  assert.equal(matchesWorkspaceFilters(item,filter,{own:{priority:'low'}},null,'manual'),false)
  assert.equal(matchesWorkspaceFilters({...item,initialPriority:undefined},{...filter,priority:'normal'},{},null,'manual'),true)
  assert.equal(matchesWorkspaceFilters(item,{...filter,onlyMine:true},{},null,'manual'),false)
  assert.equal(normalizeWorkspaceFilters({...emptyFilters(),priority:'toString'}),null)
  assert.deepEqual(normalizeWorkspaceFilters({...emptyFilters(),priority:''}),emptyFilters())
})
