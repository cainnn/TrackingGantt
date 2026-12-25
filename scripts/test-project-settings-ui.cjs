// Exercises project settings on a local test database with real browser and API requests.
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const puppeteer = require('puppeteer')
const XLSX = require('xlsx')

const base = process.argv[2] || 'http://127.0.0.1:3176'
assert.equal(new URL(base).hostname, '127.0.0.1', 'Use the isolated local test server')
const output = fs.mkdtempSync(path.join(os.tmpdir(), 'gantt-project-settings-'))
console.log('Output:', output)
const projects = [], errors = [], users = []
const save = '[data-action=save-plan]'
const settings = '.project-settings-dialog[open]'
const review = '[role=dialog][aria-label="变更审核"]'
const trigger = '.project-settings-trigger'
const nav = '.project-view-nav'
const field = name => settings+' [aria-label="'+name+'"]'
const setChoice = (label,value) => page.select(field(label),value)
const getChoice = label => page.$eval(field(label),el=>el.value)
const button = label => click(settings,label)
const checked = label => page.$eval(field(label),el=>el.checked)
const toggle = label => page.click(field(label))
const progress = () => page.$eval('[data-project-progress]',el=>el.innerText)
let page, browser, token
const frames = () => page.evaluate(() => new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))))
const visible = selector => page.waitForSelector(selector, {visible:true})
const gone = selector => page.waitForSelector(selector, {hidden:true})
const shot = async name => {
  await page.mouse.move(1,1)
  await frames()
  await page.screenshot({path:path.join(output, name+'.png')})
}
async function click(scope, label) {
  const button = await page.waitForFunction((scope, label) =>
    [...document.querySelectorAll(scope+' button')].find(el=>el.textContent.trim()===label && !el.disabled && el.getClientRects().length),
    {}, scope, label)
  await button.asElement().click()
}
async function api(route,method='GET',body,expected=200,revision,auth=token) {
  const res = await fetch(base+'/api'+route, {
    method, headers:{'Content-Type':'application/json','x-gantt-confirmed-save':'1',
      ...(revision && {'x-gantt-plan-revision':revision}), ...(auth && {Authorization:'Bearer '+auth})},
    body:body && JSON.stringify(body), signal:AbortSignal.timeout(30000),
  })
  const data = await res.json()
  if(expected>=400) assert.equal(res.status,expected,route+' '+(data.error||res.status))
  else assert.ok(res.ok && data.ok,route+' '+(data.error||res.status))
  return data.value
}

