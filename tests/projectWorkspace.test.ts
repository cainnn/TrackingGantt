import test from 'node:test'
import assert from 'node:assert/strict'
import { acceptsStage, reportedPercent, reportedStage, withStage, storedStage, workspaceProgress, boardStage, calendarTasks, dayNumber, taskDays, workingDays, combinedWorkload, workload, validateResources, validateTaskMeta, isProjectHealth, leafTasks } from '../lib/projectWorkspace'
import { emptyFilters, overdueTaskIds, workspaceFilterCount, matchesWorkspaceFilters, clampTimelineZoom, taskDragStep, timelineScale, normalizeWorkspaceFilters } from '../lib/workspaceFilters'
import { validatePortfolio } from '../lib/portfolio'
import { computeTaskProgress } from '../lib/projectProgress'
import type { Task } from '../types'
function task(id:string,patch:Partial<Task>={}):Task { return {id,project_id:'p',parent_id:null,task_code:id,name:id,assignee:'张工',start_date:'2026-11-02T00:00:00',end_date:'2026-11-04T00:00:00',duration:2880,duration_unit:'minute',percent_done:0,is_milestone:false,note:null,order_index:0,is_deleted:false,deleted_at:null,created_at:'',updated_at:'',...patch} }
test('health labels are independent of plan submission lifecycle',()=>{assert.ok(isProjectHealth('none'));assert.ok(isProjectHealth('at_risk'));assert.equal(isProjectHealth('draft'),false);assert.equal(isProjectHealth('__proto__'),false)})
test('ordinary mode uses reported progress even when the old label and cutoff disagree', () => {
  const t = task('a')
  assert.equal(boardStage(t, {}, '2026-11-03'), 'in_progress')
  assert.equal(computeTaskProgress(t, '2026-11-03'), 50)
  assert.equal(boardStage(t, {a:{stage:'closed'}}, '2026-11-05', 'manual'), 'open')
  assert.equal(t.percent_done, 0)
  for (const preferred of ['open','in_progress','done','closed'] as const) {
    for (const pct of [0,1,50,99,100]) {
      const expected = !pct ? 'open' : pct < 100 ? 'in_progress' : preferred === 'closed' ? 'closed' : 'done'
      for (const date of [null,'2024-01-01','2028-01-01']) {
        assert.equal(boardStage({ ...t, percent_done:pct }, {a:{stage:preferred}}, date, 'manual'), expected)
      }
    }
  }
})
test('ordinary mode stage changes round trip partial reports, openings and closures', () => {
  for (const stage of ['open','in_progress','done','closed'] as const) {
    for (const pct of [null,0,1,38,99,100]) {
      const next = reportedPercent(stage, pct)
      assert.equal(reportedStage(next,stage), stage)
      assert.equal(next, stage === 'open' ? 0 : stage === 'in_progress' ? (pct && pct < 100 ? pct : 1) : 100)
    }
  }
})
test('calendar treats midnight end as exclusive and milestones as points',()=>{const day=dayNumber('2026-11-04')!;assert.equal(calendarTasks([task('a')],day).length,0);assert.equal(calendarTasks([task('m',{start_date:'2026-11-04',end_date:'2026-11-04',duration:0,is_milestone:true})],day).length,1);assert.deepEqual(taskDays(task('x',{end_date:'2026-11-04T10:15:00'})),{start:day-2,end:day});assert.equal(dayNumber('2026-02-31'),null)})
test('working-day arithmetic stays correct over DST and weekends',()=>{assert.equal(workingDays(dayNumber('2026-10-30')!,dayNumber('2026-11-05')!),5);assert.equal(workingDays(dayNumber('2026-11-07')!,dayNumber('2026-11-08')!),0)})
test('workload distributes estimates and merges same assignee across projects without multiplying capacity',()=>{const rows=workload([task('a'),task('b',{project_id:'other'})],{a:{effortHours:12},b:{effortHours:8}},[{name:'张工',hoursPerDay:8}],dayNumber('2026-11-02')!,3);assert.equal(rows.length,1);assert.equal(rows[0].cells[0].hours,10);assert.equal(rows[0].cells[0].capacity,8);assert.equal(rows[0].cells[2].hours,0)})
test('missing estimates and unassigned tasks are explicit and never inflate estimates using duration',()=>{const row=workload([task('a',{assignee:null})],{},[],dayNumber('2026-11-02')!,1)[0];assert.equal(row.name,'未分配');assert.equal(row.cells[0].missingEstimates,1);assert.equal(row.cells[0].hours,0);assert.equal(row.cells[0].capacity,0)})
test('weekend-only tasks retain estimated work at zero normal capacity',()=>{const row=workload([task('a',{start_date:'2026-11-07',end_date:'2026-11-09'})],{a:{effortHours:4}},[],dayNumber('2026-11-07')!,2)[0];assert.deepEqual(row.cells.map(c=>c.hours),[2,2]);assert.deepEqual(row.cells.map(c=>c.capacity),[0,0])})
test('summary and deleted tasks are excluded from view metrics',()=>{assert.deepEqual(leafTasks([task('s'),task('c',{parent_id:'s'}),task('d',{is_deleted:true})]).map(t=>t.id),['c'])})
test('all filter predicates must match the same task',()=>{const f={...emptyFilters(),assignee:'李工',stage:'in_progress',progress:'started' as const};assert.equal(matchesWorkspaceFilters(task('a',{percent_done:50}),f,{a:{stage:'closed'}},'2026-11-03','manual'),false);assert.equal(matchesWorkspaceFilters(task('a',{assignee:'李工',percent_done:50}),f,{a:{stage:'closed'}},'2026-11-03','manual'),true);assert.equal(normalizeWorkspaceFilters({...f,type:'invalid'}),null)})
test('finest timeline scale is hours and legacy minute zooms clamp safely',()=>{assert.equal(clampTimelineZoom(2880),1440);assert.equal(timelineScale(1440),'小时');assert.equal(timelineScale(28),'天');assert.equal(clampTimelineZoom(NaN),28)})
test('metadata validates finite effort, capacity and unique names',()=>{assert.throws(()=>validateTaskMeta({effortHours:NaN}));assert.throws(()=>validateTaskMeta({stage:'__proto__'}));assert.throws(()=>validateResources([{name:'A',hoursPerDay:8},{name:' A ',hoursPerDay:8}]));assert.throws(()=>validateResources([{name:'A',hoursPerDay:25}]));assert.deepEqual(validateTaskMeta({effortHours:0}),{effortHours:0})})
test('portfolio input rejects invalid IDs and bounds names, deduplicating valid members',()=>{const id='11111111-1111-4111-8111-111111111111';assert.deepEqual(validatePortfolio({name:'  网络工程 ',projectIds:[id,id]}),{name:'网络工程',description:'',projectIds:[id]});assert.throws(()=>validatePortfolio({name:'',projectIds:[]}));assert.throws(()=>validatePortfolio({name:'a',projectIds:['not-a-project']}))})

