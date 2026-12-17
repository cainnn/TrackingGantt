// Only use a disposable local server. All projects created here are removed in finally.
const { openSavedLayouts, layoutPanel: layout } = require('./view-menu-ui.cjs')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const puppeteer = require('puppeteer')

const base = process.argv[2] || 'http://127.0.0.1:3176'
assert.equal(new URL(base).hostname, '127.0.0.1')
const output = fs.mkdtempSync(path.join(os.tmpdir(), 'gantt-view-'))
console.log('Output:', output)
const projects = [], errors = [], writes = []
const today = new Intl.DateTimeFormat('en-CA', { timeZone:'Asia/Shanghai', year:'numeric', month:'2-digit', day:'2-digit' }).format(new Date())
const date = d => new Date(Date.parse(today + 'T00:00:00Z') + d * 86400000).toISOString().slice(0,10)
const trigger = '.gantt-view-trigger'
const menu = '.gv-menu:not(.gv-sub)'
const sub = '.gv-sub'
const grid = '[data-gantt-grid]'
const chart = '[data-timeline-scroll]'
const groupInput = '[data-group-add] input'
const branch = name => menu+' [data-section="'+name+'"]'
const row = id => '[data-task-row="'+id+'"]'
const bar = id => '[data-task-bar="'+id+'"]'
const count = selector => page.$$eval(selector, nodes => nodes.length)
const visible = selector => page.waitForSelector(selector,{visible:true})
const gone = selector => page.waitForSelector(selector,{hidden:true})
const frames = () => page.evaluate(() => new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))))
const shot = async (name, clip) => {
  await frames()
  await page.screenshot({path:path.join(output,name+'.png'),clip})
}
let browser, page, token
async function api(route, method='GET', body, revision) {
  const r = await fetch(base+'/api'+route, { method,
    headers:{'Content-Type':'application/json','x-gantt-confirmed-save':'1', ...(token && { Authorization:'Bearer '+token }),
      ...(revision && {'x-gantt-plan-revision':revision})},
    body:body && JSON.stringify(body), signal:AbortSignal.timeout(20000) })
  const data = await r.json()
  assert.ok(r.ok && data.ok, route+' '+(data.error || r.status))
  return data.value
}

