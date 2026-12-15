// Disposable loopback project only. Intercept the browser clipboard, never the user's.
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const fs = require('node:fs'), os = require('node:os'), path = require('node:path')
const puppeteer = require('puppeteer')
const base = process.argv[2] || 'http://127.0.0.1:3176'
assert.equal(new URL(base).hostname, '127.0.0.1')
const output = fs.mkdtempSync(path.join(os.tmpdir(), 'gantt-links-'))
console.log('Output:', output)
const trigger = '.chart-project-link', help = '.chart-link-hint', panel = '[role=dialog][aria-label="共享链接"]'
const member = '.chart-member-link', temp = '.chart-share-link', view = '.gantt-view-trigger'
const more = 'button[aria-label="更多工具"]', chart = '[data-timeline-scroll]'
const desktop = {width:1480, height:770, deviceScaleFactor:2}
let token, project, page, browser
const errors = [], writes = []
const gone = selector => page.waitForSelector(selector,{hidden:true})
const visible = selector => page.waitForSelector(selector,{visible:true})
const frames = () => page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(done)))))
const shot = async (tag,clip) => { await frames(); await page.screenshot({path:path.join(output,tag+'.png'),clip}) }
const box = selector => page.$eval(selector,e=>e.getBoundingClientRect().toJSON())
const copies = () => page.evaluate(()=>window.linkCopies)
const close = async () => { await page.keyboard.press('Escape'); await gone(panel) }

async function api(route,method='GET',body,as=token) {
  const res = await fetch(base+'/api'+route,{method,headers:{'Content-Type':'application/json',
    'x-gantt-confirmed-save':'1',...(as && {Authorization:'Bearer '+as})},
    body:body && JSON.stringify(body),signal:AbortSignal.timeout(15000)})
  const data = await res.json()
  assert.ok(res.ok && data.ok,method+' '+route.split('/')[1]+' '+(data.error||res.status))
  return data.value
}

async function fixture() {
  const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date())
  const date = n => new Date(Date.parse(today+'T00:00:00Z')+n*86400000).toISOString().slice(0,10)
  project = (await api('/projects','POST',{name:'区域网络扩容 · 实施计划',use_template:false,
    start_date:date(-160),status_date:today,time_granularity:'day',progress_mode:'auto'})).id
  const rows=[]
  function add(name,parent,start,end) {
    const id=randomUUID()
    rows.push({id,name,parent_id:parent,task_code:String(rows.length+1),order_index:rows.length,
      start_date:date(start),end_date:date(end),duration:(end-start)*1440,duration_unit:'day',
      is_milestone:start===end,auto_schedule:false})
    return id
  }
  for (const [i,city] of ['桂林','柳州','南宁','北海'].entries()) {
    const s=-156+i*80, id=add(city+' · 汇聚节点',null,s,s+252)
    add('资源勘察与设计',id,s,s+56)
    add('设备采购与到货',id,s+46,s+134)
    add('施工与网络联调',id,s+128,s+201)
    add('业务迁移与交付',id,s+200,s+252)
    add('验收完成',id,s+252,s+252)
  }
  await api('/tasks/'+project,'POST',rows)
}

async function load(as=token) {
  // Going to the same fragment URL can retain the previous role and clipboard.
  await page.goto('about:blank')
  await page.setCookie({name:'token',value:as,url:base})
  await page.goto(base+'/projects/'+project+'?unrelated=example#chart',{waitUntil:'networkidle2'})
  await visible('[data-task-row]')
  await visible(trigger)
  await page.focus('[aria-label="时间轴缩放"]')
  await page.keyboard.press('Home')
  await page.keyboard.press('PageUp')
  await visible(chart+'[data-time-unit="季度"]')
  await page.click('[aria-label="定位到状态日期"]')
  await frames()
}
async function fits(selector) {
  const result=await page.$eval(selector,el=>{
    const b=el.getBoundingClientRect()
    return {left:b.left,top:b.top,right:innerWidth-b.right,bottom:innerHeight-b.bottom,
      overflow:el.scrollWidth-el.clientWidth,hit:el.contains(document.elementFromPoint(b.left+b.width/2,b.top+b.height/2))}
  })
  assert.ok(result.left>=0 && result.right>=-1 && result.bottom>=-1 && result.top>=0
    && result.overflow<=1 && result.hit,selector+' '+JSON.stringify(result))
}

