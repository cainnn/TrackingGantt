// Use a loopback app connected to the dedicated workspace test database.
const assert=require('node:assert/strict')
const {randomUUID}=require('node:crypto')
const {Pool}=require('pg')
const url=new URL(process.env.TEAM_TEST_URL||'http://127.0.0.1:3179')
assert.equal(url.hostname,'127.0.0.1')
const host=process.env.TEAM_TEST_SOCKET||'127.0.0.1'
assert.ok(host==='127.0.0.1'||host.startsWith('/'),'loopback or local PostgreSQL socket required')
const database=process.env.TEAM_TEST_DATABASE||'gantt_workspace_test'
assert.match(database,/^[a-z0-9_]+_test$/,'a dedicated test database is required')
const db=new Pool({host,port:Number(process.env.TEAM_TEST_PORT||55441),user:process.env.TEAM_TEST_USER||'workspace_test',database})
const key=randomUUID().slice(0,8),password=randomUUID()
const accounts=[]
let checked=0,team,original,rootId,browser
async function api(token,path,method='GET',data,status=200){
  const res=await fetch(new URL('/api'+path,url),{method,signal:AbortSignal.timeout(30000),headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:data?JSON.stringify(data):undefined})
  const result=await res.json()
  assert.equal(res.status,status,method+' '+path+' '+(data?.action||'')+' '+(result.error||''));checked++
  return result.value
}
async function run(){
  assert.ok(process.env.WORKSPACE_TEST_PASSWORD,'supply the isolated test admin password')
  const admin=await api(null,'/auth/login','POST',{login:'admin',password:process.env.WORKSPACE_TEST_PASSWORD})
  original=admin.user.teamId;rootId=admin.user.id
  assert.equal((await db.query("SELECT 1 FROM users WHERE id=$1 AND username='admin'",[rootId])).rowCount,1,'loopback server must use this test DB')
  const email='owner_'+key+'@example.invalid'
  accounts.push(email)
  const owner=await api(null,'/auth/register','POST',{username:'owner_'+key,email,password},201)
  team=owner.user.teamId
  const token=(await api(admin.token,'/teams','POST',{action:'switch',team})).token
  const get=(actor=owner.token)=>api(actor,'/subscription')
  const change=(actor,revision,action,data={},status)=>api(actor,'/subscription','POST',{teamId:team,revision,action,...data},status)
  const dir=(data,status)=>api(token,'/team-directory','POST',data,status)
  const accept=(link,action='preview',extra={},status)=>api(null,'/team-invitations/accept','POST',{token:link.path.split('#')[1],action,...extra},status)
  const core={plan:'core',cycle:'annual',seats:1,totalCents:9600,autoRenew:false}
  const business={plan:'business',cycle:'annual',seats:5,totalCents:114000,autoRenew:true}
  const advanced={plan:'advanced',cycle:'monthly',seats:5,totalCents:7500,autoRenew:false}
  const enterprise={plan:'enterprise',cycle:'annual',seats:5,totalCents:210000,autoRenew:true}
  assert.equal(owner.user.subscription.plan,'trial')
  const first=await get()
  assert.equal(first.manage,true)
  assert.equal(first.administrator,false)
  assert.equal(first.summary.daysLeft,14)
  assert.equal(first.billing.legacyEligible,false)
  assert.deepEqual(first.seats,{active:1,reserved:0,seat_limit:null})
  assert.equal(Date.parse(first.summary.endsAt)-Date.parse(first.billing.periodStart),14*86400000)
  await api(null,'/subscription','GET',undefined,401)
  await change(owner.token,0,'activate',core,403)
  await change(owner.token,0,'approve',{requestId:randomUUID()},403)
  await change(owner.token,0,'apply',{...core,teamId:original},403)
  await change(admin.token,0,'activate',core,403)
  await change(token,0,'restore',{},403)
  await change(owner.token,0,'apply',{...core,totalCents:1},409)
  await change(owner.token,0,'apply',{...core,cycle:'monthly'},400)
  await change(owner.token,0,'apply',{...core,plan:'legacy'},400)
  await change(owner.token,0,'apply',{...core,seats:4},400)
  await change(owner.token,0,'apply',{...enterprise,cycle:'monthly'},400)
  assert.equal((await get()).events.length,0)
  await change(owner.token,0,'apply',core)
  const applied=await get()
  assert.equal(applied.pending.totalCents,9600)
  assert.equal(applied.queue.length,0)
  assert.equal(applied.summary.plan,'trial')
  const queue=(await get(admin.token)).queue
  assert.equal(queue.find(q=>q.teamId===team).seats,1)
  await change(owner.token,1,'apply',business,409)
  await change(token,0,'approve',{requestId:applied.pending.id},409)
  await change(token,1,'approve',{requestId:randomUUID()},409)
  const m='manager_'+key+'@example.invalid'
  accounts.push(m)
  const invite=(await dir({action:'invite',emails:m,role:'manager'})).links[0]
  await change(token,1,'approve',{requestId:applied.pending.id},409)
  assert.equal((await get()).pending.id,applied.pending.id)
  await change(owner.token,1,'withdraw',{requestId:applied.pending.id})
  const member=await accept(invite,'accept',{username:'manager_'+key,password})
  const privateView=await get(member.token)
  assert.equal(privateView.manage,false)
  assert.equal(privateView.billing,null)
  assert.deepEqual(privateView.events,[])
  assert.deepEqual(privateView.queue,[])
  await change(member.token,2,'apply',business,403)
  await change(owner.token,2,'apply',business)
  const reqId=(await get()).pending.id
  assert.equal((await get(member.token)).pending,null)
  await change(token,3,'decline',{requestId:reqId,note:'  '},400)
  await change(token,3,'decline',{requestId:reqId,note:'请确认所需席位'})
  assert.equal((await get()).events[0].detail.note,'请确认所需席位')
  const project=(await api(token,'/projects','POST',{name:'网络扩容 · 会员测试',start_date:'2026-12-08',
    end_date:'2026-12-11',status_date:'2026-12-08',time_granularity:'day',use_template:false},201)).id
  const share='/share-links/'+(await api(token,'/share-links','POST',{projectId:project})).code
  const guest=(await api(null,share)).token
  await api(guest,'/subscription','GET',undefined,403)
  await api(guest,'/projects/'+project)
  const reserve=(await dir({action:'invite',emails:'reserved_'+key+'@example.invalid'})).links[0]
  const beforeExpiration=await get()
  assert.equal(beforeExpiration.summary.plan,'trial')
  const expire=()=>db.query("UPDATE team_subscriptions SET anchor_at=now()-interval '15 days',period_start=now()-interval '15 days',ends_at=now()-interval '1 day',auto_renew=false WHERE team_id=$1",[team])
  await expire()
  assert.equal((await get()).summary.expired,true)
  assert.equal((await api(token,'/auth/session')).user.subscription.expired,true)
  await api(token,'/projects','GET',undefined,402)
  await api(token,'/projects/'+project,'GET',undefined,402)
  await api(guest,'/projects/'+project,'GET',undefined,410)
  await api(null,share,'GET',undefined,410)
  await accept(reserve,'preview',{},410)
  await api(token,'/workspace/overview?view=mine','GET',undefined,402)
  await api(owner.token,'/teams','POST',{action:'invite',role:'member'},402)
  await api(token,'/teams')
  const nextRevision=beforeExpiration.revision
  await change(owner.token,nextRevision,'apply',business)
  const pending=(await get()).pending
  const approvePayload={action:'approve',teamId:team,revision:nextRevision+1,requestId:pending.id,plan:'enterprise',seats:999}
  const races=await Promise.all([1,2].map(()=>fetch(new URL('/api/subscription',url),{method:'POST',
    headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify(approvePayload)})))
  assert.deepEqual(races.map(r=>r.status).sort(),[200,409]);checked+=2
  const active=await get()
  assert.equal(active.summary.expired,false)
  assert.equal(active.summary.plan,'business')
  assert.equal(active.pending,null)
  assert.equal(active.billing.totalCents,114000)
  assert.equal(active.seats.seat_limit,5)
  assert.equal(active.events.filter(e=>e.kind==='activate').length,1)
  assert.equal(active.events[0].detail.dueCents,114000)
  await api(token,'/projects/'+project)
  await api(guest,'/projects/'+project)
  await api(null,share)
  await accept(reserve)
  await dir({action:'seats',limit:null},409)
  await dir({action:'invite',emails:'a'+key+'@example.invalid,b'+key+'@example.invalid,c'+key+'@example.invalid'},409)
  assert.equal((await get()).seats.reserved,1)
  await change(owner.token,active.revision,'renewal',{autoRenew:false})
  const cancelled=await get()
  assert.equal(cancelled.summary.endsAt,active.summary.endsAt)
  assert.equal(cancelled.summary.autoRenew,false)
  assert.equal(cancelled.summary.expired,false)
  await change(owner.token,cancelled.revision,'renewal',{autoRenew:true})
  const reenabled=await get()
  await change(token,reenabled.revision,'activate',advanced)
  const lower=await get()
  assert.ok(lower.billing.balanceCents>=106490)
  assert.equal(lower.events[0].detail.dueCents,0)
  await change(owner.token,lower.revision,'renewal',{autoRenew:true})
  const anchor="date_trunc('month',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'"
  await db.query("UPDATE team_subscriptions SET anchor_at=("+anchor+")-interval '3 months',period_start=("+anchor+")-interval '3 months',ends_at=("+anchor+")-interval '2 months' WHERE team_id=$1",[team])
  const renewed=(await Promise.all([get(),get(),get()]))[0]
  assert.equal(renewed.summary.expired,false)
  assert.equal(renewed.events.filter(e=>e.kind==='renew').length,1)
  assert.equal(renewed.events[0].detail.periods,3)
  assert.equal(renewed.billing.balanceCents,lower.billing.balanceCents-22500)
  assert.ok(Date.parse(renewed.summary.endsAt)>Date.now())
  await change(owner.token,renewed.revision,'renewal',{autoRenew:false})
  await expire()
  await api(token,'/projects','GET',undefined,402)
  await change(token,(await get()).revision,'activate',enterprise)
  assert.equal((await get()).summary.plan,'enterprise')
  await api(token,'/projects/'+project)
  await change(token,(await get()).revision,'restore',{},403)
  if(process.argv.includes('--benefits'))await benefitChecks({token,owner,guest,project,get,change,dir,advanced,business,enterprise})
  // Simulate a migrated license on this isolated fixture only.
  await db.query("UPDATE team_subscriptions SET legacy_eligible=true,legacy_limit=NULL WHERE team_id=$1",[team])
  await change(token,(await get()).revision,'restore')
  const restored=await get()
  assert.equal(restored.summary.plan,'legacy')
  assert.equal(restored.seats.seat_limit,null)
  assert.equal(restored.summary.endsAt,null)
  assert.equal(restored.billing.balanceCents,0)
  await dir({action:'seats',limit:7})
  await change(token,restored.revision,'activate',enterprise)
  await change(token,(await get()).revision,'restore')
  assert.equal((await get()).seats.seat_limit,7)
  assert.equal((await get(admin.token)).queue.filter(q=>q.teamId===team).length,0)
  console.log('Membership API, expiry, seat races and renewal checks passed',checked,process.argv.slice(2))
}
async function benefitChecks({token,owner,guest,project,get,change,dir,advanced,business,enterprise}){
  const urlProject='/projects/'+project, work=urlProject+'/workspace', tasks='/tasks/'+project
  const set=async choice=>change(token,(await get()).revision,'activate',choice)
  const core={plan:'core',seats:5,cycle:'monthly',totalCents:4500,autoRenew:false}
  const field={id:randomUUID(),name:'合同编号',type:'text'}
  const properties={custom_fields:[field],custom_values:{[field.id]:'GX-2026'}}
  const t={id:randomUUID(),task_code:'1',name:'设备到货',parent_id:null,start_date:'2026-12-08T00:00:00',end_date:'2026-12-11T00:00:00',duration:4320,auto_schedule:false,...properties}
  await api(token,urlProject,'PUT',{custom_fields:[field]})
  await api(token,tasks,'POST',[t],201)
  const managerCalendar={action:'calendar',member:owner.user.id,revision:0,calendar:{hoursPerDay:6,workdays:[1,2,3,4,5]}}
  const paths=['/portfolios','/workspace/overview?view=reports','/workspace/overview?view=load','/workspace/activity?kind=time']
  const grantTime={project,kind:'time',task:t.id,minutes:35,date:'2026-12-10',note:'核实到货'}
  const entry=await api(token,'/workspace/activity','POST',grantTime)
  const getRev=async()=>(await api(token,work)).revision
  await set(core)
  for(const path of [...paths,'/project-templates'])await api(token,path,'GET',undefined,403)
  await api(token,'/workspace/activity','POST',grantTime,403)
  await api(token,'/workspace/activity','POST',{action:'remove',project,id:entry.id},403)
  await api(token,'/workspace/overview?view=mine')
  await api(token,'/workspace/activity?kind=file')
  assert.deepEqual((await api(token,urlProject,'PUT',{custom_fields:[]})).custom_fields,[field])
  await api(token,urlProject,'PUT',{custom_fields:[{...field,archived:true}]},403)
  await api(guest,urlProject,'PUT',{custom_fields:[{...field,name:'修改字段'}]},403)
  await api(token,tasks,'POST',[{...t,id:randomUUID(),task_code:'2'}],403)
  await api(token,tasks,'PUT',[{id:t.id,custom_values:{[field.id]:'更改'}}],403)
  await api(token,tasks,'PUT',[{id:t.id,name:'设备到货复核',...properties}])
  assert.equal((await api(token,tasks)).tasks.find(row=>row.id===t.id).custom_values[field.id],'GX-2026')
  await api(token,tasks,'POST',[{...t,id:randomUUID(),task_code:'2',custom_fields:[],custom_values:{}}],201)
  await dir(managerCalendar,403)
  await dir({action:'convert',project,resource:randomUUID()},403)
  await dir({action:'resource',kind:'labor',name:'无账号施工队',rate:0,capacity:8,workdays:[1,2,3,4,5]})
  await dir({action:'resource',kind:'labor',name:'施工队计费',rate:300,capacity:8,workdays:[1,2]},403)
  assert.equal((await get()).virtual,1)
  assert.equal((await get()).seats.active,2)
  const revision=await getRev()
  await api(token,work,'PATCH',{action:'task',patch:{budgetCents:100},taskId:t.id,revision},403)
  await api(token,work,'PATCH',{action:'task',patch:{effortHours:5},taskId:t.id,revision},403)
  await api(token,work,'PATCH',{action:'task',patch:{priority:'high'},taskId:t.id,revision})
  assert.equal((await api(token,'/workspace/dashboard?project='+project)).showCost,false)
  assert.equal((await api(token,'/workspace/resources?project='+project)).canConvert,false)
  await set(advanced)
  await api(token,'/project-templates')
  await api(token,tasks,'PUT',[{id:t.id,custom_values:{[field.id]:'ADC'}}])
  for(const path of paths)await api(token,path,'GET',undefined,403)
  await set(business)
  await dir(managerCalendar)
  for(const path of [...paths,'/project-templates'])await api(token,path)
  const dashboard=await api(token,'/workspace/dashboard?project='+project)
  assert.equal(dashboard.showCost,true)
  assert.equal(dashboard.minutes[t.id],35)
  await api(token,work,'PATCH',{action:'task',patch:{effortHours:5},taskId:t.id,revision:await getRev()})
  assert.equal((await api(token,'/workspace/resources?project='+project)).canConvert,false)
  await dir({action:'convert',project,resource:randomUUID()},403)
  await set(enterprise)
  assert.equal((await api(token,'/workspace/resources?project='+project)).canConvert,true)
  assert.equal((await api(token,tasks)).tasks.find(row=>row.id===t.id).custom_values[field.id],'ADC')
  for(let i=0;i<6;i++)await change(owner.token,(await get()).revision,'renewal',{autoRenew:i%2===1})
  assert.equal((await get()).more,true)
  const latest=(await get()).events
  const older=(await api(owner.token,'/subscription?before='+latest.at(-1).id)).events
  assert.ok(older.length && !older.some(e=>latest.some(o=>e.id===o.id)))
  await api(owner.token,'/subscription?before=NaN','GET',undefined,400)
}
run().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{
  if(browser)await browser.close()
  if(team){
    await db.query('UPDATE users SET last_team_id=$2 WHERE id=$1 AND last_team_id=$3',[rootId,original,team])
    await db.query('DELETE FROM portfolios WHERE team_id=$1',[team])
    await db.query('DELETE FROM projects WHERE team_id=$1',[team])
    await db.query('DELETE FROM team_resources WHERE team_id=$1',[team])
    await db.query('DELETE FROM teams WHERE id=$1',[team])
    await db.query('DELETE FROM users WHERE email=ANY($1::text[])',[accounts])
  }
  await db.end()
})
