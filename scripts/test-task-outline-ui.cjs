// Real loopback project with independent task codes. No user projects are modified.
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const fs = require('node:fs'), os = require('node:os'), path = require('node:path')
const puppeteer = require('puppeteer')
const base = process.argv[2] || 'http://127.0.0.1:3176'
assert.equal(new URL(base).hostname, '127.0.0.1')
const output = fs.mkdtempSync(path.join(os.tmpdir(), 'gantt-outline-'))
console.log('Output:', output)
const modal = '[role="dialog"][aria-label="编辑任务"]'
const row = id => '[data-task-row="' + id + '"]'
const cell = id => '[data-task-cell="' + id + '"][data-col=name]'
const toggle = id => '[data-task-toggle="' + id + '"]'
const outline = id => row(id) + ' .task-outline-number'
const numberHeader = '.gantt-grid-head button[data-grid-part=sequence]'
const selectedNumbers = () => page.$$eval('[data-task-row][aria-selected=true] .task-outline-number',els=>els.map(e=>e.textContent))
const number = id => page.$eval(outline(id),e=>e.textContent.trim())
const desktop = {width:1480, height:968, deviceScaleFactor:2}
let token, project, page, browser
const errors = [], writes = []
const gone = selector => page.waitForSelector(selector,{hidden:true})
const visible = selector => page.waitForSelector(selector,{visible:true})
const frames = () => page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(done)))))
const shot = async (tag,clip) => { await frames(); await page.screenshot({path:path.join(output,tag+'.png'),clip}) }
const box = selector => page.$eval(selector,e=>e.getBoundingClientRect().toJSON())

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
  project = (await api('/projects','POST',{name:'区域网络扩容 · 分区实施计划',use_template:false,
    start_date:date(-98),status_date:today,time_granularity:'day',progress_mode:'auto'})).id
  const rows=[]
  function add(name,parent,start,end,code) {
    const id=randomUUID()
    rows.push({id,name,parent_id:parent,task_code:String(code),order_index:rows.length,
      start_date:date(start),end_date:date(end),duration:(end-start)*1440,duration_unit:'day',
      is_milestone:start===end,auto_schedule:false})
    return id
  }
  const windows=[[-92,-84],[-82,-68],[-63,-57],[-51,-45],[-35,-25]]
  const roots=windows.map(([start,end],i)=>{
    const [,m,d]=date(start).split('-').map(Number), [,m2,d2]=date(end-1).split('-').map(Number)
    const range=m+'月'+d+'日–'+(m===m2?'':m2+'月')+d2+'日'
    return add('封网（'+range+'）',null,start,end,i+1)
  })
  const region = add('区公司（含南宁）',null,-45,66,6)
  add('核心机房联调',region,-45,-15,7)
  add('业务切换',region,20,66,8)
  const city = add('桂林',null,-23,94,49)
  const first = add('配套采购申请',city,-23,-8,50)
  const next = add('配套采购申请',first,-23,-8,60)
  const leaf = add('配套采购及到货',next,-23,-8,61)
  const siblings = ['配套采购及到货','搬迁临桂 2 台服务器','搬迁兴安 3 台服务器','搬迁灵川 2 台服务器',
    '搬迁荔浦 3 台服务器','搬迁平乐 3 台服务器','搬迁恭城 2 台服务器','搬迁恭城 2 台交换机','桂林节点验收']
    .map((name,i)=>add(name,city,-8+i*12,i===8?88:4+i*12,51+i))
  const other = add('柳州',null,10,94,62)
  add('柳州设备联调',other,10,94,63)
  await api('/tasks/'+project,'POST',rows)
  for(const id of siblings.slice(1,3)) {
    await api('/dependencies/'+project,'POST',{from_task_id:leaf,to_task_id:id,type:2,lag:0})
  }
  return {roots,region,city,first,next,leaf,siblings,other}
}

async function open() {
  await page.goto(base+'/projects/'+project,{waitUntil:'networkidle2'})
  await visible('[data-task-row]')
  await frames()
}

