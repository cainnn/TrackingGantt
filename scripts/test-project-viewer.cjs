// Integration check for an isolated loopback app and PostgreSQL only. No mail is sent.
const assert=require('node:assert/strict')
const {randomUUID}=require('node:crypto')
const {Pool}=require('pg')
const fs=require('node:fs')
const path=require('node:path')
const bcrypt=require('bcryptjs')
const env=process.env
const url=new URL(env.TEAM_TEST_URL)
assert.equal(url.hostname,'127.0.0.1')
assert.ok(env.DB_HOST?.startsWith('/')||env.DB_HOST==='127.0.0.1')
assert.match(env.DB_NAME,/^[a-z0-9_]+_test$/)
assert.ok(env.WORKSPACE_TEST_PASSWORD)
const db=new Pool({host:env.DB_HOST,port:Number(env.DB_PORT),user:env.DB_USER,password:env.DB_PASSWORD,database:env.DB_NAME})
const query=(s,args)=>db.query(s,args)
const one=async(s,args)=>(await query(s,args)).rows[0]
const key=randomUUID().slice(0,7),password=randomUUID(),teams=[],ids=new Set()
const endpoint='/team-directory/project-viewer'
let checks=0
async function fetchApi(actor,route,data,headers={},method){
  checks++
  const res=await fetch(new URL('/api'+route,url),{method:method||(data?'POST':'GET'),redirect:'error',signal:AbortSignal.timeout(25000),
    headers:{'Content-Type':'application/json',...(actor&&{Authorization:'Bearer '+actor.token}),...headers},
    body:data?JSON.stringify(data):undefined})
  const json=await res.json()
  if(res.status>=400){
    assert.ok(!json.value?.token&&!json.token&&json.ok===false)
    assert.equal(res.headers.get('set-cookie'),null)
  }
  if(route.startsWith(endpoint))assert.match(res.headers.get('cache-control')||'',/no-store/)
  return {status:res.status,json}
}
async function api(actor,route,data,status=200,headers,method){
  const res=await fetchApi(actor,route,data,headers,method)
  assert.equal(res.status,status,route+' '+(res.json.error||res.status))
  assert.equal(res.json.ok,status<400)
  return res.json.value
}
async function register(label){
  const username=label+key
  const actor=await api(null,'/auth/register',{username,email:username+'@example.invalid',password},201)
  teams.push(actor.user.teamId)
  ids.add(actor.user.id)
  return actor
}
const project=async(actor,name)=>(await one("INSERT INTO projects(team_id,user_id,name,start_date,status_date) VALUES($1,$2,$3,'2026-12-01','2026-12-10') RETURNING id",
  [actor.user.teamId,actor.user.id,name])).id