async function fixture(manual) {
  const p = await api('/projects', 'POST', {
    name:manual ? '网络扩容工程 · 交付计划' : '网络扩容工程 · 分区跟踪', use_template:false,
    start_date:date(-10), status_date:today, time_granularity:'day', progress_mode:manual?'manual':'auto',
  })
  projects.push(p.id)
  const rows = []
  function task(name, parent, start, end, percent=0, assignee=null) {
    const id = randomUUID()
    rows.push({id,name,parent_id:parent,order_index:rows.length,task_code:String(rows.length+1),assignee,
      start_date:date(start),end_date:date(end),percent_done:percent,duration:(end-start)*1440,
      duration_unit:'day',is_milestone:start===end,auto_schedule:false})
    return id
  }
  const group = task('桂林 · 机房改造',null,-9,2)
  const done = task('现场勘查',group,-9,-6,100,'王宁')
  task('配套采购申请',group,-8,-4,100,'林雪、周扬')
  const team = task('设备到货验收',group,-6,-1,80,'陈晓、王宁、周扬、徐颖、华南组')
  const work = task('机柜安装',group,-4,2,45,'徐颖')
  Object.assign(rows.at(-1), { deadline:date(3), constraint_type:'startnoearlierthan', constraint_date:date(-4) })
  const stone = task('机房交付',group,2,2,0,'刘然')
  const second = task('南宁 · 设备联调',null,2,12)
  const target = task('电源线布放',second,2,6,0,'林雪')
  const empty = task('光纤接续',second,4,7)
  task('交换机上架',second,6,9,0,'周扬')
  task('网络连通测试',second,7,11,0,'王宁、林雪')
  task('业务割接',second,12,12,0,'华南组')
  task('竣工验收',null,12,15,0,'陈晓')
  const friday=(5-new Date(today+'T00:00:00Z').getUTCDay()+7)%7
  const crossing=task('平台复测',null,friday,friday+3,0,'林雪')
  const blockedGroup=manual ? null : task('放行检查',null,-5,-2)
  const blocked=manual ? null : task('等待安装放行',blockedGroup,-5,-2)
  if(!manual) for(let i=1;i<=30;i++){
    const region = task('分区 '+i,null,4,13)
    task('分区联调 '+i,region,4,13)
  }
  await api('/tasks/'+p.id,'POST',rows)
  await api('/dependencies/'+p.id,'POST',{from_task_id:work,to_task_id:target,type:2,lag:0})
  if(blocked) await api('/dependencies/'+p.id,'POST',{from_task_id:work,to_task_id:blocked,type:2,lag:0})
  const state=()=>api('/tasks/'+p.id+'?save_state=1')
  if(!manual) {
    const before=await state()
    await api('/projects/'+p.id,'PUT',{project_settings:{
      calendar:{weekdays:[1,2,3,4,5],startHour:0,endHour:24,breakStart:null,breakEnd:null,
        exceptions:[{date:date(friday),working:false},{date:date(friday+1),working:true}]},
      autoSchedule:true,autoBudget:true,durationStep:'day',progressWeight:'duration',workloadMode:'both',resourceCalendar:false,
    }},before.revision)
  }
  return {id:p.id,group,second,done,work,team,stone,empty,target,friday,crossing,blockedGroup,blocked,
    prefs:'/projects/'+p.id+'/view-preferences',state}
}
async function openProject(f) {
  await page.goto(base+'/projects/'+f.id,{waitUntil:'networkidle2'})
  await visible(row(f.group))
  await visible(trigger)
  await frames()
}
async function findButton(scope,label) {
  const item = await page.waitForFunction((scope,label)=>[...document.querySelectorAll(scope+' button')]
    .find(el=>(el.innerText.trim()===label||el.getAttribute('aria-label')===label) && el.getClientRects().length && getComputedStyle(el).visibility!=='hidden'),{},scope,label)
  return item.asElement()
}
async function click(scope,label) {
  const b=await findButton(scope,label)
  await b.click()
  await b.dispose()
  await frames()
}
async function openView() {
  if(!await page.$(menu)) await page.click(trigger)
  await visible(menu)
}
async function closeView() {
  if(await page.$(menu)) await page.click(trigger)
  await gone(menu)
  await page.mouse.move(1,1)
  await frames()
}
async function choose(section,label) {
  await openView()
  await page.click(branch(section))
  await visible(sub)
  await click(sub,label)
  await gone(sub)
}
async function toggle(label, scope=menu) {
  const b=await findButton(scope,label)
  const before=await b.evaluate(el=>el.getAttribute('aria-checked'))
  assert.match(before,/^(true|false)$/)
  await b.click()
  await frames()
  assert.equal(await b.evaluate(el=>el.getAttribute('aria-checked')),before==='true'?'false':'true',label)
  await b.dispose()
}
async function align(f,height) {
  await frames()
  const geometry=await page.evaluate((a,b)=>{
    const center = e=>{const r=e.getBoundingClientRect();return r.y+r.height/2}
    const rect = id=>document.querySelector('[data-task-row="'+id+'"]')
    const curve=document.querySelector('[data-dependency-id] path')
    const y=curve.getScreenCTM().f
    const start=curve.getPointAtLength(0),end=curve.getPointAtLength(curve.getTotalLength())
    const differences=[a,b].map((id,i)=>{
      const bar=document.querySelector('[data-task-bar="'+id+'"] [data-bar-background]')
      return [center(bar)-center(rect(id)),y+(i?end:start).y-center(bar)]
    })
    return {height:rect(a).offsetHeight,differences}
  },f.work,f.target)
  assert.equal(geometry.height,height)
  for(const delta of geometry.differences.flat()) assert.ok(Math.abs(delta)<1.5,JSON.stringify(geometry))
}

