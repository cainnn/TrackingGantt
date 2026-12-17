import test from 'node:test'
import assert from 'node:assert/strict'
import * as XLSX from 'xlsx'
import { openImportBook, checkImportFile, chooseHeader } from '../lib/client/importWorkbook'
import { changeImportColumn, included, inferColumns, readImportDate, readTime, parseInterval, splitAssignments, setImportKey } from '../lib/client/importColumns'
import { mppFields, mppMappedKeys, selectMppFields } from '../lib/client/mppFields'
import { mapImportRows } from '../lib/client/mapImportRows'
import { validateImportData, hasSubdayTiming } from '../lib/importPlan'
import { importScheduleIssues } from '../lib/importSchedule'
import { buildImportDraft } from '../lib/client/importDraft'
import { alignedToHours, configurePlan, defaultResourceMap, offHourCount } from '../lib/client/importOptions'
import { buildSaveDiff } from '../lib/clientSave'
import type { Project } from '../types'
import { prepareTaskAttributeTransfer, TASK_FIELDS_SHEET } from '../lib/taskAttributeTransfer'
import { CUSTOM_FIELDS_SHEET } from '../lib/taskCustomFields'
import { buildExcelFile } from '../lib/client/excelExport'

const settings = { date: '2026-12-11', hourly: false }
function csv(source: string, header: number | null = 1) {
  const book = openImportBook(new TextEncoder().encode(source).buffer, '计划.csv')
  const { headers, rows } = chooseHeader(book.sheet(book.names[0]), header)
  const columns = inferColumns(headers, rows, book)
  return {book, columns, rows, ...mapImportRows(rows, columns, settings)}
}

test('UTF-8 CSV keeps quoted text, multiline descriptions, leading zeros and explicit header', () => {
  const plan = csv('\uFEFF项目清单\r\n编号;任务名称;分配给;任务描述\r\n001;方案;"甲、乙,甲";"说明;1\n第二行"\r\n002;验收;;',2)
  assert.deepEqual(plan.issues, [])
  assert.equal(plan.book.separator,';')
  assert.equal(plan.tasks[0].task_code,'001')
  assert.deepEqual(plan.tasks[0].assignmentNames,['甲','乙'])
  assert.equal(plan.tasks[0].note,'说明;1\n第二行')
  assert.equal(plan.tasks[1].start_date,'2026-12-11T00:00:00')
  assert.equal(plan.tasks[1].end_date,'2026-12-12T00:00:00')
  assert.equal(plan.tasks[1].parent_task_code,'')
  const noHeader = csv('启动\n\n实施\n验收',null)
  assert.deepEqual(noHeader.tasks.map(t => t.name), ['启动','实施','验收'])
  assert.equal(noHeader.eligible.size,3)
})

test('GanttPRO export with merged summary, title rows, serial date and link footer', () => {
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['说明']]),'说明')
  const ws = XLSX.utils.aoa_to_sheet([
    ['示例'],[],[],[],
    ['颜色','WBS编号','','任务名称 / 标题','计划开始日期','进度 (%)','持续时间 (小时)','前置任务','类型','MSP ID','状态','优先级'],
    ['', '1','设计','',45292,0.33,4,'','任务组','1','',''],
    ['', '1.1','','原型',45292.375,0.25,4,'','任务','2','进行中','高'],
    ['', '1.2','','审查',45292.625,0,0,'1.1','里程碑','3','打开','普通'],
    ['https://ganttpro.com'],
  ])
  ws['!merges'] = [XLSX.utils.decode_range('C6:D6')]
  for (const row of [6,7,8]) {
    ws['E'+row].z = 'yyyy-mm-dd hh:mm'
    ws['F'+row].z = '0%'
  }
  XLSX.utils.book_append_sheet(wb,ws,'项目')
  const book = openImportBook(XLSX.write(wb,{type:'array',bookType:'xlsx'}),'模板.xlsx')
  assert.deepEqual(book.names,['说明','项目'])
  const sheet = book.sheet('项目')
  assert.equal(sheet.headerRow,5)
  assert.equal(sheet.ganttExport,true)
  const {headers,rows} = chooseHeader(sheet,5)
  const result = mapImportRows(rows, inferColumns(headers,rows,book), {...settings, ganttExport:true})
  assert.deepEqual(result.issues, [])
  assert.equal(result.tasks.length,3)
  assert.deepEqual(result.tasks.map(t => t.name), ['设计','原型','审查'])
  assert.equal(result.tasks[1].parent_task_code,'1')
  assert.equal(result.tasks[1].start_date,'2024-01-01T09:00:00')
  assert.equal(result.tasks[1].end_date,'2024-01-01T13:00:00')
  assert.equal(result.tasks[1].percent_done,25)
  assert.equal(result.tasks[1].auto_schedule,false)
  assert.deepEqual(result.tasks[1].imported?.meta,{stage:'in_progress', priority:'high'})
  assert.equal(result.tasks[2].is_milestone,true)
  assert.deepEqual([...result.eligible],['1.2'])
  assert.equal(result.dependencies[0].type,2)
  assert.match(result.warnings[0],/完成到开始/)
  assert.ok(hasSubdayTiming(result))
})

