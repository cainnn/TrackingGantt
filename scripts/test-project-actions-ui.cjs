// Run only against a loopback server connected to the specified disposable PostgreSQL *_test database.
// Every created object belongs to the isolated team below and is removed on success or failure.
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const puppeteer = require('puppeteer')
const { Pool } = require('pg')
const base = process.argv[2] || 'http://127.0.0.1:3176'
assert.equal(new URL(base).hostname,'127.0.0.1')
const { DB_HOST:host, DB_PORT:port, DB_USER:user, DB_NAME:database, WORKSPACE_TEST_PASSWORD:password } = process.env
assert.match(database || '', /^[a-z0-9_]+_test$/)
assert.ok(password && user && port && (host === '127.0.0.1' || host?.startsWith('/')))
const db = new Pool({host,port:Number(port),user,database})
const output = fs.mkdtempSync(path.join(os.tmpdir(), 'gantt-project-actions-'))
console.log('Output:',output)
const nonce = randomUUID().slice(0,10)
const teamName = '网络工程交付工作区 · ' + nonce
const title = '园区网络扩容工程'
const templateName = '网络扩容实施计划'
const copyName = '机房网络升级工程'
const menu = '[role=menu][aria-label="更多项目操作"]'
const trigger = 'button[aria-label="更多项目操作"]'
const dialog = 'dialog.project-command[open]'
const confirm = dialog+' .command-primary'
const form = '.project-create-form'
const enabled = confirm+':enabled'
const errors = []
let page, browser, admin, token, team, project, member, guest, share, portfolio, templateId, copy, checks=0
const visible = selector=>page.waitForSelector(selector,{visible:true})
const gone = selector=>page.waitForSelector(selector,{hidden:true})
const frames = ()=>page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))))
async function shot(name, clip) {
  await page.mouse.move(5,5)
  await frames()
  await page.screenshot({path:path.join(output,name+'.png'),clip})
}
async function click(scope,label) {
  const btn = await page.waitForFunction((s,label) => [...document.querySelectorAll(s+' button')].find(el=>
    el.innerText.trim()===label && !el.disabled && el.getClientRects().length),{},scope,label)
  await btn.asElement().click()
}
async function field(selector,value) {
  await visible(selector)
  await page.$eval(selector,el=>{el.focus();el.select()})
  await page.keyboard.sendCharacter(value)
}
async function api(route, method='GET', body, status=200, revision, as=token) {
  const response = await fetch(base+'/api'+route,{method,headers:{
    'Content-Type':'application/json','x-gantt-confirmed-save':'1',
    ...(as && {Authorization:'Bearer '+as}),...(revision && {'x-gantt-plan-revision':revision}),
  },body:body ? JSON.stringify(body) : undefined,signal:AbortSignal.timeout(20000)})
  const data = await response.json()
  assert.equal(response.status,status,method+' '+route+' returned '+response.status+': '+(data.error||''))
  assert.equal(data.ok,status<400)
  checks++
  return data.value
}
const state = id=>api('/tasks/'+id+'?save_state=1')
const input = () => ({projectId:project.id, projectName:title, name:templateName})
const archive = () => '/projects/'+project.id+'/archive'
const projectPath = () => '/projects/'+project.id