async function fixture(hourly=false) {
  const project = await api('/projects','POST',{
    name:hourly?'数据中心技改 · 联调工时':'网络扩容工程 · 实施计划',use_template:false,
    start_date:'2026-12-01',status_date:hourly?'2026-12-12T12:00':'2026-12-14',time_granularity:hourly?'hour':'day',progress_mode:hourly?'auto':'manual',
  })
  const id = project.id
  projects.push(id)
  const rows = []
  const add = (name,start,end,days,percent=0,assignee=null,auto=true) => {
    const row = {id:randomUUID(),name,assignee,task_code:String(rows.length+1),parent_id:null,order_index:rows.length,
      start_date:start,end_date:end,duration:days*1440,duration_unit:hourly?'hour':'day',
      percent_done:percent,auto_schedule:auto,is_milestone:false}
    rows.push(row)
    return row.id
  }
  const task = hourly
    ? add('交换机上架','2026-12-11T16:00','2026-12-11T21:00',5/24)
    : add('设备上架','2026-12-11','2026-12-13',2,0,'现场工程师')
  if(!hourly) {
    add('配套采购申请','2026-12-01','2026-12-05',4,100)
    add('站点勘察','2026-12-07','2026-12-08',1,0,null,false)
    add('光纤接续','2026-12-09','2026-12-10',1)
  }
  await api('/tasks/'+id,'POST',rows)
  const url = '/projects/'+id
  const workspace = url+'/workspace'
  const state = () => api('/tasks/'+id+'?save_state=1')
  if(!hourly) {
    const initial = await api(workspace)
    const assigned = await api(workspace,'PATCH',{revision:initial.revision,action:'resources',
      resources:[{name:'现场工程师',hoursPerDay:5,workdays:[1,2,3,4,5,6]}]})
    const effort = await api(workspace,'PATCH',{revision:assigned.revision,action:'task',taskId:task,patch:{effortHours:15}})
    await api(workspace,'PATCH',{revision:effort.revision,action:'task',taskId:task,patch:{budgetCents:10}},409)
  }
  return {url,id,workspace,task,state,rows}
}
async function open(f) {
  await page.setViewport({width:1480,height:770})
  await page.goto(base+f.url,{waitUntil:'networkidle2'})
  await visible('[data-task-row="'+f.task+'"]')
  await visible(trigger)
  await frames()
}
async function panel(mobile=false) {
  if(mobile) {
    const more = '[aria-label="更多项目操作"]'
    await page.click('button'+more)
    await click('[role=menu]'+more,'项目设置')
  } else await page.click(trigger)
  await visible(settings)
  await frames()
  const {right,top,bottom,overflow} = await page.$eval(settings,el=>{
    const rect=el.getBoundingClientRect()
    return {right:innerWidth-rect.right,top:rect.top,bottom:innerHeight-rect.bottom,overflow:el.scrollWidth-el.clientWidth}
  })
  assert.ok(Math.abs(right)<2 && top>=0 && bottom>=-1 && overflow<=1,JSON.stringify({right,top,bottom,overflow}))
}
async function apply() {
  await button('应用到草稿')
  await gone(settings)
  await frames()
  await visible(save+':enabled')
}
async function commit(name) {
  await page.click(save)
  await visible(review)
  assert.match(await page.$eval(review,el=>el.innerText),/原设置[\s\S]*新设置/)
  if(name) {
    const combined = await page.$eval(review,el=>el.innerText.replace(/\s+/g,''))
    assert.match(combined,/共2项变更/)
    assert.match(combined,/48小时→0\.4周/)
    assert.doesNotMatch(combined,/限制类型|停用状态|项目边界|汇总显示/)
    await shot(name)
  }
  await click(review,'确认并保存')
  await gone(review)
  await visible(save+'[aria-label="保存"]:disabled')
  await frames()
  assert.deepEqual(errors,[])
}
async function week(exceptions=true) {
  await button('更改工作周')
  await button('周一至周五')
  await setChoice('开始时间','9')
  await setChoice('结束时间','18')
  await page.click(settings+' .week-break input')
  await setChoice('休息开始','12')
  await setChoice('休息结束','13')
  assert.match(await page.$eval(settings,el=>el.innerText),/每天 8 小时，每周 40 小时/)
  if(exceptions) {
    const addDate = async (num,date) => {
      await button('＋ 添加特殊日期')
      await page.$eval(field('特殊日期 '+num),(el,d)=>{
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,d)
        el.dispatchEvent(new Event('input',{bubbles:true}))
        el.dispatchEvent(new Event('change',{bubbles:true}))
      },date)
    }
    await addDate(1,'2026-12-25')
    await addDate(2,'2026-12-25')
    await visible(settings+' footer [role=alert]')
    assert.equal(await page.$eval(settings+' [type=submit]',el=>el.disabled),true)
    await page.click(field('删除特殊日期 2'))
    await gone(settings+' footer [role=alert]')
    await shot('03-work-week')
  }
  await button('确认工作周')
  await visible(field('自动调度'))
}