test('English WBS, explicit codes, four link types, disabled edges, lead and lag', () => {
  const plan = csv('WBS;ID;Task name;Duration;Predecessors\n1;A;Group;3d;\n1.1;B;One;4h;\n1.2;C;Two;1d;1.1SS+1h\n2;D;Three;1d;BFF-2h,CSF\n3;E;Four;0;!DFS')
  assert.deepEqual(plan.issues,[])
  assert.equal(plan.tasks[2].parent_task_code,'A')
  assert.deepEqual(plan.dependencies.map(d => [d.from_task_code,d.type,d.lag,d.active]), [
    ['B',0,60,true],['B',3,-120,true],['C',1,0,true],['D',2,0,false],
  ])
  const bad = csv('WBS;Title;Predecessors\n1;One;2\n1.3;Bad;99\n2;Two;1')
  for (const word of ['WBS','不存在','循环']) assert.ok(bad.issues.some(i=>i.message.includes(word)))
  assert.ok(csv('ID,Title\nA,One\nA,Two').issues.some(i=>i.message.includes('重复')))
  assert.ok(csv('ID,Parent,Title\nA,B,One\nB,A,Two').issues.some(i=>i.message.includes('循环')))
})

test('Custom attributes use the same types and validation as task attributes', () => {
  const {rows,columns} = csv('Name,Price,Phase\nAnalysis,"$1,230.50",WIP')
  columns[1] = setImportKey(columns[1], 'budget')
  columns[2] = setImportKey(columns[2], 'custom', { id:'bcd68528-f113-4e8c-9589-2cb737344b5a', name:'阶段', type:'select', options:['制作','交付'] })
  assert.ok(mapImportRows(rows,columns,settings).issues.some(i=>i.col===2))
  columns[2].choices = { WIP:'制作' }
  const plan = mapImportRows(rows,columns,settings)
  assert.deepEqual(plan.issues,[])
  const values = plan.tasks[0].custom_values!
  assert.equal(values[columns[2].field!.id],'制作')
  assert.equal(Number(values[columns[1].field!.id]),1230.5)
})

test('Date order, invalid calendars, precision, file limits, resource separators', () => {
  assert.equal(readTime('12:00AM'),'00:00:00')
  assert.equal(readTime('12:00 PM'),'12:00:00')
  assert.equal(readTime('0.375'),'09:00:00')
  assert.equal(readImportDate('12/02/2026 9:00 AM','mdy'),'2026-12-02T09:00:00')
  assert.equal(readImportDate('12/02/2026','dmy'),'2026-02-12T00:00:00')
  assert.equal(readImportDate('2026年2月29日'),null)
  assert.equal(readImportDate('2026-01-01T25:00'),null)
  assert.equal(parseInterval('2.5天','hour'),3600)
  assert.equal(parseInterval('-1d','day'),null)
  assert.deepEqual(splitAssignments('乙,甲/丙','/'),['乙,甲','丙'])
  assert.deepEqual(splitAssignments('乙,甲',''),['乙,甲'])
  assert.throws(()=>checkImportFile({name:'image.png',size:100}),/请选择/)
  assert.throws(()=>checkImportFile({name:'a.csv',size:21*1024*1024}),/20 MB/)
  assert.throws(()=>checkImportFile({name:'a.mpp',size:0}),/为空/)
  assert.ok(csv('Name,Start\nA,2026-11-11 08:30').issues.some(e=>e.message.includes('整点')))
  assert.ok(csv('Name,Start,Finish\nA,2026-11-11 08:00,2026-11-10').issues.some(e=>e.message.includes('晚于')))
  assert.ok(csv('Name,Start\nA,2026-11-11 08:00\nB,2038-11-11 08:00').issues.some(e=>e.message.includes('跨度')))
  assert.equal(csv('Name,Duration,Milestone\nA,0,no').tasks[0].is_milestone,false)
  assert.equal(csv('Name,Duration,Start,Finish\nA,1,2026-10-01,2026-10-01').eligible.size,0)
})