async function fixture() {
  admin = await api('/auth/login','POST',{login:process.env.WORKSPACE_TEST_USER||'admin', password})
  const linked = await db.query('SELECT id FROM users WHERE id=$1 AND role=$2',[admin.user.id,'administrator'])
  assert.equal(linked.rowCount,1,'Server and isolated database must match')
  const session = await api('/teams','POST',{action:'create',name:teamName},200,null,admin.token)
  token=session.token; team=session.user.teamId
  assert.equal((await db.query('SELECT 1 FROM teams WHERE id=$1 AND name=$2',[team,teamName])).rowCount,1)
  project = await api('/projects','POST',{name:title, progress_mode:'manual', time_granularity:'day',status_date:'2026-12-08'},201)
  const settings={calendar:{weekdays:[1,2,3,4,5],startHour:9,endHour:18,breakStart:12,breakEnd:13,exceptions:[{date:'2027-01-01',working:false}]},
    autoSchedule:false,autoBudget:false,durationStep:'day',progressWeight:'count',workloadMode:'duration',resourceCalendar:false}
  await api(projectPath(),'PUT',{project_settings:settings},200,(await state(project.id)).revision)
  const fieldId=randomUUID(), tasks=[]
  function task(name,parent,start,end,extra={}) {
    const id=randomUUID(), n=tasks.length+1
    tasks.push({id,name,task_code:String(n),order_index:n,parent_id:parent,percent_done:0,
      start_date:'2026-12-'+start,end_date:'2026-12-'+end,duration:(end-start)*1440,
      duration_unit:'day',auto_schedule:false,is_milestone:start===end,...extra})
    return id
  }
  const group=task('设备部署',null,10,17)
  const first=task('现场勘察',group,10,11,{percent_done:100,note:'不复制的现场记录',assignee:'工程师',
    custom_fields:[{id:fieldId,name:'站点类型',type:'text'}],custom_values:{[fieldId]:'核心机房'}})
  const second=task('设备上架',group,14,16,{deadline:'2026-12-16',constraint_type:'startnoearlierthan',constraint_date:'2026-12-14'})
  const last=task('设备联调',group,16,17)
  task('验收完成',null,17,17)
  await api('/tasks/'+project.id,'POST',tasks,201)
  for (const [from,to,lag] of [[first,second,1440],[second,last,0]]) {
    await api('/dependencies/'+project.id,'POST',{from_task_id:from,to_task_id:to,type:2,lag},201)
  }
  await api('/project-lines/'+project.id,'POST',{name:'验收回访',line_date:'2026-12-21',color:'#1778bc',visible:true},201)
  const username='action_'+nonce, pass=randomUUID()
  const account=await api('/users','POST',{username,password:pass,role:'admin',email:username+'@example.invalid'},201)
  member={id:account.id,username}
  member.token=(await api('/auth/login','POST',{login:username,password:pass},200,null,null)).token
  await api('/team-directory','POST',{action:'grant',project:project.id,members:[account.id],access:'edit',projectManager:true})
  share=await api('/share-links','POST',{projectId:project.id})
  guest=(await api('/share-links/'+share.code,'GET',undefined,200,null,null)).token
  const plan=await state(project.id)
  assert.equal(plan.tasks.length,5)
  assert.equal(plan.tasks.find(t=>t.id===first).custom_values[fieldId],'核心机房')
  assert.equal(plan.dependencies.length,2)
  assert.deepEqual(plan.projectSettings,settings)
  return plan
}

async function access(plan) {
  const post={archived:true,projectName:title}
  for(const actor of [member.token,guest]){
    for(const path of ['/project-templates','/projects/archived']) await api(path,'GET',undefined,403,null,actor)
    await api(archive(),'POST',post,403,plan.revision,actor)
    await api('/project-templates','POST',input(),403,plan.revision,actor)
    await api(projectPath(),'DELETE',undefined,403,null,actor)
  }
  await api(archive(),'POST',post,404,plan.revision,admin.token)
  await api('/project-templates','POST',input(),404,plan.revision,admin.token)
  await api(archive(),'POST',post,428)
  await api(archive(),'POST',{...post,projectName:'已被重命名'},409,plan.revision)
  await api(archive(),'POST',{...post,archived:'false'},400,plan.revision)
  await api('/project-templates','POST',input(),428)
  await api('/project-templates','POST',{...input(),name:'  '},400,plan.revision)
  await api('/project-templates','POST',{...input(),includeValues:'yes'},400,plan.revision)
  const stale='0'.repeat(64)
  await api('/project-templates','POST',input(),409,stale)
  await api(archive(),'POST',post,409,stale)
  await api(projectPath(),'DELETE',{projectName:title},428)
  await api(projectPath(),'DELETE',{projectName:'其他项目'},428)
  await api(projectPath(),'DELETE',{},409,plan.revision)
  await api(projectPath(),'DELETE',{projectName:title},409,stale)
  await api(projectPath(),'DELETE',{projectName:'其他项目'},409,plan.revision)
  assert.deepEqual(await api('/project-templates'),[])
  assert.deepEqual(await api('/projects/archived'),[])
  assert.equal((await state(project.id)).revision,plan.revision)
  console.log('PASS administrator, editor, share, team, invalid and stale confirmations')
}