async function task(actor,p,index,assignee,status=201){
  const id=randomUUID()
  await api(actor,'/tasks/'+p,{id,name:'工序 '+index,assignee,task_code:String(index),start_date:'2026-12-09T00:00:00',
    end_date:'2026-12-11T00:00:00',duration:2880,auto_schedule:false},status)
  return id
}
async function existing(team,username,displayName){
  const u=await one("INSERT INTO users(username,display_name,email,password_hash,role) VALUES($1,$2,$3,$4,'admin') RETURNING id",
    [username,displayName,username+key+'@example.invalid',await bcrypt.hash(password,5)])
  ids.add(u.id)
  await query("INSERT INTO team_members(team_id,user_id,role) VALUES($1,$2,'member')",[team,u.id])
  return u.id
}
const login=(login,password,status=200)=>api(null,'/auth/login',{login,password},status)
const view=(actor,p,status)=>api(actor,endpoint+'?project='+p,null,status)
const action=(actor,project,action,revision,status)=>api(actor,endpoint,{project,action,revision},status)
const invalid=async(actor)=>api(actor,'/auth/session',null,401)
const constraint=e=>e.code==='23514'&&e.constraint==='project_view_not_assignable'
async function run(){
  const admin=await login('admin',env.WORKSPACE_TEST_PASSWORD)
  assert.ok(await one("SELECT id FROM users WHERE id=$1 AND username='admin' AND role='administrator'",[admin.user.id]),
    'Test server must use the same isolated database')
  const owner=await register('owner'),team=owner.user.teamId,alien=await register('outside')
  const a=await project(owner,'设备安装'),b=await project(owner,'仅内部可见的项目')
  const editorId=await existing(team,'ed'+key,'张三')
  await query("INSERT INTO project_memberships(project_id,user_id,access_mode,project_right) VALUES($1,$2,'edit','editor')",[a,editorId])
  const editor=await login('ed'+key,password)
  const job=await task(owner,a,1,'李明'),second=await task(owner,a,2,''),hiddenJob=await task(owner,b,1,'陶云')
  const name='Read_'+key,create={action:'create',project:a,username:name}
  assert.equal(await view(owner,a),null)
  await view(alien,a,404)
  await view(editor,a,403)
  await api(editor,endpoint,create,403)
  await api(alien,endpoint,create,404)
  await api(owner,endpoint,create,403,{'sec-fetch-site':'cross-site'})
  await api(owner,endpoint,{...create,username:'ADMIN'},400)
  for(const username of ['张三','李明',owner.user.username.toUpperCase()])await api(owner,endpoint,{...create,username},409)
  const seats=async()=>one('SELECT * FROM team_seats($1)',[team])
  await query('UPDATE teams SET seat_limit=2 WHERE id=$1',[team])
  const before=await seats()
  const attempts=await Promise.all([fetchApi(owner,endpoint,create),fetchApi(owner,endpoint,create)])
  assert.deepEqual(attempts.map(r=>r.status).sort(),[200,409])
  const issued=attempts.find(r=>r.status===200).json.value
  assert.equal(issued.viewer.username,name)
  assert.equal(issued.viewer.disabled,false)
  assert.equal(issued.viewer.lastLogin,null)
  assert.ok(/^[\w-]{24}$/.test(issued.password))
  assert.deepEqual(await view(owner,a),issued.viewer)
  await api(owner,endpoint,{...create,project:b,username:name.toUpperCase()},409)
  assert.deepEqual(await seats(),before)
  const v=await one('SELECT * FROM users WHERE view_project_id=$1',[a])
  assert.equal(v.role,'view')
  assert.ok(v.email===null&&await bcrypt.compare(issued.password,v.password_hash))
  assert.ok(!JSON.stringify(v).includes(issued.password))
  const user=v.id,dir='/team-directory?project='+a,workspace='/projects/'+a+'/workspace'
  for(const route of [dir,dir+'&candidates=1','/team-directory',workspace,'/teams','/workspace/overview?view=load']){
    const data=JSON.stringify(await api(owner,route))
    assert.ok(!data.includes(user)&&!data.includes(name),route)
  }
  assert.ok(!(await api(admin,'/users')).some(m=>m.id===user))
  await api(owner,'/team-directory',{action:'grant',project:a,members:[user],access:'editor'},400)
  const initial=await api(owner,workspace)
  assert.ok(initial.members.some(m=>m.id===editorId))
  await api(owner,workspace,{action:'resources',revision:initial.revision,resources:[{name,hoursPerDay:8}]},409,{},'PATCH')
  await api(owner,workspace,{action:'people',taskId:job,revision:initial.revision,people:[{userId:user,hours:3}]},409,{},'PATCH')
  assert.deepEqual(await api(owner,workspace),initial)
  await task(owner,a,3,'  '+name.toUpperCase()+'  ',409)
  await task(owner,b,2,name,409)
  await api(owner,'/team-directory',{action:'resource',kind:'labor',workdays:[1,2,3],rate:0,capacity:8,name},409)
  const unrelated=await project(alien,'不同工作区')
  await task(alien,unrelated,1,name)
  const unrelatedPreview=await api(alien,'/team-directory/assigned',{action:'preview',project:unrelated})
  assert.ok(unrelatedPreview.rows.some(row=>row.name===name&&row.action==='skip'))
  assert.ok(!JSON.stringify(unrelatedPreview).includes(user))
  await assert.rejects(query("INSERT INTO team_members(team_id,user_id,role) VALUES($1,$2,'member')",[team,user]),constraint)
  await assert.rejects(query("INSERT INTO project_memberships(project_id,user_id,access_mode) VALUES($1,$2,'view')",[a,user]),constraint)
  await assert.rejects(query('UPDATE tasks SET assignee=$2 WHERE id=$1',[job,name]),constraint)
  const forged=JSON.stringify({[job]:{people:[{userId:user,hours:1}]}})
  await assert.rejects(query('INSERT INTO project_workspace(project_id,task_meta) VALUES($1,$2) ON CONFLICT(project_id) DO UPDATE SET task_meta=excluded.task_meta',[a,forged]),constraint)
  assert.deepEqual(await api(owner,workspace),initial)
  console.log('PASS management access, duplicate protection, no membership, seats, directory, workload or allocations')
  const viewer=await login(name.toLowerCase(),issued.password)
  assert.equal(viewer.user.id,user)
  assert.equal(viewer.user.role,'view')
  assert.equal(viewer.user.viewProjectId,a)
  assert.equal(viewer.user.teamId,team)
  assert.equal(viewer.user.teamRole,'project_viewer')
  assert.match((await view(owner,a)).lastLogin,/^\d{4}-\d{2}-\d{2}$/)
  assert.equal((await api(viewer,'/auth/session')).user.viewProjectId,a)
  for(const route of ['/projects','/projects?menu=1']){
    const projects=await api(viewer,route)
    assert.deepEqual(projects.map(p=>p.id),[a])
    assert.ok(!JSON.stringify(projects).includes(hiddenJob))
  }
  const plan=await api(viewer,'/projects/'+a)
  assert.equal(plan.project_access,'view')
  assert.equal(plan.status_date.slice(0,10),'2026-12-10')
  assert.deepEqual((await api(viewer,'/tasks/'+a)).tasks.map(t=>t.id).sort(),[job,second].sort())
  assert.equal((await api(viewer,'/projects/'+a+'/view-preferences')).readOnly,true)
  assert.equal((await api(viewer,dir)).manage,false)
  assert.deepEqual((await api(viewer,'/workspace/resources?project='+a)).catalog,[])
  await api(viewer,'/workspace/dashboard?project='+a)
  for(const route of ['/projects/'+b,'/tasks/'+b,'/projects/'+b+'/workspace','/workspace/dashboard?project='+b,
      '/workspace/resources?project='+b,'/team-directory?project='+b])await api(viewer,route,null,404)
  for(const route of ['/teams','/users','/subscription',dir+'&candidates=1',dir+'&project='+b,
      '/workspace/overview?view=mine','/workspace/overview?view=load','/team-directory','/workspace/discussions'])await api(viewer,route,null,403)
  await view(viewer,a,403)
  await api(viewer,endpoint,create,403)
  await api(viewer,'/teams',{action:'create',name:'越权'},403)
  await api(viewer,'/auth/password',{currentPassword:randomUUID(),newPassword:randomUUID()},403)
  await api(viewer,'/team-directory/assigned',{project:a,action:'preview'},403)
  await api(viewer,workspace,{action:'health',health:'none',revision:initial.revision},403,{},'PATCH')
  await api(viewer,'/projects/'+a+'/view-preferences',{},403,{},'PUT')
  await task(viewer,a,4,'编辑',403)
  await api(viewer,'/tasks/'+a,{id:job},403,{},'DELETE')
  assert.deepEqual(await api(owner,workspace),initial)
  console.log('PASS direct login, bound read scope, full plan and status date, no cross-project data or writes')
  const rev=issued.viewer.revision
  const reset=await action(owner,a,'reset',rev)
  assert.ok(reset.password&&reset.password!==issued.password)
  await invalid(viewer)
  await login(name,issued.password,401)
  await action(owner,a,'disable',rev,409)
  const logged=await login(name,reset.password)
  const off=await action(owner,a,'disable',reset.viewer.revision)
  assert.ok(off.viewer.disabled&&!Object.hasOwn(off,'password'))
  await invalid(logged)
  await login(name,reset.password,401)
  await action(owner,a,'reset',off.viewer.revision,409)
  await task(owner,a,3,name,409)
  const on=await action(owner,a,'enable',off.viewer.revision)
  assert.ok(!on.viewer.disabled&&on.password&&on.password!==reset.password)
  await login(name,reset.password,401)
  const restored=await login(name,on.password)
  await invalid(logged)
  await query('UPDATE projects SET archived_at=now() WHERE id=$1',[a])
  await invalid(restored)
  await login(name,on.password,403)
  await query('UPDATE projects SET archived_at=NULL WHERE id=$1',[a])
  await invalid(restored)
  await login(name,on.password)
  const events=(await query('SELECT * FROM project_view_login_events WHERE project_id=$1 ORDER BY created_at',[a])).rows
  assert.deepEqual(events.map(e=>e.action),['create','reset','disable','enable'])
  assert.ok(events.every(e=>e.actor_id===owner.user.id&&e.viewer_id===user))
  assert.ok([issued,reset,on].every(r=>!JSON.stringify(events).includes(r.password)))
  assert.deepEqual(await seats(),before)
  await query('DELETE FROM projects WHERE id=$1',[a])
  assert.ok(!await one('SELECT 1 FROM users WHERE id=$1',[user]))
  assert.ok(await one('SELECT 1 FROM tasks WHERE id=$1',[hiddenJob]))
  console.log('PASS immediate revocation, fresh credentials, archive, deletion and password-free audit')
  if(process.argv.includes('--ui'))await browserFlow(owner)
  console.log('PASS '+checks+' project viewer requests on loopback')
}
async function browserFlow(owner){
  const p=await project(owner,'机房扩容 · 二期工程')
  for(const [i,label] of ['赵颖','张三','陈佳','李雪','王五','李明'].entries())
    await task(owner,p,i+1,label)
  for(const [i,title] of ['勘察与设计','设备采购','机架安装','光缆布放','网络调测','竣工验收'].entries())
    await query("UPDATE tasks SET name=$3,start_date=start_date+$4*interval '1 day',end_date=end_date+$4*interval '1 day' WHERE project_id=$1 AND task_code=$2",[p,String(i+1),title,i-2])
  const dir=env.VIEWER_PREVIEW_DIR
  if(dir)fs.mkdirSync(dir,{recursive:true,mode:0o700})
  const browser=await require('puppeteer').launch({headless:true,args:['--no-sandbox']})
  const errors=[]
  let page
  async function open(location,actor,width,height){
    const context=await browser.createBrowserContext()
    page=await context.newPage()
    page.on('pageerror',e=>errors.push(e.message.slice(0,100)))
    page.on('response',res=>{
      const u=new URL(res.url())
      if(res.status()>=400&&u.pathname.startsWith('/api/')&&u.pathname!=='/api/auth/session')errors.push(res.status()+' '+u.pathname)
    })
    page.setDefaultTimeout(12000)
    await page.setViewport({width,height})
    if(actor)await page.setCookie({name:'token',value:actor.token,url:url.origin})
    await page.goto(new URL(location,url).href,{waitUntil:'networkidle2'})
  }
  const waitText=(selector,text)=>page.waitForFunction((s,t)=>document.querySelector(s)?.innerText.includes(t),{},selector,text)
  async function clickText(scope,text){
    const button=await page.waitForFunction((scope,text)=>Array.from(document.querySelectorAll(scope+' button')).find(
      b=>b.textContent.trim()===text&&!b.disabled&&b.offsetWidth>0),{},scope,text)
    await button.asElement().click()
    await button.dispose()
  }
  const shot=async(name)=>{if(dir&&!(await page.$('.pv-secret')))await page.screenshot({path:path.join(dir,name+'.png')})}
  async function fits(selector){
    await page.waitForSelector(selector,{visible:true})
    assert.ok(await page.$$eval(selector,els=>els.every(el=>el.scrollWidth<=el.clientWidth+1&&
      el.getBoundingClientRect().left>=-1&&el.getBoundingClientRect().right<=innerWidth+1)),selector)
  }
  const modal='.pv-dialog'
  async function manage(){
    await page.waitForSelector('.pv-entry',{visible:true})
    await page.click('.pv-entry')
    await page.waitForSelector(modal,{visible:true})
  }
  try{
    await open('/projects/'+p,owner,1400,860)
    await clickText('.project-view-nav','人员')
    await manage()
    await page.waitForSelector('#pv-login')
    const label='工程进度_view'
    await page.type('#pv-login',label)
    await shot('create')
    for(const width of [320,390,1400]){
      await page.setViewport({width,height:width===320?568:844})
      await fits(modal+',.pv-content,.pv-dialog footer')
      if(width===390)await shot('create-phone')
    }
    await page.click('button[form=pv-create]')
    await page.waitForSelector('.pv-secret')
    const first=await page.$eval('.pv-secret',el=>el.innerText.trim())
    assert.ok(first.length===24)
    await clickText(modal,'完成')
    await manage()
    await waitText(modal,'尚未登录')
    assert.ok(!await page.$('.pv-secret'))
    await shot('manage')
    await clickText(modal,'停用账号')
    await clickText(modal,'取消')
    await clickText(modal,'重置密码')
    await clickText(modal,'确认重置密码')
    await page.waitForSelector('.pv-secret')
    const secret=await page.$eval('.pv-secret',el=>el.innerText.trim())
    assert.ok(secret.length===24&&secret!==first)
    await page.setViewport({width:320,height:568})
    await fits(modal+',.pv-account,.pv-dialog footer')
    await clickText(modal,'完成')
    const ownerPage=page
    await open('/login',null,390,844)
    await page.type('input[name=username]',label)
    await page.type('input[name=password]',secret)
    await page.click('.auth-submit')
    await page.waitForFunction(p=>location.pathname==='/projects/'+p,{},p)
    await waitText('.viewer-bar','项目查看账号')
    await waitText('body','机房扩容')
    await page.waitForSelector('[data-gantt-grid]',{visible:true})
    await page.waitForNetworkIdle()
    assert.ok(!await page.$('.project-star,.pv-entry,.workspace-sidebar'))
    for(const width of [320,390,1440]){
      await page.setViewport({width,height:width===320?568:860})
      await fits('.viewer-bar,.viewer-shell')
      await page.waitForNetworkIdle()
      if(width!==320)await shot(width===390?'gantt-phone':'gantt')
    }
    await waitText('body','勘察与设计')
    for(const label of ['看板','列表','日历','工作负载','人员','仪表盘']){
      await clickText('.project-view-nav',label)
      await waitText('.project-view-nav [aria-current=page]',label)
      await page.waitForNetworkIdle()
      assert.ok(!await page.$('.pv-entry,.open-global-load'))
      if(label==='人员'){
        await page.waitForSelector('.member-directory')
        assert.ok(!await page.$eval('.member-directory',el=>el.innerText.includes('从任务注册')))
        assert.ok(!await page.$eval('.member-directory',el=>el.innerText.includes('工程进度_view')))
      }
    }
    await page.waitForSelector('.metrics-view')
    assert.ok(!await page.$eval('.metrics-view',el=>el.innerText.includes('我的截至')||el.innerText.includes('我的未关联')))
    await shot('dashboard')
    await page.setViewport({width:390,height:844})
    await fits('.viewer-bar,.viewer-shell')
    await shot('dashboard-phone')
    await page.goto(new URL('/dashboard?view=load',url).href,{waitUntil:'networkidle2'})
    await waitText('body','机房扩容')
    assert.ok(!await page.$eval('body',el=>el.innerText.includes('仅内部可见的项目')))
    await shot('overview-phone')
    await clickText('.viewer-bar','退出登录')
    await page.waitForFunction(()=>location.pathname==='/login')
    assert.ok(!(await page.cookies()).some(c=>c.name==='token'))
    page=ownerPage
    await manage()
    await waitText(modal,'最近登录')
    await shot('manage-phone')
    await clickText(modal,'停用账号')
    await clickText(modal,'确认停用账号')
    await waitText(modal,'已停用')
    await clickText(modal,'重新启用')
    await clickText(modal,'确认重新启用')
    await page.waitForSelector('.pv-secret')
    assert.ok(await page.$eval('.pv-secret',el=>el.innerText.trim().length===24))
    await clickText(modal,'完成')
    assert.deepEqual(errors,[])
    console.log('PASS administrator dialog, mobile login, Gantt, project-only navigation, all seven views and logout')
  }catch(e){
    if(page&&!(await page.$('input[type=password]')))await shot('error').catch(()=>{})
    console.error('Browser stage',page&&new URL(page.url()).pathname,errors)
    throw e
  }finally{await browser.close()}
}

run().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{
  try{
    for(const r of (await query('SELECT user_id FROM team_members WHERE team_id=ANY($1::uuid[])',[teams])).rows)ids.add(r.user_id)
    await query('DELETE FROM projects WHERE team_id=ANY($1::uuid[])',[teams])
    await query('DELETE FROM team_resources WHERE team_id=ANY($1::uuid[])',[teams])
    await query('DELETE FROM teams WHERE id=ANY($1::uuid[])',[teams])
    await query('DELETE FROM users WHERE id=ANY($1::uuid[])',[[...ids]])
  }finally{await db.end()}
})