test('quick column selection is explicit, revision-scoped and may be empty', async () => {
  const { readQuickColumns, allocationColumns } = await import('../lib/taskColumnLayout.js')
  const raw = JSON.stringify({ revision: 3, columns: ['start', 'assigned'] })
  assert.deepEqual(readQuickColumns(raw, 3), ['start', 'assigned'])
  assert.equal(readQuickColumns(raw, 4), null)
  assert.deepEqual(readQuickColumns('{"revision":4,"columns":[]}', 4), [])
  for (const old of ['["assigned","end"]', '{"revision":4,"columns":[false]}', 'bad', null]) {
    assert.equal(readQuickColumns(old, 4), null)
  }
  assert.deepEqual(allocationColumns(['start','assignee','assigned','end']), ['start','assigned','end'])
})

test('allocating two project members distributes their own hours without charging the old assignee again',()=>{
  const start=dayNumber('2026-11-02')!
  const t=task('shared',{assignee:'原责任人'})
  const meta={shared:{effortHours:99,people:[{userId:'a',username:'甲',hours:20},{userId:'b',username:'乙',hours:4}]}}
  const rows=workload([t],meta,[],start,2)
  assert.deepEqual(rows.find(r=>r.name==='甲')?.cells.map(c=>c.hours),[10,10])
  assert.deepEqual(rows.find(r=>r.name==='乙')?.cells.map(c=>c.hours),[2,2])
  assert.equal(rows.some(r=>r.name==='原责任人'),false)
  assert.equal(matchesWorkspaceFilters(t,{...emptyFilters(),assignee:'乙'},meta,null),true)
  assert.deepEqual(workload([t],{shared:{people:[]}},[],start,1).map(r=>r.name),['未分配'])
})