async function checkToolbar() {
  const before=(await box(chart)).y
  const anchor=await box(trigger)
  const exported=await box('.chart-export-button'), end=await box(view)
  assert.ok(exported.right<anchor.x && anchor.right<end.x)
  await page.hover(trigger)
  await visible(help)
  await fits(help)
  assert.ok((await box(help)).y>=anchor.bottom-1)
  assert.match(await page.$eval(help,e=>e.innerText),/免登录.*编辑/)
  await shot('01-hover')
  const x=Math.floor((await box('.chart-field-button')).x)-4, y=Math.floor((await box('.project-view-bar')).y)
  await shot('00-links',{x,y,width:desktop.width-x,height:Math.ceil(before-y)})
  await page.mouse.move(2,2)
  await gone(help)
  await page.hover(trigger)
  await visible(help)
  const info=await box(help+' button')
  await page.mouse.move(info.x+info.width/2,info.y+info.height/2,{steps:16})
  await visible(help+' button')
  await page.click(help+' button')
  await visible(panel)
  await fits(panel)
  assert.equal((await box(chart)).y,before)
  assert.equal(await page.$eval(trigger,e=>e.getAttribute('aria-expanded')),'true')
  assert.match(await page.$eval(panel,e=>e.innerText),/1 小时有效/)
  await page.mouse.move(4,4)
  await shot('02-panel')
  await close()
  assert.equal(await page.$eval(trigger,e=>e===document.activeElement),true)
  await page.keyboard.press('ArrowDown')
  await visible(member+':focus')
  await page.click(view)
  await gone(panel)
  await visible('[role=menu][aria-label="甘特图视图"]')
  await page.keyboard.press('Escape')
  await page.click(more)
  await visible('[data-toolbar-row=extra]')
  assert.equal(await page.$('[data-toolbar-row=extra] '+temp),null)
  await page.click(trigger)
  await gone('[data-toolbar-row=extra]')
  await visible(member)
  assert.deepEqual(await copies(),[])
  assert.deepEqual(writes,[])
  await page.click(member)
  await gone(panel)
  await page.waitForFunction(()=>window.linkCopies.length===1)
  assert.deepEqual(await copies(),[base+'/projects/'+project])
  assert.deepEqual(writes,[])
  await page.click('[aria-label="新建任务"]')
  await visible('[data-action=save-plan]:enabled')
  await page.click(trigger)
  await visible('.chart-link-notice')
  assert.match(await page.$eval('.chart-link-notice',e=>e.textContent),/未保存的更改/)
  await close()
  await page.click('button[title^="撤销"]')
  await visible('[data-action=save-plan]:disabled')
  assert.deepEqual(writes,[])
  console.log('PASS export, link, view order, tooltip, help, keyboard, outside close, draft notice and a clean member URL')
}

