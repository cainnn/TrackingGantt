const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const fs = require('node:fs'), path=require('node:path'), puppeteer=require('puppeteer')
const base = process.env.TEAM_TEST_URL
assert.equal(base,'http://127.0.0.1:3176')
assert.equal(process.env.TEAM_TEST_DATABASE,'detail_test')
const output=process.env.PROJECT_UI_PREVIEW_DIR || fs.mkdtempSync(path.join(require('node:os').tmpdir(),'project-ui-'))
fs.mkdirSync(output,{recursive:true})
const errors = [], projects = [], mutations = []
let page, browser, token
const wait=ms=>new Promise(res=>setTimeout(res,ms))
const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
const present=sel=>page.waitForSelector(sel,{visible:true})
const hidden=sel=>page.waitForSelector(sel,{hidden:true})
async function click(s,text) {
 const b=await page.waitForFunction((s,text)=>[...document.querySelectorAll(s)].find(n=>n.getClientRects().length&&!n.disabled&&n.innerText.trim()===text),{},s,text)
 await b.asElement().click()
}
const view=async n=>{await click('.project-view-nav button',n);await wait(220);await frames()}
const capture=async (n,options={})=>{await frames();await page.screenshot({path:path.join(output,n+'.png'),...options})}
async function api(route, method='GET', body) {
  const res = await fetch(base+'/api'+route, {
    method, headers:{ 'Content-Type':'application/json', 'x-gantt-confirmed-save':'1', ...(token && {Authorization:'Bearer '+token}) },
    body:body && JSON.stringify(body), signal:AbortSignal.timeout(30000),
  })
  const data = await res.json()
  assert.ok(res.ok && data.ok, route+' '+(data.error || res.status))
  return data.value
}
const today = new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date())
const date = d => new Date(Date.parse(today+'T00:00:00Z') + (d-14)*86400000).toISOString().slice(0,10)
async function fixture(mode='auto') {
  const project=await api('/projects','POST',{name:'CDN 十三期工程 · '+(mode==='auto'?'网络扩容':'施工排期核对'),planning_status:'draft',start_date:date(1),status_date:date(11),progress_mode:mode,time_granularity:'day',use_template:false})
  projects.push(project.id)
  const rows=[]
  const add=(name,start,end,parent_id=null,person='')=>{
    const id=randomUUID()
    rows.push({name,id,order_index:rows.length+1,task_code:String(rows.length+10),parent_id,assignee:person,
      start_date:date(start),end_date:date(end),duration:(end-start)*1440,duration_unit:'day',is_milestone:start===end,percent_done:rows.length%3===0?0:rows.length%3===1?35:100,auto_schedule:false})
    return id
  }
  const first=add('核心网络改造',1,20)
  const child=add('城域网设备到货与验收',2,7,first,'工程组')
  const mid=add('汇聚层设备上架及布线',7,14,first,'李岚')
  const late=add('设备联调与割接',14,19,first,'现场监理')
  add('核心节点验收',19,19,first,'采购部')
  const group=add('桂林',11,29)
  const sub=add('配套采购申请',11,16,group)
  add('配套采购及到货',11,16,sub,'采购部')
  for(const [i,t] of ['搬迁临桂2台服务器','搬迁兴安3台服务器','搬迁灵川3台服务器','搬迁平乐3台服务器','搬迁恭城2台服务器','搬迁恭城2台交换机','设备上电','配套联调与测试'].entries())add(t,16+i,20+i,group,['李岚','采购部','杨振',''][i%4])
  const other=add('柳州',21,33)
  add('设备安装',22,31,other,'工程组')
  add('竣工验收',31,31,other)
  await api('/tasks/'+project.id,'POST',rows)
  for(const [a,b] of [[child,mid],[mid,late]])await api('/dependencies/'+project.id,'POST',{from_task_id:a,to_task_id:b,type:2,lag:0})
  return {project,rows,first,child,mid,late,group,sub,other}
}
const row=id=>'[data-task-row="'+id+'"]'
const size=async(width=1660,height=900)=>{await page.setViewport({width,height,deviceScaleFactor:1});await frames()}
async function open(f){
 await page.goto(base+'/projects/'+f.project.id,{waitUntil:'networkidle2'})
 await present(row(f.child));await present('.project-star');await wait(250);await frames()
}
async function verifyList(f){
 await view('列表')
 const list='.project-task-list', footer='[data-list-footer=open]', input=footer+' input'
 const state=()=>page.$eval('.project-view-bar',n=>n.innerText)
 await present(footer)
 assert.match(await state(),new RegExp(date(11)))
 assert.equal(await page.$('[data-list-footer=done]'),null,'no future task should be assigned to the completed group')
 assert.equal(await page.$eval('[data-list-task="'+f.mid+'"] .list-assigned',el=>el.textContent),'李岚')
 assert.equal(await page.$eval('[data-list-task="'+f.mid+'"] i[data-initial]',el=>el.dataset.initial),'李')
 await capture('list')
 await page.click(list+' [aria-label="收起打开"]')
 await hidden(footer)
 await page.click(list+' [aria-label="展开打开"]')
 await page.click(footer+' [data-new=task]')
 await present(input)
 for(const name of ['敷设尾纤','新站开通']){
   await page.type(input,name)
   await page.keyboard.press('Enter')
   await page.waitForFunction(n=>[...document.querySelectorAll('.list-task-name')].some(b=>b.textContent===n),{},name)
   await present(input+':focus')
   assert.equal(await page.$eval(input,e=>e.value),'')
 }
 await page.type(input,'取消录入')
 await page.keyboard.press('Escape')
 await hidden(input)
 assert.equal(await page.$eval(list,e=>e.innerText.includes('取消录入')),false)
 await page.click(footer+' [data-new=milestone]')
 await page.type(input,'割接完成')
 await capture('list-add')
 await page.click(footer+' button[type=submit]')
 await hidden(input)
 const created='.list-selected[data-list-task]'
 await present(created+' .list-milestone-icon')
 assert.equal(await page.$eval(created+' [data-stage]',el=>el.dataset.stage),'open')
 assert.equal(await page.$eval(created+' [data-column=start]',el=>el.innerText),date(12).replaceAll('-','/'))
 await page.click('.list-name-sort')
 await present('[aria-sort=ascending]')
 await page.click('.list-name-sort')
 await present('[aria-sort=descending]')
 await page.select('[aria-label="任务列表排序"]','order')
 await page.click('[aria-label="反转排序"]')
 assert.match(await state(),new RegExp(date(11)))
 await page.select('[aria-label="分组依据"]','type')
 assert.equal(await page.$('[data-list-footer=task] [data-new=milestone]'),null)
 assert.ok(await page.$('[data-list-footer=milestone] [data-new=milestone]'))
 await page.select('[aria-label="分组依据"]','assigned')
 assert.equal(await page.$$eval('[data-list-footer]',ns=>ns.every(n=>n.dataset.listFooter==='[]')),true)
 await page.select('[aria-label="分组依据"]','stage')
 for(let i=0;i<3;i++){await page.click('[aria-label=撤销计划更改]');await frames()}
 await page.waitForFunction(()=>!document.querySelector('.project-task-list')?.innerText.includes('敷设尾纤'))
 assert.equal(await page.$$eval('[data-list-task]',els=>els.length),f.rows.length-4)
 await size(390,844)
 await capture('list-phone')
 await size()
 await view('甘特图')
 await present('[data-action=save-plan]:disabled')
 console.log('PASS list groups, assignees, repeated entry, milestone cutoff, cancellation, undo and sorting')
}