test('hour scale allows hourly dragging in day projects and finer dragging in minute projects',()=>{
  assert.equal(taskDragStep(56,false),1440)
  assert.equal(taskDragStep(240,false),60)
  assert.equal(taskDragStep(1440,false),60)
  assert.equal(taskDragStep(720,true),60)
})
test('virtual resource capacity and assigned hours use its working calendar',()=>{
  const name='设备', start=dayNumber('2026-11-06')!
  const item=task('a',{assignee:name,start_date:'2026-11-06',end_date:'2026-11-09'})
  const cells=workload([item],{a:{effortHours:6}},[{name,hoursPerDay:4,workdays:[0,6]}],start,3)[0].cells
  assert.deepEqual(cells.map(c=>c.capacity),[0,4,4])
  assert.deepEqual(cells.map(c=>c.hours),[0,3,3])
})

test('task color accepts RGB hex and an explicit reset', () => {
  assert.deepEqual(validateTaskMeta({color:'#4ca777'}), {color:'#4ca777'})
  assert.deepEqual(validateTaskMeta({color:null}), {color:null})
  assert.throws(() => validateTaskMeta({color:'red'}))
  assert.throws(() => validateTaskMeta({color:123}))
})

test('list groups respect the progress mode and keep a shared task once', async()=>{
  const {groupListTasks} = await import('../lib/projectTaskList.js')
  const first=task('a',{initialStage:'closed',percent_done:100}), second=task('b',{percent_done:50})
  const meta={a:{virtualNames:['泵','泵']},b:{people:[]}}
  assert.deepEqual(groupListTasks([first,second],meta,'2026-11-03','stage','order',false,'manual').map(g=>g.key),['in_progress','closed'])
  assert.deepEqual(groupListTasks([first,second],meta,'2026-11-03','stage','order',false).map(g=>g.key),['in_progress'])
  assert.deepEqual(groupListTasks([first,second],meta,'2026-11-04','stage','order',false).map(g=>g.key),['done','closed'])
  assert.deepEqual(groupListTasks([first,second],meta,null,'assigned','order',false).flatMap(g=>g.tasks.map(t=>t.id)).sort(),['a','b'])
  assert.equal(groupListTasks([first],{a:{stage:'open'}},null,'stage','order',false)[0].key,'open')
})

test('list budgets use the same fixed and unit prices as resource reports, summed in cents', async()=>{
  const {listBudgetCents}=await import('../lib/projectTaskList.js')
  const directory={revision:1,catalog:[],resources:[
    {id:'r',name:'配件',kind:'material' as const,rate:0.17,capacity:1},
    {id:'f',name:'运费',kind:'fixed' as const,rate:10,capacity:1}],
    assignments:[{task_id:'a',resource_id:'r',quantity:3},{task_id:'a',resource_id:'f',quantity:7.11}]}
  assert.equal(listBudgetCents(directory).get('a'),762)
})

test('人员工作日可保存，拒绝重复或越界的日历设置',()=>{
  const resource={name:'甲',hoursPerDay:6}
  assert.deepEqual(validateResources([{...resource,workdays:[6,0]}]),[{...resource,workdays:[0,6]}])
  assert.deepEqual(validateResources([{...resource,workdays:[]}])[0].workdays,[])
  for(const invalid of [[7],['1'],[3,3],null])assert.throws(()=>validateResources([{...resource,workdays:invalid}]))
  assert.deepEqual(validateTaskMeta({priority:'urgent'}),{priority:'urgent'})
  assert.throws(()=>validateTaskMeta({priority:'__proto__'}))
})
test('跨项目负载按各自日历分配，并按日合并同一人员的容量',()=>{
  const start=dayNumber('2026-11-02')!
  const rows=combinedWorkload([task('a'),task('b',{project_id:'q'})],{a:{effortHours:8},b:{effortHours:3}},
    {p:[{name:'张工',hoursPerDay:8,workdays:[1,2]}],q:[{name:'张工',hoursPerDay:6,workdays:[2]}]},start,2)
  assert.deepEqual(rows[0].cells.map(c=>[c.hours,c.capacity]),[[4,0],[7,6]])
})
test('日历按周截取跨周任务，交叠任务独占轨道，零点完成日不重复显示',async()=>{
  const {calendarWeeks}=await import('../lib/calendarWeeks.js')
  const [first,second]=calendarWeeks([task('span',{start_date:'2026-11-06',end_date:'2026-11-10'}),task('same',{start_date:'2026-11-06',end_date:'2026-11-07'})],dayNumber('2026-11-02')!,2)
  assert.deepEqual(first.map(b=>[b.task.id,b.left,b.right,b.lane]),[['span',4,6,0],['same',4,4,1]])
  assert.deepEqual(second.map(b=>[b.task.id,b.left,b.right]),[['span',0,0]])
})

