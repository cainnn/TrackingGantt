// Creates uniquely named fixtures in a dedicated local test database, then removes their exact IDs.
const assert=require('node:assert/strict')
const {randomUUID}=require('node:crypto')
const {Pool}=require('pg')
const base=process.env.WORKSPACE_TEST_URL||'http://127.0.0.1:3161'
const config={host:process.env.DB_HOST||'127.0.0.1',port:Number(process.env.DB_PORT||55441),database:process.env.DB_NAME||'gantt_workspace_test',user:process.env.DB_USER||'workspace_test'}
if(!config.database.endsWith('_test') || !['localhost','127.0.0.1'].includes(config.host)||!['localhost','127.0.0.1'].includes(new URL(base).hostname))throw Error('Dedicated local test environment required')
const db=new Pool(config), users=[],teams=[]
let count=0
async function call(token,path,body,status=200,method=body?'POST':'GET'){
  const r=await fetch(base+'/api'+path,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:body?JSON.stringify(body):undefined})
  const j=await r.json()
  assert.equal(r.status,status,path+': '+(j.error||r.status));count++
  return j.value
}
async function register(){
  const username='tenant_'+randomUUID().slice(0,12)
  const s=await call(null,'/auth/register',{username,email:username+'@example.test',password:randomUUID()},201)
  users.push(s.user.id);teams.push(s.user.teamId);return s
}
async function main(){
  const legacy=await call(null,'/auth/login',{login:'root',password:'root123'})
  assert.equal(legacy.user.teamName,'My Team')
  const admin=await call(null,'/auth/login',{login:'admin',password:process.env.WORKSPACE_TEST_PASSWORD||'admin123'})
  assert.equal(admin.user.role,'administrator')
  assert.equal(legacy.user.role,'admin')
  await call(legacy.token,'/users',null,403)
  await call(legacy.token,'/projects',{name:'权限检查'},403)
  const a=await register(),b=await register()
  assert.equal(a.user.role,'admin')
  await call(a.token,'/teams',{action:'switch',team:b.user.teamId},403)
  const manageA=await call(admin.token,'/teams',{action:'switch',team:a.user.teamId})
  const manageB=await call(admin.token,'/teams',{action:'switch',team:b.user.teamId})
  assert.equal((await call(manageA.token,'/auth/session')).user.teamId,a.user.teamId)
  assert.ok((await call(manageA.token,'/users?scope=all')).some(u=>u.id===b.user.id))
  assert.ok(!(await call(a.token,'/teams')).teams.some(t=>t.id===b.user.teamId))
  await call(a.token,'/users',null,403)
  await call(a.token,'/teams',{action:'invite',role:'member'},403)
  assert.notEqual(a.user.teamId,b.user.teamId)
  const p=(await call(manageA.token,'/projects',{name:'团队隔离验证',status_date:'2026-12-07'},201)).id
  await call(manageA.token,'/users/projects',{userId:a.user.id,projectId:p})
  await call(a.token,'/projects/'+p,{name:'权限检查'},403,'PUT')
  await call(a.token,'/projects/'+p,{},403,'DELETE')
  const task=randomUUID()
  await call(a.token,'/tasks/'+p,{id:task,name:'联调验收',assignee:b.user.username,start_date:'2026-12-04',end_date:'2026-12-10',duration:8640,auto_schedule:false},201)
  assert.equal((await call(b.token,'/projects')).length,0)
  await call(b.token,'/projects/'+p,null,404)
  const invite=await call(manageA.token,'/teams',{action:'invite',role:'member'})
  const joined=await call(b.token,'/teams',{action:'join',code:invite.code})
  await call(b.token,'/teams',{action:'join',code:invite.code},404)
  await call(manageA.token,'/users/projects',{userId:b.user.id,projectId:p})
  const mine=await call(joined.token,'/workspace/overview?view=mine')
  assert.deepEqual(mine.tasks.map(t=>t.id),[task])
  assert.equal((await call(a.token,'/workspace/overview?view=mine')).tasks.length,0)
  const roster='/projects/'+p+'/workspace'
  const split=[{userId:a.user.id,hours:12},{userId:b.user.id,hours:6}]
  const saved=await call(a.token,roster,{action:'people',revision:0,taskId:task,people:split},200,'PATCH')
  assert.deepEqual(saved.taskMeta[task].people.map(row=>row.hours),[12,6])
  assert.deepEqual((await call(a.token,'/workspace/overview?view=mine')).tasks.map(t=>t.id),[task])
  assert.deepEqual((await call(joined.token,'/workspace/overview?view=mine')).tasks.map(t=>t.id),[task])
  await call(a.token,roster,{action:'people',revision:0,taskId:task,people:[]},409,'PATCH')
  await call(a.token,roster,{action:'people',revision:1,taskId:task,people:[{userId:legacy.user.id,hours:2}]},409,'PATCH')
  await call(a.token,roster,{action:'people',revision:1,taskId:task,people:[split[0],split[0]]},400,'PATCH')
  await call(a.token,roster,{action:'people',revision:1,taskId:task,people:[split[0]]},200,'PATCH')
  assert.deepEqual((await call(joined.token,'/workspace/overview?view=mine')).tasks,[])
  await call(a.token,roster,{action:'people',revision:2,taskId:task,people:split},200,'PATCH')
  const teamLoad=await call(joined.token,'/workspace/overview?view=load')
  assert.equal(teamLoad.projects.find(x=>x.id===p).task_meta[task].people.length,2)
  const path='/workspace/resources?project='+p
  const resource=await call(a.token,'/workspace/resources',{project:p,revision:0,action:'create',name:'设计师',kind:'labor',rate:120,capacity:8})
  await call(a.token,'/workspace/resources',{project:p,revision:1,action:'assign',resource:resource.id,task,quantity:12})
  await call(a.token,'/workspace/resources',{project:p,revision:1,action:'assign',resource:resource.id,task,quantity:1},409)
  assert.equal((await call(a.token,path)).assignments[0].quantity,12)
  const q=(await call(manageA.token,'/projects',{name:'团队资源复用'},201)).id
  await call(manageA.token,'/users/projects',{userId:a.user.id,projectId:q})
  assert.equal((await call(a.token,'/workspace/resources?project='+q)).catalog[0].id,resource.id)
  await call(a.token,'/workspace/resources',{project:q,revision:0,action:'link',resource:resource.id,kind:'labor',rate:80,capacity:4})
  await call(b.token,path,null,404)
  await call(joined.token,'/workspace/activity',{kind:'time',project:p,task,date:'2026-12-07',minutes:90,note:'联调工作'})
  await call(joined.token,'/workspace/activity',{kind:'message',project:p,task,note:'验收已完成'})
  assert.equal((await call(a.token,'/workspace/activity?kind=time')).length,0)
  assert.equal((await call(a.token,'/workspace/activity?kind=message')).length,1)
  const report=await call(a.token,'/workspace/overview?view=reports')
  assert.equal(report.time[0].minutes,90)
  assert.equal(report.allocations.find(x=>x.task_id===task).rate,120)
  const upload=await fetch(base+'/api/workspace/activity?upload=1&name=test.txt&project='+p,{method:'POST',headers:{Authorization:'Bearer '+joined.token},body:'test file'})
  assert.equal(upload.status,200)
  const {value:file}=await upload.json()
  const download=await fetch(base+'/api/workspace/activity?download='+file.id,{headers:{Authorization:'Bearer '+a.token}})
  assert.equal(await download.text(),'test file')
  await call(b.token,'/workspace/activity?download='+file.id,null,404)
  const switched=await call(joined.token,'/teams',{action:'switch',team:b.user.teamId})
  assert.equal((await call(switched.token,'/workspace/overview?view=mine')).tasks.length,0)
  const other=(await call(manageB.token,'/projects',{name:'独立团队'},201)).id
  await call(manageB.token,'/users/projects',{userId:b.user.id,projectId:other})
  await call(switched.token,'/workspace/resources',{project:other,action:'link',resource:resource.id,revision:0,kind:'labor',capacity:8,rate:120},404)
  const combo=await call(a.token,'/portfolios',{name:'个人组合',projectIds:[p]},201)
  const newTeam=await call(a.token,'/teams',{action:'create',name:'同用户另一个团队'});teams.push(newTeam.user.teamId)
  await call(newTeam.token,'/portfolios/'+combo.id,null,404)
  assert.deepEqual(await call(newTeam.token,'/portfolios'),[])
  await call(manageA.token,'/teams',{action:'role',user:b.user.id,role:'viewer'})
  await call(joined.token,'/workspace/activity',{kind:'message',project:p,note:'blocked'},403)
  await call(manageA.token,'/teams',{action:'remove',user:b.user.id})
  await call(joined.token,'/projects',null,401)
  assert.equal((await call(b.token,'/projects')).length,1)
  console.log('PASS '+count+' API checks plus upload/download and membership assertions')
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{
  try{
    if(teams.length){
      for(const table of ['workspace_entries','virtual_assignments']) await db.query('DELETE FROM '+table+' WHERE project_id IN (SELECT id FROM projects WHERE team_id=ANY($1::uuid[]))',[teams])
      for(const table of ['portfolios','projects','team_resources'])await db.query('DELETE FROM '+table+' WHERE team_id=ANY($1::uuid[])',[teams])
      await db.query('DELETE FROM teams WHERE id=ANY($1::uuid[])',[teams])
    }
    await db.query('DELETE FROM users WHERE id=ANY($1::uuid[])',[users])
  }finally{await db.end()}
})
