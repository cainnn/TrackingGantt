// Isolated local regression. Never point this script at a live workspace.
const assert=require('node:assert/strict')
const {randomUUID}=require('node:crypto')
const path=require('node:path')
const fs=require('node:fs')
const os=require('node:os')
const XLSX=require('xlsx')
const puppeteer=require('puppeteer')
const {step,advance,finishDraft,applyFile,wizard,openImport,chooseImportFile}=require('./import-wizard-ui.cjs')
const base=process.env.IMPORT_TEST_URL || 'http://127.0.0.1:3186'
assert.ok(['127.0.0.1','localhost'].includes(new URL(base).hostname))
const login=process.env.IMPORT_TEST_USER || 'admin',password=process.env.IMPORT_TEST_PASSWORD
assert.ok(password,'Set IMPORT_TEST_PASSWORD for the isolated local test administrator')
const dir=process.env.IMPORT_TEST_DIR || fs.mkdtempSync(path.join(os.tmpdir(),'project-import-'))
const tag='导入验收-'+randomUUID().slice(0,8)
const resource='测试资源-'+randomUUID()
const testRetry=process.argv.includes('--test-retry')
const picker=wizard+' .pi-picker[open]'
const ids=new Set(), errors=[], calls=[]
let page, browser, token, directory, database, expectedFailure
async function connectFixtureDb() {
  assert.ok(['127.0.0.1','localhost'].includes(process.env.DB_HOST) && process.env.DB_NAME?.endsWith('_test'),
    'The retry test requires a local *_test database for cleanup')
  const {Client}=require('pg')
  const db=new Client({host:process.env.DB_HOST,port:Number(process.env.DB_PORT),database:process.env.DB_NAME,
    user:process.env.DB_USER,password:process.env.DB_PASSWORD})
  await db.connect()
  database=db
  const result=await db.query('SELECT id FROM teams WHERE id=$1',[directory.teamId])
  assert.equal(result.rowCount,1,'isolated server and database must match')
}
async function api(url,method='GET',data,code=200,auth=token) {
  const r=await fetch(base+'/api'+url,{method,headers:{'Content-Type':'application/json',...(auth?{Authorization:'Bearer '+auth}:{})},
    body:data===undefined?undefined:JSON.stringify(data),signal:AbortSignal.timeout(90000)})
  const d=await r.json().catch(()=>({}))
  assert.equal(r.status,code,method+' '+url+' '+r.status+' '+(d.error || ''))
  assert.equal(d.ok,code<400)
  return d.value
}
async function button(text,scope='body') {
  const handle=await page.waitForFunction((text,scope)=>[...document.querySelectorAll(scope+' button')].find(b=>
    b.getClientRects().length && (b.innerText.trim()===text || b.getAttribute('aria-label')===text)),{timeout:25000},text,scope)
  assert.equal(await handle.evaluate(b=>b.disabled),false,text+' disabled')
  await handle.asElement().click();await handle.dispose()
}
async function fill(selector,value) {
  const el=await page.waitForSelector(selector)
  await el.focus()
  await el.evaluate(e=>e.select())
  await page.keyboard.type(value)
  await page.keyboard.press('Tab')
}
async function photo(label) {
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
  await page.screenshot({path:path.join(dir,label+'.png')})
  if (await page.$(wizard)) assert.equal(await page.$eval(wizard,el=>el.clientWidth>=el.scrollWidth),true,'Wizard width '+label)
}
async function selectFile(filename) {
  const file=await page.waitForSelector(wizard+' [type=file]')
  await file.uploadFile(filename)
  await step(page,1)
}
async function checkFieldList() {
  await button('选择字段',wizard)
  await page.waitForSelector(picker)
  assert.ok(await page.$(picker+' [aria-label="选择 任务名称"]:checked:disabled'))
  await button('仅任务名称',picker)
  assert.equal((await page.$$(picker+' input:checked')).length,1)
  await button('全选已匹配',picker)
  assert.equal((await page.$$(picker+' input:checked')).length,10)
  await fill(picker+' [type=search]','WBS')
  assert.equal((await page.$$(picker+' .pi-picker-row')).length,1)
  await page.click(picker+' [aria-label="选择 WBS"]')
  await button('取消',picker)
  await page.waitForSelector(picker,{hidden:true})
  assert.ok(await page.$(wizard+' [aria-label="导入 WBS"]:checked'),'cancel discards pending changes')
  await button('选择字段',wizard)
  await page.waitForSelector(picker)
  await page.click(picker+' [aria-label="选择 工位"]')
  await page.waitForSelector('.pi-column-dialog[open]')
  await page.keyboard.press('Escape')
  await page.waitForSelector('.pi-column-dialog',{hidden:true})
  assert.ok(await page.$(picker+' [aria-label="选择 工位"]:not(:checked)'),'nested Esc only cancels field creation')
  await page.click(picker+' [aria-label="选择 工位"]')
  await page.waitForSelector('.pi-column-dialog[open]')
  await page.select('.pi-column-dialog select','number')
  await button('创建并匹配','.pi-column-dialog')
  await page.waitForSelector('.pi-column-dialog',{hidden:true})
  const target=picker+' [aria-label="目标字段 工位"]'
  const field=await page.$eval(target,e=>e.value)
  assert.match(field,/^[a-f0-9-]{36}$/)
  await page.select(target,'skip')
  assert.ok(await page.$(picker+' [aria-label="选择 工位"]:not(:checked)'))
  await page.click(picker+' [aria-label="选择 工位"]')
  assert.equal(await page.$eval(target,e=>e.value),field)
  await page.$eval(picker+' .pi-picker-list',e=>{e.scrollTop=0})
  await photo('04-picker')
  await page.setViewport({width:375,height:760})
  await photo('04-picker-mobile')
  assert.ok(await page.$eval(picker,el=>el.clientWidth>=el.scrollWidth &&
    [...el.querySelectorAll('.pi-picker-row')].every(row=>row.clientWidth>=row.scrollWidth)))
  await page.setViewport({width:1440,height:900})
  await button('确定',picker)
  await page.waitForSelector(picker,{hidden:true})
  assert.equal(await page.$eval(wizard+' [aria-label="映射 工位"]',e=>e.value),field)
  await page.click(wizard+' [aria-label="导入 工位"]')
  assert.equal(await page.$eval(wizard+' [aria-label="映射 工位"]',e=>e.value),'skip')
  await page.click(wizard+' [aria-label="导入 工位"]')
  assert.equal(await page.$eval(wizard+' [aria-label="映射 工位"]',e=>e.value),field)
  console.log('PASS field search, bulk selection, cancel, mobile, custom matching and reversible column skip')
}
async function verifyApi() {
  const session=await api('/auth/login','POST',{login,password},200,null)
  token=session.token
  directory=await api('/projects/import')
  await api('/projects/import','GET',undefined,401,null)
  const task={task_code:'A',name:'初步设计',parent_task_code:'',duration:120,start_date:'2026-12-01T10:00:00',end_date:'2026-12-01T12:00:00'}
  const body={name:tag+'-rollback',teamId:directory.teamId,time_granularity:'hour',statusDate:'2026-12-01',tasks:[task],dependencies:[]}
  const post=(data,status)=>api('/projects/import','POST',{...body,...data},status)
  await post({teamId:randomUUID()},409)
  await post({requestId:'invalid'},400)
  await post({tasks:[task,task]},400)
  await post({dependencies:[{from_task_code:'X',to_task_code:'A',type:2,lag:0}]},400)
  await post({tasks:[{...task,duration:100}]},400)
  await post({tasks:[{...task,imported:{assignments:[{kind:'member',id:randomUUID()}]}}]},409)
  await post({tasks:[{...task,imported:{assignments:[{kind:'resource',id:randomUUID()}]}}]},409)
  await post({tasks:[{...task,imported:{meta:{stage:'invalid'}}}]},400)
  const data=new FormData()
  data.append('file',new Blob(['invalid']),'错误.mpp')
  const bad=await fetch(base+'/api/mpp/parse',{method:'POST',headers:{Authorization:'Bearer '+token},body:data})
  assert.equal(bad.status,400)
  assert.equal((await api('/projects')).filter(p=>p.name.startsWith(tag)).length,0,'No orphan project on validation failures')
  console.log('PASS API validation, team isolation, rollback')
}
async function startBrowser() {
  browser=await puppeteer.launch({headless:true,args:['--no-sandbox']})
  page=await browser.newPage()
  page.setDefaultTimeout(30000)
  await page.setViewport({width:1440,height:900})
  page.on('pageerror',e=>errors.push((e.stack||e.message).slice(0,420)))
  page.on('dialog',async d=>{
    if (expectedFailure && d.message().startsWith('保存失败：')) expectedFailure()
    else errors.push('Unexpected '+d.type()+': '+d.message().slice(0,160))
    await d.dismiss()
  })
  page.on('response',async r=>{
    const p=new URL(r.url()).pathname,m=r.request().method()
    if(p.startsWith('/api/') && m!=='GET') calls.push(m+' '+p)
    if(p==='/api/projects/import' && m==='POST' && r.ok()) {
      const created=await r.json().catch(()=>null)
      if(created?.value?.name?.startsWith(tag)) ids.add(created.value.id)
    }
    if(p.startsWith('/api/') && r.status()>=400 && p!=='/api/auth/me') console.log('HTTP',r.status(),p)
  })
  await page.goto(base+'/login',{waitUntil:'networkidle2'})
  await page.waitForSelector('input[type=text]')
  await page.type('input[type=text]',login);await page.type('input[type=password]',password)
  await button('登录');await page.waitForFunction(()=>document.querySelector('h1')?.textContent==='所有项目');await page.click('button.workspace-create')
  await button('从文件导入')
  await page.waitForSelector(wizard)
}
async function testWizard() {
  await photo('01-drop')
  await page.setViewport({width:375,height:760});await photo('01-mobile')
  await page.keyboard.press('Escape');await page.waitForSelector(wizard,{hidden:true})
  await page.setViewport({width:1440,height:900})
  await button('导入项目')
  await page.waitForSelector(wizard)
  await page.$eval(wizard,el=>{
    const transfer=new DataTransfer()
    transfer.items.add(new File(['unsupported'],'wrong.pdf'))
    el.dispatchEvent(new DragEvent('drop',{bubbles:true,dataTransfer:transfer}))
  })
  await page.waitForSelector(wizard+' [role=alert]')
  const filename=path.join(dir,tag+'.xlsx')
  const wb=XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet([['简介'],['第一版']]),'说明')
  XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet([
    ['部门计划'],[],['WBS','任务名称','开始日期','工期（小时）','分配','前置任务','进度','状态','优先级','工位','估计工时'],
    ['1','  方案  设计  ','2026-12-08 10:00',4,'甲,乙','',35,'进行中','高',3,6],
    ['2','结项','2026-12-08 14:00',0,'','1FF+2h',0,'打开','',0,0],
    ['3','移除此行','BAD',2,'','','','完成','中',2,5],
  ]),'开发计划')
  XLSX.writeFile(wb,filename)
  await selectFile(filename)
  await button('开发计划',wizard)
  await page.select(wizard+' .pi-settings>label:first-of-type select','manual')
  await page.$eval('.pi-date input',el=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,'2026-12-09');el.dispatchEvent(new Event('input',{bubbles:true}))})
  await photo('02-project')
  await advance(page);await step(page,2);await photo('03-header')
  assert.equal(await page.$eval(wizard+' .pi-chosen th',e=>e.textContent),'3')
  await advance(page);await page.waitForSelector(wizard+' .pi-step-3 .pi-error')
  assert.ok(await page.$(wizard+' .pi-intro .pi-primary:disabled'))
  await photo('04-errors')
  await button('定位错误',wizard)
  await page.click(wizard+' .pi-tools label:last-of-type input')
  await page.waitForSelector(wizard+' .pi-mapping tbody tr:nth-child(2)')
  await page.hover(wizard+' [aria-label="第 6 行 任务名称"]')
  await button('移除第 6 行',wizard)
  await button('优先级 列设置',wizard)
  await page.click('.pi-column-dialog .pi-check input')
  await button('应用','.pi-column-dialog')
  await page.waitForSelector('.pi-column-dialog',{hidden:true})
  await step(page,3)
  await button('任务名称 列设置',wizard)
  await page.$$eval('.pi-column-dialog .pi-check input',els=>{if(!els[1].checked)els[1].click()})
  await button('应用','.pi-column-dialog')
  await checkFieldList()
  await page.$eval('.pi-mapping',el=>{el.scrollLeft=0})
  await photo('04-matched')
  await page.setViewport({width:390,height:780});await photo('04-mobile')
  await page.setViewport({width:1440,height:900})
  await advance(page);await step(page,4)
  const member=directory.members.find(m=>m.username===login)
  assert.ok(member,'fixture team administrator is on roster')
  await page.select('[aria-label="匹配 甲"]','member:'+member.id)
  await page.select('[aria-label="匹配 乙"]','skip')
  await photo('05-people')
  await advance(page);await step(page,5)
  await page.waitForSelector('.pi-milestones')
  assert.ok(await page.$('.pi-milestones tbody tr:first-child input:disabled'))
  assert.ok(await page.$('.pi-milestones tbody tr:nth-child(2) input:checked'))
  assert.ok(await page.$('.pi-conflicts input:not(:checked)'))
  assert.ok(await page.$('.pi-intro .pi-primary:disabled'))
  await page.click('.pi-conflicts input')
  await photo('06-milestones')
  await page.setViewport({width:375,height:760});await photo('06-mobile')
  await page.setViewport({width:1440,height:900})
  const [res]=await Promise.all([page.waitForResponse(r=>r.request().method()==='POST' && r.url().includes('/api/projects/import')),advance(page)])
  const result=await res.json()
  assert.ok(result.ok,result.error)
  const project=result.value
  assert.equal(project.name,tag)
  ids.add(project.id)
  const sent=JSON.parse(await res.request().fetchPostData())
  assert.ok(sent.requestId)
  const replay=await api('/projects/import','POST',sent)
  ids.add(replay.id)
  assert.equal(replay.id,project.id,'Lost response and retry should not duplicate a project')
  assert.equal((await api('/projects')).filter(p=>p.name===tag).length,1)
  console.log('PASS identical import request returns the same project, without duplicate rows')
  await page.waitForSelector('[data-gantt-grid][data-project-id="'+project.id+'"]')
  const state=await api('/tasks/'+project.id+'?save_state=1')
  const ws=await api('/projects/'+project.id+'/workspace')
  assert.equal(project.time_granularity,'hour')
  assert.equal(state.progressMode,'manual')
  assert.equal(state.statusDate.slice(0,10),'2026-12-09')
  assert.equal(state.tasks.length,2)
  assert.equal(state.dependencies.length,1)
  assert.equal(state.dependencies[0].type,3)
  assert.equal(state.dependencies[0].lag,120)
  const first=state.tasks.find(t=>t.task_code==='1'), second=state.tasks.find(t=>t.task_code==='2')
  assert.equal(first.percent_done,35)
  assert.equal(first.name,'方案 设计')
  assert.equal(first.start_date.slice(0,16),'2026-12-08T10:00')
  assert.equal(first.end_date.slice(0,16),'2026-12-08T14:00')
  assert.equal(second.is_milestone,true)
  assert.equal(second.auto_schedule,false)
  const attr=first.custom_fields.find(f=>f.name==='工位')
  assert.equal(first.custom_values[attr.id],'3')
  assert.equal(second.custom_values[attr.id],'0')
  assert.equal(ws.taskMeta[first.id].stage,'in_progress')
  assert.equal(ws.taskMeta[first.id].priority,'high')
  assert.equal(ws.taskMeta[first.id].people[0].userId,member.id)
  assert.equal(ws.taskMeta[first.id].people[0].hours,6)
  assert.equal(ws.taskMeta[second.id].priority,'normal')
  await page.reload({waitUntil:'networkidle2'})
  await page.waitForSelector('[data-task-bar]')
  await photo('07-opened')
  console.log('PASS multi-sheet, headers, invalid cells, custom fields, assignment, milestones, save and reload')
  return project
}

