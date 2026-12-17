// Run only against an isolated local app + PostgreSQL test database. No SMTP.
const assert=require('node:assert/strict')
const {randomUUID}=require('node:crypto')
const {Pool}=require('pg')
const bcrypt=require('bcryptjs')
const fs=require('node:fs')
const path=require('node:path')
const env=process.env
const url=new URL(env.TEAM_TEST_URL||'http://127.0.0.1:3209')
assert.equal(url.hostname,'127.0.0.1')
assert.ok(env.DB_HOST?.startsWith('/')||env.DB_HOST==='127.0.0.1')
assert.match(env.DB_NAME,/^[a-z0-9_]+_tests?$/)
assert.ok(env.WORKSPACE_TEST_PASSWORD,'Set the dedicated test administrator password')
const db=new Pool({host:env.DB_HOST,port:Number(env.DB_PORT),user:env.DB_USER,password:env.DB_PASSWORD,database:env.DB_NAME})
const run=(sql,args)=>db.query(sql,args)
const one=async(sql,args)=>(await run(sql,args)).rows[0]
const suffix=randomUUID().slice(0,7),password=randomUUID()
const users=[],teams=[]
let admin,team,original,actor,checked=0,browser
const endpoint='/users/migrations',acceptUrl='/team-invitations/accept'
async function api(token,route,data,status=200,method=data?'POST':'GET'){
  const result=await fetch(new URL('/api'+route,url),{method,signal:AbortSignal.timeout(60000),redirect:'error',
    headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},
    body:data?JSON.stringify(data):undefined})
  assert.match(result.headers.get('content-type')||'',/json/,route+' '+result.status)
  const json=await result.json()
  assert.equal(result.status,status,method+' '+route.split('?')[0]+' '+(json.error||result.status))
  assert.equal(json.ok,status<400,route);checked++
  return json.value
}
const login=(name,pass=password,status=200)=>api(null,'/auth/login',{login:name,password:pass},status)
const inventory=source=>api(actor,endpoint+'?source='+source)
const preview=(request,status=200)=>api(actor,endpoint,{request,action:'preview'},status)
const apply=(request,proof,confirmation,status=200)=>api(actor,endpoint,{action:'apply',request,proof,confirmation},status)
async function transfer(request){
  const pre=await preview(request)
  assert.match(pre.proof,/^[a-f0-9]{64}$/)
  return apply(request,pre.proof,pre.source.username)
}
async function person(prefix,role='member',workspace=team) {
  const username=prefix+suffix
  const u=await one(`INSERT INTO users(username,email,password_hash,role) VALUES($1,$2,$3,'admin') RETURNING id,username,email`,
    [username,username+'@example.test',await bcrypt.hash(password,4)])
  users.push(u.id)
  await run('INSERT INTO team_members(team_id,user_id,role) VALUES($1,$2,$3)',[workspace,u.id,role])
  return u
}
async function project(owner,name) {
  return (await one(`INSERT INTO projects(team_id,user_id,name,status_date,start_date,end_date)
    VALUES($1,$2,$3,'2026-12-10','2026-12-01','2027-01-10') RETURNING id`,[team,owner.id,name])).id
}
const ownerOf=async p=>(await one('SELECT user_id FROM projects WHERE id=$1',[p])).user_id
const member=(p,u)=>one('SELECT access_mode,project_right FROM project_memberships WHERE project_id=$1 AND user_id=$2',[p,u])
const meta=async p=>(await one('SELECT task_meta FROM project_workspace WHERE project_id=$1',[p])).task_meta
const seats=()=>one('SELECT * FROM team_seats($1)',[team])
const accept=(token,action='preview',status=200,extra={})=>api(null,acceptUrl,{token,action,...extra},status)
const tokenOf=r=>r.receipt.links[0].path.split('#')[1]
const countHistory=async p=>one(`SELECT p.status_date, (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.id) FROM tasks t WHERE t.project_id=p.id) AS tasks,
  (SELECT jsonb_agg(to_jsonb(v)) FROM project_versions v WHERE v.project_id=p.id) AS snapshots,
  (SELECT jsonb_agg(to_jsonb(s)) FROM project_status_versions s WHERE s.project_id=p.id) AS reviews,
  (SELECT jsonb_agg(to_jsonb(a)) FROM workspace_entries a WHERE a.project_id=p.id) AS activity
  FROM projects p WHERE p.id=$1`,[p])