async function checkMain(f) {
  await open(f)
  const before = await f.state()
  assert.equal(before.projectSettings,null)
  assert.equal(await progress(),'50%')
  await panel()
  await page.click(field('项目设置帮助'))
  await visible('.settings-help-content')
  await page.keyboard.press('Escape')
  await visible(field('资源日历'))
  await setChoice('工作负载计算','estimate')
  await toggle('资源日历')
  assert.equal(await checked('资源日历'),true)
  await setChoice('工作负载计算','duration')
  assert.equal(await checked('资源日历'),false)
  assert.equal(await page.$eval(field('资源日历'),el=>el.disabled),true)
  await button('取消')
  await gone(settings)
  assert.equal((await f.state()).revision,before.revision)
  await panel()
  assert.equal(await getChoice('工作负载计算'),'both')
  await toggle('自动调度')
  await toggle('自动预算计算')
  await setChoice('工作负载计算','duration')
  await apply()
  assert.equal((await f.state()).revision,before.revision)
  await page.click('button[title^="撤销"]:enabled')
  await visible(save+'[aria-label="保存"]:disabled')
  await panel()
  assert.equal(await checked('自动调度'),true)
  assert.equal(await getChoice('工作负载计算'),'both')
  await page.keyboard.press('Escape')
  await gone(settings)
  await page.click('button[title^="重做"]:enabled')
  await visible(save+':enabled')
  await commit()
  const saved = await f.state()
  assert.notEqual(saved.revision,before.revision)
  assert.deepEqual(saved.tasks,before.tasks,'settings alone must never rewrite tasks')
  assert.equal(saved.projectSettings.autoSchedule,false)
  assert.equal(saved.projectSettings.autoBudget,false)
  assert.equal(saved.projectSettings.workloadMode,'duration')
  await api(f.url,'PUT',{project_settings:null},428)
  await api(f.url,'PUT',{project_settings:null},409,before.revision)
  await api(f.url,'PUT',{project_settings:{...saved.projectSettings,resourceCalendar:true}},400,saved.revision)
  assert.equal((await f.state()).revision,saved.revision)
  await open(f)
  await panel()
  assert.equal(await checked('自动预算计算'),false)
  assert.equal(await getChoice('工作负载计算'),'duration')
  assert.equal(await page.$('[data-grid-date="2026-12-12"][data-rest-day]'),null)
  await shot('01-settings')
  await page.screenshot({path:path.join(output,'00-panel.png'),clip:{x:1480-346,y:0,width:346,height:667}})
  await page.keyboard.press('Escape')
  await gone(settings)
  console.log('PASS project switches, cancel, undo/redo, refresh, invalid settings, missing and stale revisions')
}
async function checkBudget(f) {
  await click(nav,'列表')
  const cell = '[data-list-task="'+f.task+'"] [data-column=budget]'
  const input = cell+' input'
  await visible(cell+' button:enabled')
  await page.click(cell+' button')
  await page.type(input,'-1')
  await page.keyboard.press('Enter')
  await visible(cell+' [role=alert]')
  await page.keyboard.press('Escape')
  await visible(cell+' button:enabled')
  await page.click(cell+' button')
  await page.type(input,'1680.25')
  await page.keyboard.press('Enter')
  await page.waitForFunction(sel=>document.querySelector(sel+' button')?.innerText.includes('1,680.25'),{},cell)
  assert.equal((await api(f.workspace)).taskMeta[f.task].budgetCents,168025)
  await shot('02-budget')
  await click(nav,'甘特图')
  await visible('[data-task-row="'+f.task+'"]')
  console.log('PASS manual budget input, invalid amount, cancel, exact cents and server verification')
}
async function checkReports(f) {
  const metrics = await api('/workspace/dashboard?project='+f.id)
  assert.equal(metrics.costs[f.task],168025)
  await click(nav,'仪表盘')
  await page.waitForFunction(()=>document.querySelector('.metrics-resources strong')?.innerText.includes('1,680.25'))
  await shot('12-dashboard')
  await page.goto(base+'/dashboard?view=reports',{waitUntil:'networkidle2'})
  await visible('.report-details')
  const filter = '.team-overview > .resource-tools label select'
  await page.waitForFunction((s,id)=>[...document.querySelector(s).options].some(o=>o.value===id),{},filter,f.id)
  const loaded=page.waitForResponse(r=>r.url().includes('/workspace/overview?view=reports&project='+f.id))
  await page.select(filter,f.id)
  assert.equal((await loaded).status(),200)
  await click('.report-details','预算分析')
  await page.waitForFunction(()=>document.querySelector('.report-details tbody')?.innerText.includes('1680.25'))
  const row = await page.$$eval('.report-details tbody tr',rows=>rows.map(r=>[...r.cells].map(c=>c.innerText)))
  assert.deepEqual(row,[['网络扩容工程 · 实施计划','设备上架','—','手动预算','—','1680.25']])
  assert.match(await page.$eval('.team-overview > table',el=>el.innerText),/1680\.25 元/)
  await shot('13-reports')
  const file=path.join(output,'预算分析.xlsx')
  await browser.defaultBrowserContext().setDownloadBehavior({policy:'allow',downloadPath:output})
  await click('.report-details','导出 Excel')
  for(let i=0;i<120&&!fs.existsSync(file);i++) await new Promise(done=>setTimeout(done,100))
  const book=XLSX.readFile(file)
  const rows=XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]],{header:1})
  assert.equal(rows[1].at(-1),1680.25)
  assert.equal(rows.length,2)
  await open(f)
  console.log('PASS matching manual budget on project dashboard, reports, detail table, total and downloaded Excel sheet')
}

