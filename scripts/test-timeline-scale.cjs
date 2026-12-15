// Only use a disposable loopback instance. The local fixture is removed in finally.
const assert=require('node:assert/strict')
const {randomUUID}=require('node:crypto')
const fs=require('node:fs'), os=require('node:os'), path=require('node:path')
const puppeteer=require('puppeteer')
const base=process.argv[2] || 'http://127.0.0.1:3176'
assert.equal(new URL(base).hostname,'127.0.0.1')
const output=fs.mkdtempSync(path.join(os.tmpdir(),'gantt-scale-'))
console.log('Output:',output)
const chart='[data-timeline-scroll]', slider='[aria-label="时间轴缩放"]'
const out='[aria-label="缩小时间轴"]', into='[aria-label="放大时间轴"]'
const marks=['年','季度','月','周','天','小时'], widths=[.25,1,3,7,28,1440]
const visible=sel=>page.waitForSelector(sel,{visible:true})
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
  project=(await api('/projects','POST',{name:'区域网络扩容 · 实施计划',use_template:false,
    start_date:date(-540),status_date:today,time_granularity:'day',progress_mode:'auto'})).id
  const rows=[]
  function add(name,parent,start,end) {
    const id=randomUUID()
    rows.push({id,name,parent_id:parent,task_code:String(rows.length+1),order_index:rows.length,
      start_date:date(start),end_date:date(end),duration:(end-start)*1440,duration_unit:'day',
      is_milestone:start===end,auto_schedule:false})
    return id
  }
  const cities=['桂林','柳州','南宁','玉林','北海','梧州','贺州']
  for(let i=0;i<cities.length;i++) {
    const s=-180+i*120
    const id=add(cities[i]+' · 汇聚节点',null,s,s+288)
    add('资源勘察与设计',id,s,s+54)
    add('设备采购与到货',id,s+48,s+149)
    add('施工与网络联调',id,s+144,s+247)
    add('割接确认',id,s+180,s+180)
    add('业务迁移与交付',id,s+240,s+288)
    add('验收完成',id,s+288,s+288)
  }
  await api('/tasks/'+project,'POST',rows)
}
async function open() {
  await page.goto(base+'/projects/'+project,{waitUntil:'networkidle2'})
  await visible(slider)
  await visible('[data-task-row]')
  await page.click('[aria-label="定位到状态日期"]')
  await frames()
}
async function points() {
  const data=await page.$$eval('[data-time-mark]',els=>els.map(el=>{
    const r=el.getBoundingClientRect(), s=getComputedStyle(el)
    return {unit:el.dataset.timeMark,x:r.left+r.width/2,y:r.top+r.height/2,size:r.width,
      shown:r.height>0 && s.visibility!=='hidden' && s.backgroundColor!==s.borderTopColor}
  }))
  const input=await box(slider)
  assert.deepEqual(data.map(d=>d.unit),marks)
  const gap=(data[5].x-data[0].x)/5
  assert.ok(gap>=7.5,JSON.stringify({data,input}))
  data.forEach((d,i)=>{
    assert.ok(d.shown && d.size>=4 && d.x>=input.left && d.x<=input.right,JSON.stringify(d))
    approx(d.x,data[0].x+gap*i,'even spacing',.2)
    approx(d.y,input.top+input.height/2,'vertical alignment',.2)
  })
  return data
}
async function expect(width,position) {
  await frames()
  const result=await page.evaluate(()=>{
    const input=document.querySelector('[aria-label="时间轴缩放"]')
    const timeline=document.querySelector('[data-timeline-scroll]')
    const header=timeline.previousElementSibling
    const ticks=[...header.querySelectorAll('[data-period-label]')]
    const lines=[...timeline.querySelectorAll('[data-grid-period]')]
    const grid=lines.map((line,i)=>[line.dataset.gridPeriod,ticks[i]?.dataset.periodLabel,
      line.getBoundingClientRect().left-ticks[i]?.querySelector('line').getBoundingClientRect().left,
      Number(ticks[i]?.querySelector('line').getAttribute('y1'))])
    const bounds=header.getBoundingClientRect()
    const labels=[...header.querySelectorAll('[data-period-label] text, [data-calendar-year] text, [data-hour-date]')].map(text=>{
      const r=text.getBoundingClientRect(), parent=text.parentElement.dataset
      return [text.textContent,parent.periodLabel || parent.calendarYear || text.dataset.hourDate,r.left-bounds.left,bounds.right-r.right]
    })
    return {width:Number(timeline.dataset.colWidth),text:document.querySelector('.timeline-scale').textContent,
      position:input.valueAsNumber,unit:timeline.dataset.timeUnit,aria:input.getAttribute('aria-valuetext'),
      zoom:document.querySelector('.gantt-schedule').dataset.chartZoom,grid,labels,
      center:Date.parse(timeline.dataset.origin)/86400000+(timeline.scrollLeft+timeline.clientWidth/2)/Number(timeline.dataset.colWidth),
      scrollDelta:timeline.scrollLeft-header.scrollLeft,overflow:document.documentElement.scrollWidth-innerWidth}
  })
  assert.equal(result.width,width,JSON.stringify({...result,grid:undefined}))
  const unit=width<1?'年':width<3?'季度':width<7?'月':width<14?'周':width<240?'天':'小时'
  assert.deepEqual([result.text,result.unit,result.aria],[unit,unit,unit])
  approx(result.position,position,'slider position',.01)
  approx(result.scrollDelta,0,'header scroll')
  assert.equal(result.overflow,0)
  assert.ok(result.labels.length>0,'visible calendar captions at '+unit)
  for(const [text,expected,left,right] of result.labels) {
    if(unit==='小时') assert.ok(text.includes(expected.slice(-2)),JSON.stringify({text,expected}))
    else assert.equal(text,expected)
    assert.ok(left>=-1 && right>=-1,JSON.stringify({unit,text,left,right}))
  }
  if(width<7) {
    assert.ok(result.grid.length>0)
    for(const [line,label,delta,y] of result.grid) {
      assert.ok(unit==='年'?y===0:y>0,'no month or quarter line through the year')
      assert.equal(line,label)
      assert.match(label,unit==='年'?/^\d{4}年$/:unit==='季度'?/^第[1-4]季度$/:/^\d{1,2}月$/)
      approx(delta,0,'header vs grid x')
    }
  }
  assert.equal(await page.$eval(out,e=>e.disabled),width===.25)
  assert.equal(await page.$eval(into,e=>e.disabled),width===1440)
  return result
}
async function choose(index,touch=false) {
  const {x,y}=(await points())[index]
  if(touch) await page.touchscreen.tap(x,y)
  else await page.mouse.click(x,y)
  return expect(widths[index],index)
}