test('列表属性列按名称、类型和单位组合，各行仍使用自己的定义并兼容旧列偏好',async()=>{
  const {listAttributeColumns}=await import('../lib/projectTaskList.js')
  const first={id:'a',name:'数量',type:'number' as const,unit:'台'}
  const second={...first,id:'b'}
  const other={...first,unit:'套'}
  const data=listAttributeColumns([
    task('1',{custom_fields:[first]}),task('2',{custom_fields:[second]}),
    task('3',{custom_fields:[other]}),task('4',{custom_fields:[{...first,archived:true}]}),
    task('5',{custom_values:{b:'0'}}), task('6',{is_deleted:true,custom_fields:[{...first,name:'已删除'}]})
  ],[second])
  assert.equal(data.byKey.size,2)
  const [units,sets]=[...data.byKey.values()]
  assert.notEqual(units.label,sets.label)
  assert.deepEqual([...units.byTask].map(([taskId,f])=>[taskId,f.id]),[['1','a'],['2','b'],['5','b']])
  assert.deepEqual(data.resolve(['budget','field:b','field:a']),['budget',units.key,sets.key])
  assert.deepEqual(data.resolve(data.persist(units.key)),[units.key])
  assert.deepEqual(data.resolve(data.persist(sets.key)),[sets.key])
})
test('复用列表字段只带入格式，同名冲突、停用字段和数量上限均不允许直接添加', async () => {
  const {canAddListField,newListField,listAttributeColumns}=await import('../lib/projectTaskList.js')
  const field={id:'original',name:'机型',type:'select' as const,options:['A','B']}
  const copy=newListField(field,'second')
  assert.deepEqual(copy,{...field,id:'second'})
  assert.notEqual(copy.options,field.options)
  assert.equal(canAddListField([],field),true)
  assert.equal(canAddListField([{...field,type:'text'}],copy),false)
  assert.equal(canAddListField([{...field,archived:true}],copy),false)
  assert.equal(canAddListField([], {...field,archived:true}),false)
  const full=Array.from({length:100},(_,i)=>({...field,id:String(i),name:'字段'+i,archived:true}))
  assert.equal(canAddListField(full.slice(1),copy),true)
  assert.equal(canAddListField(full,copy),false)
  const rows=[task('a',{custom_fields:[field],custom_values:{original:'B'}}),task('b',{custom_fields:[copy],custom_values:{second:'A'}})]
  const catalog=listAttributeColumns(rows)
  const [column]=catalog.byKey.values()
  assert.deepEqual(catalog.resolve(['field:original','field:second']),[column.key])
  assert.deepEqual(rows.map(t=>t.custom_values?.[column.byTask.get(t.id)!.id]),['B','A'])
})
test('critical task filter combines with other filters and survives layout normalization', () => {
  const saved = { ...emptyFilters(), criticalOnly: true, assignee: '李工' }
  const critical = new Set(['a', 'b'])
  assert.deepEqual(normalizeWorkspaceFilters(saved), saved)
  assert.deepEqual(normalizeWorkspaceFilters(emptyFilters()), emptyFilters())
  assert.equal(normalizeWorkspaceFilters({ ...saved, criticalOnly: 'false' }), null)
  assert.equal(matchesWorkspaceFilters(task('a', { assignee: '李工' }), saved, {}, null, 'auto', critical), true)
  assert.equal(matchesWorkspaceFilters(task('b', { assignee: '林工' }), saved, {}, null, 'auto', critical), false)
  assert.equal(matchesWorkspaceFilters(task('c', { assignee: '李工' }), saved, {}, null, 'auto', critical), false)
})

