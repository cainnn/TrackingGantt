// End-to-end test with real projects on a disposable local database only.
const assert = require('node:assert/strict')
const {randomUUID} = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const puppeteer = require('puppeteer')
const XLSX = require('xlsx')
const base = process.argv[2] || 'http://127.0.0.1:3176'
assert.equal(new URL(base).hostname,'127.0.0.1')
const output = fs.mkdtempSync(path.join(os.tmpdir(),'gantt-task-detail-ui-'))
console.log('Output:',output)
const projects=[],errors=[]
let token,browser,page
const modal='[role="dialog"][aria-label="编辑任务"]'
const fieldsOnly='[role="dialog"][aria-label="编辑自定义字段"]'
const listFields='.task-column-menu[aria-label="自定义字段"]'
async function api(route,method='GET',body) {
  const r=await fetch(base+'/api'+route,{method,headers:{
    ...(token&&{Authorization:'Bearer '+token}),'Content-Type':'application/json','x-gantt-confirmed-save':'1'
  },body:body && JSON.stringify(body),signal:AbortSignal.timeout(20000)})
  const d=await r.json()
  assert.ok(r.ok && d.ok,route+' '+(d.error||r.status))
  return d.value
}
async function fixture(hourly) {
  const date=(day,h=9)=>'2026-12-'+String(day).padStart(2,'0')+(hourly?'T'+String(h).padStart(2,'0')+':00':'')
  const project=await api('/projects','POST',{name:hourly?'机房联调 · 小时计划':'园区网络升级工程',planning_status:'draft',
    time_granularity:hourly?'hour':'day',status_date:date(14),start_date:date(1),use_template:false})
  projects.push(project.id)
  const amount=randomUUID(),site=randomUUID(), group=randomUUID()
  const names=['核心网络改造','现场勘查与施工准备','完成机柜配线','设备到货验收','交换机上架与联调','配置迁移与连通测试','核心链路割接','业务验证','资料归档','运维交接','项目验收']
  const tasks=names.map((name,i)=>{
    const start=i===0?1:i===4?11:i*2+2
    const end=i===0?25:i===4?17:start+2
    return {id:i===0?group:randomUUID(),name,parent_id:i===0?null:group,task_code:'T'+i,order_index:i,
      start_date:date(start),end_date:date(end),duration:(end-start)*1440,auto_schedule:false,duration_unit:hourly?'hour':'day',
      ...(i===4?{assignee:'工程组',note:'完成核心交换机堆叠配置，核查光模块和上联端口状态。',deadline:date(20),
        custom_fields:[{id:amount,name:'设备数量',type:'number',unit:'台'},{id:site,name:'机房编号',type:'text'}],
        custom_values:{[amount]:'6',[site]:'A3-02'}}:{})}
  })
  await api('/tasks/'+project.id,'POST',tasks)
  return {project,task:tasks[4],other:tasks[5],amount,site}
}
const frames=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))))
async function button(label,scope=modal) {
  const find=(label,scope)=>[...(document.querySelector(scope)?.querySelectorAll('button')||[])]
    .find(b=>!b.disabled && b.getClientRects().length && [b.textContent.trim(),b.title,b.getAttribute('aria-label')].includes(label))
  await page.waitForFunction(find,{},label,scope)
  const handle=await page.evaluateHandle(find,label,scope)
  await handle.asElement().click()
  await handle.dispose()
  await frames()
}
async function fill(selector,value) {
  await page.waitForSelector(selector,{visible:true})
  await page.click(selector,{clickCount:3})
  await page.keyboard.press('Backspace')
  if(value) await page.type(selector,value)
  assert.equal(await page.$eval(selector,e=>e.value),value)
}
async function openProject(project,task) {
  await page.goto(base+'/projects/'+project.id,{waitUntil:'networkidle2'})
  await page.click('[data-task-cell="'+task.id+'"][data-col=name]')
  await page.click('button[title="编辑任务"]')
  await page.waitForSelector(modal+' input[aria-label="设备数量"]')
  await page.waitForSelector(modal+' .detail-recorded')
  await frames()
}
async function shot(name) {await page.screenshot({path:path.join(output,name+'.png')})}
async function checkListExport(task,other) {
  const cdp=await page.createCDPSession()
  await cdp.send('Page.setDownloadBehavior',{behavior:'allow',downloadPath:output})
  await button('导出','.task-list-toolbar')
  const file=path.join(output,'任务列表.xlsx')
  for(let i=0;i<100&&!fs.existsSync(file);i++)await new Promise(done=>setTimeout(done,100))
  const workbook=XLSX.read(fs.readFileSync(file))
  const rows=XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]],{header:1})
  const [headers]=rows
  assert.deepEqual(headers.slice(-3),['设备数量','机房编号','工单编号'])
  const row=t=>rows.find(r=>r[headers.indexOf('任务名称')]===t.name)
  assert.equal(row(task)[headers.indexOf('设备数量')],'0 台')
  assert.equal(row(other)[headers.indexOf('设备数量')],'12 台')
  assert.equal(row(task)[headers.indexOf('机房编号')],'A3-02')
  assert.equal(row(other)[headers.indexOf('工单编号')],'WK-039')
  await cdp.detach()
}
async function checkLayout(width,height,tag) {
  await page.setViewport({width,height})
  await frames()
  const layout=await page.$eval('.task-editor',el=>{
    const body=el.querySelector('.detail-body'), footer=el.querySelector('.detail-footer')
    const panel=el.getBoundingClientRect()
    const dates=[...el.querySelectorAll('.detail-dates input[type="text"]')].map(input=>{
      const icon=input.parentElement.querySelector('button').getBoundingClientRect()
      const range=document.createElement('canvas').getContext('2d')
      range.font=getComputedStyle(input).font
      const right=input.getBoundingClientRect().x+parseFloat(getComputedStyle(input).paddingLeft)+range.measureText(input.value||input.placeholder).width
      return [input.getAttribute('aria-label'),Math.floor(icon.x-right)]
    })
    return {overflow:body.scrollWidth-body.clientWidth,panel:Math.round(panel.right),footer:Math.round(footer.getBoundingClientRect().bottom),
      header:Math.round(panel.top),bar:Math.round(document.querySelector('.project-view-bar').getBoundingClientRect().bottom),dates}
  })
  assert.ok(layout.overflow<2,JSON.stringify({width,layout}))
  assert.equal(layout.panel,width)
  assert.equal(layout.footer,height)
  if(width>760&&height>600) assert.equal(layout.header,layout.bar)
  assert.equal(layout.dates.length,3)
  assert.ok(layout.dates.every(([,gap])=>gap>=1),JSON.stringify({width,layout}))
  if(tag)await shot(tag)
}
async function main() {
  token=(await api('/auth/login','POST',{login:process.env.ATTR_UI_USER||'admin',password:process.env.ATTR_UI_PASSWORD||'admin123'})).token
  const {project,task,other,amount}=await fixture(false)
  browser=await puppeteer.launch({headless:true})
  page=await browser.newPage()
  page.setDefaultTimeout(10000)
  page.on('pageerror',err=>errors.push(err.message))
  page.on('dialog',async d=>{errors.push(d.message());await d.dismiss()})
  await page.setCookie({name:'token',value:token,url:base})
  await page.setViewport({width:1700,height:944})
  await openProject(project,task)
  assert.equal(await page.$eval(modal,e=>e.textContent.includes('自定义属性')),false)
  assert.equal(await page.$eval(modal+' [aria-label="设备数量"]',el=>el.value),'6')
  assert.ok(await page.$(modal+' [role=progressbar]'))
  assert.equal(await page.$(modal+' [aria-label="填报完成比例"]'),null)
  assert.equal(await page.$eval(modal+' [aria-label="任务描述"]',el=>el.value),task.note)
  await checkLayout(1700,944,'01-desktop')
  await checkLayout(1366,768,'02-laptop')
  await checkLayout(390,844,'03-phone')
  await checkLayout(320,640)
  await checkLayout(1700,944)
  console.log('PASS desktop, mobile and day calendar widths')
  const countInput=modal+' input[aria-label="设备数量"]'
  await fill(countInput,'17')
  await page.mouse.click(300,200)
  await page.waitForSelector('.detail-discard')
  await button('继续编辑')
  assert.equal(await page.$eval(countInput,e=>e.value),'17')
  await fill(countInput,'6')
  await button('管理字段')
  await button('停用')
  await button('完成设置')
  assert.equal(await page.$(countInput),null)
  await button('管理字段')
  await button('启用')
  await button('完成设置')
  assert.equal(await page.$eval(countInput,e=>e.value),'6')
  const deadline=modal+' input[aria-label="截止日期"]'
  await fill(deadline,'20260230')
  await page.keyboard.press('Enter')
  await page.waitForSelector(deadline+'[aria-invalid="true"]')
  await button('保存')
  await page.waitForSelector('.detail-error')
  await button('限制')
  assert.equal(await page.$eval(deadline,e=>e.value),'20260230')
  await fill(deadline,'20261220')
  await page.keyboard.press('Enter')
  await page.waitForSelector(deadline+'[aria-invalid="false"]')
  await page.waitForSelector('.detail-error',{hidden:true})
  await button('关闭任务详情')
  await page.waitForSelector(modal,{hidden:true})
  assert.ok(await page.$('[data-action=save-plan]:disabled'))
  await page.click('[data-action="toggle-fullscreen"]')
  await page.waitForSelector('.project-shell[data-project-fullscreen]')
  await page.click('[data-task-cell="'+task.id+'"][data-col=name]')
  await page.click('button[title="编辑任务"]')
  await page.waitForSelector(countInput)
  await frames()
  assert.ok(await page.$eval('.task-editor',el=>!document.fullscreenElement||document.fullscreenElement.contains(el)))
  await button('取消')
  await page.click('[data-action="toggle-fullscreen"]')
  await page.waitForSelector('.project-shell[data-project-fullscreen]',{hidden:true})
  await openProject(project,task)
  console.log('PASS discard protection, archive/reactivate, invalid calendar date, clean close and fullscreen')
  for(const label of ['前置','后续','限制','生命周期']){
    await button(label)
    await page.waitForSelector(label==='前置'?'[aria-label="前置任务编号"]':label==='后续'?'[aria-label="后续任务编号"]':label==='限制'?'.detail-constraints':'[data-detail-tab="history"]')
    if(label==='限制'){
      const dimensions=await page.$$eval('.detail-constraints [role=switch]',buttons=>buttons.map(b=>[b.offsetWidth,b.offsetHeight]))
      assert.equal(dimensions.length,3)
      assert.ok(dimensions.every(([w,h])=>w>=34&&h>=18),JSON.stringify(dimensions))
      const toggle='.detail-constraints [role=switch][aria-label="手动排程"]'
      for(const state of ['false','true']){
        await page.click(toggle)
        await page.waitForSelector(toggle+'[aria-checked="'+state+'"]')
        assert.equal(await page.$eval('.detail-constraints select',s=>s.disabled),state==='true')
      }
    }
    await button('通用')
  }
  await page.waitForSelector(modal+' .detail-actions button:enabled')
  const priority=modal+' [aria-label="任务优先级"]'
  await page.select(priority,'high')
  await page.waitForFunction(sel=>document.querySelector(sel)?.value==='high'&&!document.querySelector(sel).disabled,{},priority)
  await button('修改估算工时')
  await fill('[aria-label="预计小时数"]','4')
  await button('保存估算工时')
  await page.waitForFunction(()=>document.querySelector('[aria-label="修改估算工时"]')?.textContent==='4 小时')
  const meta=(await api('/projects/'+project.id+'/workspace')).taskMeta[task.id]
  assert.equal(meta.priority,'high')
  assert.equal(meta.effortHours,4)
  await page.click(modal+' .detail-actions button')
  await page.waitForSelector('.allocation-picker')
  await page.click('[aria-label="关闭分配面板"]')
  await page.waitForSelector('.allocation-picker',{hidden:true})
  await button('记录时间')
  await page.waitForSelector('.detail-activity')
  await fill('[aria-label="工作说明"]','联调验收')
  await button('记录工时')
  await page.waitForFunction(()=>document.querySelector('.detail-activity li')?.textContent.includes('联调验收'))
  const activity='/workspace/activity?kind=time&project='+project.id+'&task='
  assert.equal((await api(activity+task.id)).length,1)
  assert.equal((await api(activity+other.id)).length,0)
  await button('通用')
  await page.waitForFunction(()=>document.querySelector('.detail-recorded')?.textContent.includes('我已记录 1 小时'))
  await button('附加文件')
  const file=path.join(output,'联调清单.txt')
  fs.writeFileSync(file,'临时验收记录')
  await (await page.waitForSelector('.detail-activity input[type=file]')).uploadFile(file)
  await button('上传附件')
  await page.waitForFunction(()=>document.querySelector('.detail-activity li')?.textContent.includes('联调清单.txt'))
  await button('通用')
  await button('留下评论')
  await fill('textarea[aria-label="任务评论"]','测试项目内的评论')
  await button('发送评论')
  await page.waitForFunction(()=>document.querySelector('.detail-activity li')?.textContent.includes('测试项目内的评论'))
  await button('通用')
  await button('取消')
  assert.ok(await page.$('[data-action=save-plan]:disabled'))
  console.log('PASS dependencies, constraints, history and task-scoped workspace entries')
  await button('列表','.project-view-nav')
  const row=id=>'[data-list-task="'+id+'"]'
  await page.waitForSelector(row(task.id))
  await button('自定义字段','.task-list-toolbar')
  await page.select(listFields+' select',task.id)
  assert.match(await page.$eval(listFields+' option:checked',e=>e.textContent),/核心网络改造.*交换机上架与联调/)
  const checkboxes=await page.$$(listFields+' input[type=checkbox]')
  assert.equal(checkboxes.length,2)
  for(const checkbox of checkboxes) await checkbox.click()
  await frames()
  await shot('04-list-menu')
  await button('关闭自定义字段',listFields)
  for(const width of [320,390]){
    await page.setViewport({width,height:820})
    await frames()
    await button('自定义字段','.task-list-toolbar')
    await page.waitForSelector(listFields)
    const rect=await page.$eval(listFields,el=>{
      const {left,right,bottom}=el.getBoundingClientRect()
      return {left,right,bottom,overflow:el.scrollWidth-el.clientWidth}
    })
    assert.ok(rect.left>=0 && rect.right<=width && rect.bottom<=820 && rect.overflow<=1,JSON.stringify(rect))
    if(width===390)await shot('08-phone-menu')
    await button('关闭自定义字段',listFields)
  }
  await page.setViewport({width:1700,height:944})
  await frames()
  const field=t=>row(t.id)+' [aria-label="'+t.name+'的设备数量"]'
  assert.equal(await page.$eval(field(task),b=>b.textContent),'6 台')
  await page.click(field(task))
  await page.waitForSelector(fieldsOnly+' input[aria-label="设备数量"]')
  assert.equal(await page.$(fieldsOnly+' [aria-label="任务名称"]'),null)
  await fill(fieldsOnly+' input[aria-label="设备数量"]','0')
  await button('保存',fieldsOnly)
  assert.equal(await page.$eval(field(task),b=>b.textContent),'0 台')
  await button('撤销计划更改','.task-list-toolbar')
  assert.equal(await page.$eval(field(task),b=>b.textContent),'6 台')
  await button('重做计划更改','.task-list-toolbar')
  const missing=row(other.id)+' [aria-label="为'+other.name+'添加设备数量"]'
  await page.click(missing)
  const quantity=fieldsOnly+' input[aria-label="设备数量"]'
  await page.waitForSelector(quantity)
  assert.equal(await page.$eval(quantity,e=>e.value),'')
  await fill(quantity,'99')
  await button('取消',fieldsOnly)
  assert.ok(await page.$(missing))
  await page.click(missing)
  await fill(quantity,'12')
  await button('保存',fieldsOnly)
  assert.equal(await page.$eval(field(other),b=>b.textContent),'12 台')
  assert.equal(await page.$eval(field(task),b=>b.textContent),'0 台')
  await button('自定义字段','.task-list-toolbar')
  await page.select(listFields+' select',other.id)
  await button('＋ 新增字段',listFields)
  const newName=fieldsOnly+' input[aria-label="字段名称"]'
  await page.waitForSelector(newName)
  const inputs=await page.$$(newName)
  assert.equal(inputs.length,2)
  await inputs[1].type('工单编号')
  await shot('09-list-editor')
  await page.setViewport({width:390,height:844})
  await frames()
  assert.ok(await page.$eval('.detail-body',body=>body.scrollWidth<=body.clientWidth+1))
  await shot('10-phone-editor')
  await button('完成设置',fieldsOnly)
  await fill(fieldsOnly+' input[aria-label="工单编号"]','WK-039')
  await button('保存',fieldsOnly)
  await page.setViewport({width:1700,height:944})
  await frames()
  await page.waitForSelector(row(other.id)+' [aria-label$="的工单编号"]')
  await shot('05-list-values')
  const state=async()=> (await api('/tasks/'+project.id)).tasks
  assert.equal((await state()).find(t=>t.id===task.id).custom_values[amount],'6')
  await page.click('[data-action="save-plan"]')
  await button('确认并保存','body')
  await page.waitForSelector('.project-workspace-header[data-plan-status="synced"]')
  await page.waitForSelector('[aria-label="变更审核"]',{hidden:true})
  await checkListExport(task,other)
  console.log('PASS exported spreadsheet contains matched columns and task-specific quantities')
  const saved=await state()
  const a=saved.find(t=>t.id===task.id), b=saved.find(t=>t.id===other.id)
  assert.equal(a.custom_values[amount],'0')
  assert.equal(a.start_date.slice(0,10),task.start_date)
  const copy=b.custom_fields.find(f=>f.name==='设备数量')
  assert.notEqual(copy.id,amount)
  assert.equal(b.custom_values[copy.id],'12')
  assert.equal(b.custom_values[b.custom_fields.find(f=>f.name==='工单编号').id],'WK-039')
  await openProject(project,other)
  assert.equal(await page.$eval(modal+' .detail-recorded',e=>e.textContent.trim()),'我已记录 0 小时')
  assert.equal(await page.$eval(modal+' input[aria-label="设备数量"]',e=>e.value),'12')
  assert.equal(await page.$eval(modal+' input[aria-label="工单编号"]',e=>e.value),'WK-039')
  await fill(modal+' input[aria-label="设备数量"]','8')
  await button('保存')
  await button('列表','.project-view-nav')
  await page.waitForSelector(field(other))
  assert.equal(await page.$eval(field(other),b=>b.textContent),'8 台')
  assert.equal(await page.$eval(field(task),b=>b.textContent),'0 台')
  console.log('PASS field reuse, zero, cancel, undo/redo, draft isolation, save, reload, bidirectional edits')
  await button('撤销计划更改','.task-list-toolbar')
  await page.waitForSelector('.project-workspace-header[data-plan-status="synced"]')
  assert.equal(await page.$eval(field(other),b=>b.textContent),'12 台')
  const hourly=await fixture(true)
  await openProject(hourly.project,hourly.task)
  await checkLayout(1440,900,'06-hourly')
  for(const width of [320,375,390,414,415,540,600,768,1024,1440])await checkLayout(width,820,width===390?'07-hourly-phone':null)
  assert.deepEqual(errors,[])
  console.log('PASS hourly day/time layout and no client errors')
}
main().catch(async e=>{
  console.error(e,errors)
  if(page)await shot('error').catch(()=>{})
  process.exitCode=1
}).finally(async()=>{
  if(browser)await browser.close()
  for(const id of projects)await api('/projects/'+id,'DELETE')
})