async function checkWeek(f) {
  const old = await f.state()
  await panel()
  await week()
  await toggle('自动调度')
  await setChoice('进度','count')
  await setChoice('持续时间步长','week')
  await button('核对排期')
  await visible('.settings-review')
  assert.match(await page.$eval('.settings-review',el=>el.innerText),/设备上架/)
  await shot('04-schedule')
  await apply()
  assert.equal((await f.state()).revision,old.revision)
  assert.equal(await progress(),'25%')
  await page.click('button[title^="撤销"]:enabled')
  await visible(save+'[aria-label="保存"]:disabled')
  assert.equal(await progress(),'50%')
  await page.click('button[title^="重做"]:enabled')
  await commit('05-plan-version')
  const current = await f.state()
  assert.equal(current.projectSettings.durationStep,'week')
  assert.equal(current.projectSettings.progressWeight,'count')
  assert.deepEqual(current.projectSettings.calendar,{weekdays:[1,2,3,4,5],startHour:9,endHour:18,
    breakStart:12,breakEnd:13,exceptions:[{date:'2026-12-25',working:false}]})
  assert.equal(current.tasks.find(t=>t.id===f.task).end_date.slice(0,10),'2026-12-15')
  assert.equal(current.tasks[2].end_date,old.tasks[2].end_date)
  await open(f)
  assert.equal(await progress(),'25%')
  const all = await api('/projects')
  const card = all.find(p=>p.id===f.id)
  assert.equal(card.project_settings.progressWeight,'count')
  assert.equal(card.progress,25)
  await visible('[data-grid-date="2026-12-12"][data-rest-day]')
  assert.equal(await page.$('[data-grid-date="2026-12-11"][data-rest-day]'),null)
  await click(nav,'日历')
  await visible('.calendar-cell[data-rest-day][aria-label^="2026-12-25"]')
  await click(nav,'甘特图')
  await visible(trigger)
  console.log('PASS week, break, special dates, schedule review, undo, task count progress, reload and project card')
}
async function checkExport() {
  const folder = fs.mkdtempSync(path.join(output,'working-duration-'))
  await browser.defaultBrowserContext().setDownloadBehavior({policy:'allow',downloadPath:folder})
  const dialog = 'dialog[aria-label="导出甘特图"][open]'
  await page.click('.chart-export-button')
  await visible(dialog)
  await page.click(dialog+' input[value=all]')
  await page.select(dialog+' select','xlsx')
  await page.click('[data-action=download-plan]')
  await gone(dialog)
  const filename=()=>fs.readdirSync(folder).find(name=>name.endsWith('.xlsx'))
  for(let i=0;i<160&&!filename();i++)await new Promise(done=>setTimeout(done,100))
  const file=path.join(folder,filename())
  const book=XLSX.readFile(file)
  for(const name of ['任务','现场工程师']) {
    const rows=XLSX.utils.sheet_to_json(book.Sheets[name])
    const row=rows.find(task=>task['任务名称']==='设备上架')
    assert.equal(row['工期(天)'],4)
    assert.equal(row['工期(周，按工作日历)'],0.4)
  }
  fs.copyFileSync(file,path.join(output,'工作周排期.xlsx'))
  console.log('PASS chart Excel download preserves elapsed days and includes working weeks on task and assignee sheets')
}