async function checkMenu(f) {
  await openProject(f)
  await page.evaluate(()=>{
    const t=document.querySelector('[data-timeline-scroll]')
    t.scrollLeft=Number(document.querySelector('[data-today-marker=body]').getAttribute('x1'))-320
  })
  await frames()
  await openView()
  assert.equal(await count(trigger),1)
  assert.equal(await count('[aria-label="显示设置"]'),0)
  const labels=await page.$$eval(menu+' button', buttons=>buttons.map(b=>[b.innerText,b.getAttribute('aria-checked')]))
  assert.deepEqual(labels,[['任务名称',null],['已完成的任务',null],['图表上的头像','false'],['今天的标记','true'],
    ['图表上的休息日','true'],['高级按钮','true'],['工作日','true'],['皮肤',null],['视图模式',null],
    ['甘特图标记',null],['常用布局',null]])
  const bounds=await page.$eval(menu,e=>[e.offsetWidth,e.offsetHeight])
  assert.deepEqual(bounds,[230,395])
  await (await findButton(menu,'今天的标记')).hover()
  await shot('01-menu')
  await shot('00-menu-detail',{x:1129,y:0,width:351,height:538})
  await page.click(branch('markers'))
  await visible(sub+' [data-save-layout]')
  await shot('00-markers',{x:1000,y:0,width:480,height:605})
  // A vertical SVG line has zero bounding width. Check the flag and diamond beside it.
  const deadline = bar(f.work)+' line[stroke-dasharray="3,2"] + polygon'
  const constraint = bar(f.work)+' line[stroke-dasharray="2,2"] + polygon'
  await visible(deadline)
  await visible(constraint)
  await toggle('截止日期',sub)
  assert.equal(await count(deadline),0)
  await visible(constraint)
  await toggle('限制日期',sub)
  assert.equal(await count(constraint),0)
  await toggle('截止日期',sub)
  await visible(deadline)
  await toggle('限制日期',sub)
  await visible(constraint)
  await page.keyboard.press('Escape')
  await gone(sub)
  await page.hover(branch('taskName'))
  await visible(sub)
  assert.ok(await page.evaluate(()=>document.querySelector('.gv-sub').getBoundingClientRect().right<=
    document.querySelector('.gv-menu').getBoundingClientRect().left+1))
  await shot('02-name')
  await click(sub,'内部')
  await gone(sub)
  await toggle('图表上的头像')
  assert.equal(await count(bar(f.empty)+' [data-chart-avatars]'),0)
  assert.equal(await count(bar(f.stone)+' [data-chart-avatars]'),1)
  assert.deepEqual(await page.$$eval(bar(f.team)+' [data-chart-avatars] text',nodes=>nodes.map(n=>n.textContent)),['陈','王','周','+2'])
  const inside = await page.$eval(bar(f.work),e=>{
    const b=e.querySelector('[data-bar-background]').getBoundingClientRect()
    const label=e.querySelector('[data-chart-label=inside]').getBoundingClientRect()
    return label.left>=b.left && label.right<=b.right
  })
  assert.ok(inside)
  await closeView()
  await shot('03-inside')
  await choose('taskName','不显示')
  assert.equal(await count('[data-chart-label]'),0)
  assert.equal(await count(bar(f.work)+' [data-chart-avatars]'),1)
  assert.match(await page.$eval(row(f.work),e=>e.innerText),/机柜安装/)
  await choose('taskName','右侧')
  assert.ok(await page.$eval(bar(f.work),e=>e.querySelector('[data-chart-label=outside]').getBoundingClientRect().left >
    e.querySelector('[data-chart-avatars]').getBoundingClientRect().right))
  await page.click(branch('completed'))
  await visible(sub)
  await toggle('删除线',sub)
  const doneStyle=()=>page.$eval(row(f.done)+' [data-col=name] span.truncate',e=>getComputedStyle(e).textDecorationLine)
  const opacity=id=>page.$eval(bar(id),e=>Number(getComputedStyle(e).opacity))
  assert.equal(await doneStyle(),'line-through')
  assert.equal(await opacity(f.done),1)
  await toggle('灰显',sub)
  assert.ok(await opacity(f.done)<0.6)
  assert.equal(await opacity(f.work),1)
  assert.equal(await count(row(f.work)+'[data-completed]'),0)
  await shot('04-completed')
  await toggle('删除线',sub)
  assert.equal(await doneStyle(),'none')
  assert.ok(await opacity(f.done)<0.6)
  await toggle('删除线',sub)
  await closeView()
  await shot('05-avatars')
  console.log('PASS nine options, left flyout, placement, Unicode assignees, independent completion styles')
}
async function checkCalendar(f) {
  await openView()
  const dayCount=()=>count('[data-weekday]')
  const restCount=()=>count(chart+' [data-rest-day]')
  const position=()=>page.$eval(bar(f.work)+' [data-bar-background]',e=>[e.getAttribute('x'),e.getAttribute('width')])
  const before=await position()
  assert.ok(await dayCount()>10 && await restCount()>=2)
  assert.ok(await page.$$eval('[data-weekday]',els=>els.every(e=>
    e.textContent==='周'+'日一二三四五六'[new Date(e.dataset.weekday+'T00:00:00Z').getUTCDay()])))
  await toggle('工作日')
  assert.equal(await dayCount(),0)
  assert.ok(await restCount()>0)
  await toggle('图表上的休息日')
  assert.equal(await restCount(),0)
  await toggle('今天的标记')
  assert.equal(await count('[data-today-marker]'),0)
  assert.equal(await count('[data-status-date-handle]'),0)
  const dates=await page.$$eval(chart+' [data-grid-date]',els=>els.map(e=>e.dataset.gridDate))
  assert.ok(dates.length>12 && dates.every(s=>![0,6].includes(new Date(s+'T00:00:00Z').getUTCDay())))
  const friday=dates.indexOf(date(f.friday))
  assert.ok(friday>=0 && dates[friday+1]===date(f.friday+3))
  await closeView()
  await shot('06-dates')
  await openView()
  for(const name of ['图表上的休息日','今天的标记','工作日']) await toggle(name)
  assert.equal(await count('[data-today-marker]'),2)
  assert.ok(await dayCount()>10 && await restCount()>0)
  assert.deepEqual(await position(),before)
  await closeView()
  console.log('PASS calendar toggles never move tasks or introduce a status cutoff in manual mode')
}
async function checkWorkingDrag(f) {
  const target=bar(f.crossing)+' [data-bar-background]'
  const geometry=()=>page.$eval(target,e=>[Number(e.getAttribute('x')),Number(e.getAttribute('width'))])
  const width=await page.$eval(chart,e=>Number(e.dataset.colWidth))
  const [start,length]=await geometry()
  assert.equal(length,3*width)
  await openView()
  await toggle('图表上的休息日')
  await closeView()
  const [workingX,workingLength]=await geometry()
  assert.equal(workingLength,width)
  const center=await page.$eval(target,e=>{const b=e.getBoundingClientRect(); return {x:b.left+b.width/2,y:b.top+b.height/2}})
  await page.mouse.move(center.x,center.y)
  await page.mouse.down()
  await page.mouse.move(center.x+width,center.y,{steps:10})
  await frames()
  await page.mouse.up()
  await visible('button[title^="撤销"]:enabled')
  await page.mouse.move(4,4)
  await frames()
  assert.equal((await geometry())[0],workingX+width)
  await openView()
  await toggle('图表上的休息日')
  await closeView()
  assert.deepEqual(await geometry(),[start+3*width,length])
  await page.click('button[title^="撤销"]')
  await frames()
  assert.deepEqual(await geometry(),[start,length])
  assert.equal(await page.$eval('[data-action=save-plan]',e=>e.disabled),true)
  console.log('PASS real one-column drag from Friday to Monday, elapsed duration and single undo')
}
async function checkZoom(f) {
  const left=await page.$eval(chart,el=>el.scrollLeft)
  const slider='[aria-label="时间轴缩放"]'
  const key=async (button,width)=>{
    await page.focus(slider)
    await page.keyboard.press(button)
    await page.waitForSelector(chart+'[data-col-width="'+width+'"]')
    await frames()
  }
  await openView()
  await toggle('图表上的休息日')
  await closeView()
  const center=async()=>page.$eval(chart,e=>{
    const center=e.getBoundingClientRect().x+e.clientWidth/2
    const ticks=[...e.querySelectorAll('[data-grid-date]')]
    return ticks.findLast(t=>t.getBoundingClientRect().x<=center)?.dataset.gridDate
  })
  const middle=await center()
  assert.ok(middle)
  await key('ArrowRight',56)
  assert.equal(await center(),middle)
  await key('ArrowRight',240)
  assert.equal(await count('[data-weekday]'),0)
  assert.ok(await count('[data-hour-grid]')>0)
  await key('ArrowLeft',56)
  assert.equal(await center(),middle)
  await key('ArrowLeft',28)
  assert.equal(await center(),middle)
  await key('ArrowLeft',14)
  assert.ok(await page.$$eval('[data-weekday]',els=>els.length>10 && els.every(el=>el.textContent.length===1)))
  await key('ArrowLeft',7)
  assert.equal(await count('[data-weekday]'),0)
  await key('ArrowRight',14)
  await key('ArrowRight',28)
  assert.equal(await count(chart+' [data-rest-day]'),0)
  await page.click('[data-action="toggle-fullscreen"]')
  await page.waitForFunction(()=>document.fullscreenElement===document.documentElement)
  await openView()
  await page.click(branch('mode'))
  assert.ok(await page.$eval(sub,panel=>document.fullscreenElement.contains(panel)))
  await click(sub,'紧凑')
  await align(f,26)
  await choose('mode','自动')
  await toggle('图表上的休息日')
  await closeView()
  await page.evaluate(()=>document.exitFullscreen())
  await page.waitForFunction(()=>!document.fullscreenElement)
  await page.$eval(chart,(el,v)=>{el.scrollLeft=v},left)
  await align(f,32)
  console.log('PASS calendar zoom center, scale-specific weekdays and fullscreen view choices')
}
async function checkGrid(f) {
  await align(f,32)
  await page.click('[data-group-add="'+f.group+'"] [data-add-kind=task]')
  await page.type(groupInput,'未写完的任务')
  await openView()
  await toggle('高级按钮')
  assert.equal(await count('[data-add-kind]'),0)
  assert.equal(await page.$eval(groupInput,e=>e.value),'未写完的任务')
  await closeView()
  await page.click('[aria-label="取消新增"]')
  await gone('[data-group-add]')
  await align(f,32)
  await openView()
  await page.hover(branch('skin'))
  await visible(sub)
  await shot('07-skin')
  for(const [skin,vertical,horizontal] of [['横线',false,true],['无分隔线',false,false],['竖线',true,false],['网格',true,true]]){
    await choose('skin',skin)
    const lines = await page.$eval(row(f.work),e=>{
      const visible=color=>color!=='rgba(0, 0, 0, 0)' && color!=='transparent'
      return [visible(getComputedStyle(e.querySelector('[data-col=name]')).borderRightColor),visible(getComputedStyle(e).borderBottomColor)]
    })
    assert.deepEqual(lines,[vertical,horizontal],skin)
  }
  await choose('skin','横线')
  await choose('mode','紧凑')
  await align(f,26)
  await page.hover(branch('mode'))
  await visible(sub)
  await shot('08-compact')
  await choose('mode','触控')
  await align(f,44)
  await toggle('高级按钮')
  assert.equal(await count('[data-group-add]'),2)
  await align(f,44)
  await closeView()
  await shot('09-touch')
  await choose('mode','自动')
  await align(f,32)
  await choose('mode','紧凑')
  await toggle('高级按钮')
  await toggle('图表上的休息日')
  await closeView()
  assert.equal(await count('[data-group-add]'),0)
  assert.equal(await page.$eval('[data-action=save-plan]',e=>e.disabled),true)
  assert.deepEqual(writes,[])
  console.log('PASS four table skins, three row modes, unsaved group input, row/bar/arrow alignment and no writes')
}

