// Requires a loopback instance on the same disposable *_test database.
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { Pool } = require('pg')

const url = new URL(process.env.TEAM_TEST_URL)
const host = process.env.TEAM_TEST_SOCKET || '127.0.0.1'
const database = process.env.TEAM_TEST_DATABASE
assert.equal(url.hostname, '127.0.0.1')
assert.ok(host === '127.0.0.1' || host.startsWith('/'))
assert.match(database, /^[a-z0-9_]+_test$/)
assert.ok(process.env.WORKSPACE_TEST_PASSWORD)
const db = new Pool({host, port:Number(process.env.TEAM_TEST_PORT), user:process.env.TEAM_TEST_USER, database})
const key = randomUUID().slice(0,8)
const password = randomUUID()
const teams = [], users = []
let original, root, requests = 0
async function request(actor, path, data, status=200, method=data?'POST':'GET') {
  const res = await fetch(new URL('/api'+path,url), {
    method, signal:AbortSignal.timeout(20000),
    headers:{'Content-Type':'application/json', ...(actor && {Authorization:'Bearer '+actor.token})},
    body:data ? JSON.stringify(data) : undefined,
  })
  requests++
  const result = await res.json()
  assert.equal(res.status,status,method+' '+path+' '+(result.error || res.status))
  assert.equal(result.ok, status < 400, method+' '+path)
  return result.value
}
const email = name => 'scope-'+key+'-'+name+'@example.invalid'
async function register(name) {
  const user=await request(null,'/auth/register',{username:name+key,email:email(name),password},201)
  users.push(user.user.id)
  teams.push(user.user.teamId)
  assert.equal(user.user.teamRole,'owner')
  return user
}
async function invite(owner,name,options={}) {
  const sent=await request(owner,'/team-directory',{action:'invite',emails:email(name),...options})
  return sent.links[0].path.split('#')[1]
}
async function accept(token, name, existing=false) {
  const actor=await request(null,'/team-invitations/accept',{token,action:'accept',username:name+key,password})
  if (!existing) users.push(actor.user.id)
  return actor
}
const ids=rows=>rows.map(row=>row.id).sort()
const projectIds=rows=>[...new Set(rows.map(row=>row.project_id))].sort()
async function visible(actor, expected, concealed=[]) {
  const allowed=ids(expected)
  const check=(data,route)=>{
    for (const p of concealed) {
      const raw=JSON.stringify(data)
      assert.ok(!raw.includes(p.id) && !raw.includes(p.name),route+' returned a private project')
    }
  }
  for (const path of ['/projects','/projects?fields=menu']) {
    const rows=await request(actor,path)
    assert.deepEqual(ids(rows),allowed,path)
    check(rows,path)
  }
  const found=await request(actor,'/workspace/finder?mode=projects')
  assert.deepEqual(projectIds(found),allowed,'project search')
  for (const view of ['mine','choices','load','reports']) {
    const data=await request(actor,'/workspace/overview?view='+view)
    assert.deepEqual(ids(data.projects),allowed,view)
    check(data,view)
  }
  for(const path of ['/workspace/finder?mode=notices','/workspace/finder?mode=tasks','/workspace/discussions',
    '/workspace/activity?kind=file','/workspace/activity?kind=time','/portfolios']) {
    check(await request(actor,path),path)
  }
}
async function blocked(actor,p) {
  for(const path of ['/projects/'+p.id,'/projects/'+p.id+'/workspace','/tasks/'+p.id+'?save_state=1',
    '/team-directory?project='+p.id,'/workspace/resources?project='+p.id,'/projects/'+p.id+'/view-preferences',
    '/versions/'+p.id+'?list=1','/project-lines/'+p.id]) await request(actor,path,null,404)
  await request(actor,'/projects/'+p.id,{status_date:'2026-12-11'},404,'PUT')
  await request(actor,'/tasks/'+p.id,{name:'越权新增'},404)
}
async function run() {
  const admin=await request(null,'/auth/login',{login:'admin',password:process.env.WORKSPACE_TEST_PASSWORD})
  const identity=await db.query("SELECT id,last_team_id FROM users WHERE id=$1 AND role='administrator'",[admin.user.id])
  assert.equal(identity.rowCount,1,'app and test database must match')
  root=identity.rows[0].id
  original=identity.rows[0].last_team_id
  const owner=await register('项目负责人')
  const home=await register('团队主管')
  const team=owner.user.teamId
  const manager=await accept(await invite(owner,'团队主管',{role:'manager'}),'团队主管',true)
  assert.equal(manager.user.id,home.user.id)
  assert.equal(manager.user.teamRole,'manager')
  const member=await accept(await invite(owner,'项目成员'),'项目成员')
  const newcomer=await accept(await invite(owner,'新成员'),'新成员')
  const platform=await request(admin,'/teams',{action:'switch',team})
  assert.equal(platform.user.teamRole,'platform')
  assert.equal((await request(platform,'/teams')).teams.find(t=>t.id===team).role,'platform')

  // Seed the same creator trigger as older/imported projects. The owner of this
  // workspace is deliberately absent from the first project's participant list.
  async function seed(creator,name) {
    const result=await db.query(`INSERT INTO projects(team_id,user_id,name,start_date,status_date)
      VALUES($1,$2,$3,'2026-12-01','2026-12-10') RETURNING id,name`,[creator.user.teamId,creator.user.id,name])
    return result.rows[0]
  }
  const alpha=await seed(manager,'骨干网扩容')
  const beta=await seed(owner,'园区网络改造')
  const outside=await seed(home,'其他工作区计划')
  const privatePlan=await request(platform,'/projects',{name:'设备维护计划',start_date:'2026-12-01',status_date:'2026-12-10'},201)
  const dir=(data,status,actor=owner)=>request(actor,'/team-directory',data,status)
  const grant=(project,person,access)=>dir({action:'grant',members:[person.user.id],project:project.id,access})
  const remove=(project,person)=>dir({action:'removeFromProject',member:person.user.id,project:project.id})
  const taskList=actor=>request(actor,'/tasks/'+alpha.id+'?save_state=1')
  const roster=actor=>request(actor,'/team-directory?project='+alpha.id)
  const assign=async(task,people)=>{
    const path='/projects/'+alpha.id+'/workspace'
    const revision=(await request(owner,path)).revision
    return request(owner,path,{action:'people',revision,taskId:task,people:people.map(p=>({userId:p.user.id,hours:4}))},200,'PATCH')
  }
  const own=randomUUID(), hidden=randomUUID()
  for(const [id,name] of [[own,'分配给我的任务'],[hidden,'仅填写同名责任人']]) {
    await request(owner,'/tasks/'+alpha.id,{id,name,task_code:id===own?'1':'2',assignee:member.user.username,
      start_date:id===own?'2026-12-09T00:00:00':'2026-12-04T00:00:00',
      end_date:id===own?'2026-12-11T00:00:00':'2026-12-06T00:00:00',duration:2880,auto_schedule:false},201)
  }
  assert.deepEqual(ids((await roster(owner)).members),[manager.user.id])
  assert.equal((await roster(owner)).manage,true)
  const candidates=await request(owner,'/team-directory?project='+alpha.id+'&candidates=1')
  assert.equal(candidates.members.find(m=>m.id===owner.user.id).workspaceOwner,true)
  await grant(alpha,owner,'limited')
  const ownerRow=(await roster(owner)).members.find(m=>m.id===owner.user.id)
  assert.equal(ownerRow.access,'edit')
  assert.equal(ownerRow.project_right,null)
  assert.deepEqual(ids((await taskList(owner)).tasks),[own,hidden].sort())
  const visibleThreads=await request(owner,'/workspace/discussions?project='+alpha.id)
  assert.ok(visibleThreads.some(row=>row.task_id===hidden),'workspace ownership overrides a limited roster entry in discussions')
  assert.equal((await request(owner,'/projects/'+alpha.id)).project_access,'edit')
  await visible(owner,[alpha,beta,privatePlan],[outside])
  await visible(home,[outside],[alpha,beta,privatePlan])
  await visible(manager,[alpha],[beta,privatePlan,outside])
  await visible(newcomer,[],[alpha,beta,privatePlan,outside])
  await visible(platform,[privatePlan],[alpha,beta,outside])
  assert.deepEqual(ids(await request(platform,'/users/projects')),[privatePlan.id])
  await blocked(platform,alpha)
  await blocked(manager,beta)
  await blocked(home,alpha)
  await request(platform,'/users/projects',{userId:member.user.id,projectId:alpha.id},404)
  await request(platform,'/projects/'+alpha.id+'/archive',{archived:true},404)
  await request(platform,'/projects',{name:'无权复制',copy_from:alpha.id},404)
  await request(manager,'/portfolios',{name:'范围外项目',projectIds:[beta.id]},403)

  // Pending invitations and the team directory cannot reveal unrelated titles.
  const pending=await invite(owner,'项目成员',{project:alpha.id,access:'limited'})
  await invite(owner,'保密邀请',{project:privatePlan.id,access:'editor'})
  await visible(member,[],[alpha,beta,privatePlan])
  await blocked(member,alpha)
  const pendingList=actor=>request(actor,'/team-directory').then(d=>d.invites)
  assert.deepEqual(projectIds(await pendingList(manager)),[alpha.id])
  assert.deepEqual(projectIds(await pendingList(platform)),[privatePlan.id])
  assert.deepEqual(projectIds(await pendingList(owner)),[alpha.id,privatePlan.id].sort())
  const accepted=await accept(pending,'项目成员',true)
  assert.equal(accepted.user.id,member.user.id)
  await visible(member,[alpha],[beta,privatePlan,outside])
  const fullPlan=await taskList(owner)
  assert.deepEqual(await taskList(member),fullPlan,'joining grants the whole plan even without an assignment')
  assert.deepEqual((await request(member,'/workspace/overview?view=mine')).tasks,[],'a matching name is not a personal assignment')
  await grant(beta,member,'commenter')
  await grant(alpha,newcomer,'advanced')
  await assign(own,[member,newcomer])
  await visible(member,[alpha,beta],[privatePlan,outside])
  assert.deepEqual(await taskList(member),fullPlan)
  assert.deepEqual(ids((await taskList(newcomer)).tasks),[own,hidden].sort())
  assert.deepEqual(ids((await request(member,'/workspace/overview?view=mine')).tasks),[own])
  assert.equal((await request(member,'/projects/'+beta.id)).project_right,'commenter')
  const personal=await request(member,'/portfolios',{name:'我的组合',projectIds:[alpha.id]},201)
  assert.deepEqual(ids((await request(member,'/portfolios/'+personal.id)).tasks),[own,hidden].sort())
  await request(member,'/portfolios',{name:'超出项目范围',projectIds:[alpha.id,privatePlan.id]},403)
  await grant(beta,manager,'limited')
  assert.equal((await request(manager,'/projects/'+beta.id)).project_right,'limited')
  assert.equal((await request(manager,'/team-directory?project='+beta.id)).manage,false)
  await visible(manager,[alpha,beta],[privatePlan,outside])
  const hiddenNote=await invite(owner,'待加入',{project:beta.id})
  assert.ok(hiddenNote)
  assert.ok(!(await pendingList(manager)).some(inv=>inv.project_id===beta.id))
  await assign(own,[newcomer])
  assert.deepEqual(await taskList(member),fullPlan)
  assert.deepEqual((await request(member,'/workspace/overview?view=mine')).tasks,[])
  const card=(await request(member,'/projects')).find(p=>p.id===alpha.id)
  assert.equal(card.assigned_task_count,0)
  assert.equal(card.start_date.slice(0,10),'2026-12-04')
  assert.equal(card.estimated_end_date,'2026-12-11')
  assert.equal(card.progress,75)
  await visible(member,[alpha,beta],[privatePlan])
  await assign(own,[member,newcomer])
  const collection=await request(newcomer,'/portfolios',{name:'交付组合',projectIds:[alpha.id]},201)
  await remove(alpha,newcomer)
  await visible(newcomer,[],[alpha,beta,privatePlan])
  await blocked(newcomer,alpha)
  assert.deepEqual((await request(newcomer,'/portfolios')).find(p=>p.id===collection.id).project_ids,[])
  await request(newcomer,'/portfolios/'+collection.id,{name:'组合更名',projectIds:[],revision:collection.revision},200,'PUT')
  assert.deepEqual((await request(newcomer,'/portfolios/'+collection.id)).projects,[])
  await grant(alpha,newcomer,'advanced')
  assert.deepEqual(ids((await request(newcomer,'/portfolios/'+collection.id)).projects),[alpha.id])
  await remove(alpha,newcomer)
  await remove(beta,manager)
  await visible(manager,[alpha],[beta,privatePlan,outside])
  await blocked(manager,beta)
  console.log('PASS workspace boundaries, invitations, full member plans, personal tasks and revocation')

  if (process.argv.includes('--browser')) {
    await checkBrowser({member,manager,owner,platform,newcomer,home,alpha,beta,privatePlan,outside,grant,remove,assign,own,hidden})
  }

  await request(owner,'/teams',{action:'role',user:manager.user.id,role:'viewer'})
  assert.equal((await request(manager,'/projects/'+alpha.id)).project_access,'view')
  await request(manager,'/tasks/'+alpha.id,{name:'只读成员不能写入'},403)
  await request(owner,'/teams',{action:'role',user:manager.user.id,role:'manager'})
  await db.query('DELETE FROM project_memberships WHERE project_id=$1 AND user_id=$2',[alpha.id,manager.user.id])
  await visible(manager,[],[alpha,beta,privatePlan])
  await blocked(manager,alpha)
  await request(owner,'/teams',{action:'remove',user:manager.user.id})
  await request(manager,'/projects',null,401)
  await visible(home,[outside],[alpha,beta,privatePlan])
  console.log('PASS '+requests+' requests on isolated accounts including immediate removal with an existing token')
}