async function checkResource(f) {
  await panel()
  await setChoice('工作负载计算','estimate')
  await toggle('自动预算计算')
  await button('核对排期')
  await apply()
  await commit()
  const estimate = await f.state()
  assert.equal(estimate.tasks[0].end_date.slice(0,10),'2026-12-16')
  assert.equal(estimate.projectSettings.workloadMode,'estimate')
  await panel()
  await toggle('资源日历')
  await shot('06-resource-calendar')
  await button('核对排期')
  await apply()
  await commit()
  const resource = await f.state()
  assert.ok(resource.projectSettings.resourceCalendar)
  assert.equal(resource.tasks[0].end_date.slice(0,10),'2026-12-15')
  const ws = await api(f.workspace)
  assert.equal(ws.taskMeta[f.task].budgetCents,168025)
  assert.equal(ws.taskMeta[f.task].effortHours,15)
  await api(f.workspace,'PATCH',{revision:ws.revision,action:'task',taskId:f.task,patch:{budgetCents:5}},409)
  await click(nav,'列表')
  const cell = '[data-list-task="'+f.task+'"] [data-column=budget]'
  await visible(cell+' span[title]')
  assert.equal(await page.$(cell+' button'),null)
  await click(nav,'甘特图')
  const copy = await api('/projects','POST',{name:'项目设置复制验证',copy_from:f.id})
  projects.push(copy.id)
  assert.deepEqual((await api('/tasks/'+copy.id+'?save_state=1')).projectSettings,resource.projectSettings)
  console.log('PASS 15 hours at 5 h/day with project and personal calendars, automatic budget, retained manual value and copy')
}

async function checkMobile(f) {
  await open(f)
  for (const width of [390,320,430]) {
    await page.setViewport({width,height:width===320?568:844,isMobile:true,hasTouch:true})
    await frames()
    await panel(true)
    if(width===390)await shot('07-mobile')
    await button('更改工作周')
    await visible(field('开始时间'))
    const size = await page.$eval(settings,el=>[...el.querySelectorAll('form,.settings-scroll,footer')].map(c=>c.scrollWidth-c.clientWidth))
    assert.ok(size.every(n=>n<=1),'phone overflow '+width+' '+size)
    await button('取消')
    await visible(field('自动调度'))
    await toggle('自动调度')
    await button('取消')
    await gone(settings)
  }
  await page.setViewport({width:1480,height:770,isMobile:false,hasTouch:false})
  console.log('PASS 320, 390 and 430 px phones, scrolling, work week and cancel')
}
async function checkHourly(f) {
  await open(f)
  await panel()
  assert.equal(await getChoice('持续时间步长'),'hour')
  await week(false)
  await button('核对排期')
  await shot('08-hourly')
  await apply()
  await commit()
  const {tasks} = await f.state()
  assert.match(tasks[0].start_date,/^2026-12-11T16:00/)
  assert.match(tasks[0].end_date,/^2026-12-14T12:00/)
  assert.equal(await progress(),'40%')
  assert.equal((await api('/projects')).find(p=>p.id===f.id).progress,40)
  await open(f)
  assert.equal(await progress(),'40%')
  console.log('PASS five working hours from Friday 16:00 until Monday noon')
}