async function openProject(id=project.id,actor=token) {
  await page.setCookie({name:'token',value:actor,url:base})
  await page.goto(base+'/projects/'+id,{waitUntil:'networkidle2'})
  await visible('.project-settings-trigger')
  await visible(trigger)
  await visible('[data-task-row]')
  await frames()
}
async function more() {
  await page.click(trigger)
  await visible(menu)
  await page.waitForFunction(sel=>document.querySelector(sel)?.contains(document.activeElement),{},menu)
  return page.$$eval(menu+' button',els=>els.filter(el=>el.getClientRects().length).map(el=>el.getAttribute('aria-label')||el.innerText))
}
async function action(label) {
  await more()
  await click(menu,label)
  await visible(dialog)
}
async function escape(selector=dialog) {
  await page.keyboard.press('Escape')
  await gone(selector)
  await frames()
  assert.ok(await page.$eval(trigger,el=>el===document.activeElement),'focus should return to the project menu')
}
async function menuTest(plan) {
  browser=await puppeteer.launch({headless:true})
  page=await browser.newPage()
  page.setDefaultTimeout(10000)
  page.on('pageerror',e=>errors.push(e.message))
  page.on('dialog',async d=>{errors.push(d.message());await d.dismiss()})
  await page.setViewport({width:1480,height:770,deviceScaleFactor:2})
  await openProject(project.id,member.token)
  assert.deepEqual(await more(),['检查后台更新','项目设置','复制项目链接','全屏','返回所有项目'])
  await escape(menu)
  await openProject()
  const expected=['另存为模板','另存为模板帮助','检查后台更新','归档项目','删除项目']
  assert.equal(await page.$('.project-sync'),null)
  assert.doesNotMatch(await page.$eval('.project-workspace-header',e=>e.innerText),/已同步|检查中/)
  assert.deepEqual(await more(),expected)
  await shot('01-menu')
  await shot('00-menu-detail',{x:1200,y:0,width:280,height:193})
  const rect=await page.$eval(menu,el=>{const r=el.getBoundingClientRect();return [r.width,r.height,r.right]})
  assert.equal(rect[0],212)
  assert.ok(rect[1]>=152 && rect[1]<=156,'menu height '+rect[1])
  assert.ok(rect[2]<=1480)
  await page.keyboard.press('End')
  assert.equal(await page.evaluate(()=>document.activeElement.innerText),'删除项目')
  await page.keyboard.press('Home')
  await page.keyboard.press('ArrowDown')
  assert.equal(await page.evaluate(()=>document.activeElement.getAttribute('aria-label')),'另存为模板帮助')
  await page.keyboard.press('Enter')
  await visible(dialog)
  assert.equal(await page.$eval(dialog+' h2',el=>el.innerText),'另存为模板帮助')
  await shot('02-help')
  await click(dialog,'另存为模板')
  await visible(enabled)
  await escape()
  await more()
  await page.click('.project-title-row h1')
  await gone(menu)
  await page.click('.project-workspace-header input[value=auto]')
  await visible('[data-action=save-plan]:enabled')
  for(const label of ['另存为模板','归档项目','删除项目']) {
    await action(label)
    await visible('.command-warning')
    assert.equal(await page.$(confirm),null)
    if(label==='归档项目')await shot('03-draft')
    await escape()
  }
  await page.click('.project-workspace-header input[value=manual]')
  await visible('[data-action=save-plan]:disabled')
  for (const [w,h] of [[320,630],[390,844],[540,710],[600,430],[768,900],[1024,768],[1366,730]]) {
    await page.setViewport({width:w,height:h,deviceScaleFactor:w<=540?2:1})
    await frames()
    const controls=await more()
    assert.deepEqual(controls.slice(0,5),expected)
    if(w<=540)assert.deepEqual(controls.slice(5),['项目设置','复制项目链接','全屏','返回所有项目'])
    assert.ok(await page.$eval(menu,el=>{
      const r=el.getBoundingClientRect()
      return r.x>=0&&r.right<=innerWidth+1&&r.bottom<=innerHeight&&el.scrollWidth<=el.clientWidth
    }),'menu fits '+w)
    if(w===390)await shot('04-mobile-menu')
    await click(menu,'另存为模板')
    await visible(enabled)
    assert.ok(await page.$eval(dialog,el=>{
      const r=el.getBoundingClientRect(),footer=el.querySelector('footer').getBoundingClientRect()
      return r.x>=0&&r.right<=innerWidth+1&&footer.bottom<=innerHeight+1&&el.scrollWidth<=el.clientWidth &&
        el.querySelector('.project-command-body').scrollWidth<=el.querySelector('.project-command-body').clientWidth+1
    }),'template fits '+w)
    if(w===390)await shot('05-mobile-form')
    await escape()
  }
  assert.equal((await state(project.id)).revision,plan.revision)
  console.log('PASS keyboard, help, editor menu, unsaved draft protection and seven viewport sizes')
}
async function saveTemplate(plan) {
  await page.setViewport({width:1480,height:770,deviceScaleFactor:2})
  await frames()
  await action('另存为模板')
  await visible(enabled)
  await field(dialog+' input[type=text]',templateName)
  await field(dialog+' textarea','适用于园区机房的现场勘察、设备部署和验收。')
  await page.click(dialog+' fieldset label:last-child input')
  await shot('06-template')
  await page.click(enabled)
  await page.waitForFunction(()=>document.querySelector('#project-command-title')?.innerText==='模板已保存')
  await shot('07-saved')
  const templates=await api('/project-templates')
  assert.equal(templates.length,1)
  const [t]=templates
  templateId=t.id
  assert.equal(t.name,templateName)
  assert.equal(t.taskCount,5); assert.equal(t.milestoneCount,1);assert.equal(t.dependencyCount,2)
  assert.equal(t.progressMode,'manual');assert.equal(t.granularity,'day')
  assert.equal(t.startDate,'2026-12-10')
  assert.equal(t.snapshot,undefined)
  await api('/project-templates','POST',input(),409,plan.revision)
  assert.ok(!(await api('/project-templates','GET',undefined,200,null,admin.token)).some(x=>x.id===templateId))
  for(const [actor,status] of [[admin.token,404],[member.token,403],[guest,403]]){
    await api('/project-templates/'+templateId,'POST',{name:'拒绝'},status,null,actor)
    await api('/project-templates/'+templateId,'DELETE',undefined,status,null,actor)
  }
  await api('/project-templates/'+templateId,'POST',{name:'错误日期',startDate:'2027-02-29'},400)
  assert.equal((await api('/projects')).length,1)
  const target='/api/project-templates/'+templateId
  await click(dialog,'用模板创建项目')
  await visible(form+' .project-template-detail')
  assert.equal(await page.$eval(form+' select',el=>el.value),'template:'+templateId)
  await page.waitForSelector(form+' input[value=manual]:checked')
  await field(form+' input[type=text]',copyName)
  const startSelector=form+' input[aria-label="计划开始日期"]'
  assert.equal(await page.$eval(startSelector,el=>el.value),'2026-12-10')
  await field(startSelector,'20270229')
  await page.click(form+' [type=submit]')
  await visible(form+' [role=alert]')
  assert.ok(await page.$eval(form+' [type=submit]',el=>el.disabled))
  assert.equal((await api('/projects')).length,1)
  await page.focus(startSelector)
  await page.keyboard.press('Enter')
  await visible(form+' [role=alert]')
  assert.ok(await page.$eval(form+' [type=submit]',el=>el.disabled))
  await field(startSelector,'20270107')
  await page.keyboard.press('Enter')
  await gone(form+' [role=alert]')
  assert.equal(await page.$eval(startSelector,el=>el.value),'2027-01-07')
  await field(startSelector,'20270108')
  await page.keyboard.press('Tab')
  assert.equal(await page.evaluate(()=>document.activeElement.getAttribute('aria-label')),'选择日期')
  await page.keyboard.press('Tab')
  assert.equal(await page.$eval(startSelector,el=>el.value),'2027-01-08')
  await field(startSelector,'2027-01-07')
  await frames()
  await shot('08-create')
  const created=page.waitForResponse(r=>r.url()===base+target && r.request().method()==='POST')
  await click(form,'从模板创建')
  const res=await created
  assert.equal(res.status(),201)
  copy=(await res.json()).value
  await page.waitForFunction(path=>location.pathname===path,{},'/projects/'+copy.id)
  await visible('[data-task-row]')
  await visible('.project-role')
  await frames()
  await shot('09-new-plan')
  const next=await state(copy.id)
  assert.equal(copy.name,copyName)
  assert.equal(copy.start_date.slice(0,10),'2027-01-07')
  assert.equal(copy.status_date,null)
  assert.equal(copy.progress_mode,'manual')
  assert.equal(copy.planning_status,'draft')
  assert.deepEqual(next.projectSettings,plan.projectSettings)
  assert.equal(next.tasks.length,5)
  assert.equal(next.dependencies.length,2)
  const ids = new Set(next.tasks.map(t=>t.id))
  assert.ok(!plan.tasks.some(t=>ids.has(t.id)))
  assert.ok(next.tasks.every(t=>t.percent_done===0&&t.assignee===null&&t.note===null))
  assert.ok(next.dependencies.every(d=>ids.has(d.from_task_id)&&ids.has(d.to_task_id)))
  assert.equal(next.tasks.find(t=>t.name==='设备上架').parent_id,next.tasks.find(t=>t.name==='设备部署').id)
  assert.equal(next.tasks.find(t=>t.name==='设备上架').deadline.slice(0,10),'2027-01-13')
  assert.equal(next.tasks.find(t=>t.name==='设备上架').constraint_date.slice(0,10),'2027-01-11')
  assert.equal(next.tasks.find(t=>t.name==='验收完成').is_milestone,true)
  const original=plan.tasks.find(t=>t.name==='现场勘察'), current=next.tasks.find(t=>t.name==='现场勘察')
  assert.deepEqual(current.custom_values,original.custom_values)
  assert.deepEqual(current.custom_fields,original.custom_fields)
  assert.equal(next.lines[0].name,'验收回访')
  assert.equal(next.lines[0].line_date.slice(0,10),'2027-01-18')
  assert.notEqual(next.lines[0].id,plan.lines[0].id)
  assert.equal((await state(project.id)).revision,plan.revision)
  await api('/projects/'+copy.id,'GET',undefined,404,null,member.token)
  console.log('PASS template creation, duplicate, team isolation, date offset, hierarchy, settings and omitted execution data')
}