async function checkGrid(f) {
  const {roots,region,city,first,next,leaf,siblings,other}=f
  await page.focus('[aria-label="时间轴缩放"]')
  for(const key of ['Home','PageUp','PageUp']) { await page.keyboard.press(key); await frames() }
  await visible('[data-timeline-scroll][data-time-unit="月"]')
  await page.click('[aria-label="定位到状态日期"]')
  await frames()
  const ids=[...roots,region,city,first,next,leaf,...siblings,other]
  const wanted=['1','2','3','4','5','6','7','7.1','7.1.1','7.1.1.1',...siblings.map((_,i)=>'7.'+(i+2)),'8']
  assert.deepEqual(await Promise.all(ids.map(number)),wanted)
  await page.click(toggle(region))
  await gone('[data-outline="6.1"]')
  await visible(row(other))
  await page.mouse.move(0,0)
  await frames()
  assert.equal(await page.$('[data-outline="6.1"]'),null)
  assert.deepEqual(await Promise.all(ids.map(number)),wanted)
  assert.equal(await page.$eval(row(city)+' [data-grid-part=sequence]',e=>e.title),'层级编号 7 · 任务编码 49')
  for (const id of [city,first,next]) {
    assert.ok(await page.$eval(outline(id),e=>Number(getComputedStyle(e).fontWeight)>=600))
  }
  assert.ok(await page.$eval(outline(leaf),e=>Number(getComputedStyle(e).fontWeight)<600))
  assert.equal(await page.$eval('[data-task-drag-handle] svg',e=>getComputedStyle(e).visibility),'hidden')
  for(const [id,path] of [[next,'7.1.1'],[first,'7.1']]) {
    const hint='[data-group-add="'+id+'"] small'
    assert.equal(await page.$eval(hint,e=>e.title),path+' 配套采购申请')
  }
  await page.click('.gantt-grid-head [data-grid-part=name]')
  await page.hover(row(roots[3])+' [data-grid-part=sequence]')
  assert.equal(await page.$eval(row(roots[3])+' [data-task-drag-handle] svg',e=>getComputedStyle(e).visibility),'visible')
  await checkWidths()
  await shot('01-outline')
  const {x,y,width,height}=await box('.gantt-task-panel')
  await shot('00-numbering',{x,y,width,height})
  console.log('Grid',JSON.stringify({x,y,width,height}))
  await page.click(toggle(first))
  await gone(row(leaf))
  assert.equal(await number(siblings[0]),'7.2')
  assert.equal(await number(siblings.at(-1)),'7.10')
  assert.equal(await number(other),'8')
  await page.mouse.move(0,0)
  await shot('02-folded')
  await page.click(toggle(first))
  await visible(row(leaf))
  await page.click(toggle(city))
  await gone(row(first))
  assert.equal(await number(other),'8')
  await page.click(toggle(city))
  await visible(row(leaf))
  console.log('PASS outline, summary emphasis, handle, folding and stable siblings')
}

async function button(label,scope=modal) {
  const find=(label,scope)=>[...(document.querySelector(scope)?.querySelectorAll('button')||[])]
    .find(b=>!b.disabled && b.getClientRects().length && [b.textContent.trim(),b.title,b.getAttribute('aria-label')].includes(label))
  await page.waitForFunction(find,{},label,scope)
  const handle=await page.evaluateHandle(find,label,scope)
  await handle.asElement().click()
  await handle.dispose()
  await frames()
}

async function checkWidths() {
  const issues=await page.evaluate(()=>{
    const problems=[]
    const head=document.querySelector('.gantt-grid-head [data-grid-part=sequence]').getBoundingClientRect()
    if(document.querySelector('[data-grid-part=selection],.gantt-grid-head input[type=checkbox],[data-task-row] input[type=checkbox]'))
      problems.push('unexpected selection checkbox')
    const name=document.querySelector('.gantt-grid-head [data-grid-part=name]').getBoundingClientRect()
    if(Math.abs(head.right-name.left)>1) problems.push(['header gap',head.right,name.left])
    for(const e of document.querySelectorAll('.task-outline-number')) {
      const rect=e.parentElement.getBoundingClientRect(), text=e.getBoundingClientRect()
      const next=e.parentElement.nextElementSibling
      if(next.dataset.gridPart!=='name' || Math.abs(rect.right-next.getBoundingClientRect().left)>1)
        problems.push(['row gap',e.textContent])
      if(e.scrollWidth>e.clientWidth+1 || text.right>rect.right+1 ||
        Math.abs(rect.left-head.left)>1 || Math.abs(rect.right-head.right)>1)
        problems.push([e.textContent,rect.width,e.scrollWidth,e.clientWidth])
    }
    return problems
  })
  assert.deepEqual(issues,[])
}

