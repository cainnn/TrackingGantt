// Isolated local regression. Never point this script at a live workspace.
const assert=require('node:assert/strict')
const {randomUUID}=require('node:crypto')
const path=require('node:path')
const fs=require('node:fs')
const os=require('node:os')
const XLSX=require('xlsx')
const puppeteer=require('puppeteer')
const {step,advance,applyFile,wizard}=require('./import-wizard-ui.cjs')
const base=process.env.IMPORT_TEST_URL || 'http://127.0.0.1:3186'
assert.ok(['127.0.0.1','localhost'].includes(new URL(base).hostname))
const login=process.env.IMPORT_TEST_USER || 'admin',password=process.env.IMPORT_TEST_PASSWORD
assert.ok(password,'Set IMPORT_TEST_PASSWORD for the isolated local test administrator')
const dir=process.env.IMPORT_TEST_DIR || fs.mkdtempSync(path.join(os.tmpdir(),'project-import-'))
const tag='导入验收-'+randomUUID().slice(0,8)
const resource='测试资源-'+randomUUID()
const testRetry=process.argv.includes('--test-retry')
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
  await button('登录');await page.waitForFunction(()=>document.querySelector('h1')?.textContent==='超级管理中心');await page.click('button.workspace-create')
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
  await page.select(wizard+' [aria-label="映射 工位"]','add')
  await page.waitForSelector('.pi-column-dialog[open]')
  await page.select('.pi-column-dialog select','number')
  await button('创建并匹配','.pi-column-dialog')
  await page.waitForSelector('.pi-column-dialog',{hidden:true})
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

async function testDraft(project) {
  const snapshots=await api('/versions/'+project.id+'?list=1')
  assert.equal(snapshots.length,1)
  const before=calls.filter(c=>c.includes('/api/tasks/')).length
  const filename=path.join(dir,'扩展.csv')
  fs.writeFileSync(filename,'ID;Name;Start;Duration;Status;Progress'+(testRetry?';分配;预计工时':'')+
    '\nC;验收联调;2026-12-09 11:00;2h;In Progress;25%'+(testRetry?';'+resource+';3.25':''))
  async function openFile() {
    if(!await page.$('[data-toolbar-row=extra] button[aria-label="导入"]')) await page.click('[data-toolbar-row=tasks] .chart-more-tools')
    await page.click('[data-toolbar-row=extra] button[aria-label="导入"]')
    await button('从文件导入…','[data-toolbar-row=extra]')
    await selectFile(filename)
  }
  if (process.env.GANTT_TEST_MPP) {
    await page.click('[data-toolbar-row=tasks] .chart-more-tools')
    await page.click('[data-toolbar-row=extra] button[aria-label="导入"]')
    const [chooser]=await Promise.all([page.waitForFileChooser(),button('导入 MS Project (.mpp)','[data-toolbar-row=extra]')])
    await chooser.accept([path.resolve(process.env.GANTT_TEST_MPP)])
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

;(async()=>{
  try {
    await verifyApi()
    if(process.argv.includes('--api-only')) return
    if(testRetry) await connectFixtureDb()
    await startBrowser()
    const project=await testWizard()
    await testDraft(project)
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