async function desktop() {
  await page.setViewport({width:1480,height:770,deviceScaleFactor:2})
  await open()
  const initial=await expect(28,4)
  const tags=['01-year','02-quarter','03-month','04-week','05-day','06-hour']
  for(const i of [4,3,2,1,0,5,4]) {
    const r=await choose(i)
    approx(r.center,initial.center,'date offset at '+marks[i],.51/r.width)
    assert.equal(r.zoom,'100')
    if(i===5) assert.deepEqual(r.labels.map(t=>t[1]),[date(-1),today])
    await page.mouse.move(4,4)
    await page.$eval('[aria-label="时间轴缩放"]',e=>e.blur())
    await screenshot(tags[i])
    if(i===1) {
      const b=await box('.timeline-zoom')
      console.log('Controls',JSON.stringify(b),'timeline',JSON.stringify(await box(chart)))
      await screenshot('00-ticks',{x:Math.floor(b.left)-6,y:Math.floor(b.top)-3,width:Math.ceil(b.width)+12,height:Math.ceil(b.height)+6})
    }
  }
  // Manual scrolling replaces the previous fractional zoom target.
  await choose(0)
  await page.$eval(chart,e=>{e.scrollLeft+=12})
  await frames()
  const moved=await expect(.25,0)
  const back=await choose(4)
  approx(back.center,moved.center,'manual year navigation survives zoom',.51/28)
  await page.click('[aria-label="定位到状态日期"]')
  await frames()
  const list=await points()
  await page.mouse.move(list[4].x,list[4].y)
  await page.mouse.down()
  await page.mouse.move(list[1].x,list[1].y,{steps:22})
  await page.mouse.up()
  await expect(1,1)
  await page.mouse.click(list[1].x+3,list[1].y)
  await expect(1,1)
  // A pointer has the same sized target on either side of every mark,
  // including the denser range that contains the fine day/hour steps.
  const gap=list[1].x-list[0].x
  await page.mouse.click(list[5].x-gap*.3,list[5].y)
  await expect(1440,5)
  await page.mouse.move(list[5].x,list[5].y)
  await page.mouse.down()
  await page.mouse.move(list[4].x-gap*.3,list[4].y,{steps:12})
  await page.mouse.up()
  await expect(28,4)
  const session=await page.createCDPSession()
  await session.send('Emulation.setEmulatedMedia',{features:[{name:'forced-colors',value:'active'}]})
  await points()
  await session.send('Emulation.setEmulatedMedia',{features:[]})
  await session.detach()
  await page.focus(slider)
  await page.keyboard.press('Home')
  await expect(.25,0)
  for(const [w,pos] of [[1,1],[3,2],[7,3],[14,3.5],[28,4],[56,4.25],[240,4.5],[720,4.75],[1440,5]]) {
    await page.keyboard.press('ArrowRight')
    await expect(w,pos)
  }
  await page.keyboard.press('PageDown')
  await expect(28,4)
  await page.keyboard.press('PageUp')
  const precise=await expect(1440,5)
  approx(precise.center,initial.center,'retained day after drag and fine adjustments',.51/1440)
  await page.keyboard.press('ArrowLeft')
  await expect(720,4.75)
  await page.click(out)
  await expect(240,4.5)
  await page.click(into)
  await expect(720,4.75)
  await page.click('[aria-label="放大甘特图"]')
  await page.click('[data-action=toggle-fullscreen]')
  await visible('[data-action=toggle-fullscreen][aria-pressed=true]')
  assert.equal((await choose(1)).zoom,'110')
  await page.click('[data-action=toggle-fullscreen]')
  await visible('[data-action=toggle-fullscreen][aria-pressed=false]')
  await page.click('[data-chart-zoom-reset]')
  await expect(1,1)
  console.log('PASS mouse, drag, keyboard, adjacent fine steps, chart zoom and fullscreen')
}
async function phones() {
  for(const width of [390,320,341,350,365,366,375,391,540,768]) {
    await page.setViewport({width,height:844,isMobile:true,hasTouch:true,deviceScaleFactor:2})
    await open()
    console.log('Touch width',width,'slider',(await box(slider)).width)
    for(const i of [1,0,5,4,3,2,1]) await choose(i,true)
    const list=await points(), offset=(list[1].x-list[0].x)*.28
    await page.touchscreen.tap(list[5].x-offset,list[5].y)
    const hour=await expect(1440,5)
    assert.deepEqual(hour.labels.map(t=>t[1]),[date(-1),today])
    await page.touchscreen.tap(list[4].x-offset,list[4].y)
    await expect(28,4)
    await choose(1,true)
    const unit=await box('.timeline-scale')
    const next=await box('[aria-label="显示设置"]')
    assert.ok(unit.width>=24 && next.left>=unit.right-1,JSON.stringify({width,unit,next}))
    if(width===390) await screenshot('07-phone')
  }
  console.log('PASS six visible and tappable marks at every mobile size')
}