async function fixture(p,source,target) {
  const {rows:items}=await run(`INSERT INTO tasks(project_id,name,assignee,start_date,end_date,order_index)
    SELECT $1, '工作项 '||i, $2, '2026-12-01',CASE WHEN i=2 THEN '2026-12-03'::timestamp ELSE '2026-12-19'::timestamp END, i
    FROM generate_series(1,4) i RETURNING id`,[p,source.username])
  const [first,done,legacy,combined]=items.map(t=>t.id)
  const from={username:source.username,userId:source.id,hours:3,dailyHours:{'2026-12-15':3},convertedCostCents:51}
  const other={username:target.username,userId:target.id,hours:5,dailyHours:{'2026-12-15':5},convertedCostCents:32}
  const saved={[first]:{people:[from]},[done]:{people:[{userId:source.id,username:source.username,hours:4}]},
    [combined]:{people:[from,other]}}
  await run("INSERT INTO project_memberships(project_id,user_id,access_mode,project_right) VALUES($1,$2,'view','limited')",[p,target.id])
  await run(`INSERT INTO project_workspace(project_id,task_meta,resources) VALUES($1,$2,$3)`,[p,saved,JSON.stringify([{name:source.username,hoursPerDay:7}])])
  await run(`INSERT INTO workspace_entries(project_id,user_id,task_id,kind,note,minutes) VALUES($1,$2,$3,'time','原账号记录',105)`,[p,source.id,first])
  await run('INSERT INTO project_versions(project_id,version_number,snapshot,created_by) VALUES($1,1,$2,$3)',[p,saved,source.id])
  await run(`INSERT INTO project_status_versions(id,project_id,version_number,status_date,created_by,author_name,request_hash,summary,snapshot)
    VALUES(gen_random_uuid(),$1,1,'2026-12-10',$2,$3,'test','{}',$4)`,[p,source.id,source.username,saved])
  return {first,done,legacy,combined,saved}
}
async function checkHandoff(){
  const source=await person('CDN13-'),target=await person('member-'),viewer=await person('readonly-','viewer')
  const shared=await login(source.username)
  const p=await project(source,'CDN十三期工程 · 交接演练')
  const f=await fixture(p,source,target)
  const history=await countHistory(p)
  const details=await inventory(source.id),summary=details.projects[0]
  assert.equal(summary.hours,6);assert.equal(summary.owner,true);assert.equal(summary.assigned,3)
  assert.equal(summary.loggedMinutes,105);assert.equal(summary.taskCount,4);assert.equal(summary.unlinked,1)
  assert.equal(summary.transferable.length,2)
  await api(shared.token,endpoint+'?source='+source.id,null,403)
  await api(shared.token,endpoint,{action:'apply'},403)
  await api(null,endpoint+'?source='+source.id,null,401)
  await preview({source:admin,operation:'disable'},403)
  await preview({source:source.id,operation:'disable'},409)
  const direct={source:source.id,operation:'handoff',policy:'keep',project:p,target:viewer.id}
  await preview({...direct,operation:['handoff']},400)
  await preview({...direct,policy:['keep']},400)
  await preview(direct,409)
  await preview({...direct,target:source.id},409)
  const foreign=(await one('INSERT INTO teams(name) VALUES($1) RETURNING id',['其他团队 '+suffix])).id
  teams.push(foreign)
  const outsider=await person('outside-','member',foreign)
  await preview({...direct,target:outsider.id},409)
  await preview({...direct,target:target.id,project:randomUUID()},403)
  const existing=await person('registered-')
  const next={username:'successor-'+suffix,email:'next-'+suffix+'@example.test',displayName:'项目负责人'}
  const req={source:source.id,operation:'invite',project:p,profile:next,policy:'keep'}
  await preview({...req,profile:{...next,email:existing.email}},409)
  const originalSeats=await seats(),pre=await preview(req)
  assert.equal(pre.effects[0].ownership,true)
  assert.equal(pre.effects[0].moved,0)
  assert.deepEqual(await seats(),originalSeats)
  await apply(req,pre.proof,'wrong-name',409)
  await apply({...req,policy:'disable'},pre.proof,source.username,409)
  await run('UPDATE project_workspace SET revision=revision+1 WHERE project_id=$1',[p])
  await apply(req,pre.proof,source.username,409)
  const first=await transfer(req),newId=first.receipt.member.id
  users.push(newId)
  assert.equal(await ownerOf(p),source.id)
  assert.equal((await seats()).reserved,originalSeats.reserved+1)
  assert.deepEqual(await meta(p),f.saved)
  await login(next.username,password,401)
  assert.equal((await member(p,newId)).project_right,'limited')
  const link1=tokenOf(first)
  await api(actor,'/team-directory',{project:p,action:'activationLink',member:newId},409)
  assert.equal((await accept(link1)).handoff,true)
  await accept(link1,'accept',400,{password})
  await preview({...direct,target:target.id},409)
  await preview({...req,profile:{...next,email:'another@example.test'}},409)
  const second=await transfer(req),link2=tokenOf(second)
  assert.equal(second.receipt.member.id,newId)
  assert.notEqual(link1,link2)
  await accept(link1,'preview',410)
  await run("UPDATE project_memberships SET project_right='advanced' WHERE user_id=$1 AND project_id=$2",[newId,p])
  await accept(link2,'accept',410,{password,acceptOwnership:true})
  assert.equal((await one('SELECT pending_activation FROM users WHERE id=$1',[newId])).pending_activation,true)
  assert.equal(await ownerOf(p),source.id)
  await run("UPDATE project_memberships SET project_right='limited' WHERE user_id=$1 AND project_id=$2",[newId,p])
  const active=await accept(link2,'accept',200,{password,acceptOwnership:true})
  await accept(link2,'accept',410,{password,acceptOwnership:true})
  assert.equal(active.user.displayName,next.displayName)
  assert.equal(active.user.id,newId)
  assert.equal((await login(next.email)).user.id,newId)
  assert.equal(await ownerOf(p),newId)
  assert.equal((await member(p,newId)).project_right,'admin')
  assert.equal((await member(p,source.id)).access_mode,'edit')
  assert.equal((await seats()).reserved,originalSeats.reserved)
  await api(shared.token,'/projects/'+p)
  await api(active.token,'/projects/'+p)
  assert.deepEqual(await countHistory(p),history)
  assert.deepEqual(await meta(p),f.saved)
  assert.equal((await inventory(source.id)).history[0].operation,'handoff')
  assert.equal((await inventory(newId)).projects[0].owner,true)
  const taskRequest={source:source.id,target:target.id,operation:'tasks',project:p,taskIds:[f.combined]}
  await preview({...taskRequest,taskIds:[f.done]},409)
  await preview({...taskRequest,taskIds:[f.legacy]},409)
  const moved=await transfer(taskRequest)
  assert.deepEqual(moved.effects.map(e=>[e.moved,e.combined,e.hours]),[[1,1,3]])
  const after=await meta(p)
  assert.deepEqual(after[f.done],f.saved[f.done])
  assert.deepEqual(after[f.first],f.saved[f.first])
  assert.deepEqual(after[f.combined].people,[{userId:target.id,username:target.username,hours:8,
    convertedCostCents:83,dailyHours:{'2026-12-15':8}}])
  assert.equal((await member(p,target.id)).project_right,'limited')
  await transfer({...taskRequest,target:existing.id,taskIds:[f.first]})
  assert.equal((await member(p,existing.id)).project_right,'limited')
  assert.equal((await one('SELECT count(*)::int AS n FROM task_assignment_notices WHERE task_id=$1 AND user_id=$2',[f.first,existing.id])).n,1)
  const appointed=await login(existing.username)
  const personal=await api(appointed.token,'/workspace/overview?view=mine')
  assert.equal(personal.tasks.length,1)
  assert.equal(personal.tasks[0].id,f.first)
  await transfer({operation:'handoff',source:newId,target:target.id,project:p,policy:'revoke'})
  assert.equal(await ownerOf(p),target.id)
  assert.equal(await member(p,newId),undefined)
  assert.equal((await one('SELECT creator_id FROM project_original_creators WHERE project_id=$1',[p])).creator_id,source.id)
  const access=await api(actor,'/users/projects')
  assert.equal(access.find(row=>row.id===p).creator_name,source.username)
  assert.equal(access.find(row=>row.id===p).owner_name,target.username)
  assert.deepEqual(await countHistory(p),history)
  console.log('OK ownership invitation, permissions, replay, historical snapshots, existing sessions, work logs and selective task transfer')
}
async function checkIdentity(){
  const old=await person('old-'),dest=await person('dest-')
  const session=await login(old.username),p=await project(old,'独立账号迁移')
  const f=await fixture(p,old,dest)
  const history=await countHistory(p)
  const profile={username:'test-'+suffix,email:'person-'+suffix+'@example.test',displayName:'负责人'}
  const req={operation:'profile',source:old.id,profile}
  await preview({...req,profile:{...profile,username:'admin'}},400)
  await preview({...req,profile:{...profile,email:dest.email.toUpperCase()}},409)
  await transfer(req)
  await api(session.token,'/auth/session',null,401)
  await login(old.username,password,401)
  const same=await login(profile.username)
  assert.equal(same.user.id,old.id);assert.equal(same.user.displayName,profile.displayName)
  assert.equal((await login(profile.email)).user.id,old.id)
  assert.equal((await meta(p))[f.first].people[0].username,profile.username)
  assert.equal((await one('SELECT resources FROM project_workspace WHERE project_id=$1',[p])).resources[0].name,profile.username)
  assert.deepEqual(await countHistory(p),history)
  const other=await project(dest,'账号合并后保留现有受限授权')
  const second=await person('another-')
  const another=await project(second,'既有权限')
  await run(`INSERT INTO project_memberships(project_id,user_id,access_mode,project_right)
    VALUES($1,$2,'edit','editor'),($1,$3,'view','limited'),($4,$2,'view','advanced')`,[another,old.id,dest.id,other])
  const merge={source:old.id,target:dest.id,operation:'merge'}
  await run('UPDATE projects SET archived_at=now() WHERE id=$1',[another])
  await preview(merge,409)
  await run('UPDATE projects SET archived_at=NULL WHERE id=$1',[another])
  const before=await seats()
  const result=await transfer(merge)
  assert.equal(result.effects.length,3)
  assert.equal(await ownerOf(p),dest.id)
  assert.equal((await member(another,dest.id)).project_right,'limited')
  assert.equal(await member(p,old.id),undefined)
  assert.equal((await seats()).active,before.active-1)
  assert.equal((await meta(p))[f.done].people[0].userId,old.id)
  assert.equal((await meta(p))[f.first].people[0].userId,dest.id)
  assert.deepEqual(await countHistory(p),history)
  await api(same.token,'/auth/session',null,401)
  await login(profile.username,password,401)
  await preview({operation:'enable',source:old.id},409)
  await api(actor,'/users',{userId:old.id},409,'DELETE')
  const idle=await person('idle-'),prior=await login(idle.username)
  const suspend={operation:'disable',source:idle.id},resume={...suspend,operation:'enable'}
  await transfer(suspend)
  await api(prior.token,'/auth/session',null,401)
  await login(idle.username,password,401)
  await api(actor,'/team-directory',{action:'grant',project:p,members:[idle.id],access:'limited'},400)
  await api(actor,'/users/projects',{projectId:p,userId:idle.id},404)
  await run('UPDATE teams SET seat_limit=(SELECT active+reserved FROM team_seats($1)) WHERE id=$1',[team])
  await preview(resume,409)
  await run('UPDATE teams SET seat_limit=NULL WHERE id=$1',[team])
  await transfer(resume)
  await api(prior.token,'/auth/session',null,401)
  assert.equal((await login(idle.username)).user.id,idle.id)
  const first=await person('old-cancel-'),pid=await project(first,'旧邀请撤销')
  const scheduled=await transfer({source:first.id,operation:'invite',project:pid,profile:{...profile,username:'abort-'+suffix,email:'abort-'+suffix+'@example.test'},policy:'disable'})
  users.push(scheduled.receipt.member.id)
  const anotherProject=await project(first,'邀请发出后新增的工程')
  await accept(tokenOf(scheduled),'accept',409,{password,acceptOwnership:true})
  await transfer({source:first.id,operation:'cancel',project:pid})
  await accept(tokenOf(scheduled),'preview',410)
  assert.equal(await ownerOf(pid),first.id)
  assert.equal(await ownerOf(anotherProject),first.id)
  console.log('OK profile, merge, suspended token invalidation, activation cancellation and seat checks')
}
async function checkUi(){
  const puppeteer=require('puppeteer')
  const source=await person('CDN演练-'),assigned=await person('施工成员-')
  const pid=await project(source,'CDN十三期工程 · 迁移演练')
  const plan=await fixture(pid,source,assigned)
  const errors=[]
  browser=await puppeteer.launch({headless:true})
  const page=await browser.newPage()
  page.setDefaultTimeout(45000)
  page.on('pageerror',e=>errors.push(e.message))
  await browser.setCookie({url:url.origin,name:'token',value:actor,httpOnly:true})
  await page.setViewport({width:1500,height:1000,deviceScaleFactor:1})
  const shot=async name=>{
    if(!env.MIGRATION_SCREENSHOTS)return
    fs.mkdirSync(env.MIGRATION_SCREENSHOTS,{recursive:true})
    await page.screenshot({path:path.join(env.MIGRATION_SCREENSHOTS,name+'.png')})
  }
  const click=async title=>{
    await page.waitForFunction(t=>Array.from(document.querySelectorAll('dialog.account-migration button')).some(
      b=>b.textContent.trim()===t&&!b.disabled),{},title)
    await page.evaluate(t=>Array.from(document.querySelectorAll('dialog.account-migration button')).find(
      b=>b.textContent.trim()===t&&!b.disabled).click(),title)
  }
  await page.goto(url.origin+'/dashboard?view=users&tab=users',{waitUntil:'networkidle0',timeout:90000})
  await page.waitForSelector('.console-search')
  await page.type('.console-search',source.username)
  await page.click('.am-open')
  await page.waitForSelector('.am-source')
  assert.equal(await page.$eval('.account-migration select:last-of-type',el=>el.value),pid)
  await click('转移任务')
  await page.waitForSelector('.am-tasks label')
  assert.equal((await page.$$('.am-tasks label')).length,2)
  await page.click('.am-tasks input[type=checkbox]')
  await shot('任务转移')
  await click('移交项目')
  await click('新建个人账号')
  await page.waitForSelector('.am-fields input')
  const fields=await page.$$('.am-fields input')
  await fields[0].type('lead-'+suffix)
  await fields[1].type('项目负责人')
  await fields[2].type('owner-'+suffix+'@example.test')
  const policy=await page.$$eval('dialog.account-migration select',els=>els.at(-1).value)
  assert.equal(policy,'keep')
  await shot('项目交接')
  await click('预览变更')
  await page.waitForSelector('.am-confirm')
  assert.equal(await page.$eval('.am-primary',el=>el.disabled),true)
  assert.equal(await ownerOf(pid),source.id)
  assert.ok((await page.$eval('.am-notes',el=>el.innerText)).includes('保留原账号的项目访问'))
  await shot('交接预览')
  await page.setViewport({width:390,height:844,deviceScaleFactor:1})
  assert.equal(await page.$eval('dialog .am-body',n=>n.scrollWidth<=n.clientWidth+1),true)
  await shot('手机交接预览')
  await page.type('.am-confirm input',source.username)
  await click('生成交接邀请')
  await page.waitForSelector('.am-result .invite-links input')
  const link=await page.$eval('.am-result .invite-links input',n=>n.value)
  assert.equal(new URL(link).origin,url.origin)
  assert.equal(await ownerOf(pid),source.id)
  await click('完成')
  await page.waitForSelector('.am-open')
  await page.click('.am-open')
  await page.waitForSelector('.am-pending')
  await shot('待激活')
  await page.keyboard.press('Escape')
  await page.waitForSelector('dialog.account-migration',{hidden:true})
  const ctx=await browser.createBrowserContext()
  const recipient=await ctx.newPage()
  recipient.on('pageerror',e=>errors.push(e.message))
  await recipient.setViewport({width:412,height:890})
  await recipient.goto(link,{waitUntil:'networkidle0',timeout:90000})
  await recipient.waitForSelector('.invite-scope')
  assert.equal(await recipient.$eval('.invite-page button',b=>b.textContent),'激活账号并接管项目')
  if(env.MIGRATION_SCREENSHOTS)await recipient.screenshot({path:path.join(env.MIGRATION_SCREENSHOTS,'个人激活.png')})
  await recipient.type('.invite-page input[type=password]',password)
  await recipient.click('.invite-page button')
  await recipient.waitForFunction(id=>location.pathname==='/projects/'+id,{},pid)
  assert.notEqual(await ownerOf(pid),source.id)
  assert.ok(await member(pid,source.id))
  assert.deepEqual(await meta(pid),plan.saved)
  assert.deepEqual(errors,[])
  console.log('OK desktop and mobile migration review, invitation and personal activation UI')
}
async function main(){
  const root=await login('admin',env.WORKSPACE_TEST_PASSWORD)
  admin=root.user.id;original=root.user.teamId
  assert.ok(await one("SELECT 1 FROM users WHERE id=$1 AND username='admin' AND role='administrator'",[admin]),'wrong test database')
  const created=await api(root.token,'/teams',{action:'create',name:'工程管理 · 迁移演练'})
  actor=created.token;team=created.user.teamId;teams.push(team)
  if(!process.argv.includes('--ui-only')){
    await checkHandoff()
    await checkIdentity()
  }
  if(process.argv.includes('--ui')||process.argv.includes('--ui-only'))await checkUi()
  console.log('PASS '+checked+' API checks')
}
async function cleanup(){
  if(browser)await browser.close()
  if(!teams.length)return
  await run('DELETE FROM account_migrations WHERE team_id=ANY($1::uuid[])',[teams])
  await run('DELETE FROM projects WHERE team_id=ANY($1::uuid[])',[teams])
  await run('UPDATE users SET last_team_id=$1 WHERE id=$2',[original,admin])
  const created=(await run('SELECT user_id FROM team_members WHERE team_id=ANY($1::uuid[]) AND user_id<>$2',[teams,admin])).rows.map(r=>r.user_id)
  await run('DELETE FROM teams WHERE id=ANY($1::uuid[])',[teams])
  const ids=Array.from(new Set([...created,...users]))
  await run('UPDATE users SET merged_into=NULL WHERE id=ANY($1::uuid[])',[ids])
  await run('DELETE FROM users WHERE id=ANY($1::uuid[])',[ids])
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{try{await cleanup()}finally{await db.end()}})