run().catch(error=>{console.error(error);process.exitCode=1}).finally(async()=>{
  try {
    if(root && teams.length)await db.query('UPDATE users SET last_team_id=$2 WHERE id=$1 AND last_team_id=ANY($3::uuid[])',[root,original,teams])
    for(const table of ['workspace_entries','virtual_assignments'])await db.query('DELETE FROM '+table+' WHERE project_id IN (SELECT id FROM projects WHERE team_id=ANY($1::uuid[]))',[teams])
    for(const table of ['portfolios','projects','team_resources'])await db.query('DELETE FROM '+table+' WHERE team_id=ANY($1::uuid[])',[teams])
    await db.query('DELETE FROM teams WHERE id=ANY($1::uuid[])',[teams])
    await db.query('DELETE FROM users WHERE id=ANY($1::uuid[])',[users])
  } finally {
    await db.end()
  }
})

async function checkBrowser({member,manager,owner,platform,newcomer,home,alpha,beta,privatePlan,outside,grant,remove,assign,own,hidden}) {
  const browser=await require('puppeteer').launch({headless:true,args:['--no-sandbox']})
  const errors=[]
  const out=process.env.PROJECT_VISIBILITY_PREVIEW_DIR
  if(out)require('node:fs').mkdirSync(out,{recursive:true})
  let page
  async function open(actor,path='/dashboard') {
    if(page)await page.browserContext().close()
    const context=await browser.createBrowserContext()
    page=await context.newPage()
    page.setDefaultTimeout(18000)
    page.on('pageerror',e=>errors.push(e.message.slice(0,100)))
    await page.setViewport({width:1366,height:850})
    if(actor)await page.setCookie({name:'token',value:actor.token,url:url.origin})
    await page.goto(new URL(path,url).href,{waitUntil:'domcontentloaded'})
  }
  const focus=()=>page.evaluate(()=>window.dispatchEvent(new Event('focus')))
  async function shot(name) {
    if(out)await page.screenshot({path:require('node:path').join(out,name+'.png')})
  }
  const titles=async projects=>{
    await page.waitForFunction(count=>!!document.querySelector('.project-scope-note')&&
      document.querySelectorAll('.project-card h3').length===count,{},projects.length)
    assert.deepEqual(await page.$$eval('.project-card h3',items=>items.map(el=>el.innerText).sort()),projects.map(p=>p.name).sort())
  }
  async function allProjects(projects) {
    await page.waitForSelector('.directory-control [title="所有项目"][aria-current="page"]')
    await titles(projects)
    assert.equal(page.url(),new URL('/dashboard',url).href)
    assert.equal(await page.$eval('.dashboard-title h1',el=>el.textContent),'所有项目')
    assert.equal(await page.$eval('.project-health-tabs button:first-child',el=>el.getAttribute('aria-pressed')),'true')
  }
  async function signIn(login,secret,projects) {
    await page.waitForSelector('.auth-form [name=username]')
    assert.equal(new URL(page.url()).pathname,'/login')
    await page.type('[name=username]',login)
    await page.type('[name=password]',secret)
    await page.click('.auth-form [type=submit]')
    await allProjects(projects)
  }
  const cell=id=>'[data-task-cell="'+id+'"][data-col="name"]'
  async function noLeak(...names) {
    const body=await page.evaluate(()=>document.body.textContent)
    for(const name of names) assert.ok(!body.includes(name),'unexpected project or task content '+name)
  }
  const ready=async()=>page.waitForFunction(()=>!!document.querySelector('.project-sync')&&!document.querySelector('.project-sync').disabled)
  try {
    await open(null,'/')
    await signIn(platform.user.username,process.env.WORKSPACE_TEST_PASSWORD,[privatePlan])
    await page.click('[title="超级管理中心"]')
    await page.waitForSelector('.system-console')
    await page.click('[title="退出登录"]')
    await signIn(member.user.email,password,[alpha,beta])
    await noLeak(privatePlan.name,outside.name)
    await page.click('[title="我的任务"]')
    await page.waitForFunction(()=>document.querySelector('.dashboard-title h1')?.textContent==='我的任务')
    await page.goto(new URL('/',url).href)
    await allProjects([alpha,beta])
    await open({token:'invalid-session'},'/')
    await page.waitForSelector('.auth-form')
    assert.equal(new URL(page.url()).pathname,'/login')
    await noLeak(alpha.name,beta.name,privatePlan.name)
    console.log('PASS anonymous entry, administrator and member login, explicit navigation, session restore and invalid session')
    // This member already belongs to another workspace. Joining a workspace
    // alone must not grant access to its projects or show the previous list.
    await open(null,'/invite#'+await invite(home,'项目成员'))
    await page.waitForSelector('.invite-page [name=password]')
    await page.type('.invite-page [name=password]',password)
    await page.click('.invite-page form button')
    await allProjects([])
    await noLeak(alpha.name,beta.name,outside.name)
    await request(home,'/teams',{action:'role',user:member.user.id,role:'viewer'})
    await request(home,'/team-directory',{action:'grant',members:[member.user.id],project:outside.id,access:'view'})
    await open(null,'/')
    await page.setViewport({width:390,height:844})
    await signIn(member.user.email,password,[outside])
    assert.equal(await page.$eval('.dashboard-account strong',el=>el.textContent),'只读成员')
    await shot('00-viewer-phone')
    await open(null,'/invite#'+await invite(owner,'项目成员',{project:alpha.id,access:'limited'}))
    await page.waitForSelector('.invite-page [name=password]')
    await page.type('.invite-page [name=password]',password)
    await page.click('.invite-page form button')
    await page.waitForSelector(cell(own))
    assert.equal(new URL(page.url()).pathname,'/projects/'+alpha.id)
    await page.waitForSelector(cell(hidden))
    await noLeak(outside.name,privatePlan.name)
    console.log('PASS workspace invitation, read-only phone login and direct project invitation')
    await open(owner,'/')
    await allProjects([alpha,beta,privatePlan])
    assert.match(await page.$eval('.project-scope-note',el=>el.innerText),/全部活动项目/)
    await shot('01-owner')
    await open(manager)
    await titles([alpha])
    await page.click('[aria-label="展开项目目录"]')
    await page.waitForSelector('.project-directory a')
    assert.deepEqual(await page.$$eval('.project-directory a',links=>links.map(e=>e.pathname)),['/projects/'+alpha.id])
    await noLeak(beta.name,privatePlan.name)
    await shot('02-manager')
    await page.goto(new URL('/dashboard?view=teams',url).href)
    await page.waitForSelector('.team-picker button:enabled')
    await page.$eval('.team-management details',el=>{el.open=true})
    await page.$eval('.team-picker',(el,name)=>[...el.querySelectorAll('button')].find(b=>b.innerText.includes(name)).click(),home.user.teamName)
    await allProjects([outside])
    await noLeak(alpha.name,beta.name,privatePlan.name)
    await open(member)
    await titles([alpha,beta])
    const limited='.project-card:has(a[href="/projects/'+alpha.id+'"])'
    assert.match(await page.$eval(limited,el=>el.innerText),/全部任务可见 · 分配给我 1 项/)
    assert.equal(await page.$eval(limited+' [aria-label="项目进度"]',el=>el.getAttribute('aria-valuenow')),'75')
    assert.match(await page.$eval(limited+' [data-project-start]',el=>el.innerText),/2026-12-04/)
    await shot('03-member')
    await page.goto(new URL('/dashboard?view=portfolios',url).href)
    await page.waitForSelector('.portfolio-manager .view-heading .view-primary')
    await page.click('.portfolio-manager .view-heading .view-primary')
    await page.waitForSelector('.portfolio-form fieldset input')
    assert.deepEqual(await page.$$eval('.portfolio-form fieldset label',rows=>rows.map(el=>el.innerText).sort()),[alpha.name,beta.name].sort())
    await page.goto(new URL('/dashboard',url).href)
    await titles([alpha,beta])
    for(const width of [320,390]) {
      await page.setViewport({width,height:844})
      await page.waitForSelector(limited,{visible:true})
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth &&
        [...document.querySelectorAll('.project-card')].every(el=>el.getBoundingClientRect().right<=innerWidth)))
    }
    await shot('04-member-phone')
    await assign(own,[])
    await focus()
    await page.waitForFunction(selector=>document.querySelector(selector)?.innerText.includes('分配给我 0 项'),{},limited)
    assert.equal(await page.$eval(limited+' [data-project-start]',el=>el.innerText),'2026-12-04')
    assert.equal(await page.$eval(limited+' [aria-label="项目进度"]',el=>el.getAttribute('aria-valuenow')),'75')
    await shot('05-no-assignment')
    await page.goto(new URL('/projects/'+privatePlan.id,url).href)
    await page.waitForSelector('.project-access-notice')
    await titles([alpha,beta])
    await noLeak(privatePlan.name)
    await open(newcomer)
    await titles([])
    await page.waitForSelector('.project-gallery-empty')
    await shot('06-empty')
    // Remain on the same page without a focus event. Check the actual
    // foreground polling path for a newly authorized project.
    const scopePoll=page.waitForResponse(response=>{
      const endpoint=new URL(response.url())
      return endpoint.pathname==='/api/projects' && endpoint.searchParams.get('fields')==='scope' &&
        response.status()===204 && !!response.headers()['x-gantt-project-scope']
    },{timeout:23000})
    await grant(alpha,newcomer,'advanced')
    await assign(own,[member,newcomer])
    await scopePoll
    await titles([alpha])
    await page.click('.project-card h3')
    await page.waitForSelector(cell(hidden))
    await ready()
    await grant(alpha,newcomer,'limited')
    await focus()
    await page.waitForFunction(id=>document.querySelector('.project-title-row')?.innerText.includes('受限成员') &&
      !!document.querySelector('[data-task-row="'+id+'"]') && document.querySelectorAll('[data-task-row]').length===2,{},own)
    await page.waitForSelector(cell(hidden))
    await page.waitForSelector('.assigned-switch:enabled')
    await noLeak(privatePlan.name)
    await ready()
    await shot('07-limited-gantt')
    await assign(own,[member])
    await focus()
    await page.waitForFunction(()=>document.querySelector('.project-title-row')?.innerText.includes('受限成员') &&
      document.querySelector('.task-participation')?.innerText.includes('暂未分配任务') && document.querySelectorAll('[data-task-row]').length===2)
    assert.equal(await page.$eval('[data-project-progress]',el=>el.innerText),'75%')
    await page.click(cell(own),{clickCount:2})
    await page.waitForSelector('.task-participant-dialog[open] .assignment-summary')
    assert.equal(await page.$('.task-participant-dialog :is(.duration-open,.progress-entry,.conversation,.collaboration-tabs)'),null)
    await page.click('[aria-label="关闭任务协作"]')
    await noLeak(privatePlan.name)
    await ready()
    // Removing access in an active chart is detected even if the user
    // neither navigates nor focuses another tab.
    await remove(alpha,newcomer)
    await page.waitForSelector('.project-access-notice',{timeout:23000})
    await titles([])
    console.log('PASS foreground polling for newly granted dashboard projects and revoked open charts')
    await noLeak(alpha.name,beta.name,privatePlan.name)
    await shot('08-revoked')
    console.log('PASS browser role cards, mobile dates, menu, direct URL, grant, downgrade, reassignment and removal')

    // A draft must not keep the old project visible, or be discarded when a
    // temporary revocation is reversed.
    await grant(alpha,newcomer,'editor')
    await grant(beta,newcomer,'commenter')
    await open(newcomer,'/projects/'+alpha.id)
    await page.waitForSelector(cell(own))
    await ready()
    await page.click(cell(own))
    const edit=await page.waitForFunction(()=>[...document.querySelectorAll('button')].find(b=>
      !b.disabled&&b.getClientRects().length&&(b.title==='编辑任务'||b.getAttribute('aria-label')==='编辑任务')))
    await edit.asElement().click()
    const modal='[role=dialog][aria-label="编辑任务"]'
    const nameInput=modal+' input[aria-label="任务名称"]'
    await page.waitForSelector(nameInput,{visible:true})
    await page.click(nameInput,{clickCount:3})
    const draft='保留未提交的工期备注'
    await page.keyboard.press('Backspace')
    await page.type(nameInput,draft)
    await page.$eval(modal,el=>[...el.querySelectorAll('button')].find(n=>n.textContent.trim()==='保存').click())
    await page.waitForFunction(text=>document.body.innerText.includes(text)&&!!document.querySelector('[data-action=save-plan]:enabled'),{},draft)
    await page.click('[aria-label="展开项目目录"]')
    const target='a[href="/projects/'+beta.id+'"]'
    await page.waitForSelector('.project-directory '+target)
    await page.click('.finder-link[aria-label="搜索"]')
    await page.waitForSelector('.finder-rows '+target)
    await remove(beta,newcomer)
    await focus()
    await page.waitForFunction(selector=>document.querySelector('.finder-rows a') &&
      !document.querySelector('.finder-rows '+selector) && document.querySelector('.project-directory a') &&
      !document.querySelector('.project-directory '+selector),{},target)
    await noLeak(beta.name)
    await page.keyboard.press('Escape')
    await page.waitForSelector('.finder-rows',{hidden:true})
    assert.ok(await page.evaluate(text=>document.body.innerText.includes(text),draft))
    console.log('PASS workspace switch, portfolio picker and cross-project revocation with search open over a draft')
    await remove(alpha,newcomer)
    await focus()
    await page.waitForSelector('.project-access-paused button:enabled')
    await noLeak(draft,alpha.name,'仅填写同名责任人')
    await shot('09-draft')
    await grant(alpha,newcomer,'editor')
    await page.click('.project-access-paused button')
    await page.waitForFunction(text=>document.body.innerText.includes(text)&&!!document.querySelector('[data-action=save-plan]:enabled'),{},draft)
    assert.equal((await request(owner,'/tasks/'+alpha.id)).tasks.find(t=>t.id===own).name,'分配给我的任务')
    assert.deepEqual(errors,[])
    console.log('PASS browser hides a revoked draft, recovers it only on reauthorization, leaves server data unchanged')
  } catch (err) {
    if(page&&!page.isClosed()) {
      await shot('failed').catch(()=>{})
      console.error('Screen:',await page.evaluate(()=>document.body.innerText.replace(/\s+/g,' ').slice(0,340)).catch(()=>'navigation'))
    }
    throw err
  } finally { await browser.close() }
}