async function buildMppFixture() {
  const amount={id:randomUUID(),name:'合同金额',type:'money',unit:'元'}
  const site={id:randomUUID(),name:'机房',type:'text'}
  const payload={name:tag+'-MPP',start_date:'2026-11-01',status_date:'2026-11-03',time_granularity:'day',
    project_lines:[{name:'验收线',line_date:'2026-11-04',color:'#123456',visible:true}],
    dependencies:[{from_task_code:'A',to_task_code:'B',type:2,lag:0,active:true}],
    tasks:['设备上电','现场调试'].map((name,i)=>({task_code:i?'B':'A',parent_task_code:null,name,
      start_date:i?'2026-11-04':'2026-11-01',end_date:i?'2026-11-07':'2026-11-04',duration:4320,
      percent_done:20,is_milestone:false,auto_schedule:false,assignee:'不创建的导入人员',order_index:i,
      custom_fields:[amount,site],custom_values:{[amount.id]:'200.00',[site.id]:'南区机房'}}))}
  const file=await fetch(base+'/api/mpp/build',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},
    body:JSON.stringify(payload),signal:AbortSignal.timeout(120000)})
  assert.equal(file.status,200)
  assert.match(file.headers.get('content-type'),/ms-project/)
  const location=path.join(dir,tag+'-MPP.mpp')
  fs.writeFileSync(location,Buffer.from(await file.arrayBuffer()))
  return location
}