test('Validation is stack-safe on long chains and ignores disabled cycles', () => {
  const template = csv('Name\nA').tasks[0]
  const tasks = Array.from({length:10000},(_,i)=>({...template,task_code:String(i)}))
  const deps = tasks.map((_,i)=>({from_task_code:String(i),to_task_code:String((i+1)%tasks.length),type:2,lag:0,active:i<9999}))
  assert.deepEqual(validateImportData(tasks,deps),[])
  deps[9999].active=true
  assert.equal(validateImportData(tasks,deps)[0].type,'circular_dep')
})

test('CSV chooses a consistent separator, supports GBK and UTF-16, and treats formulas as text', () => {
  const plan=csv('任务名称;分配\n=2+2;甲,乙,丙,丁\n审核;乙,丙,丁,戊')
  assert.equal(plan.book.separator,';')
  assert.deepEqual(plan.tasks[1].assignmentNames,['乙','丙','丁','戊'])
  assert.equal(plan.tasks[0].name,'=2+2')
  const gbk=new Uint8Array([78,97,109,101,10,0xb2,0xe2,0xca,0xd4])
  const wide=new Uint16Array([0xfeff,...[...'Name\n测试'].map(c=>c.charCodeAt(0))])
  for (const raw of [gbk.buffer,wide.buffer]) {
    const book=openImportBook(raw,'测试.csv')
    assert.equal(book.sheet(book.names[0]).rows[1].cells[0],'测试')
  }
  assert.throws(()=>openImportBook(gbk.buffer,'测试.xlsx'),/工作簿/)
  assert.equal(csv('Name,Start\nA,12/01/2026\nB,12/31/2026').tasks[0].start_date,'2026-12-01T00:00:00')
})

test('Undated imports schedule dependencies and summaries, respecting lag units and explicit dates', () => {
  const plan=csv('WBS,Name,Duration (hours),Predecessors,Lag (hours)\n1,总览,0,,\n1.1,设计,4,,\n1.2,评审,2,1.1,2\n1.3,交付,0,1.2,0')
  assert.deepEqual(plan.issues,[])
  assert.equal(plan.tasks[0].is_milestone,false)
  assert.equal(plan.tasks[0].duration,480)
  assert.equal(plan.tasks[2].start_date,'2026-12-11T06:00:00')
  assert.equal(plan.tasks[3].end_date,'2026-12-11T08:00:00')
  assert.deepEqual(importScheduleIssues(plan),[])
  const fallback=csv('Name,Duration,Predecessors,Lag (hours)\nOne,2,,\nTwo,1,1,-3')
  assert.equal(fallback.dependencies[0].lag,-180)
  assert.equal(fallback.tasks[1].start_date,'2026-12-12T21:00:00')
  const fixed=csv('Name,Start,Duration,Predecessors\nOne,2026-12-01,2,\nTwo,2026-12-01,1,1')
  assert.equal(fixed.tasks[1].start_date,'2026-12-01T00:00:00')
  assert.equal(importScheduleIssues(fixed)[0].kind,'dependency')
  fixed.tasks[1].auto_schedule=false
  assert.deepEqual(importScheduleIssues(fixed),[])
})

