// Only use a disposable loopback instance. The local fixture is removed in finally.
const assert=require('node:assert/strict')
const {randomUUID}=require('node:crypto')
const fs=require('node:fs'), os=require('node:os'), path=require('node:path')
const puppeteer=require('puppeteer')
const base=process.argv[2] || 'http://127.0.0.1:3176'
assert.equal(new URL(base).hostname,'127.0.0.1')
const output=fs.mkdtempSync(path.join(os.tmpdir(),'gantt-zoom-'))
console.log('Output:',output)
const timeline='[data-timeline-scroll]', grid='[data-gantt-grid]'
const full='[data-action=toggle-fullscreen]', save='[data-action=save-plan]'
const out='[aria-label="缩小甘特图"]', reset='[data-chart-zoom-reset]', into='[aria-label="放大甘特图"]'
const label='[data-status-date-handle=label]'
const chart='.gantt-schedule'
const row=id=>'[data-task-row="'+id+'"]'
const name=id=>row(id)+' [data-col=name]'
const bar=id=>'[data-task-bar="'+id+'"]'
const body=id=>bar(id)+' [data-link-body]'
const bg=id=>bar(id)+' [data-bar-background]'
const visible=sel=>page.waitForSelector(sel,{visible:true})
const count=sel=>page.$$eval(sel,els=>els.length)
const frames=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))))
const screenshot=async (tag,clip)=>{
  await page.mouse.move(2,2)
  await frames()
  await page.screenshot({path:path.join(output,tag+'.png'),clip})
}
const box=sel=>page.$eval(sel,e=>e.getBoundingClientRect().toJSON())
const approx=(actual,expected,why,tol=1.1)=>assert.ok(Math.abs(actual-expected)<tol,why+': '+actual+' vs '+expected)
let token,project,page,browser
const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date())
const date=n=>new Date(Date.parse(today+'T00:00:00Z')+n*86400000).toISOString().slice(0,10)
const errors=[], writes=[]
async function api(route,method='GET',body) {
  const res=await fetch(base+'/api'+route,{method,
    headers:{'Content-Type':'application/json','x-gantt-confirmed-save':'1',...(token && {Authorization:'Bearer '+token})},
    body:body && JSON.stringify(body),signal:AbortSignal.timeout(20000)})
  const data=await res.json()
  assert.ok(res.ok && data.ok,route+' '+(data.error||res.status))
  return data.value
}
async function fixture() {
  project=(await api('/projects','POST',{name:'网络扩容工程 · 实施计划',use_template:false,
    start_date:date(-10),status_date:today,time_granularity:'day',progress_mode:'auto'})).id
  const rows=[]
  function add(name,parent,start,end,assignee=null) {
    const id=randomUUID()
    rows.push({id,name,parent_id:parent,task_code:String(rows.length+1),order_index:rows.length,
      assignee,start_date:date(start),end_date:date(end),duration:(end-start)*1440,duration_unit:'day',
      is_milestone:start===end,auto_schedule:false})
    return id
  }
  const group=add('桂林 · 核心机房',null,-8,7)
  const from=add('机房现场勘查',group,-8,-5,'林雪')
  const target=add('光缆路由复核',group,-5,-1,'陈晓')
  const work=add('配套材料到货',group,-3,1,'王宁')
  const source=add('设备安装',group,1,4,'刘然')
  const dest=add('电源联调',group,5,7,'徐颖')
  add('机房交付',group,7,7)
  const districts=['南宁','柳州','梧州','贺州','玉林','北海','河池','钦州','百色','贵港','防城港']
  const names=['需求确认','配套采购','机柜上架','设备加电','业务调测','验收移交']
  const others=[]
  for(let i=0;i<districts.length;i++) {
    const start=-6+i*2
    const parent=add(districts[i]+' · 汇聚节点',null,start,start+18)
    others.push(names.map((title,n)=>add(title,parent,start+n*3,start+n*3+3,['杨柳','周扬','林雪'][n%3])))
  }
  await api('/tasks/'+project,'POST',rows)
  await api('/dependencies/'+project,'POST',{from_task_id:from,to_task_id:target,type:2,lag:0})
  return {group,from,target,work,source,dest,others}
}
async function open() {
  await page.goto(base+'/projects/'+project,{waitUntil:'networkidle2'})
  await visible(reset)
  await visible('[data-task-row]')
  await frames()
}
const getZoom=()=>page.$eval(chart,el=>Number(el.dataset.chartZoom))
async function zoom(percent,touch=false) {
  const initial=await getZoom()
  const selector=percent===100 ? reset : initial>percent ? out : into
  const times=percent===100 ? 1 : Math.abs(initial-percent)/10
  for(let i=0;i<times;i++) {
    if(touch) await page.tap(selector)
    else await page.click(selector)
  }
  await visible(chart+'[data-chart-zoom="'+percent+'"]')
  await frames()
  assert.equal(await page.$eval(reset,e=>e.innerText),percent+'%')
}
async function fullscreen(enabled,touch=false) {
  if(touch) await page.tap(full)
  else await page.click(full)
  await visible(full+'[aria-pressed="'+enabled+'"]')
  if(!touch) await page.waitForFunction(v=>!!document.fullscreenElement===v,{},enabled)
  await frames()
  if(enabled) {
    assert.equal(await page.$eval(full,e=>e.innerText),'退出全屏')
    assert.equal((await box('.workspace-sidebar')).width,0)
  } else assert.ok((await box('.project-workspace-header')).height>0)
}
async function viewport() {
  return page.evaluate(()=>{
    const l=document.querySelector('[data-gantt-grid]'),r=document.querySelector('[data-timeline-scroll]')
    const frame=document.querySelector('.gantt-zoom-frame').getBoundingClientRect()
    const content=document.querySelector('.gantt-zoom-content').getBoundingClientRect()
    return {center:r.scrollLeft+Math.round(r.clientWidth/2),top:l.scrollTop,rightTop:r.scrollTop,
      left:r.scrollLeft,header:r.previousElementSibling.scrollLeft,columns:r.dataset.colWidth,
      width:frame.width-content.width,height:frame.height-content.height,overflow:document.documentElement.scrollWidth-innerWidth}
  })
}
async function matches(f,percent,center,top=0) {
  const factor=percent/100
  const v=await viewport()
  approx(v.center,center,'center date',2)
  approx(v.top,top,'first task')
  approx(v.rightTop,v.top,'synced vertical scroll')
  approx(v.left,v.header,'synced horizontal scroll')
  approx(v.width,0,'horizontal coverage')
  approx(v.height,0,'vertical coverage')
  assert.equal(v.columns,'28')
  assert.equal(v.overflow,0)
  const table=await box(row(f.work)), barBox=await box(bg(f.work))
  approx(table.height,32*factor,'task row height')
  approx(barBox.width,112*factor,'task bar width')
  approx(barBox.height,22*factor,'task bar height')
  approx(table.y+table.height/2,barBox.y+barBox.height/2,'row and bar center')
  approx((await box('.gantt-grid-head')).height,76*factor,'header height')
  approx((await box('.gantt-task-panel')).width,364*factor,'table width')
  const text=await page.$eval(name(f.work)+' span.truncate',el=>{
    const r=document.createRange()
    r.selectNodeContents(el)
    return r.getBoundingClientRect().width
  })
  approx(text,6*13*factor,'task name text',1.8)
  const endpoints=await page.evaluate((a,b)=>{
    const path=document.querySelector('[data-dependency-id] path')
    return [a,b].map((id,i)=>{
      const arrow=path.getPointAtLength(i?path.getTotalLength():0).matrixTransform(path.getScreenCTM())
      const row=document.querySelector('[data-task-row="'+id+'"]').getBoundingClientRect()
      return arrow.y-row.y-row.height/2
    })
  },f.from,f.target)
  endpoints.forEach(v=>approx(v,0,'dependency row center',1.6))
}