async function checkLayouts(f,other) {
  const expectSaved=async()=>{
    await visible('.gantt-schedule[data-skin=horizontal][data-row-height="26"][data-fade][data-strike]')
    assert.equal(await count('[data-group-add]'),0)
    assert.ok(await count('[data-chart-avatars]')>0)
    assert.ok(await count('[data-weekday]')>10)
    assert.equal(await count(chart+' [data-rest-day]'),0)
    assert.equal(await count(chart+' [data-grid-date="'+date(f.friday+1)+'"]'),0)
  }
  await openProject(f)
  await expectSaved()
  assert.equal((await api(f.prefs)).revision,0)
  await openSavedLayouts(page)
  await click(layout,'另存为常用布局')
  await page.type('[aria-label="布局名称"]','周会 · 紧凑')
  const saved=page.waitForResponse(r=>r.url().endsWith(f.prefs) && r.request().method()==='PUT' && r.ok())
  await click(layout+' form','保存布局')
  await saved
  await page.waitForFunction(()=>document.querySelector('[role=dialog]')?.textContent.includes('布局已保存'))
  const pref=await api(f.prefs)
  assert.equal(pref.views.length,1)
  assert.deepEqual(pref.views[0].appearance,pref.currentView.appearance)
  assert.deepEqual(pref.currentView.appearance,{taskName:'right',avatars:true,fadeCompleted:true,strikeCompleted:true,
    daysOff:false,weekdays:true,today:true,advanced:false,mode:'compact',skin:'horizontal'})
  await shot('10-saved')
  await page.keyboard.press('Escape')
  await gone(layout)
  assert.ok(await page.$(trigger+':focus'))
  await choose('mode','触控')
  await closeView()
  await openProject(f)
  await visible('.gantt-schedule[data-row-height="44"]')
  await openSavedLayouts(page)
  const applied=page.waitForResponse(r=>r.url().endsWith(f.prefs) && r.request().method()==='PUT' && r.ok())
  await click(layout,'应用布局')
  await applied
  await expectSaved()
  await openProject(f)
  await expectSaved()
  await openProject(other)
  await visible('.gantt-schedule[data-row-height="32"][data-skin=grid]')
  assert.equal(await count('[data-chart-avatars]'),0)
  assert.ok(await count('[data-group-add]')>0)
  assert.deepEqual(writes,[['PUT','/api'+f.prefs],['PUT','/api'+f.prefs]])
  console.log('PASS local choices on reload, named layout save/restore, stale cache rejection and project isolation')
}
async function checkProjectCalendar(f) {
  const cell=day=>chart+' [data-grid-date="'+date(day)+'"]'
  await visible(cell(f.friday)+'[data-rest-day]')
  // A working day has only a zero-width SVG divider in the body.
  assert.equal(await count(cell(f.friday+1)+':not([data-rest-day])'),1)
  await visible('[data-weekday="'+date(f.friday+1)+'"]')
  await openView()
  await toggle('图表上的休息日')
  assert.equal(await count(cell(f.friday)),0)
  assert.equal(await count(cell(f.friday+1)),1)
  assert.equal(await page.$eval('[data-weekday="'+date(f.friday+1)+'"]',e=>e.textContent),'周六')
  await toggle('图表上的休息日')
  await closeView()
  await visible(cell(f.friday)+'[data-rest-day]')
  console.log('PASS project calendar hides a Friday holiday and preserves a Saturday workday')
}
async function checkBlocked(f) {
  await visible(row(f.blocked))
  await openView()
  await page.click(branch('completed'))
  await toggle('删除线',sub)
  await toggle('灰显',sub)
  assert.equal(await count(row(f.done)+'[data-completed]'),1)
  assert.equal(await count(row(f.blocked)+'[data-completed]'),0,'The unfinished predecessor keeps this overdue task open')
  assert.equal(await count(row(f.blockedGroup)+'[data-completed]'),0)
  assert.match(await page.$eval(bar(f.blockedGroup)+' [data-chart-label=summary]',el=>el.textContent),/放行检查 · 0%/)
  assert.equal(await count(bar(f.blocked)+' [data-bar-progress]'),0)
  assert.equal(await page.$eval(bar(f.blocked),el=>Number(getComputedStyle(el).opacity)),1)
  await toggle('删除线',sub)
  await toggle('灰显',sub)
  await closeView()
  await page.hover(bar(f.blocked)+' [data-link-body]')
  await page.waitForFunction(()=>document.body.innerText.includes('等待前置「机柜安装」'))
  await page.mouse.move(2,2)
  await page.$eval(grid,e=>{e.scrollTop=0})
  await frames()
  console.log('PASS waiting tasks do not inherit completed styles from their original finish date')
}
async function checkNavigation(f) {
  const status='[data-status-date-handle=label]'
  const actual='[data-calendar-today=label]'
  await visible(status)
  await visible(actual)
  const cutoff=await page.$eval(status,e=>e.dataset.date)
  assert.equal(cutoff.slice(0,10),today)
  assert.ok(await page.evaluate((a,b)=>{
    const r=n=>document.querySelector(n).getBoundingClientRect()
    return r(a).left>=r(b).right || r(b).left>=r(a).right
  },actual,status))
  await shot('11-cutoff')
  await page.focus(trigger)
  const press=async key=>{await page.keyboard.press(key);await frames()}
  const focused=selector=>page.$eval(selector,e=>document.activeElement===e)
  await press('ArrowDown')
  assert.ok(await focused(branch('taskName')))
  await press('ArrowLeft')
  assert.ok(await focused(sub+' [aria-checked=true]'))
  await press('End')
  await press('Enter')
  assert.ok(await focused(branch('taskName')))
  assert.equal(await count('[data-chart-label]'),0)
  await press('End')
  await press('Enter')
  await visible(layout)
  assert.ok(await focused(layout+' [aria-label="返回视图"]'))
  await press('Enter')
  assert.ok(await focused(menu+' [data-view-layouts]'))
  await press('ArrowUp')
  assert.ok(await focused(branch('markers')))
  await press('ArrowLeft')
  assert.ok(await focused(sub+' [role=menuitemcheckbox]'))
  await press('Space')
  assert.equal(await page.$eval(status,e=>e.dataset.date),cutoff)
  await press('Space')
  await press('Escape')
  assert.ok(await focused(branch('markers')))
  await press('ArrowUp')
  await press('Enter')
  await press('Escape')
  assert.ok(await focused(branch('mode')))
  await press('Escape')
  await gone(menu)
  assert.ok(await focused(trigger))
  await choose('taskName','右侧')
  await toggle('今天的标记')
  assert.equal(await count('[data-calendar-today]'),0)
  assert.equal(await page.$eval(status,e=>e.dataset.date),cutoff)
  assert.ok(await page.$('[data-status-date-handle=body][role=slider]'))
  await toggle('今天的标记')
  await page.click('.project-title-row h1')
  await gone(menu)
  await page.$eval(grid,e=>{e.scrollTop=32*34+4})
  await frames()
  const firstTask=()=>page.$eval(grid,e=>[...e.querySelectorAll('[data-task-row]')].find(r=>
    r.getBoundingClientRect().bottom>e.getBoundingClientRect().top)?.dataset.taskRow)
  const first=await firstTask()
  assert.ok(first && first!==f.group)
  await choose('mode','触控')
  assert.equal(await firstTask(),first)
  await toggle('高级按钮')
  assert.equal(await firstTask(),first)
  await choose('mode','紧凑')
  assert.equal(await firstTask(),first)
  const delta=await page.evaluate(()=>document.querySelector('[data-gantt-grid]').scrollTop-document.querySelector('[data-timeline-scroll]').scrollTop)
  assert.ok(Math.abs(delta)<2)
  await choose('mode','自动')
  await toggle('高级按钮')
  await closeView()
  await page.$eval(grid,e=>{e.scrollTop=0})
  await visible(row(f.group))
  console.log('PASS keyboard and outside close, distinct editable status marker, deep scroll anchor across row changes')
}