test('Merge matches exact codes only, preserves unmapped fields and catches cycles through existing tasks', () => {
  const project={id:'p',custom_fields:[]} as unknown as Project
  const original=csv('ID,Name,Predecessors,Progress\nT-001,原任务,,24\nB,后续,T-001,75')
  const old=buildImportDraft(project,[],[],original,'replace')
  const append=buildImportDraft(project,old.tasks,old.dependencies,csv('Name\n同名也追加'),'merge',['name'])
  assert.deepEqual(append.tasks.map(t=>t.task_code),['T-001','B','T-002'])
  const updated=buildImportDraft(project,old.tasks,old.dependencies,
    csv('ID,Name,Predecessors\nT-001,改名,\nB,后续,T-001SS+2h'),'merge',['name','code','predecessors'])
  assert.equal(updated.tasks[0].id,old.tasks[0].id)
  assert.equal(updated.tasks[0].percent_done,24)
  assert.equal(updated.tasks[1].start_date,old.tasks[1].start_date)
  assert.equal(updated.dependencies.length,1)
  assert.equal(updated.dependencies[0].id,old.dependencies[0].id)
  assert.equal(updated.dependencies[0].type,0)
  assert.equal(updated.dependencies[0].lag,120)
  assert.throws(()=>buildImportDraft(project,old.tasks,old.dependencies,
    csv('ID,Name,Predecessors\nT-001,原任务,B\nB,后续,'),'merge',['name','code','predecessors']),/循环/)
  assert.equal(old.tasks[0].name,'原任务')
  const meta=buildImportDraft(project,old.tasks,old.dependencies,
    csv('ID,Name,Status\nB,后续,进行中'),'merge',['code','name','stage'])
  const diff=buildSaveDiff(old.tasks,old.dependencies,meta.tasks,meta.dependencies)
  assert.equal(diff.tasksToUpdate.length,1)
  assert.equal(diff.tasksToUpdate[0].imported?.meta?.stage,'in_progress')
})

test('Skipped resources and empty assignment cells keep both saved and draft allocations on merge', () => {
  const project={id:'p',custom_fields:[]} as unknown as Project
  const directory={teamId:'t',members:[{id:'m',username:'甲'}],resources:[]}
  const input=csv('ID,Name,Assigned\nA,一,甲\nB,二,甲')
  const prior=configurePlan(input,directory,new Map([['甲','member:m']]),new Set(),true)
  const first=buildImportDraft(project,[],[],prior,'replace')
  delete first.tasks[1].imported // server has persisted the second allocation
  const partial=csv('ID,Name,Assigned,Status\nA,一,乙,进行中\nB,二,,')
  const skipped=configurePlan(partial,directory,new Map([['乙','skip']]),new Set(),true)
  const merged=buildImportDraft(project,first.tasks,[],skipped,'merge',['code','name','assignee','stage'])
  assert.deepEqual(merged.tasks.map(t=>t.assignee),['甲','甲'])
  assert.deepEqual(merged.tasks[0].imported?.assignments,[{kind:'member',id:'m'}])
  assert.equal(merged.tasks[0].imported?.meta?.stage,'in_progress')
  assert.equal(merged.tasks[1].imported,undefined)
  const mapped=configurePlan(partial,directory,new Map([['乙','new']]),new Set(),true)
  const next=buildImportDraft(project,first.tasks,[],mapped,'merge',['code','name','assignee','stage'])
  assert.deepEqual(next.tasks[0].imported?.assignments,[{kind:'new',name:'乙'}])
  assert.equal(next.tasks[0].assignee,'乙')
})

test('Member access is opt-in, resource matching is exact, rounding is non-mutating', () => {
  const plan=csv('Name,Assigned,Duration,Predecessors\nOne,甲、设备、丙,4h,\nTwo,,0,1')
  const directory={teamId:'a',members:[{id:'m',username:'甲'}],resources:[{id:'d',name:'设备',kind:'labor',linked:true}]}
  const matches=defaultResourceMap(plan.tasks,directory,true)
  assert.equal(matches.get('甲'),'new')
  assert.equal(matches.get('设备'),'resource:d')
  matches.set('甲','member:m')
  matches.set('丙','skip')
  const result=configurePlan(plan,directory,matches,new Set(['T-002']),true)
  assert.deepEqual(result.tasks[0].imported?.assignments,[{kind:'member',id:'m'},{kind:'resource',id:'d'}])
  assert.deepEqual(result.tasks[1].imported?.assignments,[])
  result.tasks[0].start_date='2026-12-11T08:15:00'
  result.tasks[0].end_date='2026-12-11T09:45:00'
  result.tasks[0].duration=90
  result.tasks[1].start_date=result.tasks[1].end_date='2026-12-11T12:30:00'
  result.dependencies[0].lag=-90
  assert.equal(offHourCount(result),3)
  const rounded=alignedToHours(result)
  assert.equal(offHourCount(rounded),0)
  assert.equal(rounded.dependencies[0].lag,-120)
  assert.equal(rounded.tasks[0].start_date,'2026-12-11T08:00:00')
  assert.equal(rounded.tasks[0].end_date,'2026-12-11T10:00:00')
  assert.equal(rounded.tasks[1].end_date,rounded.tasks[1].start_date)
  assert.equal(result.tasks[0].duration,90)
})