async function desktop(f) {
  await page.setViewport({width:1480,height:850,deviceScaleFactor:2})
  await open()
  assert.equal(await getZoom(),100)
  await page.click('[aria-label="定位到状态日期"]')
  await frames()
  await screenshot('01-normal')
  await fullscreen(true)
  await page.click('[aria-label="定位到状态日期"]')
  await frames()
  const {center}=await viewport()
  const controls=await box('.chart-zoom')
  const exit=await box(full)
  await screenshot('02-full')
  await screenshot('00-controls',{x:1090,y:780,width:390,height:70})
  await matches(f,100,center)
  await zoom(70)
  await screenshot('03-small')
  await matches(f,70,center)
  await zoom(140)
  await screenshot('04-large')
  await matches(f,140,center)
  await zoom(50)
  for(let p=50;p<=200;p+=10) {
    await zoom(p)
    await matches(f,p,center)
    assert.equal(await page.$eval(out,e=>e.disabled),p===50)
    assert.equal(await page.$eval(into,e=>e.disabled),p===200)
    assert.deepEqual(await box('.chart-zoom'),controls)
    assert.deepEqual(await box(full),exit)
  }
  await zoom(140)
  await fullscreen(false)
  assert.equal(await getZoom(),140)
  await screenshot('05-restored')
  await zoom(100)
  console.log('PASS 16 zoom levels, text, headers, bars, arrows, fixed controls and fullscreen restoration')
  await fullscreen(true)
  await page.click('[aria-label="定位到状态日期"]')
  await frames()
  await zoom(80)
  await page.click(name(f.work)+' span.truncate',{clickCount:2})
  const input=name(f.work)+' input'
  await visible(input)
  await page.keyboard.type('Draft')
  const draft=await page.$eval(input,e=>e.value)
  assert.match(draft,/Draft/)
  await zoom(130)
  await fullscreen(false)
  assert.deepEqual(await page.$eval(input,e=>[e.value,document.activeElement===e]),[draft,true])
  await page.keyboard.press('Escape')
  await page.waitForSelector(input,{hidden:true})
  assert.ok(await page.$eval(save,e=>e.disabled))
  assert.deepEqual(writes,[])
  console.log('PASS inline editor and unsaved draft survive zoom and exit fullscreen')
  await fullscreen(true)
  await zoom(100)
  await page.click('[aria-label="定位到状态日期"]')
  await frames()
}