test('status-date changes drive live board and filters in both directions, without rewriting a snapshot', () => {
  const t = task('a', { initialStage: 'done' })
  const f = { ...emptyFilters(), stage: 'done', progress: 'completed' as const }
  const before = '2026-11-03', due = '2026-11-04'
  assert.equal(boardStage(t, {a:{stage:'closed'}}, before), 'in_progress')
  assert.equal(boardStage(t, {}, before), 'in_progress')
  assert.equal(boardStage(t, {a:{stage:'open'}}, due), 'done')
  assert.equal(boardStage(t, {a:{stage:'in_progress'}}, due), 'done')
  assert.equal(boardStage(t, {a:{stage:'closed'}}, due), 'closed')
  assert.equal(matchesWorkspaceFilters(t, f, {a:{stage:'open'}}, due), true)
  assert.equal(matchesWorkspaceFilters(t, f, {a:{stage:'done'}}, before), false)
  assert.equal(acceptsStage(t,'in_progress',due), false)
  assert.equal(acceptsStage(t,'closed',due), true)
  assert.equal(acceptsStage(t,'done',before), false)
  assert.equal(acceptsStage(t,'open',before), true)
  assert.equal(acceptsStage(t,'done',before,'manual'), true)
  assert.equal(acceptsStage(t,'open',null), true)
  const frozen = { a: { stage:'in_progress' as const, frozenPercent: 41 } }
  assert.equal(boardStage(t, frozen, due), 'in_progress')
  assert.equal(workspaceProgress(t, frozen, due), 41)
  assert.equal(matchesWorkspaceFilters(t, f, frozen, due), false)
  assert.throws(()=>validateTaskMeta({frozenPercent: 100}))
  assert.equal(workspaceProgress(t, {a:{waitingFor:['A']}}, due), 0)
})

test('automatic board updates preserve the last explicit manual stage or fall back to reported percentages', () => {
  const t = task('a',{percent_done:35})
  const updated = withStage({effortHours:12},'done','auto')
  assert.equal(boardStage(t,{a:updated},'2026-11-05','auto'),'done')
  assert.equal(boardStage(t,{a:updated},'2026-11-05','manual'),'in_progress')
  const movedAgain = withStage(updated,'open','auto')
  assert.equal(storedStage(movedAgain,'manual'), undefined)
  assert.equal(movedAgain.effortHours,12)
  const archived = withStage({stage:'closed'},'in_progress','auto')
  assert.equal(storedStage(archived,'manual'),'closed')
  assert.equal(storedStage(archived,'auto'),'in_progress')
  assert.deepEqual(withStage(archived,'open','manual'),{stage:'open'})
  assert.throws(()=>validateTaskMeta({stage:'open',manualStage:'done'}))
})
test('overdue highlights unfinished active leaves, never parents, inactive branches, missing dates or tasks due today', () => {
  const tasks = [
    task('parent'), task('open', { parent_id:'parent' }), task('started', { percent_done:76 }),
    task('done', { percent_done:100 }), task('future', { end_date:'2026-12-01' }),
    task('today', { end_date:'2026-11-05' }), task('absent', { end_date:null }),
    task('inactive', { inactive:true }), task('paused', { parent_id:'inactive' }),
    task('deleted', { is_deleted:true }), task('milestone', { duration:0, is_milestone:true }),
  ]
  const ids = overdueTaskIds(tasks, {}, '2026-11-05', 'manual')
  assert.deepEqual(ids, new Set(['open','started','milestone']))
  assert.deepEqual(overdueTaskIds(tasks, {}, '2026-11-05', 'auto'), new Set())
  assert.deepEqual(overdueTaskIds(tasks, {}, null, 'auto'), new Set())
  const saved = { ...emptyFilters(), overdueOnly:true }
  assert.deepEqual(normalizeWorkspaceFilters(saved),saved)
  assert.equal(normalizeWorkspaceFilters({ ...saved, overdueOnly:1 }),null)
  assert.equal(workspaceFilterCount(saved),1)
  assert.deepEqual(tasks.filter(t => matchesWorkspaceFilters(t,saved,{},null,'manual',undefined,null,ids)).map(t=>t.id), [...ids])
  assert.equal(matchesWorkspaceFilters(tasks[1],{ ...saved,criticalOnly:true },{},null,'manual',new Set(),null,ids),false)
})
test('overdue by minute respects status reviews and tasks waiting for predecessors', () => {
  const tasks = ['blocked','progress','stale','done','start'].map(id=>task(id,{end_date:'2026-11-05T08:30:00'}))
  const meta = { blocked:{waitingFor:['start']}, progress:{frozenPercent:62}, done:{frozenPercent:100} }
  assert.deepEqual(overdueTaskIds(tasks,meta,'2026-11-05T08:30','auto'),new Set())
  assert.deepEqual(overdueTaskIds(tasks,meta,'2026-11-05T08:31','auto'),new Set(['blocked','progress']))
  assert.deepEqual(overdueTaskIds(tasks,meta,'2026-11-05T08:31','manual'),new Set(['blocked','progress','stale','start']))
})