async function checkEstimates(f) {
  await open(f)
  const editor = '.task-editor'
  const startName = editor+' [aria-label="任务名称"]'
  const estimates = editor+' [aria-label="预计小时数"]'
  await page.click('[data-task-cell="'+f.task+'"][data-col=name]')
  await page.click('button[title="编辑任务"]')
  await visible(startName)
  await page.click(startName)
  await page.keyboard.press('End')
  await page.type(startName,'复核')
  await page.click(editor+' [aria-label="修改估算工时"]')
  await page.click(estimates,{clickCount:3})
  await page.keyboard.press('Backspace')
  await page.type(estimates,'20')
  await page.click(editor+' [aria-label="保存估算工时"]')
  await visible(editor+' [aria-label="修改估算工时"]')
  await visible(save+':enabled')
  assert.equal(await page.$eval(startName,el=>el.value),'设备上架复核')
  assert.equal(await page.$eval('#task-duration',el=>el.getAttribute('aria-label')),'工期（周）')
  assert.equal(await page.$eval('#task-duration',el=>el.value),'0.6')
  assert.equal((await f.state()).tasks[0].end_date.slice(0,10),'2026-12-15')
  assert.equal((await api(f.workspace)).taskMeta[f.task].effortHours,20)
  await shot('09-effort')
  await click(editor,'取消')
  await gone(editor)
  await page.click(save)
  await visible(review)
  await click(review,'确认并保存')
  await gone(review)
  await visible(save+'[aria-label="保存"]:disabled')
  const saved = await f.state()
  assert.equal(saved.tasks[0].name,'设备上架')
  assert.equal(saved.tasks[0].end_date.slice(0,10),'2026-12-16')
  await click(nav,'工作负载')
  await visible('.load-table')
  await page.$eval('[aria-label="工作负载起始日期"]',el=>{
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,'2026-12-10')
    el.dispatchEvent(new Event('input',{bubbles:true}))
    el.dispatchEvent(new Event('change',{bubbles:true}))
  })
  await page.waitForFunction(()=>document.querySelector('.load-table').innerText.includes('现场工程师'))
  await frames()
  await page.select('[aria-label="负载统计方式"]','hours')
  const hours = await page.$$eval('.load-table tbody tr',rows=>[...rows.find(t=>t.innerText.includes('现场工程师'))
    .querySelectorAll('td button')].map(el=>el.textContent.trim()))
  assert.deepEqual(hours.slice(0,7),['—','5.0h','5.0h','—','5.0h','5.0h','—'])
  await shot('10-workload')
  console.log('PASS immediate resource effort update in open editor, unsaved name remains, derived dates saved separately')
}

async function checkVersions(f) {
  const path = '/versions/'+f.id
  const snapshots = (await api(path+'?list=1')).filter(row=>!row.is_autosave)
  assert.ok(snapshots.length>=4)
  const oldest = snapshots.at(-1).id
  const {snapshot} = await api(path+'?id='+oldest)
  assert.equal(snapshot.project_settings.autoSchedule,false)
  assert.equal(snapshot.project_settings.workloadMode,'duration')
  const current = await f.state()
  const username = 'settings_'+randomUUID().slice(0,10)
  const password = randomUUID()
  const user = await api('/users','POST',{username,email:username+'@example.invalid',password,role:'admin'})
  users.push(user.id)
  const member = (await api('/auth/login','POST',{login:username,password},200,null,null)).token
  const grant = {project:f.id,action:'grant',members:[user.id],access:'edit',projectManager:false}
  await api('/team-directory','POST',grant)
  const edit = {project_settings:snapshot.project_settings}
  await api(f.url,'PUT',edit,403,current.revision,member)
  await api(path+'/restore','POST',{id:oldest},403,null,member)
  assert.equal((await f.state()).revision,current.revision)
  await page.setCookie({name:'token',value:member,url:base})
  await open(f)
  await panel()
  assert.equal(await page.$eval(field('自动调度'),el=>el.matches(':disabled')),true)
  await page.keyboard.press('Escape')
  await gone(settings)
  await api('/team-directory','POST',{...grant,projectManager:true})
  await api(path+'/restore','POST',{id:oldest},200,null,member)
  const restored = await f.state()
  assert.deepEqual(restored.projectSettings,snapshot.project_settings)
  assert.equal(restored.tasks[0].end_date.slice(0,10),'2026-12-13')
  assert.equal((await api(f.workspace)).taskMeta[f.task].budgetCents,168025)
  await page.setCookie({name:'token',value:token,url:base})
  console.log('PASS regular editor denied in UI and API, manager restores frozen settings and dates, manual budget still available')
}