const key=async (modifier,k)=>{
 await page.keyboard.down(modifier)
 try { await page.keyboard.press(k) } finally { await page.keyboard.up(modifier) }
 await frames()
}
async function verifyGrid(f){
 const name=id=>row(id)+' [data-col=name]'
 const text=id=>page.$eval(name(id)+' span[title]',n=>n.title)
 const outline=id=>page.$eval(row(id)+' [data-outline]',n=>n.dataset.outline)
 const undo=async()=>{ await page.click('button[title^="撤销"]:enabled');await frames() }
 const edit=name(f.mid)+' input'
 const dialog='[role=dialog][aria-label=编辑任务]'
 const btn='[aria-label=添加或隐藏任务列]'
 const from=f.rows[2].name
 const toggleColumns=async()=>{
   await page.click(btn)
   await click('.task-column-shortcut','已分配和状态')
   await present(row(f.mid)+' [data-col=assigned]')
   await click('.task-column-menu label','持续时间')
   await page.keyboard.press('Escape')
   await hidden('.task-column-menu')
   await frames()
 }
 await toggleColumns()
 assert.equal(await page.$eval(row(f.mid)+' [data-col=assigned]',n=>n.innerText.trim()),'李岚')
 for(const [id,state] of [[f.mid,'started'],[f.child,'completed'],[f.late,'notstarted']])assert.ok(await page.$(row(id)+' [data-state='+state+']'),state)
 assert.equal(await page.$('[data-task-row] input[type=checkbox]'),null)
 await page.click(name(f.mid))
 await page.keyboard.press('Space')
 await present(edit+':focus')
 assert.equal(await page.$eval(edit,n=>n.value),from)
 await page.$eval(edit,n=>n.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,bubbles:true,cancelable:true})))
 assert.ok(await page.$(edit+':focus'))
 await capture('inline')
 await page.keyboard.type('复核链路')
 await page.click(name(f.mid)+' [aria-label=确认名称]')
 await hidden(edit)
 assert.equal(await text(f.mid),'复核链路')
 await undo()
 assert.equal(await text(f.mid),from)
 await page.click(name(f.mid),{clickCount:2})
 await present(edit)
 await page.keyboard.type('未确认草稿')
 await page.keyboard.press('Escape')
 assert.equal(await text(f.mid),from)
 await page.click(name(f.mid))
 await key('Shift','Enter')
 await present(dialog)
 assert.equal(await page.$eval(dialog+' [aria-label=任务名称]',n=>n.value),from)
 await capture('detail')
 await page.click('[aria-label=关闭任务详情]')
 await hidden(dialog)
 await page.hover(name(f.child))
 await page.click(row(f.child)+' [title^=任务设置]')
 await present(dialog)
 assert.equal(await page.$eval(dialog+' [aria-label=任务名称]',n=>n.value),f.rows[1].name)
 await page.click('[aria-label=关闭任务详情]')
 await hidden(dialog)
 await page.click(name(f.first)+' span[title]')
 await key('Shift','ArrowUp')
 await hidden(row(f.mid))
 await key('Shift','ArrowDown')
 await present(row(f.mid))
 const moved=f.rows[9].id
 assert.equal(await outline(moved),'2.3')
 await page.click(name(moved))
 await key('Shift','ArrowRight')
 assert.equal(await outline(moved),'2.2.1')
 await key('Shift','ArrowLeft')
 assert.equal(await outline(moved),'2.3')
 await undo()
 assert.equal(await outline(moved),'2.2.1')
 await undo()
 assert.equal(await outline(moved),'2.3')
 const duration=row(f.mid)+' [data-col=duration]'
 await page.click(duration)
 if(!await page.$(duration+' input'))await page.keyboard.press('Enter')
 await present(duration+' input')
 const value=async()=>page.$eval(duration+' input',n=>Number(n.value))
 const days=await value()
 await key('Shift','ArrowUp')
 assert.equal(await value(),days+10)
 await page.keyboard.press('ArrowDown')
 assert.equal(await value(),days+9)
 await page.keyboard.press('Escape')
 await hidden(duration+' input')
 await page.hover(name(f.rows[8].id))
 await capture('columns')
 const add='[data-group-add="'+f.sub+'"]'
 const input=add+' input'
 await page.click(add+' [data-add-kind=task]')
 for(const n of ['配套复核','机架验收']){
   await present(input+':focus')
   await page.type(input,n)
   await page.keyboard.press('Enter')
   await frames()
   assert.equal(await page.$eval(input+':focus',n=>n.value),'')
   assert.equal(await page.$eval(add,n=>n.previousElementSibling.querySelector('[data-col=name] span[title]').title),n)
 }
 await page.keyboard.press('Enter')
 await hidden(input)
 await undo();await undo()
 assert.equal(await page.$$eval('[data-task-row]',nodes=>nodes.length),f.rows.length)
 await page.click(name(f.mid))
 await page.keyboard.press('F2')
 await present(edit)
 await page.keyboard.type('变更核对')
 await page.keyboard.press('Enter')
 await hidden(edit)
 await present('[data-action=save-plan]:enabled')
 await key('Control','s')
 await present('[aria-label=保存前排程提示],[aria-label=变更审核]')
 assert.deepEqual(mutations,[])
 const original=await api('/tasks/'+f.project.id)
 assert.equal(original.tasks.find(t=>t.id===f.mid).name,from)
 console.log('PASS grid inline edit, IME, settings, WBS, duration, continuous entry and save review without writes')
}
async function run(){
 token=(await api('/auth/login','POST',{login:'admin',password:process.env.WORKSPACE_TEST_PASSWORD})).token
 const f=await fixture()
 browser=await puppeteer.launch({headless:true,args:['--no-sandbox']})
 page=await browser.newPage()
 page.setDefaultTimeout(6000)
 page.on('pageerror',e=>errors.push(e.message.slice(0,160)))
 page.on('response',r=>{if(r.status()>=400&&r.url().includes('/api/'))errors.push([r.status(),new URL(r.url()).pathname])})
 page.on('request',r=>{if(r.method()!=='GET'&&r.url().includes('/api/'))mutations.push([r.method(),new URL(r.url()).pathname])})
 await page.setCookie({name:'token',value:token,url:base})
 await size()
 await open(f)
 await verifyList(f)
 await verifyGrid(f)
 console.log('Finished',output,errors,mutations)
 assert.deepEqual(errors,[])
}
run().catch(async e=>{console.error(e,errors);if(page)await capture('failed').catch(()=>{}); process.exitCode=1}).finally(async()=>{
 if(browser)await browser.close()
 for (const id of projects) await api('/projects/'+id,'DELETE')
})