async function checkPhones() {
  for (const width of [320,346,369,390,420,449,450,570,768]) {
    await page.setViewport({width,height:844,isMobile:true,hasTouch:true,deviceScaleFactor:2})
    await load()
    await fits(trigger)
    const right=await box(view), b=await box(trigger)
    assert.ok(b.right<=right.left && right.left-b.right<18)
    await page.tap(trigger)
    await visible(panel)
    await fits(panel)
    await fits(temp)
    assert.equal(await page.$(help),null)
    if(width===390) await shot('03-phone')
    await page.tap('[aria-label="关闭共享链接"]')
    await gone(panel)
    if(width<450) {
      await page.tap(more)
      await visible('[data-toolbar-row=extra] .chart-export-button')
      await page.tap(trigger)
      await visible(panel)
      await gone('[data-toolbar-row=extra]')
      await close()
    } else await fits('.chart-export-button')
    assert.deepEqual(await copies(),[])
  }
  await page.setViewport({width:640,height:300,isMobile:true,hasTouch:true})
  await load()
  await page.tap(trigger)
  await visible(panel)
  await fits(panel)
  await page.$eval(temp,el=>el.scrollIntoView({block:'nearest'}))
  await frames()
  await fits(temp)
  await close()
  await page.setViewport(desktop)
  await load()
  await page.click('[data-action=toggle-fullscreen]')
  await visible('[data-action=toggle-fullscreen][aria-pressed=true]')
  await page.click(trigger)
  await visible(panel)
  await fits(panel)
  await page.click(member)
  await gone(panel)
  await page.waitForFunction(()=>window.linkCopies.length===1)
  await page.click('[data-action=toggle-fullscreen]')
  await visible('[data-action=toggle-fullscreen][aria-pressed=false]')
  assert.deepEqual(writes,[])
  console.log('PASS touch, small landscape scroll, close, fullscreen and no implicit share')
}

async function checkSharing() {
  await load()
  const path='/api/share-links'
  // A failed attempt must not put an error payload on the clipboard.
  let fail=true
  await page.setRequestInterception(true)
  const intercept=req=>{
    if (fail && req.url()===base+path && req.method()==='POST') {
      fail=false
      return req.respond({status:403,contentType:'application/json',body:JSON.stringify({ok:false,error:'此项目仅授予查看权限'})})
    }
    return req.continue()
  }
  page.on('request',intercept)
  await page.click(trigger)
  await visible(temp)
  await page.click(temp)
  await visible(panel+' [role=alert]')
  assert.match(await page.$eval(panel+' [role=alert]',e=>e.textContent),/仅授予查看权限/)
  assert.deepEqual(await copies(),[])
  await page.setRequestInterception(false)
  page.off('request',intercept)
  const start=Date.now()
  const created=page.waitForResponse(r=>r.url()===base+path && r.request().method()==='POST' && r.ok())
  await page.click(temp,{clickCount:2})
  const response=await created
  const {value}=await response.json()
  const url=base+'/share/'+value.code
  assert.ok(Math.abs(Date.parse(value.expiresAt)-start-3600000)<15000)
  await visible(panel+' [role=status]')
  assert.ok(await page.evaluate(url=>window.linkCopies.length>0 && window.linkCopies.every(s=>s===url),url))
  assert.match(await page.$eval(panel+' [role=status]',el=>el.textContent),/已复制.*有效至/)
  await page.mouse.move(0,0)
  await shot('04-copied')
  const count=await page.evaluate(()=>window.linkCopies.length)
  await page.click(temp)
  await page.waitForFunction(n=>window.linkCopies.length===n+1,{},count)
  assert.ok(await page.evaluate(url=>window.linkCopies.at(-1)===url,url))
  // Exercise clipboard-denied fallback. Never touch the machine clipboard.
  await page.evaluate(()=>{window.denyCopy=true})
  await page.click(temp)
  await visible('[aria-label="手动复制临时链接"]')
  assert.ok(await page.$eval('[aria-label="手动复制临时链接"]',(el,url)=>el.value===url && el.selectionEnd===url.length && el.selectionStart===0,url))
  assert.deepEqual(writes,[['POST',path],['POST',path]])
  await close()
  assert.equal(await page.$('[aria-label="手动复制临时链接"]'),null)
  assert.equal(await page.evaluate(url=>JSON.stringify(localStorage).includes(url)||JSON.stringify(sessionStorage).includes(url),url),false)
  console.log('PASS visible failure, one successful share, one-hour expiry, reuse and manual copy')
  const guest=await browser.createBrowserContext()
  try {
    const tab=await guest.newPage()
    await tab.setViewport(desktop)
    await tab.goto(url,{waitUntil:'networkidle2'})
    await tab.waitForSelector('[data-task-row]')
    await tab.waitForSelector(view,{visible:true})
    await tab.click(more)
    await tab.waitForSelector('[data-toolbar-row=extra]',{visible:true})
    assert.equal(await tab.$(trigger+','+temp+','+member+',.chart-export-button'),null)
    assert.equal(new URL(tab.url()).pathname,'/projects/'+project)
    const session=await api('/share-links/'+value.code,'GET',undefined,null)
    const blocked=await fetch(base+path,{method:'POST',headers:{Authorization:'Bearer '+session.token,
      'Content-Type':'application/json'},body:JSON.stringify({projectId:project})})
    assert.equal(blocked.status,403)
    console.log('PASS isolated visitor can open the saved project and cannot generate another link')
  } finally {await guest.close()}
}