async function checkSelection(f) {
  const {leaf,siblings}=f
  await page.click(outline(leaf))
  await page.click(outline(siblings[1]))
  await page.mouse.move(0,0)
  await frames()
  assert.deepEqual(await selectedNumbers(),['7.1.1.1','7.3'])
  assert.equal(await page.$eval(outline(leaf),e=>e.getAttribute('aria-pressed')),'true')
  await checkWidths()
  await shot('07-selected')
  await page.click(outline(leaf))
  assert.deepEqual(await selectedNumbers(),['7.3'])
  await page.hover(outline(leaf))
  const rowStyle=id=>page.$eval(row(id),el=>[getComputedStyle(el).backgroundColor,getComputedStyle(el.querySelector('.task-outline-number')).color])
  const hovered=await rowStyle(leaf), selected=await rowStyle(siblings[1])
  assert.notEqual(hovered[0],selected[0],'hover must differ from selection')
  assert.notEqual(hovered[1],selected[1],'only selected numbers use the selection color')
  await page.click(cell(siblings[0]))
  assert.deepEqual(await selectedNumbers(),['7.2'])
  await page.focus(outline(siblings[1]))
  await page.keyboard.press('Enter')
  await frames()
  assert.deepEqual(await selectedNumbers(),['7.2','7.3'])
  assert.equal(await page.$(cell(siblings[0])+' input'),null)
  await page.click(cell(siblings[0]))
  await page.keyboard.down('Shift')
  await page.click(outline(siblings[2]))
  await page.keyboard.up('Shift')
  assert.deepEqual(await selectedNumbers(),['7.2','7.3','7.4'])
  // macOS interprets Control-click as a context menu.
  const modifier=process.platform==='darwin'?'Meta':'Control'
  await page.keyboard.down(modifier)
  await page.click(cell(siblings[1]))
  await page.keyboard.up(modifier)
  assert.deepEqual(await selectedNumbers(),['7.2','7.4'])
  await page.focus(numberHeader)
  await page.keyboard.press('Space')
  await frames()
  assert.equal(await page.$eval(numberHeader,e=>e.getAttribute('aria-pressed')),'true')
  const visibleNumbers=await page.$$eval('.task-outline-number',els=>els.map(e=>e.textContent))
  assert.equal(visibleNumbers.length,await page.$eval('[data-gantt-grid]',e=>Number(e.dataset.rowCount)))
  assert.deepEqual(await selectedNumbers(),visibleNumbers)
  await page.click(toggle(f.region))
  await visible('[data-outline="6.1"]')
  assert.deepEqual(await selectedNumbers(),visibleNumbers)
  assert.equal(await page.$eval(numberHeader,e=>e.getAttribute('aria-pressed')),'false')
  await page.click(toggle(f.region))
  await gone('[data-outline="6.1"]')
  await page.click(numberHeader)
  assert.deepEqual(await selectedNumbers(),[])
  console.log('PASS task numbers, single, multiple, Shift, Ctrl/Cmd, keyboard and select all with collapsed tasks')
}