async function checkGuide() {
  await page.click('[aria-label="如何使用"]')
  await visible('.project-guide-cards')
  await page.click('.project-guide-cards button:last-child')
  for(let step=1;step<6;step++) await click('.project-guide','下一步')
  await visible(trigger+'.project-guide-highlight')
  assert.equal(await page.$eval('.project-guide h3',e=>e.textContent),'调整甘特图视图')
  await click('.project-guide','下一步')
  await visible(trigger+'.project-guide-highlight')
  assert.equal(await page.$eval('.project-guide h3',e=>e.textContent),'保存个人布局')
  assert.match(await page.$eval('.project-guide',e=>e.innerText),/视图 → 常用布局/)
  await click('.project-guide','完成')
  await gone('.project-guide')
  console.log('PASS in-app guide points at view and layout controls')
}

async function checkFlat() {
  const flat=await api('/projects','POST',{name:'平铺任务 · 快捷新增',use_template:false,start_date:today,time_granularity:'day'})
  projects.push(flat.id)
  const state=()=>api('/tasks/'+flat.id+'?save_state=1')
  const before=await state()
  const root='[data-group-add=root]'
  await page.goto(base+'/projects/'+flat.id,{waitUntil:'networkidle2'})
  await visible(root)
  assert.equal(await count('[data-task-row]'),0)
  await page.click(root+' [data-add-kind=milestone]')
  await page.type(groupInput,'首个里程碑')
  await openView()
  await toggle('高级按钮')
  await closeView()
  assert.equal(await page.$eval(groupInput,e=>e.value),'首个里程碑')
  await page.focus(groupInput)
  await page.keyboard.press('Enter')
  await visible('[data-task-bar] polygon[data-link-body]')
  await gone(root)
  await openView()
  await toggle('高级按钮')
  await closeView()
  await page.click(root+' [data-add-kind=task]')
  await page.type(groupInput,'正式启动')
  await page.keyboard.press('Enter')
  await visible('[data-task-bar] [data-bar-background]')
  assert.deepEqual(await page.$$eval('[data-task-row] [data-col=name] span.truncate',els=>els.map(e=>e.textContent)),['首个里程碑','正式启动'])
  assert.equal(await count('[data-group-add]'),1)
  await page.click('button[title^="撤销"]:enabled')
  await frames()
  assert.equal(await count('[data-task-row]'),1)
  await page.click('button[title^="撤销"]:enabled')
  await gone('[data-task-row]')
  await visible(root)
  assert.equal(await page.$eval('[data-action=save-plan]',e=>e.disabled),true)
  assert.equal(writes.length,2)
  assert.deepEqual(await state(),before)
  console.log('PASS empty and flat project shortcuts, preserving open input, append order and undo')
}