test('Native workbook retains per-task same-name properties, exact money, blanks and the status date', () => {
  const money = {id:crypto.randomUUID(),name:'支出金额',type:'money' as const,unit:'元'}
  const note = {id:crypto.randomUUID(),name:'支出金额',type:'text' as const}
  const contract = {id:crypto.randomUUID(),name:'合同编号',type:'text' as const}
  const source=[
    {custom_fields:[money,contract],custom_values:{[money.id]:'999999999999999999.99',[contract.id]:''}},
    {custom_fields:[note],custom_values:{[note.id]:'暂未报支'}},
  ]
  const transfer=prepareTaskAttributeTransfer(source)
  const headers=transfer.fields.map(f=>'属性：'+f.name)
  const book=XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([
    ['任务编码','任务名称','工期(小时)','前置依赖','延迟',...headers],
    ...transfer.tasks.map((t,i)=>[String(i+1),'任务'+i,4,i?'1FS+2h':'',i?2:'',...transfer.fields.map(f=>t.custom_values[f.id] ?? '')]),
  ]),'任务')
  XLSX.utils.book_append_sheet(book,XLSX.utils.json_to_sheet(transfer.fields.map((f,i)=>({列名:headers[i],配置:JSON.stringify(f)}))),CUSTOM_FIELDS_SHEET)
  XLSX.utils.book_append_sheet(book,XLSX.utils.json_to_sheet(transfer.tasks.map((t,i)=>({任务编码:String(i+1),序号:1,归属:JSON.stringify(t.custom_field_binding)}))),TASK_FIELDS_SHEET)
  XLSX.utils.book_append_sheet(book,XLSX.utils.json_to_sheet([{类型:'状态时间',日期:'2026-11-01 10:00'}]),'项目设置')
  const loaded=openImportBook(XLSX.write(book,{type:'array',bookType:'xlsx'}),'原计划.xlsx')
  assert.deepEqual(loaded.names,['任务'])
  const data=chooseHeader(loaded.sheet('任务'),1)
  const result=mapImportRows(data.rows,inferColumns(data.headers,data.rows,loaded),{...settings,book:loaded})
  assert.deepEqual(result.issues,[])
  assert.equal(result.statusDate,'2026-11-01T10:00:00')
  assert.equal(result.dependencies[0].lag,120)
  assert.deepEqual(result.tasks.map(t=>({custom_fields:t.custom_fields,custom_values:t.custom_values})),source)
  const selective=inferColumns(data.headers,data.rows,loaded).map(c=>({...c,excluded:c.field?.id===money.id}))
  const subset=mapImportRows(data.rows,selective,{...settings,book:loaded})
  assert.deepEqual(subset.issues,[])
  assert.deepEqual(subset.tasks[0].custom_fields,[contract])
  assert.deepEqual(subset.tasks[0].custom_values,{[contract.id]:''})
  assert.deepEqual(subset.tasks[1].custom_values,source[1].custom_values)
})

test('A wide ordinary sheet with native code and name headers never imports unknown columns implicitly',()=>{
  const titles=['任务编码','任务名称','属性：总金额（元）','工位（台）',...Array.from({length:196},(_,i)=>'未匹配列'+i)]
  const values=['A','上电','129.90','3',...Array(196).fill('不导入')]
  const {rows,book}=csv(titles.join(',')+'\n'+values.join(','))
  const existing={id:crypto.randomUUID(),name:'工位',type:'number' as const,unit:'台'}
  const fields=inferColumns(titles,rows,book,[existing])
  assert.equal(fields.length,200)
  assert.equal(fields.filter(included).length,4)
  const mapped=mapImportRows(rows,fields,settings)
  assert.deepEqual(mapped.issues,[])
  assert.equal(mapped.customFields?.length,2)
  assert.equal(mapped.tasks[0].custom_values?.[existing.id],'3')
  assert.equal(mapped.tasks[0].custom_values?.[fields[2].field!.id],'129.90')
  assert.equal(JSON.stringify(mapped).includes('不导入'),false)
})