async function limits(f) {
  await zoom(100)
  await fullscreen(true)
  const position=async end=>{
    await page.$eval(timeline,(el,end)=>{
      el.scrollLeft=end?el.scrollWidth:80
      el.scrollTop=end?el.scrollHeight:0
    },end)
    await frames()
    return viewport()
  }
  for(const end of [false,true]) {
    const initial=await position(end)
    await zoom(50)
    await zoom(100)
    const v=await viewport()
    approx(v.left,initial.left,'return from '+(end?'last':'first')+' date')
    approx(v.top,initial.top,'return from '+(end?'last':'first')+' row')
    assert.equal(v.top,v.rightTop)
    assert.equal(v.left,v.header)
  }
  await position(false)
  await page.click('[aria-label="定位到状态日期"]')
  await frames()
  await zoom(130)
  const initial=await viewport()
  await page.click('[aria-label="放大时间轴"]')
  await visible(timeline+'[data-col-width="56"]')
  await frames()
  assert.equal(await getZoom(),130)
  approx((await box(row(f.from))).height,32*1.3,'constant row with timeline zoom')
  approx((await box(body(f.work))).width,56*4*1.3,'timeline zoom with chart zoom')
  approx((await viewport()).center/2,initial.center,'date stays in center when timeline changes',2)
  await page.click('[aria-label="缩小时间轴"]')
  await visible(timeline+'[data-col-width="28"]')
  await frames()
  await page.setViewport({width:1920,height:850,deviceScaleFactor:1})
  await frames()
  const old=await position(true)
  await zoom(50)
  const last=await page.$$eval('[data-grid-date]',els=>els.at(-1).getBoundingClientRect().toJSON())
  const right=(await box(timeline)).right
  assert.ok(last.x+28*.5>=right-1,'date grid ends at '+(last.x+14)+' instead of '+right)
  await zoom(130)
  const current=await viewport()
  approx(current.left,old.left,'return from a wider drawing than the plan')
  approx(current.top,old.top,'last row after wider drawing')
  await position(false)
  await fullscreen(false)
  await page.setViewport({width:1480,height:850,deviceScaleFactor:2})
  await frames()
  console.log('PASS extreme scroll positions, separate timeline zoom and wide display')
}