async function testMppFields(location) {
  await page.goto(base+'/dashboard',{waitUntil:'networkidle2'})
  await button('导入项目')
  await selectFile(location)
  await button('选择字段',wizard)
  await page.waitForSelector(picker)
  await button('仅任务名称',picker)
  assert.equal((await page.$$(picker+' input:checked')).length,1)
  await button('全选',picker)
  for (const name of ['合同金额','分配','前置任务','完成比例']) {
    const selector=picker+' [aria-label="选择 '+name+'"]'
    assert.ok(await page.$(selector+':checked'),name+' initially selected')
    await page.click(selector)
  }
  assert.ok(await page.$(picker+' [aria-label="选择 机房"]:checked'))
  await page.$eval(picker+' .pi-picker-list',e=>{e.scrollTop=0})
  await photo('09-mpp-fields')
  await button('确定',picker)
  await page.waitForSelector(picker,{hidden:true})
  assert.match(await page.$eval(wizard+' .pi-counts',el=>el.innerText),/0 条依赖/)
  assert.equal(await page.$(wizard+' .pi-resources'),null)
  assert.equal(await page.$$eval(wizard+' summary',els=>els.some(el=>el.textContent.includes('资源匹配'))),false)
  await page.click(wizard+' .pi-review input:checked')
  await page.click(wizard+' .pi-mpp-preview summary')
  assert.match(await page.$eval(wizard+' .pi-mpp-preview',el=>el.innerText),/设备上电/)
  assert.equal(await page.$(wizard+' .pi-mpp-preview input'),null)
  await photo('10-mpp-preview')
  const [response]=await Promise.all([page.waitForResponse(r=>r.request().method()==='POST' && r.url().includes('/api/projects/import')),advance(page)])
  const result=await response.json()
  assert.ok(result.ok,result.error)
  ids.add(result.value.id)
  const sent=JSON.parse(await response.request().fetchPostData())
  assert.equal(sent.projectLines,undefined)
  assert.equal(JSON.stringify(sent).includes('合同金额'),false)
  assert.equal(JSON.stringify(sent).includes('不创建的导入人员'),false)
  const state=await api('/tasks/'+result.value.id+'?save_state=1')
  assert.equal(state.statusDate.slice(0,10),'2026-11-03')
  assert.equal(state.dependencies.length,0)
  assert.equal(state.tasks.length,2)
  for (const t of state.tasks) {
    assert.equal(t.assignee,null)
    assert.deepEqual(t.custom_fields.map(f=>f.name),['机房'])
    assert.deepEqual(Object.values(t.custom_values),['南区机房'])
  }
  assert.equal((await api('/projects/import')).resources.some(r=>r.name==='不创建的导入人员'),false)
  await page.waitForSelector('[data-gantt-grid][data-project-id="'+result.value.id+'"]')
  console.log('PASS real MPP field selection, dependency/assignee exclusion, project line opt-out and saved custom values')
}