async function checkTouch(f) {
  const size=async(width,height)=>{
    await page.setViewport({width,height,isMobile:true,hasTouch:true,deviceScaleFactor:2})
    await frames()
  }
  const fits=async selector=>{
    assert.ok(await page.$eval(selector,el=>{
      const b=el.getBoundingClientRect()
      return b.left>=0 && b.top>=0 && b.right<=innerWidth+1 && b.bottom<=innerHeight+1 &&
        el.scrollWidth<=el.clientWidth+1 && getComputedStyle(el).visibility==='visible'
    }),selector)
  }
  await size(390,844)
  await openProject(f)
  await visible('.gantt-schedule[data-mode=auto][data-row-height="44"]')
  await page.tap(trigger)
  await visible(menu)
  await fits(menu)
  await shot('12-phone')
  await page.tap(branch('mode'))
  await visible(sub+'[data-stack]')
  await fits(sub)
  await shot('13-phone-options')
  await page.tap(sub+' [data-back]')
  await gone(sub)
  await visible(menu)
  await page.tap(branch('mode'))
  await visible(sub)
  await page.tap(sub+' [aria-label="紧凑"]')
  await gone(sub)
  await visible('.gantt-schedule[data-row-height="26"]')
  await page.tap(trigger)
  await gone(menu)
  await size(320,568)
  await page.tap(trigger)
  await visible(menu)
  await fits(menu)
  await page.tap(branch('skin'))
  await visible(sub+'[data-stack]')
  await fits(sub)
  await page.tap(sub+' [aria-label="竖线"]')
  await visible('.gantt-schedule[data-skin=vertical]')
  await gone(sub)
  await page.tap(branch('markers'))
  await visible(sub+'[data-stack]')
  await fits(sub)
  await fits(sub+' [data-save-layout]')
  await page.tap(sub+' [data-back]')
  await gone(sub)
  await page.tap('[data-view-layouts]')
  await visible(layout)
  await fits(layout)
  await fits(layout+' [aria-label="关闭常用布局"]')
  await shot('14-layout-phone')
  await page.tap(layout+' [aria-label="关闭常用布局"]')
  await gone(layout)
  await size(667,320)
  await page.tap(trigger)
  await visible(menu)
  await fits(menu)
  await page.tap(branch('mode'))
  await visible(sub)
  await fits(sub)
  await page.tap(sub+' [aria-label="自动"]')
  await gone(sub)
  await visible('.gantt-schedule[data-mode=auto][data-row-height="44"]')
  await page.tap('[data-view-layouts]')
  await visible(layout)
  await fits(layout)
  await fits(layout+' [aria-label="返回视图"]')
  await page.tap(layout+' [aria-label="返回视图"]')
  await visible(menu)
  await page.tap(branch('markers'))
  await visible(sub)
  await fits(sub+' [data-save-layout]')
  await page.tap(sub+' [data-save-layout]')
  await visible(layout)
  await fits(layout+' input[aria-label="布局名称"]')
  await page.tap(layout+' [aria-label="关闭常用布局"]')
  await gone(layout)
  await page.setViewport({width:1480,height:770,deviceScaleFactor:2})
  assert.equal(writes.length,2)
  console.log('PASS mobile stacked choices/back, automatic touch size and scrollable landscape menu')
}
async function checkReadOnly(f) {
  const login='view_'+randomUUID().slice(0,8)
  const password=randomUUID()
  const viewer=await api('/users','POST',{username:login,email:login+'@example.invalid',password,role:'view'})
  try {
    await api('/users/projects','POST',{userId:viewer.id,projectId:f.id})
    const auth=await api('/auth/login','POST',{login,password})
    await page.setCookie({name:'token',value:auth.token,url:base})
    await openProject(f)
    await openView()
    const advanced=await findButton(menu,'高级按钮')
    assert.ok(await advanced.evaluate(el=>el.disabled))
    assert.equal(await count('[data-group-add]'),0)
    assert.equal(await count('[data-chart-avatars]'),0)
    await visible('.gantt-schedule[data-mode=auto][data-skin=grid]')
    await toggle('图表上的头像')
    await choose('skin','竖线')
    await closeView()
    await openSavedLayouts(page)
    assert.ok(await (await findButton(layout,'保存当前布局')).evaluate(el=>!el.disabled))
    await page.click(layout+' [aria-label="关闭常用布局"]')
    assert.ok(await count('[data-chart-avatars]')>0)
    assert.equal(await count('[data-group-add]'),0)
    assert.equal(writes.length,2)
    await page.setCookie({name:'token',value:token,url:base})
    await openProject(f)
    await visible('.gantt-schedule[data-skin=horizontal][data-mode=compact]')
    console.log('PASS read-only users personalize their own view without acquiring write controls')
  } finally { await api('/users','DELETE',{userId:viewer.id}) }
}