async function archiveRestore(plan) {
  await openProject()
  const portfolioInfo={name:'建设项目组合',projectIds:[project.id,copy.id]}
  const observer=await browser.newPage()
  await observer.goto(base+projectPath(),{waitUntil:'networkidle2'})
  await observer.waitForSelector('[data-task-row]',{visible:true})
  await page.bringToFront()
  const collection=await api('/portfolios','POST',portfolioInfo,201)
  portfolio='/portfolios/'+collection.id
  await action('归档项目')
  await visible(enabled)
  await shot('10-archive')
  await click(dialog,'取消')
  await gone(dialog)
  assert.equal((await api(projectPath())).name,title)
  await action('归档项目')
  await visible(enabled)
  await page.click(enabled)
  await visible('.project-archive li')
  await observer.bringToFront()
  await observer.waitForFunction(()=>document.body.innerText.includes('项目已归档、已删除或访问权限已变化'))
  assert.equal(await observer.$$eval('[data-task-row]',els=>els.length),5)
  await observer.close()
  await page.bringToFront()
  const [row]=await api('/projects/archived')
  assert.equal(row.id,project.id)
  assert.equal(row.task_count,5)
  assert.ok(row.archived_at)
  assert.deepEqual(await api('/projects/archived','GET',undefined,200,null,admin.token),[])
  const restore={archived:false,archivedAt:row.archived_at}
  await api(archive(),'POST',restore,403,null,member.token)
  await api(archive(),'POST',restore,404,null,admin.token)
  await api(archive(),'POST',{...restore,archivedAt:'2026-01-01'},409)
  await api(archive(),'POST',{archived:true,projectName:title},404,plan.revision)
  for(const route of ['/projects','/projects?fields=menu','/users/projects']) {
    const active=await api(route)
    assert.ok(active.some(p=>p.id===copy.id) && !active.some(p=>p.id===project.id))
  }
  // An archived project disappears for signed-in users. The share middleware
  // rejects an already issued visitor token before dispatching the request.
  for (const [actor,expected] of [[token,404],[member.token,404],[guest,410]]) {
    await api(projectPath(),'GET',undefined,expected,null,actor)
    await api('/tasks/'+project.id,'GET',undefined,expected,null,actor)
    await api('/tasks/'+project.id,'POST',[{name:'不可修改'}],expected,null,actor)
  }
  await api(projectPath(),'DELETE',undefined,404)
  await api('/share-links/'+share.code,'GET',undefined,410,null,null)
  assert.deepEqual((await api('/workspace/overview?view=reports')).projects.map(p=>p.id),[copy.id])
  const portfolios=await api('/portfolios')
  assert.deepEqual(portfolios.find(p=>p.id===collection.id).project_ids,[copy.id])
  await api(portfolio,'PUT',{name:'园区实施组合',projectIds:[copy.id],revision:collection.revision})
  const inArchiveCopy=await api('/project-templates/'+templateId,'POST',{name:'异地机房项目'},201)
  assert.equal((await state(inArchiveCopy.id)).tasks.length,5)
  await api('/projects/'+inArchiveCopy.id,'DELETE')
  await page.reload({waitUntil:'networkidle2'})
  await visible('.project-archive li')
  await shot('11-archived')
  await field('.project-archive input','不匹配的项目名')
  await visible('.project-gallery-empty')
  await field('.project-archive input','园区')
  await visible('.project-archive li')
  await click('.project-archive','返回所有项目')
  await visible('.project-archive-link')
  assert.deepEqual(await page.$$eval('.project-card h3',els=>els.map(el=>el.innerText)),[copyName])
  await page.setViewport({width:390,height:844,deviceScaleFactor:2})
  await frames()
  await shot('12-mobile-gallery')
  await page.click('.project-archive-link')
  await visible('.project-archive li')
  await click('.project-archive li','恢复项目')
  await visible('.restore-confirm')
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1 &&
      [...document.querySelectorAll('.project-archive li,.project-archive .project-list-controls')].every(el=>el.scrollWidth<=el.clientWidth+1)))
  await shot('13-mobile-restore')
  await click('.project-archive li','取消')
  assert.equal((await api('/projects/archived')).length,1)
  await click('.project-archive li','恢复项目')
  await click('.project-archive li','确认恢复')
  await page.waitForFunction(title=>[...document.querySelectorAll('.project-card h3')].some(el=>el.innerText===title),{},title)
  await page.setViewport({width:1480,height:770,deviceScaleFactor:2})
  await frames()
  await shot('14-restored')
  await api(archive(),'POST',restore,404)
  assert.equal((await state(project.id)).revision,plan.revision)
  assert.equal((await api(projectPath(),'GET',undefined,200,null,member.token)).is_project_manager,true)
  assert.equal((await api('/tasks/'+project.id,'GET',undefined,200,null,guest)).tasks.length,5)
  assert.equal((await api('/share-links/'+share.code,'GET',undefined,200,null,null)).projectId,project.id)
  assert.deepEqual((await api(portfolio)).projects.map(p=>p.id).sort(),[project.id,copy.id].sort())
  assert.deepEqual(await api('/projects/archived'),[])
  console.log('PASS archived visibility, read and write barriers, restore, sharing, portfolio editing and unchanged plan')
}
async function deleteAndReuse(plan) {
  await openProject()
  await action('删除项目')
  await visible(dialog+' input')
  await field(dialog+' input',title+'x')
  assert.equal(await page.$eval(confirm,el=>el.disabled),true)
  await page.keyboard.press('Enter')
  await frames()
  assert.equal((await state(project.id)).revision,plan.revision)
  await escape()
  await action('删除项目')
  await field(dialog+' input',title)
  await visible(enabled)
  await shot('15-delete')
  // The opposite window saves a change while the confirmation is open.
  const other=await api('/project-lines/'+project.id,'POST',{name:'新版本',line_date:'2026-12-20'},201)
  await page.click(enabled)
  await visible(dialog+' [role=alert]')
  assert.match(await page.$eval(dialog+' [role=alert]',el=>el.innerText),/计划已经变化/)
  assert.equal(await page.$(confirm),null)
  assert.equal(await page.$eval(dialog+' input',el=>el.disabled),true)
  assert.equal(await page.evaluate(()=>document.activeElement.innerText),'关闭并核对')
  assert.equal((await state(project.id)).lines.length,2)
  await shot('16-stale')
  await page.keyboard.press('Enter')
  await gone(dialog)
  assert.equal((await state(project.id)).lines.length,2)
  await openProject()
  assert.ok(other.id)
  await action('删除项目')
  await field(dialog+' input',title)
  await visible(enabled)
  await page.click(enabled)
  await visible('.project-archive-link')
  await visible('.project-card')
  await api(projectPath(),'GET',undefined,404)
  assert.equal((await api('/projects')).length,1)
  assert.equal((await state(copy.id)).tasks.length,5)
  assert.deepEqual((await api(portfolio)).projects.map(p=>p.id),[copy.id])
  const res=await db.query('SELECT count(*)::int AS n FROM tasks WHERE project_id=$1',[project.id])
  assert.equal(res.rows[0].n,0)
  assert.equal((await api('/project-templates'))[0].id,templateId)
  const independent=await api('/project-templates/'+templateId,'POST',{name:'复用独立模板'},201)
  const persisted=await state(independent.id)
  assert.equal(persisted.tasks.length,5)
  assert.equal(persisted.dependencies.length,2)
  assert.equal(persisted.lines.length,1)
  assert.equal(persisted.tasks.find(t=>t.name==='现场勘察').start_date.slice(0,10),'2026-12-10')
  await page.setViewport({width:390,height:844,deviceScaleFactor:2})
  await visible('.project-mobile-create')
  await page.click('.project-mobile-create')
  await page.waitForSelector(form+' option[value="template:'+templateId+'"]')
  await page.select(form+' select','template:'+templateId)
  await visible('.project-template-detail')
  await field(form+' input[type=text]','新站点部署')
  await frames()
  assert.ok(await page.$eval(form,el=>el.scrollWidth<=el.clientWidth+1))
  await shot('17-mobile-create')
  page.removeAllListeners('dialog')
  const decisions=[false,true]
  page.on('dialog',async d=>{
    if(!d.message().includes(templateName))errors.push('unexpected dialog')
    if (decisions.shift())await d.accept()
    else await d.dismiss()
  })
  await click('.project-template-detail','删除模板')
  await frames()
  assert.equal((await api('/project-templates')).length,1)
  await click('.project-template-detail','删除模板')
  await gone('.project-template-detail')
  assert.deepEqual(decisions,[])
  assert.deepEqual(await api('/project-templates'),[])
  assert.equal((await state(independent.id)).revision,persisted.revision)
  await api('/project-templates/'+templateId,'POST',{name:'模板已删除'},404)
  await page.reload({waitUntil:'networkidle2'})
  const card='.project-card:has(a[href="/projects/'+independent.id+'"])'
  const remove=card+' button[aria-label="删除项目"]'
  await visible(remove)
  await page.click(remove)
  await visible(dialog)
  await field(dialog+' input','复用独立模板')
  await visible(enabled)
  await click(dialog,'取消')
  await gone(dialog)
  assert.equal((await state(independent.id)).revision,persisted.revision)
  await page.click(remove)
  await field(dialog+' input','复用独立模板')
  await visible(enabled)
  await page.click(enabled)
  await gone(card)
  await api('/projects/'+independent.id,'GET',undefined,404)
  assert.equal((await state(copy.id)).tasks.length,5)
  console.log('PASS typed deletion, stale window, cascading cleanup, independent templates, delete template without affecting copies')
}