async function point(sel,fx=.5,fy=.5) {
  await visible(sel)
  const b=await box(sel)
  return {x:b.x+b.width*fx,y:b.y+b.height*fy}
}
async function drag(from,to,whileDragging) {
  await page.mouse.move(from.x,from.y)
  await page.mouse.down()
  await page.mouse.move(to.x,to.y,{steps:9})
  await frames()
  if(whileDragging) await whileDragging()
  await page.mouse.up()
  await page.mouse.move(4,4)
  await frames()
}
async function undo() {
  const button='button[title^="撤销"]:enabled'
  await visible(button)
  await page.click(button)
  await visible(save+':disabled')
  await frames()
}
async function gestures(f,percent) {
  await zoom(percent)
  const scale=percent/100
  const dx=56*scale
  const shift=(p,d=dx)=>({x:p.x+d,y:p.y})
  const initial=await box(body(f.work))
  for(const mode of ['move','resize']) {
    const start=await point(body(f.work),mode==='move' ? 0.5 : 0.93)
    await drag(start,shift(start))
    const next=await box(body(f.work))
    approx(next.x,initial.x+(mode==='move'?dx:0),mode+' bar position')
    approx(next.width,initial.width+(mode==='resize'?dx:0),mode+' bar length')
    await undo()
    approx((await box(body(f.work))).x,initial.x,'undo bar move')
    approx((await box(body(f.work))).width,initial.width,'undo bar resize')
  }
  const marker=await point(label+' rect')
  await drag(marker,shift(marker))
  assert.equal(await page.$eval(label,e=>e.dataset.date.slice(0,10)),date(2))
  await undo()
  assert.equal(await page.$eval(label,e=>e.dataset.date.slice(0,10)),today)
  await page.click(body(f.source))
  await page.mouse.move(4,4)
  const start=await point(bar(f.source)+' [data-link-end=finish] circle')
  const target=await point(body(f.dest))
  await drag(start,target,async()=>{
    const end=await point(bar(f.dest)+' [data-link-end=start] circle')
    await page.mouse.move(end.x,end.y,{steps:4})
    await visible('.task-link-preview')
    await frames()
    const tip=await box('.task-link-preview')
    approx(tip.x,end.x+14,'dependency tooltip x',2)
    approx(tip.y,end.y+14,'dependency tooltip y',2)
  })
  assert.equal(await count('[data-dependency-id]'),2)
  await undo()
  assert.equal(await count('[data-dependency-id]'),1)
  const panel='.gantt-task-panel'
  const width=(await box(panel)).width
  const resizer='[data-gantt-splitter]'
  for(const d of [1,-1]) {
    const p=await point(resizer,.5,.1)
    await drag(p,shift(p,d*48*scale))
    approx((await box(panel)).width,width+(d>0?48*scale:0),'resize panel',2)
  }
  const column='.gantt-grid-head [class="group/resize"]'
  const nameW=(await box(name(f.from))).width
  for(const d of [-1,1]) {
    const p=await point(column)
    await drag(p,shift(p,d*26*scale))
    approx((await box(name(f.from))).width,nameW+(d<0?-26*scale:0),'resize name',2)
  }
  console.log('PASS',percent+'% task move and resize, status date, dependency start/end points, tooltip, divider and column')
}
async function rows(f) {
  await zoom(100)
  await page.$eval(grid,e=>{e.scrollTop=16*32})
  await frames()
  const initial=await viewport()
  assert.equal(initial.top,16*32)
  const ids=f.others[2]
  const order=()=>page.$$eval('[data-task-row]',(els,ids)=>els.map(e=>e.dataset.taskRow).filter(id=>ids.includes(id)),ids)
  for(const p of [60,150]) {
    await zoom(p)
    const v=await viewport()
    assert.equal(v.top,initial.top)
    assert.equal(v.rightTop,v.top)
    approx(v.center,initial.center,'center while scrolled',2)
    assert.deepEqual(await order(),ids)
    const handle=await point('[data-task-drag-handle="'+ids[0]+'"]')
    const drop=await point(row(ids[3]),.3,.1)
    await drag(handle,drop,async()=>{
      assert.match(await page.$eval('[data-task-drag-preview]',e=>e.innerText),/设备加电.*上方/)
      approx((await box('[data-task-drop-indicator]')).y,(await box(row(ids[3]))).y,'drop indicator',4)
    })
    assert.deepEqual(await order(),[ids[1],ids[2],ids[0],...ids.slice(3)])
    await undo()
    assert.deepEqual(await order(),ids)
  }
  await page.$eval(timeline,e=>{e.scrollTop=0})
  await frames()
  await fullscreen(false)
  assert.deepEqual(writes,[])
  console.log('PASS scrolled and zoomed row drag, insertion marker, undo and synced panels')
}