async function testDraft(project,location) {
  const snapshots=await api('/versions/'+project.id+'?list=1')
  assert.equal(snapshots.length,1)
  const before=calls.filter(c=>c.includes('/api/tasks/')).length
  const filename=path.join(dir,'扩展.csv')
  fs.writeFileSync(filename,'ID;Name;Start;Duration;Status;Progress'+(testRetry?';分配;预计工时':'')+
    '\nC;验收联调;2026-12-09 11:00;2h;In Progress;25%'+(testRetry?';'+resource+';3.25':''))
  async function openFile() {
    await openImport(page)
    await selectFile(filename)
  }
  if (location) {
    await chooseImportFile(page,path.resolve(location))
    await applyFile(page,'replace')
    await page.waitForSelector('[data-task-bar]')
    await page.click('button[title^="撤销"]')
    await page.waitForFunction(()=>document.body.innerText.includes('方案 设计'))
    assert.ok(await page.$('[data-action=save-plan]:disabled'))
    console.log('PASS MPP direct confirmation, replace and undo')
  }
  await openFile()
  await applyFile(page,'replace')
  await page.waitForFunction(()=>document.body.innerText.includes('验收联调') && !document.body.innerText.includes('方案 设计'))
  await page.click('button[title^="撤销"]')
  await page.waitForFunction(()=>!document.body.innerText.includes('验收联调') && document.body.innerText.includes('方案 设计'))
  assert.equal(calls.filter(c=>c.includes('/api/tasks/')).length,before)
  await openFile()
  await applyFile(page,'merge')
  await page.waitForFunction(()=>document.body.innerText.includes('验收联调') && document.body.innerText.includes('方案 设计'))
  assert.equal((await api('/tasks/'+project.id+'?save_state=1')).tasks.length,2)
  assert.deepEqual(await api('/versions/'+project.id+'?list=1'),snapshots,'local drafts never create or overwrite versions')
  await page.click('[data-action=save-plan]')
  if (testRetry) {
    let aborted=false
    const report=new Promise(resolve=>{expectedFailure=resolve})
    await page.setRequestInterception(true)
    page.on('request',r=>{
      if (!aborted && r.method()==='POST' && new URL(r.url()).pathname==='/api/versions/'+project.id) {
        aborted=true
        return r.abort('internetdisconnected')
      }
      return r.continue()
    })
    await button('确认并保存')
    await Promise.race([report,new Promise((_,reject)=>setTimeout(()=>reject(new Error('No save error')),20000).unref())])
    expectedFailure=undefined
    assert.ok(aborted,'failed only after the task and resource transaction was committed')
    const partial=await api('/workspace/resources?project='+project.id)
    assert.equal(partial.resources.filter(r=>r.name===resource).length,1)
    assert.equal(partial.assignments[0].quantity,3.25)
    await page.waitForFunction(()=>document.querySelector('[data-action=save-plan]:enabled'))
    if(!await page.$('[aria-label="变更审核"]')) await page.click('[data-action=save-plan]')
  }
  const [saved]=await Promise.all([page.waitForResponse(r=>r.request().method()==='POST' && r.url().includes('/api/versions/'+project.id)),button('确认并保存')])
  assert.equal(saved.ok(),true,'version recorded')
  await page.waitForSelector('[data-action=save-plan]:disabled')
  await page.waitForFunction(()=>!document.body.innerText.includes('确认并保存'))
  const state=await api('/tasks/'+project.id+'?save_state=1')
  assert.equal(state.tasks.length,3)
  const c=state.tasks.find(t=>t.name==='验收联调')
  assert.equal(c.percent_done,25)
  const ws=await api('/projects/'+project.id+'/workspace')
  assert.equal(ws.taskMeta[c.id].stage,'in_progress')
  if (testRetry) {
    const final=await api('/workspace/resources?project='+project.id)
    assert.equal(final.resources.filter(r=>r.name===resource).length,1)
    assert.deepEqual(final.assignments.map(a=>[a.task_id,a.quantity]),[[c.id,3.25]])
    console.log('PASS interrupted version save, retry without duplicate resources or allocations')
  }
  console.log('PASS replace, undo, CSV merge, explicit save and workspace data')
}