test('Field selection skips bad cells, pairs time and lag columns and restores custom value matches',()=>{
  const {rows,columns}=csv('ID,Name,Start,Start time,Assigned,Predecessors,Lag,Phase\nX,采购,错误,09:30,张三,不存在,20min,WIP')
  const phase={id:crypto.randomUUID(),name:'阶段',type:'select' as const,options:['实施']}
  columns[7]={...setImportKey(columns[7],'custom',phase),choices:{WIP:'实施'}}
  assert.ok(mapImportRows(rows,columns,settings).issues.length>0)
  let selected=columns
  for (const i of [2,4,5,7]) selected=changeImportColumn(selected,i,{...selected[i],excluded:true})
  assert.deepEqual(selected.filter(included).map(c=>c.key),['code','name'])
  const partial=mapImportRows(rows,selected,settings)
  assert.deepEqual(partial.issues,[])
  assert.equal(partial.tasks[0].assignee,null)
  assert.deepEqual(partial.customFields,[])
  assert.deepEqual(partial.dependencies,[])
  const restored=changeImportColumn(selected,7,{...selected[7],excluded:false})
  assert.equal(mapImportRows(rows,restored,settings).tasks[0].custom_values?.[phase.id],'实施')
  assert.equal(included(changeImportColumn(restored,6,{...restored[6],excluded:false})[5]),true)
  assert.equal(included(changeImportColumn(restored,3,{...restored[3],excluded:false})[2]),true)
  assert.equal(included(columns[2]),true)
  assert.match(mapImportRows(rows,selected.map(c=>({...c,excluded:true})),settings).issues[0].message,/任务名称/)
})

test('MPP selected columns preserve the IDs of equivalent custom fields and re-key the hierarchy and links',()=>{
  const text={id:crypto.randomUUID(),name:'金额',type:'text' as const}
  const other={...text,id:crypto.randomUUID()}
  const cost={...text,id:crypto.randomUUID(),type:'money' as const,unit:'元'}
  const parsed=csv('ID,Name,Parent,Duration,Assigned,Predecessors\nA,工程,,2d,甲,\nB,采购,A,1d,乙,\nC,交付,A,0,丙,BFS')
  const source={tasks:parsed.tasks,dependencies:parsed.dependencies,customFields:[text,cost]}
  source.tasks[0].custom_fields=[text];source.tasks[0].custom_values={[text.id]:'暂估'}
  source.tasks[1].custom_fields=[other];source.tasks[1].custom_values={[other.id]:'待审核'}
  source.tasks[2].custom_fields=[cost];source.tasks[2].custom_values={[cost.id]:'100.00'}
  const original=structuredClone(source)
  const fields=mppFields(source)
  assert.equal(fields.filter(f=>f.title==='金额').length,2)
  const kept=fields.filter(f=>!['code','assignee'].includes(f.key) && f.sample!=='100.00')
  const result=selectMppFields(source,kept,settings.date,false)
  assert.equal(result.tasks[1].parent_task_code,'T-001')
  assert.equal(result.dependencies[0].from_task_code,'T-002')
  assert.equal(result.dependencies[0].to_task_code,'T-003')
  assert.equal(result.tasks[2].is_milestone,true)
  assert.deepEqual(result.tasks.map(t=>t.assignee),[null,null,null])
  assert.deepEqual(result.tasks.map(t=>t.custom_values),[{[text.id]:'暂估'},{[other.id]:'待审核'},{}])
  assert.deepEqual(result.customFields,[text])
  const namesOnly=selectMppFields(source,fields.filter(f=>f.key==='name'),settings.date,false)
  assert.deepEqual(namesOnly.dependencies,[])
  assert.equal(namesOnly.tasks[2].is_milestone,false)
  assert.equal(namesOnly.tasks[2].parent_task_code,'')
  assert.equal(namesOnly.tasks[2].start_date,'2026-12-11T00:00:00')
  assert.equal(namesOnly.tasks[2].duration,1440)
  assert.deepEqual(source,original)
})

test('MPP merge of just names and codes keeps existing dates, milestone, constraints, assignments and progress',()=>{
  const project={id:'p',custom_fields:[]} as unknown as Project
  const input=csv('ID,Name,Start,Duration,Assigned,Progress,Note\nA,原任务,2026-10-10,0,甲,32,保留')
  const prior=buildImportDraft(project,[],[],input,'replace')
  const old=prior.tasks[0]
  old.auto_schedule=false
  old.constraint_type='snet';old.constraint_date='2026-10-09'
  old.imported={assignments:[{kind:'member',id:'known'}]}
  const fromFile=csv('ID,Name,Start,Duration,Assigned,Progress,Note\nA,新名称,2026-12-10,5d,乙,75,不导入')
  const fields=mppFields(fromFile).filter(f=>['name','code'].includes(f.key))
  const partial=selectMppFields(fromFile,fields,settings.date,false)
  const result=buildImportDraft(project,prior.tasks,[],partial,'merge',mppMappedKeys(fields))
  assert.equal(result.tasks.length,1)
  assert.deepEqual(result.tasks[0],{...old,name:'新名称',updated_at:result.tasks[0].updated_at})
})