async function bulkDelete() {
  const ids=[]
  for(const suffix of ['一','二']) {
    const item=await api('/projects','POST',{name:'批量验证'+suffix},201)
    ids.push(item.id)
  }
  await page.setViewport({width:1320,height:840})
  await page.reload({waitUntil:'networkidle2'})
  const search='.project-list-controls [aria-label="搜索项目"]'
  await visible(search)
  await field(search,'批量验证')
  await page.waitForFunction(()=>document.querySelectorAll('.project-card').length===2)
  await page.click('.project-batch-toggle')
  await click('.project-selection','全选')
  await visible('.selection-delete')
  const decisions=[false,true]
  page.removeAllListeners('dialog')
  page.on('dialog',async d=>{
    if(!d.message().includes('选中的 2 个项目')) {
      errors.push('unexpected bulk delete dialog')
      await d.dismiss()
    } else if(decisions.shift()) await d.accept()
    else await d.dismiss()
  })
  await page.click('.selection-delete')
  await frames()
  assert.equal((await api('/projects')).length,3)
  await page.click('.selection-delete')
  await visible('.project-gallery-empty')
  assert.deepEqual(decisions,[])
  for(const id of ids) await api('/projects/'+id,'GET',undefined,404)
  assert.deepEqual((await api('/projects')).map(p=>p.id),[copy.id])
  assert.equal((await state(copy.id)).tasks.length,5)
  console.log('PASS cancel and confirm bulk deletion of exactly the filtered projects')
}