async function checkReadOnly() {
  const login='reader_'+randomUUID().slice(0,9), password=randomUUID()
  const user=await api('/users','POST',{username:login,email:login+'@example.invalid',password,role:'view'})
  try {
    await api('/users/projects','POST',{userId:user.id,projectId:project})
    const auth=await api('/auth/login','POST',{login,password})
    await load(auth.token)
    await page.hover(trigger)
    await visible(help)
    assert.doesNotMatch(await page.$eval(help,e=>e.textContent),/免登录|临时链接/)
    await page.click(trigger)
    await visible(member)
    assert.equal(await page.$(temp),null)
    await fits(panel)
    await shot('05-reader')
    await page.click(member)
    await page.waitForFunction(()=>window.linkCopies.length===1)
    assert.deepEqual(await copies(),[base+'/projects/'+project])
    assert.equal(writes.length,2)
    console.log('PASS read-only user can copy the member address with no guest controls')
  } finally {
    await page.setCookie({name:'token',value:token,url:base})
    await api('/users','DELETE',{userId:user.id})
  }
}
async function main(){
  assert.ok(process.env.WORKSPACE_TEST_PASSWORD)
  token=(await api('/auth/login','POST',{login:process.env.WORKSPACE_TEST_USER||'admin',password:process.env.WORKSPACE_TEST_PASSWORD})).token
  await fixture()
  const state=()=>api('/tasks/'+project+'?save_state=1')
  const before=await state()
  browser=await puppeteer.launch({headless:true})
  page=await browser.newPage()
  page.setDefaultTimeout(7000)
  await page.setViewport(desktop)
  await page.emulateTimezone('Asia/Shanghai')
  await page.evaluateOnNewDocument(()=>{
    window.linkCopies=[]
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async link=>{
      if(window.denyCopy) throw new Error('Clipboard unavailable')
      window.linkCopies.push(link)
    }}})
    const original=document.execCommand.bind(document)
    document.execCommand=(cmd,...args)=>cmd==='copy'?false:original(cmd,...args)
  })
  page.on('dialog',async d=>{errors.push(d.message());await d.dismiss()})
  page.on('pageerror',err=>errors.push(err.message))
  page.on('request',req=>{
    const path=new URL(req.url()).pathname
    if(path.startsWith('/api/') && !['GET','HEAD','OPTIONS'].includes(req.method()))writes.push([req.method(),path])
  })
  await load()
  await checkToolbar()
  await checkPhones()
  await checkSharing()
  await checkReadOnly()
  assert.deepEqual(errors,[])
  assert.deepEqual(await state(),before)
  console.log('PASS unchanged tasks and plan')
}
main().catch(e=>{console.error(e,errors,writes);process.exitCode=1}).finally(async()=>{
  try { await browser?.close() } finally { if(project) await api('/projects/'+project,'DELETE') }
})