async function testSelectiveMerge(project) {
  const statePath='/tasks/'+project.id+'?save_state=1'
  const before=(await api(statePath)).tasks.find(t=>t.task_code==='1')
  const pathToCsv=path.join(dir,'筛选字段.csv')
  fs.writeFileSync(pathToCsv,'编号;任务名称;开始日期;分配;进度;备注内容;工位\n1;更新方案;无效日期;跳过人员;99;已复核;912')
  await chooseImportFile(page,pathToCsv)
  await step(page,1);await advance(page);await step(page,2);await advance(page)
  await page.waitForSelector(wizard+' .pi-step-3 .pi-error')
  assert.ok(await page.$(wizard+' .pi-intro .pi-primary:disabled'))
  await button('选择字段',wizard)
  await page.waitForSelector(picker)
  await button('仅任务名称',picker)
  await page.click(picker+' [aria-label="选择 编号"]')
  await page.select(picker+' [aria-label="目标字段 备注内容"]','note')
  assert.ok(await page.$(picker+' [aria-label="选择 备注内容"]:checked'))
  await button('确定',picker)
  await step(page,3)
  assert.ok(await page.$(wizard+' [aria-label="导入 开始日期"]:not(:checked)'))
  await advance(page);await step(page,5)
  assert.match(await page.$eval(wizard+' .pi-existing',e=>e.innerText),/更新 1 个，新增 0 个/)
  assert.match(await page.$eval(wizard+' .pi-review',e=>e.innerText),/已选 3 项，跳过 4 项/)
  const preview=()=>page.$$eval(wizard+' .pi-milestones tbody tr:first-child td',cells=>cells.map(c=>c.textContent))
  const original=await preview()
  assert.equal(original[1],before.assignee || '未分配')
  assert.equal(original[2],before.start_date.slice(0,16).replace('T',' '))
  assert.equal(original[3],before.end_date.slice(0,16).replace('T',' '))
  assert.equal(original[4],before.duration/60+' 小时')
  assert.equal(original[5],before.percent_done+'%')
  assert.ok(await page.$(wizard+' .pi-milestones tbody input:disabled'))
  await page.click(wizard+' input[value=replace]')
  assert.notDeepEqual(await preview(),original,'replace preview uses generated values instead of preserved schedule')
  await page.click(wizard+' input[value=merge]')
  assert.deepEqual(await preview(),original,'merge preview shows the same values that will be saved')
  await button('更改字段',wizard)
  await step(page,3)
  assert.equal(await page.$eval(wizard+' [aria-label="映射 备注内容"]',e=>e.value),'note')
  assert.ok(await page.$(wizard+' [aria-label="导入 分配"]:not(:checked)'))
  await advance(page);await step(page,5)
  await photo('08-merge-preview')
  await finishDraft(page)
  assert.equal((await api(statePath)).tasks.find(t=>t.id===before.id).name,before.name)
  await page.click('[data-action=save-plan]')
  const [saved]=await Promise.all([page.waitForResponse(r=>r.request().method()==='POST' && r.url().includes('/api/versions/'+project.id)),button('确认并保存')])
  assert.equal(saved.ok(),true)
  await page.waitForSelector('[data-action=save-plan]:disabled')
  const after=await api(statePath)
  assert.equal(after.tasks.length,3)
  const task=after.tasks.find(t=>t.id===before.id)
  assert.equal(task.name,'更新方案')
  assert.equal(task.note,'已复核')
  for (const key of ['start_date','end_date','duration','percent_done','assignee','custom_fields','custom_values'])
    assert.deepEqual(task[key],before[key],key+' preserved on merge')
  assert.equal((await api('/projects/import')).resources.some(r=>r.name==='跳过人员'),false)
  console.log('PASS partial CSV merge preserves unselected values after save and skips invalid data and resource creation')
}