async function checkFrozen(f) {
  await page.click('[data-action=status-versions]')
  for (const action of ['preview-status-version','save-status-version']) {
    const control=await visible('[data-action="'+action+'"]:enabled')
    await control.click()
  }
  await visible('[data-action=view-status-gantt]')
  await page.keyboard.press('Escape')
  await gone('[data-status-versions][open]')
  const endpoint=f.url+'/status-versions'
  const [version]=await api(endpoint)
  const {snapshot}=await api(endpoint+'?id='+version.id)
  const current=await f.state()
  assert.deepEqual(snapshot.projectSettings,current.projectSettings)
  assert.equal(snapshot.records.find(t=>t.taskId===f.task).percent,40)
  await api(f.url,'PUT',{project_settings:{...current.projectSettings,durationStep:'month',autoSchedule:false}},200,current.revision)
  await open(f)
  await page.click('[data-action=status-versions]')
  await click('[data-status-versions]','已存版本')
  await visible('[data-status-version="1"] button')
  await page.click('[data-status-version="1"] button')
  await visible('[data-action=view-status-gantt]')
  await page.click('[data-action=view-status-gantt]')
  await visible('[data-status-review]')
  await panel()
  assert.equal(await getChoice('持续时间步长'),'hour')
  assert.equal(await checked('自动调度'),true)
  assert.equal(await page.$eval(field('持续时间步长'),el=>el.matches(':disabled')),true)
  await shot('11-readonly')
  await page.keyboard.press('Escape')
  await gone(settings)
  await page.click('[data-status-review] button')
  await gone('[data-status-review]')
  await panel()
  assert.equal(await getChoice('持续时间步长'),'month')
  assert.equal(await checked('自动调度'),false)
  await page.keyboard.press('Escape')
  await gone(settings)
  console.log('PASS status snapshot retains original calendar, hour step and read-only progress, current plan uses month')
}

async function main() {
  assert.ok(process.env.WORKSPACE_TEST_PASSWORD,'Set the local test administrator password')
  token=(await api('/auth/login','POST',{login:process.env.WORKSPACE_TEST_USER||'admin',password:process.env.WORKSPACE_TEST_PASSWORD})).token
  const day = await fixture()
  browser=await puppeteer.launch({headless:true})
  page=await browser.newPage()
  page.setDefaultTimeout(8000)
  page.on('pageerror',e=>errors.push(e.message))
  page.on('dialog',async d=>{errors.push(d.message());await d.dismiss()})
  await page.setCookie({name:'token',value:token,url:base})
  await checkMain(day)
  await checkBudget(day)
  await checkReports(day)
  await checkWeek(day)
  await checkExport()
  await checkResource(day)
  await checkEstimates(day)
  await checkMobile(day)
  await checkVersions(day)
  const hourly = await fixture(true)
  await checkHourly(hourly)
  await checkFrozen(hourly)
  assert.deepEqual(errors,[])
}
main().catch(async err=>{
  console.error(err,errors)
  if(page) {
    console.error(await page.evaluate(()=>document.body.innerText.slice(-360)).catch(()=>{}))
    await shot('error').catch(()=>{})
  }
  process.exitCode=1
}).finally(async()=>{
  if(browser)await browser.close()
  for (const id of projects.reverse()) await api('/projects/'+id,'DELETE')
  for (const userId of users.reverse()) await api('/users','DELETE',{userId})
})