async function hourlyTemplates() {
  const original=await api('/projects','POST',{name:'小时级排期',time_granularity:'hour',progress_mode:'auto'},201)
  const info={projectId:original.id,projectName:original.name}
  const name='空的小时级模板'
  const empty=await api('/project-templates','POST',{...info,name},200,(await state(original.id)).revision)
  assert.equal(empty.name,name)
  const [summary]=await api('/project-templates')
  assert.equal(summary.id,empty.id)
  assert.equal(summary.taskCount,0)
  assert.equal(summary.startDate,null)
  assert.equal(summary.granularity,'hour')
  const path='/project-templates/'+empty.id
  await api(path,'POST',{name:'没有开始日的模板无法平移',startDate:'2027-03-14'},400)
  const fresh=await api(path,'POST',{name:'空项目副本'},201)
  assert.equal(fresh.start_date,null)
  assert.equal(fresh.progress_mode,'auto')
  assert.deepEqual((await state(fresh.id)).tasks,[])
  await api(path,'DELETE')
  await api('/projects/'+fresh.id,'DELETE',{})
  const fieldId=randomUUID()
  await api('/tasks/'+original.id,'POST',[{id:randomUUID(),task_code:'1',name:'现场开通',order_index:0,
    start_date:'2027-03-12T09:00:00',end_date:'2027-03-12T12:00:00',duration:180,duration_unit:'minute',
    auto_schedule:false,note:'保留的开通说明',custom_fields:[{id:fieldId,name:'电话号码',type:'text'}],
    custom_values:{[fieldId]:'禁止复制的测试数据'}}],201)
  const plan=await state(original.id)
  assert.equal(plan.tasks[0].custom_values[fieldId],'禁止复制的测试数据')
  const saved=await api('/project-templates','POST',{...info,name:'开通计划',includeNotes:true},200,plan.revision)
  assert.equal(saved.name,'开通计划')
  const endpoint='/project-templates/'+saved.id
  const next=await api(endpoint,'POST',{name:'下周开通',startDate:'2027-03-15',progressMode:'manual'},201)
  assert.equal(next.time_granularity,'hour')
  assert.equal(next.progress_mode,'manual')
  const [task]=(await state(next.id)).tasks
  assert.equal(task.start_date,'2027-03-15T09:00:00')
  assert.equal(task.end_date,'2027-03-15T12:00:00')
  assert.equal(task.note,'保留的开通说明')
  assert.deepEqual(task.custom_fields,plan.tasks[0].custom_fields)
  assert.deepEqual(task.custom_values,{})
  assert.equal((await state(original.id)).revision,plan.revision)
  await api(endpoint,'DELETE')
  await api('/projects/'+original.id,'DELETE')
  await api('/projects/'+next.id,'DELETE')
  console.log('PASS blank and hourly templates, switched mode, DST, notes retained and values excluded')
}