;(async()=>{
  try {
    await verifyApi()
    if(process.argv.includes('--api-only')) return
    if(testRetry) await connectFixtureDb()
    const buildMpp=process.argv.includes('--build-mpp')
    const location=buildMpp ? await buildMppFixture() : process.env.GANTT_TEST_MPP
    await startBrowser()
    const project=await testWizard()
    await testDraft(project,location)
    await testSelectiveMerge(project)
    if (buildMpp) await testMppFields(location)
    assert.deepEqual(errors,[])
  }catch(e) {
    console.error(e.message.slice(0,420),e.stack.split('\n').filter(l=>l.includes('test-project-import.cjs')||l.includes('import-wizard-ui.cjs')).slice(0,3))
    if(page) {
      await photo('failure').catch(()=>{})
      console.error(await page.evaluate(()=>({step:document.querySelector('.pi-body')?.className,
        error:document.querySelector('.pi-error')?.textContent?.slice(0,120),heading:document.querySelector('h1,h2')?.textContent?.slice(0,38)})).catch(()=>null),errors.slice(0,3))
    }
    process.exitCode=1
  } finally {
    await browser?.close()
    try { if (token) {
      for(const p of await api('/projects')) if(p.name===tag || p.name===tag+'-rollback') ids.add(p.id)
      for(const id of ids) await api('/projects/'+id,'DELETE')
    }} finally {
      if(database) {
        try {
          await database.query('DELETE FROM team_resources WHERE team_id=$1 AND name=$2',[directory.teamId,resource])
        } finally {await database.end()}
      }
    }
  }
})()