async function savedLayouts() {
  await page.setViewport({width:1480,height:770,deviceScaleFactor:2})
  await open()
  const path='/projects/'+project+'/view-preferences'
  const scope='[role=dialog][aria-label="显示设置"]'
  async function click(label) {
    const item=await page.waitForFunction((scope,label)=>[...document.querySelectorAll(scope+' button')]
      .find(e=>e.innerText.trim()===label && e.getClientRects().length && getComputedStyle(e).visibility!=='hidden'),{},scope,label)
    await item.asElement().click()
    await item.dispose()
    await frames()
  }
  const expected=[]
  for(const i of [0,1]) {
    await choose(i)
    assert.deepEqual(writes,expected)
    await page.click('[aria-label="显示设置"]')
    await click('常用布局')
    const saved=page.waitForResponse(r=>r.url().endsWith(path) && r.request().method()==='PUT' && r.ok())
    await click('保存当前布局')
    await saved
    expected.push(['PUT','/api'+path])
    assert.equal((await api(path)).currentView.colW,widths[i])
    // A fresh local cache exercises the persisted server layout.
    await page.evaluate(()=>localStorage.clear())
    await open()
    await expect(widths[i],i)
    assert.deepEqual(writes,expected)
  }
  console.log('PASS explicit year and quarter layout saves, restored from server after clearing local cache')
}

async function main() {
  assert.ok(process.env.WORKSPACE_TEST_PASSWORD)
  token=(await api('/auth/login','POST',{login:process.env.WORKSPACE_TEST_USER||'admin',password:process.env.WORKSPACE_TEST_PASSWORD})).token
  await fixture()
  const state=()=>api('/tasks/'+project+'?save_state=1')
  const before=await state()
  browser=await puppeteer.launch({headless:true})
  page=await browser.newPage()
  page.setDefaultTimeout(8000)
  await page.emulateTimezone('Asia/Shanghai')
  page.on('pageerror',e=>errors.push(e.message))
  page.on('dialog',async d=>{errors.push(d.message());await d.dismiss()})
  page.on('request',req=>{
    const p=new URL(req.url()).pathname
    if(p.startsWith('/api/')&&!['GET','OPTIONS','HEAD'].includes(req.method())) writes.push([req.method(),p])
  })
  await page.setCookie({name:'token',value:token,url:base})
  await desktop()
  await phones()
  assert.deepEqual(writes,[])
  await savedLayouts()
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