async function main() {
  const plan=await fixture()
  await access(plan)
  await menuTest(plan)
  await saveTemplate(plan)
  await archiveRestore(plan)
  await deleteAndReuse(plan)
  await bulkDelete()
  await hourlyTemplates()
  assert.deepEqual(errors,[])
  console.log('PASS project actions, '+checks+' verified HTTP calls, no unexpected browser errors')
}

async function cleanup() {
  if (browser) await browser.close()
  if (team) {
    assert.equal((await db.query('SELECT 1 FROM teams WHERE id=$1 AND name=$2',[team,teamName])).rowCount,1)
    await db.query('UPDATE users SET last_team_id=$2 WHERE id=$1 AND last_team_id=$3',[admin.user.id,admin.user.teamId,team])
    await db.query('DELETE FROM portfolios WHERE team_id=$1',[team])
    await db.query('DELETE FROM projects WHERE team_id=$1',[team])
    await db.query('DELETE FROM teams WHERE id=$1 AND name=$2',[team,teamName])
    if (member) await db.query('DELETE FROM users WHERE id=$1 AND username=$2',[member.id,member.username])
    assert.equal((await db.query('SELECT 1 FROM project_templates WHERE team_id=$1',[team])).rowCount,0)
  }
}
main().catch(async err=>{
  console.error(err,errors)
  if(page&&!page.isClosed()) {
    console.log(await page.evaluate(()=>[location.pathname,document.querySelector('dialog[open]')?.innerText?.slice(0,450),
      [...document.querySelectorAll('[role=alert]')].map(el=>el.innerText.slice(0,200))]).catch(()=>[]))
    await page.bringToFront().catch(()=>{})
    await shot('failure').catch(()=>{})
  }
  process.exitCode=1
}).finally(async()=>{try{await cleanup()}finally{await db.end()}})