async function checkReference(f) {
  await page.click(cell(f.leaf))
  await page.click('button[title="编辑任务"]')
  await visible(modal+' .detail-subtitle')
  assert.equal(await page.$eval(modal+' .detail-subtitle span',e=>e.textContent),'#7.1.1.1')
  await page.click('[aria-label="关闭任务详情"]')
  await gone(modal)
  await page.click(cell(f.siblings[0]))
  await page.click('button[title="编辑任务"]')
  await visible(modal+' .detail-subtitle')
  assert.equal(await page.$eval(modal+' .detail-subtitle span',e=>e.textContent),'#7.2')
  const manual='.detail-constraints [role=switch][aria-label="手动排程"]'
  await button('限制')
  await visible(manual)
  assert.equal(await page.$eval(manual,e=>e.getAttribute('aria-checked')),'true')
  await button('前置')
  const input='[aria-label="前置任务编号"]', options='[aria-label="前置任务编号匹配结果"] [role=option]'
  await visible(input)
  for(const [query,id] of [['7.10',f.siblings.at(-1)],['#7.1.1.1',f.leaf]]) {
    await page.$eval(input,e=>e.select())
    await page.keyboard.type(query)
    await frames()
    assert.deepEqual(await page.$$eval(options,els=>els.map(e=>e.id.slice(-36))),[id])
  }
  await shot('03-reference')
  await page.keyboard.press('Enter')
  await visible(options+'[aria-selected=true]')
  assert.equal(await page.$eval(options+'[aria-selected=true]',e=>e.id.slice(-36)),f.leaf)
  assert.equal(await page.$eval(modal+' .detail-deps-table span',e=>e.textContent),'7.1.1.1')
  await button('限制')
  await visible(manual)
  assert.equal(await page.$eval(manual,e=>e.getAttribute('aria-checked')),'false')
  await button('保存')
  await gone(modal)
  assert.equal(await page.$eval('[data-action=save-plan]',e=>e.disabled),false)
  await page.click('button[title^="撤销"]')
  await frames()
  assert.equal(await page.$eval('[data-action=save-plan]',e=>e.disabled),true)
  console.log('PASS detail, exact 7.10 and #7.1.1.1, adding a dependency and undoing it')
}

async function checkFilter(f) {
  const input='[aria-label="筛选任务名称"]'
  await page.click('[aria-controls=workspace-filter-panel]')
  await visible(input)
  await page.type(input,'桂林节点验收')
  await page.waitForFunction(()=>document.querySelector('[data-gantt-grid]').dataset.rowCount==='2')
  await page.click('[aria-label="关闭筛选器"]')
  await gone(input)
  assert.deepEqual(await page.$$eval('.task-outline-number',els=>els.map(e=>e.textContent)),['7','7.10'])
  await page.mouse.move(0,0)
  await shot('04-filtered')
  await page.click(numberHeader)
  assert.deepEqual(await selectedNumbers(),['7','7.10'])
  await page.mouse.move(0,0)
  await shot('09-filter-selected')
  await page.click('[aria-controls=workspace-filter-panel]')
  await visible(input)
  await page.$eval(input,e=>e.select())
  await page.keyboard.press('Backspace')
  await page.click('[aria-label="关闭筛选器"]')
  await visible(row(f.leaf))
  assert.equal(await number(f.leaf),'7.1.1.1')
  assert.deepEqual(await selectedNumbers(),['7','7.10'])
  await page.click(outline(f.city))
  await page.click(outline(f.siblings.at(-1)))
  assert.deepEqual(await selectedNumbers(),[])
  console.log('PASS filtering to sibling 10, restoring full outline')
}