async function main() {
  assert.ok(process.env.WORKSPACE_TEST_PASSWORD,'Set the disposable local administrator password')
  token=(await api('/auth/login','POST',{login:process.env.WORKSPACE_TEST_USER||'admin',password:process.env.WORKSPACE_TEST_PASSWORD})).token
  const day=await fixture(true)
  const tracked=await fixture(false)
  const initial=await Promise.all([day.state(),tracked.state()])
  browser=await puppeteer.launch({headless:true})
  page=await browser.newPage()
  page.setDefaultTimeout(6500)
  page.on('pageerror',e=>errors.push(e.message))
  page.on('dialog',async e=>{errors.push(e.message());await e.dismiss()})
  page.on('request',req=>{
    const path=new URL(req.url()).pathname
    if(path.startsWith('/api/') && !['HEAD','OPTIONS','GET'].includes(req.method())) writes.push([req.method(),path])
  })
  await page.setCookie({name:'token',value:token,url:base})
  await page.setViewport({width:1480,height:770,deviceScaleFactor:2})
  await checkMenu(day)
  await checkCalendar(day)
  await checkWorkingDrag(day)
  await checkZoom(day)
  await checkGrid(day)
  await checkLayouts(day,tracked)
  await checkProjectCalendar(tracked)
  await checkBlocked(tracked)
  await checkNavigation(tracked)
  await checkGuide()
  await checkTouch(tracked)
  await checkReadOnly(day)
  await checkFlat()
  assert.deepEqual(errors,[])
  assert.deepEqual(await Promise.all([day.state(),tracked.state()]),initial)
  console.log('PASS persisted plans, tasks and dependencies are identical before and after view changes')
}
main().catch(async err=>{
  console.error(err,errors,writes)
  if(page) await shot('error').catch(()=>{})
  process.exitCode=1
}).finally(async()=>{
  if(browser) await browser.close()
  for(const id of projects) await api('/projects/'+id,'DELETE')
})
