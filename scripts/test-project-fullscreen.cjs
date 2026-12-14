// Run only on an isolated local test instance. The fixture is removed in finally.
const assert = require('node:assert/strict')
const puppeteer = require('puppeteer')
const { randomUUID } = require('node:crypto')
const base = new URL(process.argv[2] || 'http://127.0.0.1:3186')
assert.ok(['127.0.0.1', 'localhost'].includes(base.hostname))
const password = process.env.WORKSPACE_TEST_PASSWORD
assert.ok(password, 'Set WORKSPACE_TEST_PASSWORD for your local test administrator')
const login = process.env.WORKSPACE_TEST_USER || 'admin'
const toggle = '[data-action="toggle-fullscreen"]'
const grid = '[data-gantt-grid]'
const timeline = '[data-timeline-scroll]'
const status = '[data-status-date-handle=body]'
const save = '[data-action=save-plan]'
const filter = '[aria-controls="workspace-filter-panel"]'
let token, project, browser, page
const errors = [], writes = []
const day = i => new Date(Date.UTC(2026, 10, i + 1)).toISOString().slice(0, 10)

async function api(path, data, method = data ? 'POST' : 'GET') {
  const res = await fetch(new URL('/api'+path, base), { method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization:'Bearer '+token } : {}) },
    body: data ? JSON.stringify(data) : undefined })
  const result = await res.json()
  assert.ok(res.ok && result.ok, method+' '+path+' '+res.status+' '+(result.error || ''))
  return result.value
}
async function frames() {
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))))
}
async function photo(name) {
  if (process.env.FULLSCREEN_TEST_DIR) await page.screenshot({path:process.env.FULLSCREEN_TEST_DIR+'/'+name+'.png',clip:{x:0,y:0,width:page.viewport().width,height:Math.min(345,page.viewport().height)}})
}
async function openProject() {
  await page.goto(new URL('/projects/'+project,base).href)
  await page.waitForSelector(grid, {visible:true})
  await page.waitForSelector(status)
  await frames()
}
async function waitForMode(on) {
  await page.waitForFunction(active=>{
    const el=document.querySelector('[data-action="toggle-fullscreen"]')
    return el?.getAttribute('aria-pressed')===String(active) &&
      document.querySelector('.project-shell')?.hasAttribute('data-project-fullscreen')===active
  }, {}, on)
  await frames()
  assert.equal(await page.$eval(toggle,el=>el.getAttribute('aria-label')),on?'退出全屏':'全屏')
  const layout=await page.evaluate(()=>{
    const rect=s=>document.querySelector(s).getBoundingClientRect()
    const button=rect('[data-action="toggle-fullscreen"]')
    const tabs=rect('.project-view-nav')
    const active=rect('.project-view-nav [aria-current=page]')
    const hit=document.elementFromPoint(button.x+button.width/2,button.y+button.height/2)
    return { header:rect('.project-workspace-header').height, side:rect('.workspace-sidebar').width,
      bar:rect('.project-view-bar').top, tabs:tabs.width, width:innerWidth,
      active:active.left>=tabs.left-1 && active.right<=tabs.right+1,
      reachable:!!hit?.closest('[data-action="toggle-fullscreen"]'),
      exitLabel:document.querySelector('[data-action="toggle-fullscreen"]').innerText.trim(),
      mobileTabsFit:innerWidth>540 || document.querySelector('.project-view-nav').scrollWidth<=tabs.width+1,
      button:button.width>=28 && button.left>=tabs.right-1 && button.right<=innerWidth+1 && button.top>=0,
      overflow:document.documentElement.scrollWidth-innerWidth,
      main:rect('.workspace-main').width, hasNative:!!document.fullscreenElement }
  })
  assert.ok(layout.button && layout.reachable && layout.active && layout.tabs>=44 && layout.overflow<=1, JSON.stringify(layout))
  if(on) {
    assert.equal(layout.exitLabel,'退出全屏', 'The exit must have a visible label at '+layout.width+'px')
    assert.ok(layout.mobileTabsFit,'The exit must leave room for the seven tabs at '+layout.width+'px')
    assert.equal(layout.header,0)
    assert.equal(layout.side,0)
    assert.equal(layout.bar,0)
    assert.equal(layout.main,layout.width)
  } else {
    assert.ok(layout.header>0)
    assert.equal(layout.hasNative,false)
  }
  return layout
}
async function changeMode(active) {
  await page.click(toggle)
  return waitForMode(active)
}
async function button(scope, name) {
  const handle=await page.waitForFunction((s,n)=>[...document.querySelectorAll(s+' button')].find(el=>el.innerText.trim()===n),{},scope,name)
  await handle.asElement().click()
  await frames()
}
async function state() {
  return page.evaluate(()=>{
    const taskList=document.querySelector('[data-gantt-grid]')
    const chart=document.querySelector('[data-timeline-scroll]')
    return {top:taskList.scrollTop,chartTop:chart.scrollTop,left:chart.scrollLeft,header:chart.previousElementSibling.scrollLeft,col:chart.dataset.colWidth,
      date:document.querySelector('[data-status-date-handle=body]')?.getAttribute('aria-valuetext'),
      rows:taskList.dataset.rowCount}
  })
}
async function run() {
  token=(await api('/auth/login',{login,password})).token
  project=(await api('/projects',{name:'全屏验收 '+randomUUID().slice(0,6), start_date:day(0),
    status_date:day(18), time_granularity:'hour', use_template:false})).id
  const tasks=Array.from({length:56},(_,i)=>({id:randomUUID(),task_code:String(i+1),name:'计划任务 '+String(i+1).padStart(2,'0'),
    start_date:day(i)+'T09:00:00',end_date:day(i+2)+'T14:00:00',duration:53*60,auto_schedule:false,order_index:i}))
  await api('/tasks/'+project,tasks)
  browser=await puppeteer.launch({headless:true})
  page=await browser.newPage()
  page.setDefaultTimeout(15000)
  page.on('pageerror',e=>errors.push(e.message))
  page.on('request',r=>{
    const path=new URL(r.url()).pathname
    if(path.startsWith('/api/') && path!=='/api/auth/login' && r.method()!=='GET') writes.push(r.method()+' '+path)
  })
  await page.setViewport({width:1450,height:880})
  await page.goto(new URL('/login',base).href,{waitUntil:'networkidle2'})
  await page.waitForSelector('form input[type=text]')
  await page.type('form input[type=text]',login)
  await page.type('form input[type=password]',password)
  await page.click('button[type=submit]')
  await page.waitForSelector('.system-console')
  await openProject()
  const initial=await waitForMode(false)
  assert.ok(initial.side>150)
  const original=await page.waitForSelector(grid)
  await page.$eval(grid,e=>{e.scrollTop=360})
  await frames()
  await page.click('[aria-label="定位到状态日期"]')
  await frames()
  await page.$eval(timeline,e=>{e.scrollLeft+=12})
  await frames()
  const before=await state()
  assert.ok(before.left>485)
  assert.equal(before.top,360)
  await photo('normal')
  await changeMode(true)
  await page.waitForFunction(()=>document.fullscreenElement===document.documentElement)
  await photo('fullscreen')
  assert.deepEqual(await state(),before)
  await page.click(filter)
  await page.waitForSelector('#workspace-filter-panel',{visible:true})
  assert.ok(await page.$eval('#workspace-filter-panel',panel=>document.fullscreenElement.contains(panel)))
  await page.click('[aria-label="关闭筛选器"]')
  for(const view of ['看板','列表','日历','工作负载','人员','仪表盘','甘特图']) {
    await button('.project-view-nav',view)
    assert.equal(await page.$eval('.project-view-nav [aria-current=page]',el=>el.textContent),view)
    await waitForMode(true)
  }
  assert.ok(await original.evaluate(el=>el===document.querySelector('[data-gantt-grid]')))
  await page.evaluate(()=>document.exitFullscreen())
  assert.equal((await waitForMode(false)).side,initial.side)
  assert.deepEqual(await state(),before)
  console.log('PASS browser fullscreen, all seven tabs, filter portal, native exit and scroll preservation')
  // Browsers clamp offsets when a larger viewport reaches the data boundary.
  // Exiting should leave the final task and date visible at the same offset.
  await page.$eval(timeline,el=>{el.scrollTop=el.scrollHeight;el.scrollLeft=el.scrollWidth})
  await frames()
  const end=await state()
  assert.ok(end.top>before.top && end.left>before.left)
  await changeMode(true)
  await changeMode(false)
  assert.deepEqual(await state(),end)
  await changeMode(true)
  await page.$eval(timeline,(el,s)=>{el.scrollTop=s.top;el.scrollLeft=s.left},before)
  await frames()
  await changeMode(false)
  assert.deepEqual(await state(),before)
  console.log('PASS bottom and right edges restored unless scrolled while fullscreen')
  await page.click('.sidebar-toggle')
  const narrow=await waitForMode(false)
  assert.ok(narrow.side>0 && narrow.side<initial.side)
  await page.click('[aria-label="缩小时间轴"]')
  await page.waitForFunction(col=>document.querySelector('[data-timeline-scroll]').dataset.colWidth!==col,{},before.col)
  await changeMode(true)
  const editor='[role=dialog][aria-label="编辑任务"]'
  await page.click('[data-task-cell="'+tasks[12].id+'"][data-col=name]',{button:'right'})
  await button('[data-task-context-menu]','任务设置')
  await page.waitForSelector(editor,{visible:true})
  await button(editor,'取消')
  await page.waitForSelector(editor,{hidden:true})
  await page.click('[data-toolbar-row=tasks] .chart-more-tools')
  await page.click('[data-toolbar-row=extra] button[aria-label="导入"]')
  await button('[data-toolbar-row=extra]','从文件导入…')
  await page.waitForSelector('.pi-modal[open]',{visible:true})
  await page.click('[aria-label="关闭导入"]')
  await page.waitForSelector('.pi-modal[open]',{hidden:true})
  assert.ok((await waitForMode(true)).hasNative)
  console.log('PASS context menu, task editor and import dialog inside browser fullscreen')
  await page.click('[aria-label="放大时间轴"]')
  await page.waitForFunction(col=>document.querySelector('[data-timeline-scroll]').dataset.colWidth===col,{},before.col)
  await page.click('[aria-label="定位到状态日期"]')
  await frames()
  await page.$eval(status,line=>line.focus())
  await page.keyboard.press('ArrowRight')
  await page.waitForSelector(save+':enabled')
  const draft=await state()
  assert.notEqual(draft.date,before.date)
  await changeMode(false)
  assert.equal((await waitForMode(false)).side,narrow.side)
  assert.equal((await state()).col,draft.col)
  assert.equal((await state()).date,draft.date)
  assert.ok(await page.$(save+':enabled'))
  await page.click('button[title^="撤销"]')
  await page.waitForSelector(save+':disabled')
  console.log('PASS collapsed sidebar restored, status date draft, zoom and undo remain in place')
  await page.focus(toggle)
  await page.keyboard.press('Enter')
  await waitForMode(true)
  await page.waitForFunction(()=>!!document.fullscreenElement)
  await page.goBack({waitUntil:'domcontentloaded'})
  await page.waitForSelector('.system-console')
  assert.equal(await page.evaluate(()=>document.fullscreenElement),null)
  console.log('PASS keyboard activation and leaving the project exits fullscreen')
  // Exercise the in-page fallback using a rejected request. The first half
  // uses the real Fullscreen API, including a browser-initiated exit.
  await page.evaluateOnNewDocument(()=>{
    Object.defineProperty(Element.prototype,'requestFullscreen',{configurable:true,value:()=>Promise.reject(new TypeError('Fullscreen disabled for this frame'))})
  })
  await openProject()
  await waitForMode(false)
  assert.equal((await changeMode(true)).hasNative,false)
  await page.click(filter)
  await page.waitForSelector('#workspace-filter-panel')
  await page.type('[aria-label="筛选任务名称"]','计划任务 1')
  await page.keyboard.press('Escape')
  await page.waitForSelector('#workspace-filter-panel',{hidden:true})
  await waitForMode(true)
  await page.waitForFunction(()=>document.querySelector('[data-gantt-grid]').dataset.rowCount==='10')
  const cell='[data-task-cell="'+tasks[10].id+'"][data-col=name]'
  await page.click(cell)
  await page.keyboard.press('F2')
  await page.waitForSelector(cell+' input')
  await page.keyboard.press('Escape')
  await page.waitForSelector(cell+' input',{hidden:true})
  await waitForMode(true)
  await page.keyboard.press('Escape')
  await waitForMode(false)
  assert.equal((await state()).rows,'10')
  console.log('PASS denied fullscreen requests, nested Escape, filters and focused task grid')
  for(const width of [1366,1152,1024,944,943,768,541,540,430,414,413,391,390,375,360,346,345,320]) {
    await page.setViewport({width,height:740})
    await frames()
    await waitForMode(false)
    await changeMode(true)
    await photo('compact-'+width)
    assert.ok(await page.$eval(timeline,el=>el.clientWidth>=120),'timeline width at '+width)
    assert.ok(await page.$eval('[aria-label="定位到状态日期"]',el=>el.getBoundingClientRect().width>0))
    await page.keyboard.press('Escape')
    await waitForMode(false)
  }
  await page.evaluate(()=>{
    Object.defineProperties(Element.prototype,{
      requestFullscreen:{configurable:true,value:undefined},
      webkitRequestFullscreen:{configurable:true,value:undefined},
    })
  })
  assert.equal((await changeMode(true)).hasNative,false)
  await page.$eval(status,line=>line.focus())
  await page.keyboard.press('ArrowRight')
  await page.waitForSelector(save+':enabled')
  await frames()
  await photo('dirty-320')
  await waitForMode(true)
  for(const view of ['工作负载','仪表盘','甘特图']) {
    await button('.project-view-nav',view)
    await waitForMode(true)
  }
  await changeMode(false)
  await page.click('button[title^="撤销"]')
  await page.waitForSelector(save+':disabled')
  assert.deepEqual(errors,[])
  assert.deepEqual(writes,[])
  console.log('PASS compact screens from 320–1366 px, no project mutations')
}

run().catch(async error=>{
  console.error(error)
  if (page) await photo('failure').catch(()=>{})
  process.exitCode=1
}).finally(async()=>{
  try { await browser?.close() } finally { if (project) await api('/projects/'+project,undefined,'DELETE') }
})