async function dragBefore(id, target) {
  const from = await page.$eval(`[data-task-row="${id}"] [title="拖动排序"]`, el => { const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
  const to = await page.$eval(`[data-task-row="${target}"]`, el => { const r = el.getBoundingClientRect(); return { x: r.x + 10, y: r.y + 4 }; });
  await page.mouse.move(from.x, from.y); await page.mouse.down(); await page.mouse.move(to.x, to.y, { steps: 15 }); await page.mouse.up();
}

async function checkReorder(f) {
  const ids=[f.siblings[0],f.siblings[1],f.siblings[2],f.leaf,f.other]
  const read=()=>Promise.all(ids.map(number))
  const initial=await read()
  assert.deepEqual(initial,['7.2','7.3','7.4','7.1.1.1','8'])
  await dragBefore(ids[2],ids[0])
  await frames()
  assert.deepEqual(await read(),['7.3','7.4','7.2','7.1.1.1','8'])
  await page.click('button[title^="撤销"]')
  await frames()
  assert.deepEqual(await read(),initial)
  console.log('PASS reordering and undo, no renumbering outside the affected branch')
}

async function toggleColumns(labels=['前置','后继','开始时间']) {
  await page.click('.gantt-grid-head .task-column-add')
  await visible('.task-column-menu')
  for(const label of labels) {
    const option=await page.evaluateHandle(label=>[...document.querySelectorAll('.task-column-menu label')]
      .find(e=>e.textContent.trim()===label)?.querySelector('input'),label)
    assert.ok(option.asElement(),label)
    await option.asElement().click()
    await option.dispose()
  }
  await page.keyboard.press('Escape')
  await gone('.task-column-menu')
}

async function checkColumns(f) {
  const from=f.leaf, to=f.siblings[1]
  const pred=row(to)+' [data-col=pred]', succ=row(from)+' [data-col=succ]'
  const grid='[data-gantt-grid]'
  const reference=selector=>page.$eval(selector+' span[title]',e=>[e.textContent,e.title])
  const readLink=()=>Promise.all([reference(pred),reference(succ)])
  const initial=[['7.1.1.1','7.1.1.1'],['7.3,7.4','7.3,7.4']]
  await toggleColumns()
  await visible(pred)
  await visible(succ)
  await frames()
  assert.deepEqual(await readLink(),initial)
  await page.mouse.move(0,0)
  await page.click('.gantt-grid-head [data-grid-part=name]')
  const labelSizes=await page.$$eval('.gantt-grid-head [title^="点击排序"]',els=>els
    .filter(e=>['前置','后继'].includes(e.textContent)).map(e=>[e.textContent,e.scrollWidth<=e.clientWidth]))
  assert.deepEqual(labelSizes,[['前置',true],['后继',true]])
  for(const selector of [pred,succ]) {
    assert.ok(await page.$eval(selector+' span[title]',e=>e.scrollWidth<=e.clientWidth))
  }
  await shot('06-references')
  await page.click(pred)
  const copied=await page.$eval(grid,e=>{
    const clipboardData=new DataTransfer()
    e.dispatchEvent(new ClipboardEvent('copy',{clipboardData,bubbles:true,cancelable:true}))
    return clipboardData.getData('text/plain')
  })
  assert.equal(copied,'7.1.1.1')
  const sort='.gantt-grid-head button[title="排序"]'
  await page.click(sort)
  await page.click(sort)
  await frames()
  const order=await page.$$eval('.task-outline-number',items=>items.map(e=>e.textContent))
  assert.ok(order.includes('7.10') && order.indexOf('7.10')<order.indexOf('7.3'),'Start dates should be descending')
  assert.deepEqual(await readLink(),initial)
  assert.equal(await number(f.first),'7.1')
  await page.click(sort)
  await frames()
  await page.$eval('.gantt-task-panel',e=>{e.scrollLeft=0})
  await frames()
  await dragBefore(f.siblings[0],f.first)
  await frames()
  assert.equal(await number(from),'7.2.1.1')
  assert.deepEqual(await readLink(),[['7.2.1.1','7.2.1.1'],['7.3,7.4','7.3,7.4']])
  await page.click('button[title^="撤销"]')
  await frames()
  assert.deepEqual(await readLink(),initial)
  await toggleColumns()
  await gone(pred)
  await gone(succ)
  console.log('PASS references and copy, temporary column sort, renumbering a whole subtree')
}

async function checkInactiveField(f) {
  const field=row(f.roots[0])+' [data-col=inactive] input[type=checkbox]'
  await toggleColumns(['无效'])
  await visible(field)
  await page.click(cell(f.roots[1]))
  assert.deepEqual(await selectedNumbers(),['2'])
  assert.equal(await page.$eval(field,el=>el.checked),false)
  await page.click(field)
  await frames()
  assert.equal(await page.$eval(field,el=>el.checked),true)
  assert.deepEqual(await selectedNumbers(),['2'])
  await page.click('button[title^="撤销"]')
  await frames()
  assert.equal(await page.$eval(field,el=>el.checked),false)
  await toggleColumns(['无效'])
  await gone(field)
  console.log('PASS optional inactive field remains editable independently of row selection')
}

async function checkDepth(f) {
  const {city,first,next,leaf,siblings,other}=f
  const paths=()=>Promise.all([city,first,next,leaf,siblings[0],siblings.at(-1),other].map(number))
  const initial=['7','7.1','7.1.1','7.1.1.1','7.2','7.10','8']
  assert.deepEqual(await paths(),initial)
  await page.click(cell(first))
  await button('任务操作','[data-toolbar-row=tasks]')
  await button('提升任务层级','[role=menu]')
  await frames()
  const promoted=['7','8','8.1','8.1.1','7.1','7.9','9']
  assert.deepEqual(await paths(),promoted)
  await page.click('button[title^="撤销"]')
  await frames()
  assert.deepEqual(await paths(),initial)
  await page.click('button[title^="重做"]')
  await frames()
  assert.deepEqual(await paths(),promoted)
  await page.click('button[title^="撤销"]')
  await frames()
  assert.deepEqual(await paths(),initial)
  await page.click(cell(siblings[0]))
  await button('任务操作','[data-toolbar-row=tasks]')
  await button('降为子任务','[role=menu]')
  await frames()
  assert.deepEqual(await paths(),['7','7.1','7.1.1','7.1.1.1','7.1.2','7.9','8'])
  await page.click('button[title^="撤销"]')
  await frames()
  assert.deepEqual(await paths(),initial)
  console.log('PASS changing depth, descendant and root paths, undo and redo')
}

async function checkPhones(f) {
  for(const width of [768,540,320,375,390]) {
    await page.setViewport({width,height:844,isMobile:true,hasTouch:true,deviceScaleFactor:2})
    await open()
    if(await page.$('[data-outline="6.1"]')) await page.tap(toggle(f.region))
    await visible(row(f.leaf))
    await frames()
    assert.equal(await number(f.leaf),'7.1.1.1')
    await checkWidths()
    if (width===390) {
      await page.tap('.gantt-grid-head [data-grid-part=name]')
      await shot('05-phone')
    }
    await page.tap(outline(f.city))
    await page.tap(outline(f.leaf))
    await frames()
    assert.deepEqual(await selectedNumbers(),['7','7.1.1.1'])
    if(width===390) await shot('08-phone-selected')
    await page.tap(outline(f.leaf))
    await page.tap(outline(f.city))
    await frames()
    assert.deepEqual(await selectedNumbers(),[])
    await page.$eval('[data-gantt-grid]',e=>{e.scrollTop=e.scrollHeight})
    await visible(row(f.siblings.at(-1)))
    assert.equal(await number(f.siblings.at(-1)),'7.10')
    await checkWidths()
  }
  console.log('PASS touch widths 320, 375, 390, 540, 768: no clipping or header drift')
}

async function main(){
  assert.ok(process.env.WORKSPACE_TEST_PASSWORD)
  token=(await api('/auth/login','POST',{login:process.env.WORKSPACE_TEST_USER||'admin',password:process.env.WORKSPACE_TEST_PASSWORD})).token
  const f=await fixture()
  const state=()=>api('/tasks/'+project+'?save_state=1')
  const before=await state()
  const saved=await api('/tasks/'+project)
  for(const plan of [before,saved]) {
    assert.deepEqual(plan.dependencies.map(d=>[d.from_task_id,d.to_task_id]),[
      [f.leaf,f.siblings[1]],[f.leaf,f.siblings[2]],
    ])
  }
  browser=await puppeteer.launch({headless:true,protocolTimeout:20000})
  page=await browser.newPage()
  page.setDefaultTimeout(7000)
  await page.setViewport(desktop)
  await page.emulateTimezone('Asia/Shanghai')
  page.on('dialog',async d=>{errors.push(d.message());await d.dismiss()})
  page.on('pageerror',err=>errors.push(err.message))
  page.on('request',req=>{
    const path=new URL(req.url()).pathname
    if(path.startsWith('/api/') && !['GET','HEAD','OPTIONS'].includes(req.method()))writes.push([req.method(),path])
  })
  await page.setCookie({name:'token',value:token,url:base})
  await open()
  await checkGrid(f)
  await checkSelection(f)
  await checkReference(f)
  await checkFilter(f)
  await checkReorder(f)
  await checkDepth(f)
  await checkColumns(f)
  await checkInactiveField(f)
  await checkPhones(f)
  assert.deepEqual(writes,[])
  assert.deepEqual(errors,[])
  assert.deepEqual(await state(),before)
  console.log('PASS unchanged tasks and plan')
}
main().catch(async e=>{
  console.error(e,errors,writes)
  process.exitCode=1
  await page?.screenshot({path:path.join(output,'failure.png')}).catch(()=>{})
}).finally(async()=>{
  try { await browser?.close() } finally { if(project) await api('/projects/'+project,'DELETE') }
})
