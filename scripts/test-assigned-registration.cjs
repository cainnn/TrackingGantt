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
assert.ok(env.ASSIGNED_PASSWORD_SUFFIX,'Set a synthetic test suffix in both processes')
const starter=name=>name+env.ASSIGNED_PASSWORD_SUFFIX
const db=new Pool({host:env.DB_HOST,port:Number(env.DB_PORT),user:env.DB_USER,password:env.DB_PASSWORD,database:env.DB_NAME})
const query=(s,args)=>db.query(s,args)
const one=async(s,args)=>(await query(s,args)).rows[0]
const key=randomUUID().slice(0,7),password=randomUUID(),teams=[],ids=new Set()
const endpoint='/team-directory/assigned'
let checks=0
async function fetchApi(actor,route,data,headers={}){
  checks++
  const res=await fetch(new URL('/api'+route,url),{method:data?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(25000),
    headers:{'Content-Type':'application/json',...(actor&&{Authorization:'Bearer '+actor.token}),...headers},
    body:data?JSON.stringify(data):undefined})
  const json=await res.json()
  if(res.status>=400){
    assert.ok(!json.value?.token&&!json.token&&json.ok===false)
    assert.equal(res.headers.get('set-cookie'),null)
  }
  return {status:res.status,json}
}
async function api(actor,route,data,status=200,headers){
  const res=await fetchApi(actor,route,data,headers)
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
async function task(actor,p,index,assignee){
  const id=randomUUID()
  await api(actor,'/tasks/'+p,{id,name:'工序 '+index,assignee,task_code:String(index),start_date:'2026-12-09T00:00:00',
    end_date:'2026-12-11T00:00:00',duration:2880,auto_schedule:false},201)
  return id
}
async function existing(team,username,displayName){
  const u=await one("INSERT INTO users(username,display_name,email,password_hash,role) VALUES($1,$2,$3,$4,'admin') RETURNING id",
    [username,displayName,username+key+'@example.invalid',await bcrypt.hash(password,5)])
  ids.add(u.id)
  await query("INSERT INTO team_members(team_id,user_id,role) VALUES($1,$2,'member')",[team,u.id])
  return u.id
}
const preview=(owner,p,status=200)=>api(owner,endpoint,{project:p,action:'preview'},status)
const apply=(owner,p,proof,names,status=200)=>api(owner,endpoint,{project:p,action:'apply',proof,names},status)
const login=(login,password,newPassword,status=200)=>api(null,'/auth/login',{login,password,newPassword},status)
const user=name=>one('SELECT id,username,display_name,email,must_change_password,assigned_initial_password FROM users WHERE username=$1',[name])
const workspace=p=>one('SELECT revision,task_meta FROM project_workspace WHERE project_id=$1',[p])
async function checkPasswordUpgrade(){
  // Own transaction and schema. Exercise both the original upgrade and a
  // redeploy after a separate administrator-requested reset.
  const client=await db.connect()
  try{
    const sql=fs.readFileSync(path.join(__dirname,'migrate-optional-assigned-passwords.sql'),'utf8').trim()
    assert.ok(sql.startsWith('BEGIN;')&&sql.endsWith('COMMIT;'))
    const migrate=()=>client.query(sql.slice(6,-7))
    await client.query('BEGIN')
    const schema='upgrade_'+key
    await client.query('CREATE SCHEMA '+schema+'; SET LOCAL search_path TO '+schema)
    await client.query(`CREATE TABLE users (id int PRIMARY KEY, password_hash text NOT NULL, must_change_password boolean,
      pending_activation boolean, role text, email text, view_project_id int);
      CREATE TABLE project_assignment_registrations(changes jsonb);
      INSERT INTO users SELECT i,'hash-'||i,i<>3,i=4,CASE WHEN i=5 THEN 'administrator' ELSE 'admin' END,
        CASE WHEN i=6 THEN 'known@example.invalid' END,CASE WHEN i=7 THEN 50 END FROM generate_series(1,8) i;
      INSERT INTO project_assignment_registrations SELECT jsonb_agg(jsonb_build_object('userId',i::text,'created',i<>2))
        FROM generate_series(1,7) i`)
    await migrate()
    const rows=async()=>(await client.query('SELECT id,password_hash,must_change_password,assigned_initial_password FROM users ORDER BY id')).rows
    assert.deepEqual(await rows(),Array.from({length:8},(_,index)=>{
      const id=index+1
      return {id,password_hash:'hash-'+id,must_change_password:id!==1&&id!==3,assigned_initial_password:id===1}
    }))
    await client.query('UPDATE users SET must_change_password=true,assigned_initial_password=false WHERE id=1')
    const before=await rows()
    await migrate()
    assert.deepEqual(await rows(),before)
    console.log('PASS targeted migration preserves hashes, changed, reused, unrelated, pending and manually reset accounts')
  }finally{await client.query('ROLLBACK');client.release()}
}
async function checkRequiredReset(team){
  const username='reset'+key
  const uid=await existing(team,username,'手动重设')
  await query('UPDATE users SET must_change_password=true WHERE id=$1',[uid])
  const first=await fetchApi(null,'/auth/login',{login:username,password})
  assert.equal(first.status,428)
  assert.equal(first.json.mustChangePassword,true)
  for(const value of ['short',password,'汉'.repeat(25)])await login(username,password,value,400)
  await api(null,'/auth/login',{login:username,password,newPassword:randomUUID()},403,{'sec-fetch-site':'cross-site'})
  assert.ok(!await one('SELECT 1 FROM login_logs WHERE user_id=$1',[uid]))
  const options=[randomUUID(),randomUUID()]
  const attempts=await Promise.all(options.map(newPassword=>fetchApi(null,'/auth/login',{login:username,password,newPassword})))
  assert.equal(attempts.filter(r=>r.status===200).length,1)
  assert.ok(attempts.every(r=>[200,401,409].includes(r.status)))
  const next=options[attempts.findIndex(r=>r.status===200)]
  assert.equal((await user(username)).must_change_password,false)
  assert.equal((await query('SELECT id FROM login_logs WHERE user_id=$1',[uid])).rowCount,1)
  await login(username,password,undefined,401)
  await login(username,next,password,409)
  assert.equal((await login(username,next)).user.id,uid)
  console.log('PASS separate explicit reset, no pre-change session and concurrent replacement')
}
async function checkReadOnlyPassword(team){
  const username='reader'+key
  const uid=await existing(team,username,'个人只读')
  await query("UPDATE team_members SET role='viewer' WHERE team_id=$1 AND user_id=$2",[team,uid])
  const actor=await login(username,password)
  assert.equal(actor.user.role,'view')
  const next=randomUUID()
  const updated=await api(actor,'/auth/password',{currentPassword:password,newPassword:next})
  assert.equal(updated.user.role,'view')
  assert.equal(updated.user.teamId,team)
  await api(actor,'/auth/session',null,401)
  assert.equal((await login(username,next)).user.id,uid)
  console.log('PASS personal read-only password change preserves access')
}
async function run(){
  await checkPasswordUpgrade()
  const admin=await login('admin',env.WORKSPACE_TEST_PASSWORD)
  assert.ok(await one("SELECT id FROM users WHERE id=$1 AND username='admin' AND role='administrator'",[admin.user.id]),
    'Test server must use the same isolated database')
  for(const name of ['zhangsan','zhangsi','AliceDev','wangwu','lisong','lihua'])assert.ok(!await user(name),'Use a fresh test database')
  const owner=await register('batch'),team=owner.user.teamId
  const alien=await register('other')
  const a=await project(owner,'设备安装'),b=await project(owner,'调测'),hidden=await project(owner,'其他项目')
  const known=await existing(team,'zhangsi','张四')
  const ambiguous=await existing(team,'wangwu',null)
  await query("INSERT INTO project_memberships(project_id,user_id,access_mode,project_right) VALUES($1,$2,'edit','editor')",[a,known])
  const labels=['张三',' 张三 ','张四','AliceDev','王五','设计院','监理','李明','李铭',alien.user.username,
    '张三','李梅','周红','陈林','李松','李华','李凯','陈明']
  const jobs=[]
  for(const [i,name] of labels.entries())jobs.push(await task(owner,a,i+1,name))
  const other=await task(owner,b,1,'张三')
  await query('UPDATE tasks SET inactive=true WHERE id=$1',[jobs[11]])
  await query('UPDATE tasks SET is_deleted=true WHERE id=$1',[jobs[12]])
  await query('UPDATE tasks SET parent_id=$1 WHERE id=$2',[jobs[11],jobs[17]])
  await query('UPDATE tasks SET parent_id=$1 WHERE id=$2',[jobs[13],jobs[0]])
  const meta={[jobs[1]]:{effortHours:3.5,budgetCents:2450},[jobs[10]]:{people:[]},
    [jobs[15]]:{people:[{userId:known,username:'zhangsi',hours:1}]}}
  await query(`INSERT INTO project_workspace(project_id,task_meta,resources,revision) VALUES($1,$2::jsonb,$3::jsonb,1)
    ON CONFLICT(project_id) DO UPDATE SET task_meta=EXCLUDED.task_meta,resources=EXCLUDED.resources,revision=project_workspace.revision+1`,
    [a,JSON.stringify(meta),JSON.stringify([{name:'李松',hoursPerDay:7}])])
  await query("INSERT INTO team_resources(team_id,name,kind,rate,capacity,workdays,creator_id) VALUES($1,'李凯','labor',0,8,ARRAY[1,2,3],$2)",[team,owner.user.id])
  const initial=await workspace(a)
  await preview(alien,a,404)
  await api(owner,endpoint,{project:a,action:'preview'},403,{'sec-fetch-site':'cross-site'})
  const scan=await preview(owner,a)
  const row=name=>scan.rows.find(r=>r.name===name)
  assert.equal(row('张三').tasks,2)
  assert.equal(row('张三').username,'zhangsan')
  assert.equal(row('张四').action,'reuse')
  assert.equal(row('张四').inProject,true)
  assert.equal(row('王五').action,'confirm')
  assert.equal(row('AliceDev').username,'AliceDev')
  for(const name of ['设计院','监理','李明','李铭','李松','李凯',alien.user.username])assert.equal(row(name).action,'skip',name)
  for(const name of ['陈林','李梅','周红','李华','陈明'])assert.ok(!row(name),name)
  const names=['张三','张四','AliceDev','王五']
  await apply(owner,a,scan.proof,['张三','张三'],400)
  await apply(owner,a,scan.proof,['监理','张三'],409)
  await apply(owner,a,scan.proof,['王五','其它人'],409)
  await apply(owner,a,'bad-proof',names,409)
  assert.deepEqual(await workspace(a),initial)
  await query('UPDATE teams SET seat_limit=4 WHERE id=$1',[team])
  await apply(owner,a,(await preview(owner,a)).proof,names,409)
  assert.ok(!await user('zhangsan'))
  await query('UPDATE teams SET seat_limit=12 WHERE id=$1',[team])
  const before=await preview(owner,a)
  await query("UPDATE tasks SET assignee='李伟' WHERE id=$1",[jobs[1]])
  await apply(owner,a,before.proof,names,409)
  await query("UPDATE tasks SET assignee='张三' WHERE id=$1",[jobs[1]])
  assert.deepEqual(await workspace(a),initial)
  const stored=await one('SELECT password_hash FROM users WHERE id=$1',[known])
  const result=await apply(owner,a,(await preview(owner,a)).proof,names)
  assert.deepEqual([result.created,result.reused,result.joined,result.linked],[2,2,3,5])
  assert.ok(!JSON.stringify(result).includes(starter('zhangsan')))
  assert.ok((await one('SELECT password_hash FROM users WHERE id=$1',[known])).password_hash===stored.password_hash)
  const created=await user('zhangsan')
  assert.ok(!created.must_change_password&&created.assigned_initial_password&&created.email===null)
  assert.equal(created.display_name,'张三')
  await api(owner,'/teams',{action:'role',role:'manager',user:created.id},409)
  await api(owner,'/team-directory',{action:'grant',project:a,members:[created.id],access:'editor'},409)
  await api(owner,'/team-directory',{action:'enroll',project:b,enrollment:{memberId:created.id,access:'admin'}},409)
  const rights=(await query('SELECT user_id,access_mode,project_right FROM project_memberships WHERE project_id=$1',[a])).rows
  assert.equal(rights.find(r=>r.user_id===known).project_right,'editor')
  for(const id of [created.id,ambiguous,(await user('AliceDev')).id])
    assert.deepEqual(rights.find(r=>r.user_id===id),{user_id:id,access_mode:'view',project_right:'limited'})
  const saved=await workspace(a)
  assert.equal(saved.revision,Number(initial.revision)+1)
  const after=saved.task_meta
  assert.equal(after[jobs[0]].people[0].unestimated,true)
  assert.equal(after[jobs[1]].people[0].hours,3.5)
  assert.equal(after[jobs[1]].budgetCents,2450)
  assert.deepEqual(after[jobs[10]],meta[jobs[10]])
  assert.deepEqual(after[jobs[15]],meta[jobs[15]])
  assert.equal(after[jobs[4]].people[0].userId,ambiguous)
  assert.ok((await preview(owner,a)).rows.every(r=>r.action==='skip'))
  await apply(owner,a,before.proof,names,409)
  assert.deepEqual(await workspace(a),saved)
  const entries=await query('SELECT changes FROM project_assignment_registrations WHERE project_id=$1',[a])
  assert.equal(entries.rows.length,1)
  assert.ok(!JSON.stringify(entries.rows).includes('password_hash')&&!JSON.stringify(entries.rows).includes(starter('zhangsan')))
  console.log('PASS scoped preview, skips, capacity, stale selections, audit, metadata, unchanged passwords and existing grants')
  await login('zhangsan',password,undefined,401)
  const currentPassword=starter('zhangsan')
  const first=await fetchApi(null,'/auth/login',{login:'ZHANGSAN',password:currentPassword})
  assert.equal(first.status,200)
  assert.ok(!first.json.mustChangePassword)
  const session=first.json.value
  const second=await login('zhangsan',currentPassword)
  assert.equal(session.user.id,created.id)
  assert.equal(session.user.teamId,team)
  const starterTasks=await api(session,'/workspace/overview?view=mine')
  assert.deepEqual(starterTasks.tasks.map(t=>t.id).sort(),jobs.slice(0,2).sort())
  assert.deepEqual((await api(session,'/tasks/'+a)).tasks,(await api(owner,'/tasks/'+a)).tasks)
  await api(session,'/projects/'+hidden,null,404)
  const changeEndpoint='/auth/password'
  const values={currentPassword,newPassword:randomUUID()}
  await login('zhangsan',currentPassword,values.newPassword,409)
  await api(null,changeEndpoint,values,401)
  await api(session,changeEndpoint,values,403,{'sec-fetch-site':'cross-site'})
  await api(session,changeEndpoint,values,403,{'Content-Type':'text/plain'})
  await api(session,changeEndpoint,{...values,userId:owner.user.id},400)
  await api(session,changeEndpoint,{...values,currentPassword:password},400)
  for(const newPassword of ['short',currentPassword,'汉'.repeat(25),null])
    await api(session,changeEndpoint,{currentPassword,newPassword},400)
  assert.equal((await user('zhangsan')).assigned_initial_password,true)
  assert.equal((await api(session,'/auth/session')).user.id,created.id)
  const options=[randomUUID(),randomUUID()]
  const attempts=await Promise.all(options.map(newPassword=>fetchApi(session,changeEndpoint,{currentPassword,newPassword})))
  assert.equal(attempts.filter(r=>r.status===200).length,1)
  assert.ok(attempts.every(r=>[200,401,409].includes(r.status)))
  const winner=attempts.findIndex(r=>r.status===200)
  const next=options[winner],refreshed=attempts[winner].json.value
  assert.ok(refreshed.token&&refreshed.token!==session.token)
  assert.equal((await api(refreshed,'/auth/session')).user.id,created.id)
  for(const old of [session,second])await api(old,'/auth/session',null,401)
  await api(session,changeEndpoint,values,401)
  assert.equal((await user('zhangsan')).must_change_password,false)
  assert.equal((await user('zhangsan')).assigned_initial_password,false)
  assert.equal((await query('SELECT id FROM login_logs WHERE user_id=$1',[created.id])).rowCount,2)
  await login('zhangsan',currentPassword,undefined,401)
  await login('zhangsan',options[1-winner],undefined,401)
  await login('zhangsan',next,password,409)
  const actor=await login('zhangsan',next)
  assert.equal(actor.user.id,created.id)
  assert.equal(actor.user.email,'')
  assert.equal(actor.user.teamRole,'member')
  const own=()=>api(actor,'/workspace/overview?view=mine')
  const mine=await own()
  assert.deepEqual(mine.projects.map(p=>p.id),[a])
  assert.deepEqual(mine.tasks.map(t=>t.id).sort(),jobs.slice(0,2).sort())
  assert.ok(!JSON.stringify(mine).includes(jobs[2]))
  await api(actor,'/projects/'+hidden,null,404)
  await preview(actor,a,403)
  const knownActor=await login('zhangsi',password)
  await preview(knownActor,a,403)
  const fromB=await preview(owner,b)
  assert.equal(fromB.rows[0].action,'reuse')
  const cross=await apply(owner,b,fromB.proof,['张三'])
  assert.deepEqual([cross.created,cross.reused,cross.joined,cross.linked],[0,1,1,1])
  const both=await own()
  assert.deepEqual(both.projects.map(p=>p.id).sort(),[a,b].sort())
  assert.deepEqual(both.tasks.map(t=>t.id).sort(),[...jobs.slice(0,2),other].sort())
  assert.equal((await login('zhangsan',next)).user.id,created.id)
  const teamLoad=await api(owner,'/workspace/overview?view=load')
  for(const p of [a,b])assert.ok(teamLoad.projects.find(r=>r.id===p).task_meta[p===a?jobs[0]:other].people[0].userId===created.id)
  await login('AliceDev',starter('alicedev'),undefined,401)
  assert.equal((await login('AliceDev',starter('AliceDev'))).user.username,'AliceDev')
  await checkRequiredReset(team)
  await checkReadOnlyPassword(team)
  console.log('PASS direct sign-in, optional password change, stale sessions, editor limits, own tasks and cross-project identity')
  if(process.argv.includes('--ui'))await browserFlow(owner)
  console.log('PASS '+checks+' requests in the isolated registration suite')
}
async function browserFlow(owner){
  const p=await project(owner,'机房扩容 · 二期工程')
  for(const [i,label] of ['赵颖','张三','陈佳','李雪','AliceDev','王五','监理','设计院','赵颖'].entries())
    await task(owner,p,i+1,label)
  const dir=env.ASSIGNMENT_SCREENSHOTS
  if(dir)fs.mkdirSync(dir,{recursive:true,mode:0o700})
  const browser=await require('puppeteer').launch({headless:true,args:['--no-sandbox']})
  const errors=[]
  let page
  async function open(location,actor,width,height){
    const context=await browser.createBrowserContext()
    page=await context.newPage()
    page.on('pageerror',e=>errors.push(e.message.slice(0,100)))
    page.setDefaultTimeout(15000)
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
  const shot=async(name)=>{if(dir)await page.screenshot({path:path.join(dir,name+'.png')})}
  async function fits(selector){
    await page.waitForSelector(selector,{visible:true})
    assert.ok(await page.$$eval(selector,els=>els.every(el=>el.scrollWidth<=el.clientWidth+1&&
      el.getBoundingClientRect().left>=-1&&el.getBoundingClientRect().right<=innerWidth+1)),selector)
  }
  try{
    await open('/projects/'+p,owner,1400,860)
    await clickText('.project-view-nav','人员')
    await clickText('.member-directory','从任务注册')
    const modal='.assigned-registration'
    await waitText(modal,'zhaoying')
    assert.ok(!await page.$eval('[aria-label="关联王五"]',el=>el.checked))
    await clickText(modal,'清空选择')
    assert.ok(await page.$eval('.ar-action',el=>el.disabled))
    await clickText(modal,'选择推荐项')
    await shot('preview')
    for(const width of [320,390,1400]){
      await page.setViewport({width,height:width===320?568:844})
      await fits(modal+',.ar-list,.ar-row,.ar-action')
      if(width===390)await shot('preview-phone')
    }
    await page.click('.ar-action')
    await waitText('#ar-title','任务成员已关联')
    await waitText(modal,'复制账号清单')
    await shot('receipt')
    await clickText(modal,'完成')
    await waitText('.member-list','赵颖')
    await waitText('.member-list','使用初始密码')
    const initial=await user('zhaoying')
    assert.ok(initial.assigned_initial_password&&!initial.must_change_password)
    await open('/login',null,390,844)
    await page.type('input[name=username]','zhaoying')
    await page.type('input[name=password]',starter('zhaoying'))
    await page.click('.auth-submit')
    await page.waitForFunction(()=>location.pathname==='/dashboard')
    await waitText('body','机房扩容')
    assert.ok((await page.cookies()).some(c=>c.name==='token'&&c.httpOnly))
    assert.equal((await user('zhaoying')).assigned_initial_password,true)
    const old=page
    const account='/dashboard?view=teams'
    await open(account,await login('zhaoying',starter('zhaoying')),1280,830)
    await waitText('.personal-identity','zhaoying')
    await shot('personal-settings')
    await clickText('.personal-identity','修改密码')
    const panel='.personal-password dialog[open]'
    await fits(panel)
    await shot('change')
    await page.type('[name=currentPassword]','erase-on-cancel')
    await page.keyboard.press('Escape')
    await page.waitForSelector(panel,{hidden:true})
    await clickText('.personal-identity','修改密码')
    assert.equal(await page.$eval('[name=currentPassword]',el=>el.value),'')
    for(const width of [320,390]){
      await page.setViewport({width,height:width===320?568:844})
      await fits('.personal-identity,'+panel+','+panel+' input:not([hidden]),.password-actions')
      if(width===390)await shot('change-phone')
    }
    const secret=randomUUID()
    await page.type('[name=currentPassword]',starter('zhaoying'))
    await page.type('[name=newPassword]',secret)
    await page.type('[name=confirmPassword]',secret.slice(0,-1))
    await clickText(panel,'保存新密码')
    await waitText(panel+' [role=alert]','不一致')
    await page.type('[name=confirmPassword]',secret.slice(-1))
    await clickText(panel,'保存新密码')
    await waitText('.password-saved','密码已修改')
    await page.waitForSelector(panel,{hidden:true})
    assert.ok(await page.$$eval('.personal-password input[autocomplete$="-password"]',els=>els.length===3&&els.every(el=>!el.value)))
    assert.ok((await page.cookies()).some(c=>c.name==='token'&&c.httpOnly))
    const status=tab=>tab.evaluate(async()=>(await fetch('/api/auth/session',{cache:'no-store'})).status)
    assert.equal(await status(page),200)
    assert.equal(await status(old),401)
    await shot('password-success')
    await page.reload({waitUntil:'networkidle2'})
    await waitText('.personal-identity','zhaoying')
    assert.equal((await user('zhaoying')).assigned_initial_password,false)
    await login('zhaoying',starter('zhaoying'),undefined,401)
    assert.equal((await login('zhaoying',secret)).user.id,initial.id)
    assert.deepEqual(errors,[])
    console.log('PASS desktop and phone enrollment, direct dashboard, voluntary password change and revocation of other browser session')
  }catch(e){
    await shot('error').catch(()=>{})
    console.error('Browser stage',new URL(page.url()).pathname,errors)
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