test('MPP deselection removes invalid optional dates, cyclic links and off-hour values before validation',()=>{
  const {tasks}=csv('ID,Name,Duration\nA,备料,1d\nB,采购,2d')
  tasks[0].deadline='2026-02-30'
  tasks[1].baseline_end_date='2026-12-10T12:15:00'
  const dependencies=[{from_task_code:'A',to_task_code:'B',type:2,lag:15},{from_task_code:'B',to_task_code:'A',type:2,lag:0}]
  const source={tasks,dependencies}
  const fields=mppFields(source)
  const raw=selectMppFields(source,fields,settings.date,false)
  assert.ok(validateImportData(raw.tasks,raw.dependencies).length>=2)
  assert.equal(offHourCount(raw),2)
  const clean=selectMppFields(source,fields.filter(f=>!['deadline','predecessors','baseline'].includes(f.key)),settings.date,false)
  assert.deepEqual(validateImportData(clean.tasks,clean.dependencies),[])
  assert.equal(offHourCount(clean),0)
})

test('A duration-only merge keeps the scheduled start and omitted properties', () => {
  const project={id:'p',custom_fields:[]} as unknown as Project
  const base=buildImportDraft(project,[],[],csv('ID,Name,Start,Duration,Assigned\nA,任务,2026-10-10,4h,张工'),'replace')
  const newer=csv('ID,Name,Duration\nA,任务,2h')
  const changed=buildImportDraft(project,base.tasks,[],newer,'merge',['code','name','duration'])
  assert.equal(changed.tasks[0].start_date,'2026-10-10T00:00:00')
  assert.equal(changed.tasks[0].end_date,'2026-10-10T02:00:00')
  assert.equal(changed.tasks[0].assignee,'张工')
})

test('Large numeric Excel money is flagged, while exact text remains valid', () => {
  const wb=XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet([
    ['标题'],['Name',null,'Budget'],['产品',null,99999999999999],['支持',null,'99999999999999.54'],
  ]),'任务')
  const loaded=openImportBook(XLSX.write(wb,{type:'array',bookType:'xlsx'}),'核对.xlsx')
  const {headers,rows}=chooseHeader(loaded.sheet('任务'),2)
  const columns=inferColumns(headers,rows,loaded)
  const plan=mapImportRows(rows,columns,settings)
  assert.deepEqual(plan.issues.map(i=>[i.row,i.col]),[[3,1]])
  assert.match(plan.issues[0].message,/精度/)
  assert.equal(plan.tasks[1].custom_values![columns[1].field!.id],'99999999999999.54')
})


test('Production Excel writer round-trips hourly links, status date and legacy plan fields through wizard', async () => {
  const source=csv('ID,Name,Start,Duration,Predecessors,Progress\nA,一期,2026-11-02 09:00,3h,,45\nB,二期,2026-11-02 13:00,2h,AFS+1h,0')
  const draft=buildImportDraft({id:'p'} as Project,[],[],source,'replace')
  const buffer=await buildExcelFile(draft.tasks,draft.dependencies,'复核','2026-11-01T14:00:00',[],{isMinute:true})
  const loaded=openImportBook(new Uint8Array(buffer).buffer,'原始导出.xlsx')
  const sheet=loaded.sheet(loaded.names[0])
  const {headers,rows}=chooseHeader(sheet,sheet.headerRow)
  const imported=mapImportRows(rows,inferColumns(headers,rows,loaded),{...settings,book:loaded})
  assert.deepEqual(imported.issues,[])
  assert.equal(imported.statusDate,'2026-11-01T14:00:00')
  assert.deepEqual(imported.dependencies,source.dependencies)
  assert.deepEqual(imported.tasks.map(t=>[t.start_date,t.end_date,t.duration,t.percent_done]),
    source.tasks.map(t=>[t.start_date,t.end_date,t.duration,t.percent_done]))
})