async function layoutSave() {
  const scope='[role=dialog][aria-label="显示设置"]'
  const click=async label=>{
    const item=await page.waitForFunction((scope,label)=>[...document.querySelectorAll(scope+' button')]
      .find(e=>e.innerText.trim()===label && e.getClientRects().length && getComputedStyle(e).visibility!=='hidden'),{},scope,label)
    await item.asElement().click()
    await item.dispose()
    await frames()
  }
  await zoom(80)
  await open()
  assert.equal(await getZoom(),80)
  const path='/projects/'+project+'/view-preferences'
  assert.equal((await api(path)).revision,0)
  assert.deepEqual(writes,[])
  await page.click('[aria-label="显示设置"]')
  await click('常用布局')
  const saved=page.waitForResponse(r=>r.url().endsWith(path) && r.request().method()==='PUT' && r.ok())
  await click('保存当前布局')
  await saved
  const pref=await api(path)
  assert.equal(pref.currentView.appearance.chartZoom,80)
  assert.deepEqual(writes,[['PUT','/api'+path]])
  // Clear this isolated browser's cache to verify the saved server layout.
  await page.evaluate(()=>localStorage.clear())
  await open()
  assert.equal(await getZoom(),80)
  console.log('PASS zoom persisted locally, one requested layout save and server restore')
}
async function touch(f) {
  for(const width of [390,320,540]) {
    await page.setViewport({width,height:844,deviceScaleFactor:2,isMobile:true,hasTouch:true})
    await open()
    await zoom(100,true)
    const baseRow=await box(row(f.from))
    assert.equal(baseRow.height,44)
    const inFrame=async()=>{
      const v=await viewport()
      approx(v.width,0,'phone width')
      approx(v.height,0,'phone height')
      approx(v.top,v.rightTop,'phone scroll')
      assert.equal(v.overflow,0)
      const b=await box(timeline)
      assert.ok(b.width>=100 && b.height>=100,JSON.stringify(b))
      for(const s of [out,reset,into,full,'.gantt-load-switch > button']) {
        const r=await box(s)
        assert.ok(r.x>=0 && r.y>=0 && r.right<=width && r.bottom<=844,s+' '+JSON.stringify(r))
      }
    }
    await inFrame()
    await zoom(70,true)
    await inFrame()
    approx((await box(row(f.from))).height,baseRow.height*.7,'coarse row')
    await page.tap('[aria-label="定位到状态日期"]')
    await frames()
    if(width===390) await screenshot('06-phone')
    await fullscreen(true,true)
    await inFrame()
    if(width===390) await screenshot('07-phone-full')
    await zoom(200,true)
    await inFrame()
    approx((await box(row(f.from))).height,baseRow.height*2,'magnified coarse row')
    await page.tap('.gantt-load-switch > button')
    await visible('.gantt-load-drawer')
    await inFrame()
    await zoom(100,true)
    await page.tap('.gantt-load-switch > button')
    await page.waitForSelector('.gantt-load-drawer',{hidden:true})
    await zoom(50,true)
    await fullscreen(false,true)
    assert.equal(await getZoom(),50)
    await inFrame()
    await zoom(100,true)
    await inFrame()
  }
  assert.deepEqual(writes,[['PUT','/api/projects/'+project+'/view-preferences']])
  console.log('PASS 320, 390, 540 touch controls, 50–200%, fullscreen exit, reset and workload drawer')
}

