const { openSavedLayouts } = require('./view-menu-ui.cjs')
const assert = require('node:assert/strict')
const puppeteer = require('puppeteer')

const base = new URL(process.argv[2] || 'http://127.0.0.1:3171')
assert.ok(['127.0.0.1', 'localhost'].includes(base.hostname), 'Use a local test instance')
const password = process.env.WORKSPACE_TEST_PASSWORD
assert.ok(password, 'Set WORKSPACE_TEST_PASSWORD to the local test administrator password')
const login = process.env.WORKSPACE_TEST_USER || 'admin'
let token, project, browser
async function api(path, data, method = data ? 'POST' : 'GET') {
  const response = await fetch(new URL('/api'+path,base), {method,
    headers: {'Content-Type':'application/json', ...(token ? {Authorization:'Bearer '+token} : {})},
    body: data ? JSON.stringify(data) : undefined})
  assert.ok(response.headers.get('content-type')?.includes('json'), path+' returned '+response.status)
  const result = await response.json()
  assert.ok(response.ok && result.ok, path+' '+(result.error || response.status))
  return result.value
}

async function main() {
  token = (await api('/auth/login',{login,password})).token
  project = (await api('/projects',{name:'连接点验收 '+Date.now()})).id
  const ids = []
  for (let i=0; i<5; i++) {
    const name = '拖线任务 '+i
    const date = new Date(); date.setDate(date.getDate()-9)
    const start = date.toISOString().slice(0,10)
    date.setDate(date.getDate()+2)
    const tasks = await api('/tasks/'+project,{name,start_date:start,end_date:date.toISOString().slice(0,10),duration:2880,
      order_index:i,auto_schedule:false,assignee:i===0?'旧人员':null})
    ids.push(tasks.find(t=>t.name===name).id)
  }
  browser = await puppeteer.launch({headless:true,args:['--no-sandbox']})
  const page = await browser.newPage()
  page.setDefaultTimeout(9000)
  const errors = []
  page.on('pageerror',e=>errors.push(e.message))
  page.on('dialog',async d=>{console.error('Dialog:',d.message());await d.accept()})
  await page.setViewport({width:1560,height:1020})
  await page.goto(new URL('/login',base).href)
  await page.type('input[type=text]',login);await page.type('input[type=password]',password)
  await page.click('button[type=submit]')
  await page.waitForSelector(`.project-card a[href="/projects/${project}"]`,{visible:true})
  assert.equal(new URL(page.url()).pathname,'/dashboard')
  const legacyColumns = ['assigned', 'start', 'end', 'duration', 'succ']
  const legacyView = {id:'old-layout', name:'旧工程布局', search:'', columns:legacyColumns,
    indicators:{deadlineDate:true,constraintDate:true}, colW:28, critical:false,
    chart:{expanded:{},filters:{},sortCol:null,sortDir:null,widths:{},nameWidth:360,panelWidth:850,
      panelCollapsed:false,rightCollapsed:true,centerTime:Date.now(),scrollTop:0}}
  const preferences = '/projects/'+project+'/view-preferences'
  await api(preferences,{revision:0,currentView:legacyView,views:[legacyView]},'PUT')
  await page.evaluate((project,cols)=>{
    for (const version of [2,3]) localStorage.setItem('gantt-cols-v'+version+'-'+project,JSON.stringify(cols))
  },project,legacyColumns)
  await page.goto(new URL('/projects/'+project,base).href)
  const bar = id => '[data-task-bar="'+id+'"]'
  const body = id => bar(id)+' [data-link-body]'
  const handle = (id,end) => bar(id)+' [data-link-end="'+end+'"] circle'
  const point = async sel => {
    const e = await page.waitForSelector(sel,{visible:true})
    const r = await e.boundingBox()
    return {x:r.x+r.width/2,y:r.y+r.height/2}
  }
  async function button(label, scope='body') {
    const buttons = await page.$$(scope+' button')
    for (const el of buttons) {
      if (await el.evaluate((e,s)=>e.textContent.trim()===s && e.getClientRects().length>0,label)) {
        await el.click(); return
      }
    }
    throw Error('Missing button '+label)
  }
  await page.waitForSelector(body(ids[0]))
  assert.equal(await page.$('[aria-label="计划状态"]'),null)
  const visibleFields = () => page.$$eval('[data-task-cell][data-col]', cells =>
    [...new Set(cells.filter(e => e.getBoundingClientRect().width > 0).map(e => e.dataset.col))])
  assert.deepEqual(await visibleFields(), ['name'], 'old browser and server layouts must open with only the task name')
  assert.equal((await api(preferences)).views[0].columns.length, legacyColumns.length)
  const slider = '[aria-label="时间轴缩放"]'
  const chartWidth = n => page.waitForFunction(width => document.querySelector('[data-timeline-scroll]')?.dataset.colWidth === String(width), {}, n)
  await page.click('[aria-label="放大时间轴"]'); await chartWidth(56)
  await page.click('[aria-label="缩小时间轴"]'); await chartWidth(28)
  await page.focus(slider); await page.keyboard.press('End'); await chartWidth(1440)
  assert.equal(await page.$eval(slider,e=>e.getAttribute('aria-valuetext')), '小时')
  await page.keyboard.press('Home'); await chartWidth(0.25)
  assert.equal(await page.$eval('[aria-label="缩小时间轴"]', e=>e.disabled), true)
  for(const width of [1,3,7,14,28]) {
    await page.keyboard.press('ArrowRight')
    await chartWidth(width)
  }
  assert.equal(await page.$eval(slider,e=>e.getAttribute('aria-valuetext')), '天')

  for(const [width,height] of [[1560,1020],[960,540],[390,750]]) {
    await page.setViewport({width,height})
    await page.click('[aria-controls="workspace-filter-panel"]')
    await page.waitForSelector('#workspace-filter-panel',{visible:true})
    const box=await page.$eval('#workspace-filter-panel',e=>{
      const r=e.getBoundingClientRect()
      return {x:r.left, y:r.top, right:r.right, bottom:r.bottom, main:document.querySelector('main').getBoundingClientRect().left}
    })
    assert.ok(box.x>=Math.max(0,box.main)-1 && box.y>=0 && box.right<=width+1 && box.bottom<=height+1, JSON.stringify(box))
    await button('自定义日期','#workspace-filter-panel')
    await page.waitForSelector('#workspace-filter-panel input[aria-label="筛选起始日期"]',{visible:true})
    await button('取消','#workspace-filter-panel')
    await button('完成','#workspace-filter-panel')
    await page.waitForSelector('#workspace-filter-panel',{hidden:true})
  }
  console.log('PASS filter and nested date controls at three viewport sizes')
  await page.setViewport({width:1560,height:1020})
  await page.click('[aria-label="添加或隐藏任务列"]')
  const labels=await page.$$eval('.task-column-menu label',els=>els.map(e=>e.textContent.trim()))
  assert.ok(labels.includes('分配') && !labels.includes('责任人'))
  const allocationLabel=(await page.$$('.task-column-menu label'))[labels.indexOf('分配')]
  await allocationLabel.click();await page.click('[aria-label="关闭任务显示列"]')
  await page.reload()
  await page.waitForSelector(body(ids[0]))
  assert.deepEqual(await visibleFields(), ['name','assigned'], 'explicit + selection survives a refresh with an old server layout')
  const cell='[data-task-cell="'+ids[0]+'"][data-col="assigned"] button'
  assert.match(await page.$eval(cell,e=>e.textContent),/旧人员/)
  await page.click(cell)
  await page.waitForSelector('.allocation-person input[type=checkbox]')
  await page.click('.allocation-person input[type=checkbox]')
  const assigned = await page.$eval('.allocation-person input:checked', el => el.closest('label').textContent)
  await page.click('.allocation-picker [type=submit]')
  await page.waitForSelector('.allocation-picker',{hidden:true})
  await button('列表','.project-view-nav')
  // The inactive Gantt view stays mounted. Verify the exact task in List,
  // independent of the list's status grouping and sort order.
  const listAssignee = '[data-list-task="'+ids[0]+'"] button[title^="分配人员"]'
  await page.waitForSelector(listAssignee, { visible:true })
  await page.click(listAssignee)
  await page.waitForSelector('.allocation-person input:checked')
  assert.equal(await page.$eval('.allocation-person input:checked', el => el.closest('label').textContent), assigned)
  await page.click('[aria-label="关闭分配面板"]')
  await button('甘特图','.project-view-nav')
  console.log('PASS shared allocation column and persisted member selection')

  async function dragLink(source,from,dest,to,cancel=false) {
    const first=await page.waitForSelector(body(source),{visible:true});await first.scrollIntoView();await first.click()
    await page.mouse.move(20,20)
    assert.equal((await page.$$(bar(source)+' [data-link-end]')).length,2)
    const a=await point(handle(source,from)), target=await point(body(dest))
    await page.mouse.move(a.x,a.y);await page.mouse.down()
    await page.mouse.move(target.x,target.y,{steps:7})
    const b=await point(handle(dest,to))
    await page.mouse.move(b.x,b.y,{steps:3})
    await page.waitForSelector('.task-link-preview',{visible:true})
    if(cancel) await page.keyboard.press('Escape')
    await page.mouse.up()
  }
  await dragLink(ids[0],'finish',ids[1],'start',true)
  assert.equal((await page.$$('[data-dependency-id]')).length,0)
  for (const [i,from,to] of [[1,'start','start'],[2,'start','finish'],[3,'finish','start'],[4,'finish','finish']]) {
    await dragLink(ids[0],from,ids[i],to)
    await page.waitForFunction(n=>document.querySelectorAll('[data-dependency-id]').length===n,{},i)
  }
  await page.click('button[title^="撤销"]')
  await page.waitForFunction(()=>document.querySelectorAll('[data-dependency-id]').length===3)
  await page.click('button[title^="重做"]')
  await page.waitForFunction(()=>document.querySelectorAll('[data-dependency-id]').length===4)
  await dragLink(ids[1],'finish',ids[0],'start')
  await page.waitForFunction(()=>document.querySelector('[role="alert"]')?.textContent.includes('循环依赖'))
  assert.equal((await api('/tasks/'+project)).dependencies.length,0)
  await page.click('[data-action="save-plan"]')
  await button('确认并保存')
  await page.waitForFunction(()=>document.querySelector('[data-action="save-plan"]')?.disabled,{timeout:20000})
  await page.waitForFunction(()=>!document.querySelector('[data-action="save-plan"]')?.textContent.includes('保存中'),{timeout:20000})
  const edges=(await api('/tasks/'+project)).dependencies
  for(let i=1;i<=4;i++) assert.equal(edges.find(e=>e.from_task_id===ids[0]&&e.to_task_id===ids[i])?.type,i-1)
  const history=await api('/versions/'+project+'?list=1')
  assert.equal(history.length,1)
  assert.equal((await api('/versions/'+project+'?id='+history[0].id)).snapshot.dependencies.length,4)
  await page.reload()
  await page.waitForFunction(()=>document.querySelectorAll('[data-dependency-id]').length===4)
  // Old stable projects use the same optional-reason save path. Saving a
  // second change on the same tracking date updates that dated snapshot.
  await api('/projects/'+project,{planning_status:'stable',status_date:'2026-03-04'},'PUT')
  await page.reload()
  await page.waitForSelector(body(ids[0]))
  async function rename(name) {
    const taskName = '[data-task-cell="'+ids[0]+'"][data-col="name"]'
    const cell = await page.waitForSelector(taskName)
    await cell.click({clickCount:2})
    const input = await page.waitForSelector(taskName+' input')
    await input.click({clickCount:3})
    await page.keyboard.type(name); await page.keyboard.press('Enter')
    await page.waitForFunction(()=>!document.querySelector('[data-action="save-plan"]').disabled)
    await page.click('[data-action="save-plan"]')
    await button('确认并保存')
    await page.waitForFunction(()=>{const b=document.querySelector('[data-action="save-plan"]');return b?.disabled && !b.textContent.includes('保存中')},{timeout:20000})
  }
  await rename('Stable one')
  await rename('Stable two')
  const dated=(await api('/versions/'+project+'?list=1')).filter(v=>v.status_date?.startsWith('2026-03-04'))
  assert.equal(dated.length,1)
  const snapshot=(await api('/versions/'+project+'?id='+dated[0].id)).snapshot
  assert.equal(snapshot.tasks.find(t=>t.id===ids[0]).name,'Stable two')
  await openSavedLayouts(page)
  const activation = page.waitForResponse(r => r.url().endsWith('/view-preferences') && r.request().method() === 'PUT')
  await button('应用布局')
  assert.ok((await activation).ok())
  await page.reload()
  await page.waitForSelector(body(ids[0]))
  assert.deepEqual((await visibleFields()).sort(), ['name',...legacyColumns].sort(), 'explicitly restored named layout')
  await page.click('[aria-label="添加或隐藏任务列"]')
  await button('仅显示任务名称','.task-column-menu')
  await page.reload()
  await page.waitForSelector(body(ids[0]))
  assert.deepEqual(await visibleFields(), ['name'], 'an explicit empty choice overrides the active layout')
  console.log('PASS compact old layouts, explicit column choices, named layouts and month-to-hour zoom')
  assert.deepEqual(errors,[])
  console.log('PASS selected handles, all four relation types, Escape, cycle rejection, save, snapshot and reload')
  await require('./check-critical-path-ui.cjs')({browser, api, base})
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{
  try { if(project) await api('/projects/'+project,{},'DELETE') } finally { if(browser) await browser.close() }
})