async function landscape(f) {
  for(const [width,height] of [[844,390],[568,320]]) {
    await page.setViewport({width,height,deviceScaleFactor:2,isMobile:true,hasTouch:true})
    await open()
    await fullscreen(true,true)
    await zoom(200,true)
    await page.tap('.gantt-load-switch > button')
    await visible('.gantt-load-drawer')
    await frames()
    const area=await box(chart)
    const task=await box(row(f.group))
    assert.ok(area.height>=task.height,'space for a task in landscape')
    const x=area.x+area.width*.6
    const touch=await page.touchscreen.touchStart(x,area.bottom-5)
    for(let i=1;i<=7;i++) await touch.move(x,area.bottom-5-i*22)
    await touch.end()
    await page.waitForFunction(()=>{
      const r=s=>document.querySelector(s).getBoundingClientRect()
      const grid=r('[data-gantt-grid]'),outer=r('.gantt-schedule')
      return grid.top>=outer.top-1 && grid.bottom<=outer.bottom+1
    })
    const left=await box(grid),right=await box(timeline)
    approx(left.y,right.y,'landscape scroll')
    approx(left.height,right.height,'visible chart height')
    for(const s of [full,out,reset,into]) {
      const b=await box(s)
      assert.ok(b.x>=0 && b.y>=0 && b.right<=width && b.bottom<=height,s+' '+JSON.stringify(b))
    }
    await page.tap('.gantt-load-switch > button')
    await zoom(100,true)
    await fullscreen(false,true)
    assert.equal(await page.$eval(chart,el=>el.scrollTop),0)
  }
  assert.deepEqual(writes,[['PUT','/api/projects/'+project+'/view-preferences']])
  console.log('PASS at 200% on short landscape screens, slide the header up to reach tasks and still exit or reset')
}

async function main() {
  assert.ok(process.env.WORKSPACE_TEST_PASSWORD)
  token=(await api('/auth/login','POST',{login:process.env.WORKSPACE_TEST_USER||'admin',password:process.env.WORKSPACE_TEST_PASSWORD})).token
  const f=await fixture()
  const state=()=>api('/tasks/'+project+'?save_state=1')
  const before=await state()
  browser=await puppeteer.launch({headless:true})
  page=await browser.newPage()
  page.setDefaultTimeout(6500)
  page.on('pageerror',e=>errors.push(e.message))
  page.on('dialog',async d=>{errors.push(d.message());await d.dismiss()})
  page.on('request',req=>{
    const p=new URL(req.url()).pathname
    if(p.startsWith('/api/')&&!['GET','OPTIONS','HEAD'].includes(req.method())) writes.push([req.method(),p])
  })
  await page.setCookie({name:'token',value:token,url:base})
  await desktop(f)
  await gestures(f,60)
  await gestures(f,150)
  await rows(f)
  await limits(f)
  await layoutSave()
  await touch(f)
  await landscape(f)
  assert.deepEqual(await state(),before)
  assert.deepEqual(errors,[])
  console.log('PASS unchanged plan, tasks and dependencies')
}
main().catch(async e=>{
  console.error(e,errors,writes)
  if(page) await screenshot('error').catch(()=>{})
  process.exitCode=1
}).finally(async()=>{
  try {await browser?.close()} finally {if(project) await api('/projects/'+project,'DELETE')}
})
