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
  await db.query("UPDATE teams SET name='华南工程协作组' WHERE id=$1",[team])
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
  assert.equal(privateView.storage,null)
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
  if(process.argv.includes('--browser'))await browserFlow({owner,token,admin,team,get,member})
  let sample
  if(process.argv.includes('--browser')){
    sample=(await api(token,'/projects','POST',{name:'设备交付计划',start_date:'2026-12-08',end_date:'2026-12-15',status_date:'2026-12-08',time_granularity:'day',use_template:false},201)).id
    await api(token,'/tasks/'+sample,'POST',Array.from({length:20},(_,i)=>({id:randomUUID(),task_code:String(i+1),name:'站点 '+(i+1)+' 设备验收',parent_id:null,start_date:'2026-12-08T00:00:00',end_date:'2026-12-11T00:00:00',duration:4320,auto_schedule:false})),201)
    await exportChecks(token,sample,true)
  }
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
  if(process.argv.includes('--browser'))await expiredFlow(owner)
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
  if(sample)await exportChecks(token,sample,false)
  const fileBody=Buffer.from('会员附件统计 · '+key)
  const upload=async name=>{
    const res=await fetch(new URL('/api/workspace/activity?upload=1&project='+project+'&name='+name,url),{method:'POST',headers:{Authorization:'Bearer '+token},body:fileBody})
    assert.equal(res.status,200);checked++
    return (await res.json()).value.id
  }
  const fileIds=await Promise.all([upload('a.txt'),upload('b.txt')])
  assert.deepEqual((await get()).storage,{used:2*fileBody.length,limit:5000000000})
  await api(token,'/workspace/activity','POST',{action:'remove',project,id:fileIds[0]})
  assert.equal((await get()).storage.used,fileBody.length)
  const download=await fetch(new URL('/api/workspace/activity?download='+fileIds[1],url),{headers:{Authorization:'Bearer '+token}})
  assert.equal(download.status,200);checked++
  assert.deepEqual(Buffer.from(await download.arrayBuffer()),fileBody)
  await api(token,'/workspace/activity','POST',{action:'remove',project,id:fileIds[1]})
  assert.equal((await get()).storage.used,0)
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
  if(process.argv.includes('--browser'))await finalFlow({owner,token,get})
  if(process.argv.includes('--browser')&&process.argv.includes('--benefits'))await keepDraft({token,owner,project,get,expire,change,enterprise})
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
  const t={id:randomUUID(),task_code:'1',order_index:1,name:'设备到货',parent_id:null,start_date:'2026-12-08T00:00:00',end_date:'2026-12-11T00:00:00',duration:4320,auto_schedule:false,...properties}
  await api(token,urlProject,'PUT',{custom_fields:[field]})
  await api(token,tasks,'POST',[t],201)
  const managerCalendar={action:'calendar',member:owner.user.id,revision:0,calendar:{hoursPerDay:6,workdays:[1,2,3,4,5]}}
  const paths=['/portfolios','/workspace/overview?view=reports','/workspace/overview?view=load','/workspace/activity?kind=time']
  const grantTime={project,kind:'time',task:t.id,minutes:35,date:'2026-12-10',note:'核实到货'}
  const entry=await api(token,'/workspace/activity','POST',grantTime)
  const getRev=async()=>(await api(token,work)).revision
  const resourceApi='/workspace/resources'
  const readResources=()=>api(token,resourceApi+'?project='+project)
  const addResource=async(kind,name,rate)=>api(token,resourceApi,'POST',{action:'create',project,
    revision:(await readResources()).revision,kind,name,rate,capacity:8})
  await dir({action:'grant',project,members:[owner.user.id],access:'edit'})
  const crew=await addResource('labor','现场维护组',100)
  const fixed=await addResource('fixed','设备固定费',500)
  const dailyHours={'2026-12-08':2,'2026-12-09':3}
  const assignment={action:'people',taskId:t.id,people:[{userId:owner.user.id,hours:5,dailyHours}],
    virtual:[{id:crew.id,quantity:5,dailyHours},{id:fixed.id,quantity:500}]}
  await api(token,work,'PATCH',{...assignment,revision:await getRev(),resourceRevision:(await readResources()).revision})
  await set(core)
  const basicResources=await readResources()
  assert.equal(basicResources.resources.find(r=>r.id===crew.id).rate,0)
  assert.equal(basicResources.resources.some(r=>r.id===fixed.id),false)
  const assign=async(data,status)=>api(token,work,'PATCH',{action:'people',taskId:t.id,revision:await getRev(),resourceRevision:basicResources.revision,...data},status)
  await assign(assignment,403)
  await assign({people:[{userId:owner.user.id,hours:4}]},403)
  await api(token,resourceApi,'POST',{action:'assign',resource:fixed.id,project,task:t.id,quantity:12,revision:basicResources.revision},403)
  await assign({people:[{userId:owner.user.id,hours:5}],virtual:[{id:crew.id,quantity:5}]})
  assert.deepEqual((await api(token,work)).taskMeta[t.id].people[0].dailyHours,dailyHours)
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
  await api(token,tasks,'POST',[{...t,id:randomUUID(),task_code:'2',order_index:2,start_date:'2026-12-07T00:00:00',end_date:'2026-12-10T00:00:00',custom_fields:[],custom_values:{}}],201)
  await dir(managerCalendar,403)
  await dir({action:'convert',project,resource:randomUUID()},403)
  await dir({action:'resource',kind:'labor',name:'无账号施工队',rate:0,capacity:8,workdays:[1,2,3,4,5]})
  await dir({action:'resource',kind:'labor',name:'施工队计费',rate:300,capacity:8,workdays:[1,2]},403)
  assert.equal((await get()).virtual,3)
  assert.equal((await get()).seats.active,2)
  const revision=await getRev()
  await api(token,work,'PATCH',{action:'task',patch:{budgetCents:100},taskId:t.id,revision},403)
  await api(token,work,'PATCH',{action:'task',patch:{effortHours:5},taskId:t.id,revision},403)
  await api(token,work,'PATCH',{action:'task',patch:{priority:'high'},taskId:t.id,revision})
  assert.equal((await api(token,'/workspace/dashboard?project='+project)).showCost,false)
  assert.equal((await api(token,'/workspace/resources?project='+project)).canConvert,false)
  if(process.argv.includes('--browser'))await limitedFlow({owner,token,project})
  await set(advanced)
  if(process.argv.includes('--browser'))await verifyPlanningTools({token,project,set,core,advanced,first:t.id})
  await api(token,'/project-templates')
  await api(token,tasks,'PUT',[{id:t.id,custom_values:{[field.id]:'ADC'}}])
  for(const path of paths)await api(token,path,'GET',undefined,403)
  await set(business)
  await dir(managerCalendar)
  const retained=await readResources()
  assert.equal(retained.resources.find(r=>r.id===crew.id).rate,100)
  assert.equal(retained.assignments.find(a=>a.resource_id===fixed.id).quantity,500)
  assert.deepEqual(retained.assignments.find(a=>a.resource_id===crew.id).dailyHours,dailyHours)
  assert.equal((await api(token,work)).taskMeta[t.id].people[0].hours,5)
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
  const puppeteer=require('puppeteer')
  const fs=require('node:fs'),path=require('node:path')
  const preview=process.env.MEMBERSHIP_PREVIEW_DIR
  if(preview)fs.mkdirSync(preview,{recursive:true,mode:0o700})
  const launch=async()=>{ browser=await puppeteer.launch({headless:true,args:['--no-sandbox']}) }
  const errors=[],denied=[]
  async function open(actor,route,width=1440) {
    const context=await browser.createBrowserContext()
    const page=await context.newPage()
    page.setDefaultTimeout(18000)
    await page.setViewport({width,height:width>=1000?900:844,deviceScaleFactor:1})
    if(actor)await page.setCookie({name:'token',value:actor,url:url.origin})
    page.on('pageerror',e=>errors.push(e.message.slice(0,140)))
    page.on('response',r=>{if(r.status()>=400&&new URL(r.url()).pathname.startsWith('/api/'))denied.push([r.status(),new URL(r.url()).pathname])})
    await page.goto(new URL(route,url).href,{waitUntil:'domcontentloaded'})
    return page
  }
  async function click(page,scope,text) {
    const button=await page.waitForFunction((s,t)=>[...document.querySelectorAll(s)].find(b=>b.textContent.trim()===t&&!b.disabled&&b.getClientRects().length),{},scope,text)
    await button.asElement().click()
  }
  const close=page=>page.browserContext().close()
  async function shot(page,name) {
    if(!preview)return
    await page.evaluate(()=>document.fonts.ready)
    await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))))
    await page.screenshot({path:path.join(preview,name+'.png')})
  }
  async function fits(page,selector) {
    assert.deepEqual(await page.$$eval(selector,nodes=>nodes.filter(el=>{
      const r=el.getBoundingClientRect()
      return r.width>0&&(r.left<-.9||r.right>innerWidth+.9||el.scrollWidth>el.clientWidth+2)
    }).map(el=>[el.tagName,el.className,el.clientWidth,el.scrollWidth])),[],selector+' must fit on screen')
  }

  const root='/dashboard?view=subscription'
  const waitText=(page,sel,txt)=>page.waitForFunction((s,t)=>document.querySelector(s)?.textContent.includes(t),{},sel,txt)
  const dialog=async page=>{await page.waitForSelector('.sub-dialog[open]',{visible:true});await fits(page,'.sub-dialog,.sub-dialog-body,.sub-dialog footer')}
  const confirm=async(page,success)=>{
    await page.click('.sub-dialog [type=submit]')
    await waitText(page,'.sub-success',success)
    await page.waitForSelector('.sub-reload:not([disabled])')
    await page.waitForSelector('.sub-dialog',{hidden:true})
  }
  const plan=name=>'.sub-plan[data-plan="'+name+'"] .sub-choose'
  const fitAll=async page=>{
    await fits(page,'.dashboard-content,.sub-page,.sub-toolbar,.sub-summary,.sub-plan,.sub-usage,.sub-current,.sub-plan h3,.sub-price,.sub-controls,.sub-tabs,.sub-stepper,.sub-pending,.sub-history')
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
  }
  async function browserFlow({owner,token,admin,get,member}) {
    await launch()
    const trial=await open(owner.token,'/dashboard?view=teams')
    await trial.waitForSelector('.sub-access')
    await trial.click('.sub-access button')
    await waitText(trial,'.sub-current','剩余 14 天')
    await trial.waitForSelector(plan('business'))
    assert.equal(new URL(trial.url()).searchParams.get('view'),'subscription')
    assert.equal(await trial.$$eval('.sub-plan',e=>e.length),4)
    assert.equal(await trial.$eval('#sub-seats',e=>e.value),'5')
    await fitAll(trial)
    await shot(trial,'trial')
    await trial.click('.sub-compare summary')
    await trial.$eval('.sub-compare',el=>el.scrollIntoView({block:'end'}))
    await trial.waitForSelector('.sub-compare table',{visible:true})
    await shot(trial,'comparison')
    await trial.click('.sub-compare summary')
    await click(trial,'.sub-cycle button','月付')
    await waitText(trial,'.sub-plan[data-plan=business] .sub-total','$120')
    await trial.click(plan('enterprise'))
    assert.equal(await trial.$eval('.sub-cycle [aria-pressed=true]',el=>el.textContent),'年付')
    for(let i=0;i<3;i++)await trial.click('[aria-label=增加席位]')
    await waitText(trial,'.sub-plan[data-plan=business] .sub-total','$4,080')
    await waitText(trial,'.sub-plan[data-plan=enterprise] .sub-total','$7,200')
    await shot(trial,'volume')
    await trial.click('#sub-seats',{clickCount:3})
    await trial.keyboard.type('3')
    assert.equal(await trial.$$eval('.sub-choose:disabled',els=>els.length),4)
    await trial.click('[aria-label=增加席位]')
    await trial.click(plan('business'))
    await dialog(trial)
    await waitText(trial,'.sub-dialog','$1,140')
    await shot(trial,'quote')
    await trial.keyboard.press('Escape')
    await trial.waitForSelector('.sub-dialog',{hidden:true})
    assert.equal((await get()).pending,null)
    await trial.click(plan('business'))
    await dialog(trial)
    await trial.click('.sub-auto input')
    await confirm(trial,'已提交')
    await waitText(trial,'.sub-pending','Business')
    assert.equal((await get()).pending.autoRenew,false)
    await click(trial,'.sub-pending button','撤回申请')
    await dialog(trial)
    await confirm(trial,'已撤回')
    await trial.click(plan('advanced'))
    await dialog(trial)
    await confirm(trial,'已提交')
    await waitText(trial,'.sub-pending','Advanced')
    await shot(trial,'pending')
    await close(trial)
    const read=await open(member.token,root,1024)
    await read.waitForSelector('.sub-compare')
    assert.equal(await read.$('.sub-choose,.sub-pending,.sub-history'),null)
    assert.equal(await read.$$eval('.sub-tabs button',b=>b.length),1)
    await fitAll(read)
    await shot(read,'viewer')
    await close(read)
    const review=await open(admin.token,root)
    await review.waitForSelector('.sub-tabs button:nth-child(3)')
    await shot(review,'legacy')
    await review.click('.sub-tabs button:nth-child(3)')
    await waitText(review,'.sub-history','华南工程协作组')
    await shot(review,'queue')
    await click(review,'.sub-review','切换并查看')
    await waitText(review,'.sub-toolbar','华南工程协作组')
    await waitText(review,'.sub-pending','Advanced')
    await review.click('.sub-pending .sub-primary')
    await dialog(review)
    await shot(review,'approve')
    await click(review,'.sub-dialog footer button','取消')
    await click(review,'.sub-pending button','退回')
    await dialog(review)
    assert.equal(await review.$eval('.sub-dialog button[type=submit]',b=>b.disabled),true)
    await review.type('.sub-dialog textarea','请确认所需席位')
    await confirm(review,'已退回')
    assert.equal((await get()).pending,null)
    await close(review)
    for(const width of [320,390,540,710,850,984,1200,1366]){
      const page=await open(token,root,width)
      await page.waitForSelector('.sub-plans')
      await fitAll(page)
      if(width===390){
        await shot(page,'phone')
        await page.click(plan('business'))
        await dialog(page)
        await shot(page,'quote-phone')
        await page.keyboard.press('Escape')
        await page.waitForSelector('.sub-dialog',{hidden:true})
        await page.click('.mobile-workspace-toggle')
        await page.waitForSelector('.sub-link',{visible:true})
        await shot(page,'sidebar-phone')
      }
      await close(page)
    }
    assert.deepEqual(errors,[])
    assert.deepEqual(denied,[])
    console.log('Desktop, phone, approval queue, eligibility and application flows passed')
  }
  async function expiredFlow(owner) {
    const page=await open(owner.token,'/dashboard')
    await waitText(page,'.sub-expired','到期')
    await fitAll(page)
    await shot(page,'expired')
    await click(page,'.sub-usage button','切换工作区')
    await page.waitForSelector('.team-picker')
    assert.equal(await page.$('.seat-summary'),null)
    await page.click('.sub-link')
    await page.waitForSelector('.sub-expired')
    await close(page)
  }
  async function limitedFlow({owner,token,project}) {
    const blocked=await open(owner.token,'/dashboard?view=load')
    await waitText(blocked,'.sub-locked','Business')
    await shot(blocked,'locked')
    await blocked.click('.sub-locked button')
    await waitText(blocked,'.sub-current','Core')
    await close(blocked)
    const directory=await open(token,'/dashboard?view=teams')
    await waitText(directory,'.seat-summary','调整套餐席位')
    assert.equal(await directory.$eval('.seat-summary',el=>el.innerText.includes('设置席位')),false)
    await close(directory)
    const projectPage=await open(token,'/projects/'+project)
    await projectPage.waitForSelector('.project-view-nav')
    await click(projectPage,'.project-view-nav button','日历')
    await waitText(projectPage,'.sub-locked','Advanced')
    await click(projectPage,'.project-view-nav button','工作负载')
    await waitText(projectPage,'.sub-locked','Business')
    await shot(projectPage,'project-locked')
    await click(projectPage,'.project-view-nav button','甘特图')
    await projectPage.waitForSelector('.gantt-load-switch')
    assert.equal(await projectPage.$('.gantt-load-switch button[aria-expanded]'),null)
    await projectPage.click('.project-settings-trigger')
    await waitText(projectPage,'.project-settings-dialog','Business')
    await click(projectPage,'.project-settings-dialog button','更改工作周')
    await waitText(projectPage,'.project-settings-dialog','Advanced')
    assert.equal(await projectPage.$eval('.project-settings-dialog fieldset[disabled] legend',n=>n.textContent.includes('Advanced')),true)
    await projectPage.click('[aria-label="返回项目设置"]')
    await projectPage.waitForSelector('.settings-controls')
    await projectPage.click('[aria-label="关闭项目设置"]')
    await projectPage.waitForSelector('.project-settings-dialog',{hidden:true})
    await click(projectPage,'.project-view-nav button','列表')
    await projectPage.waitForSelector('[data-list-task] .list-task-name',{visible:true})
    await projectPage.click('[data-list-task] .list-task-name')
    await waitText(projectPage,'.detail-fields','开通 Advanced')
    assert.equal(await projectPage.$('.detail-fields button,.detail-fields input'),null)
    assert.equal(await projectPage.$('button[aria-label="修改估算工时"]'),null)
    await close(projectPage)
  }
  async function verifyPlanningTools({token,project,set,core,advanced,first}) {
    const page=await open(token,'/projects/'+project,1680)
    try {
      const cascade='button[aria-label="级联排序"]', tasks='button[aria-label="任务操作"]'
      const menu='[role=menu] [role=menuitem]'
      const order=()=>page.$$eval('[data-task-row]',nodes=>nodes.map(el=>el.dataset.taskRow))
      const refresh=()=>page.evaluate(()=>window.dispatchEvent(new Event('focus')))
      await page.waitForSelector('[data-task-row] .task-outline-number',{visible:true})
      const original=await order()
      assert.equal(original.length,2)
      assert.equal(original[0],first)
      await page.click('[data-task-row] .task-outline-number')
      await page.click(tasks)
      await click(page,menu,'批量修改任务')
      await click(page,'[aria-label="批量修改任务"] button','取消')
      await page.click(cascade)
      await click(page,menu,'按开始时间升序')
      await page.waitForFunction(id=>document.querySelector('[data-task-row]').dataset.taskRow!==id,{},first)
      assert.deepEqual(await order(),original.slice().reverse())
      await set(core)
      await refresh()
      await page.waitForFunction(id=>document.querySelector('[data-task-row]').dataset.taskRow===id,{},first)
      assert.deepEqual(await order(),original)
      for(const [button,label] of [[cascade,'级联排序'],[tasks,'批量修改任务']]){
        await page.click(button)
        await page.waitForSelector(menu,{visible:true})
        assert.ok(await page.$$eval(menu,(items,label)=>items.some(el=>el.disabled&&el.textContent.includes(label+' · Advanced')),label))
        await page.keyboard.press('Escape')
        await page.waitForSelector('[role=menu]',{hidden:true})
      }
      await set(advanced)
      await refresh()
      await page.waitForFunction(id=>document.querySelector('[data-task-row]').dataset.taskRow!==id,{},first)
      assert.deepEqual(await order(),original.slice().reverse())
      const persisted=await api(token,'/tasks/'+project)
      assert.deepEqual(persisted.tasks.map(t=>t.id),original)
      console.log('In-place upgrade and downgrade preserved task order and restored preferred sorting')
    }finally {await close(page)}
  }
  async function downloadStatement(page,current) {
    const folder=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'membership-statement-'))
    const cdp=await page.createCDPSession()
    await cdp.send('Page.setDownloadBehavior',{behavior:'allow',downloadPath:folder})
    try{
      await page.click('.sub-amount button')
      const name='会员授权明细-'+current.events[0].id+'.txt'
      const file=path.join(folder,name)
      for(let i=0;!fs.existsSync(file)&&i<80;i++)await new Promise(r=>setTimeout(r,100))
      assert.ok(fs.existsSync(file),name+' missing')
      const statement=fs.readFileSync(file,'utf8')
      assert.ok(statement.includes(current.name))
      assert.ok(statement.includes('开通套餐 · Business · 年付 · 5 席'))
      assert.ok(statement.includes('本期标价 $1,140'))
      assert.ok(statement.includes('本期参考金额 $0'))
      assert.ok(statement.includes('未发生实际收款')||statement.includes('无实际收款'))
    }finally {
      for(const item of fs.readdirSync(folder))fs.unlinkSync(path.join(folder,item))
      fs.rmdirSync(folder)
    }
  }
  async function finalFlow({token,get}){
    const page=await open(token,root)
    await waitText(page,'.sub-current','Enterprise')
    await click(page,'.sub-current button','取消自动续期')
    await dialog(page)
    await confirm(page,'已更新')
    await waitText(page,'.sub-current','到期停止')
    assert.equal((await get()).summary.autoRenew,false)
    await click(page,'.sub-current button','开启自动续期')
    await dialog(page)
    await confirm(page,'已更新')
    await waitText(page,'.sub-current','自动续期')
    await page.click(plan('business'))
    await dialog(page)
    await waitText(page,'.sub-dialog','结转下期')
    await shot(page,'credit')
    await confirm(page,'已开通')
    await waitText(page,'.sub-current','Business')
    assert.equal((await get()).summary.plan,'business')
    await shot(page,'active')
    await click(page,'.sub-tabs button','变更记录')
    await page.waitForSelector('.sub-amount button')
    await fitAll(page)
    await shot(page,'history')
    await downloadStatement(page,await get())
    if(process.argv.includes('--benefits')){
      await click(page,'.sub-history>button','更早记录')
      await page.waitForFunction(()=>document.querySelectorAll('.sub-history article').length>20)
    }
    await close(page)
    assert.deepEqual(errors,[])
    assert.deepEqual(denied,[])
    console.log('Expired, restore, renewal, downgrade, statement and workspace boundaries passed')
  }
  async function keepDraft({token,owner,project,get,expire,change,enterprise}){
    const path='/tasks/'+project
    const old=(await api(token,path)).tasks
    const editor=await open(owner.token,'/projects/'+project)
    await click(editor,'.project-view-nav button','列表')
    await editor.waitForSelector('[data-list-task] .list-task-name',{visible:true})
    await editor.click('[data-list-task] .list-task-name')
    const field='[aria-label="编辑任务"] input[aria-label="任务名称"]'
    await editor.waitForSelector(field,{visible:true})
    await editor.click(field,{clickCount:3})
    await editor.keyboard.press('Backspace')
    await editor.type(field,'待确认的工期调整')
    await editor.waitForNetworkIdle({idleTime:350})
    assert.deepEqual(denied,[])
    await expire()
    await editor.evaluate(()=>window.dispatchEvent(new Event('focus')))
    await editor.waitForSelector('.sub-suspended[open]',{visible:true})
    await editor.keyboard.press('Escape')
    await editor.waitForSelector('.sub-suspended[open]',{visible:true})
    // A focus refresh may also request the task revision. While paused every
    // such request must be denied, but no unrelated route may fail.
    assert.equal(await editor.evaluate(url=>fetch(url).then(r=>r.status),'/api'+path),402)
    await editor.waitForNetworkIdle({idleTime:350})
    assert.ok(denied.length>=1)
    for(const failure of denied)assert.deepEqual(failure,[402,'/api'+path])
    denied.length=0
    await shot(editor,'draft')
    assert.equal(await editor.$eval(field,el=>el.value),'待确认的工期调整')
    assert.deepEqual((await db.query('SELECT name FROM tasks WHERE project_id=$1 ORDER BY name',[project])).rows.map(r=>r.name).sort(),old.map(t=>t.name).sort())
    await change(owner.token,(await get()).revision,'apply',enterprise)
    const review=await open(token,root)
    await waitText(review,'.sub-pending','Enterprise')
    await review.click('.sub-pending .sub-primary')
    await dialog(review)
    await confirm(review,'已批准')
    await waitText(review,'.sub-current','Enterprise')
    await close(review)
    await editor.bringToFront()
    await editor.evaluate(()=>window.dispatchEvent(new Event('focus')))
    await editor.waitForSelector('.sub-suspended',{hidden:true})
    await editor.waitForNetworkIdle({idleTime:500})
    assert.equal(await editor.$eval(field,el=>el.value),'待确认的工期调整')
    const restored=(await api(token,path)).tasks
    assert.deepEqual(restored.map(t=>t.name).sort(),old.map(t=>t.name).sort())
    await close(editor)
    assert.deepEqual(errors,[])
    assert.deepEqual(denied,[])
    console.log('An open editor retained the unsaved task name across suspension, approval and reactivation')
  }
  async function exportChecks(actor,project,trial) {
    const page=await open(actor,'/projects/'+project)
    const folder=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'membership-download-'))
    const cdp=await page.createCDPSession()
    await cdp.send('Page.setDownloadBehavior',{behavior:'allow',downloadPath:folder})
    try{
      await page.waitForSelector('.chart-export-button:not(:disabled)',{visible:true})
      for(const format of ['png','pdf']){
        await page.click('.chart-export-button')
        await page.waitForSelector('.gantt-export-dialog[open]')
        await page.select('.gantt-export-dialog select',format)
        assert.equal(!!(await page.$('.gantt-trial-note')),trial)
        if(trial&&format==='pdf')await shot(page,'trial-export')
        await page.click('[data-action=download-plan]')
        await page.waitForSelector('.gantt-export-dialog[open]',{hidden:true})
        let name
        for(let i=0;!name&&i<80;i++){
          name=fs.readdirSync(folder).find(n=>n.endsWith('.'+format))
          if(!name)await new Promise(r=>setTimeout(r,100))
        }
        assert.ok(name,'missing '+format)
        const bytes=fs.readFileSync(path.join(folder,name))
        const pages=[]
        if(format==='png') {
          assert.equal(bytes.subarray(1,4).toString(),'PNG')
          pages.push(bytes)
        }else{
          assert.equal(bytes.subarray(0,4).toString(),'%PDF')
          let at=0
          for(;;){
            const start=bytes.indexOf(Buffer.from([255,216,255]),at)
            if(start===-1)break
            const end=bytes.indexOf(Buffer.from([255,217]),start+3)
            assert.ok(end>start)
            pages.push(bytes.subarray(start,end+2))
            at=end+2
          }
          assert.equal(pages.length,2,'a chart with 20 rows must export both PDF pages')
        }
        for(const picture of pages) {
          const count=await page.evaluate(async src=>{
            const img=new Image(); img.src=src;await img.decode()
            const scale=img.width/841.89
            const canvas=document.createElement('canvas')
            canvas.width=Math.round(160*scale);canvas.height=Math.round(18*scale)
            const ctx=canvas.getContext('2d')
            ctx.drawImage(img,Math.round((canvas.width-img.width)/2),-img.height+Math.round(23*scale))
            const d=ctx.getImageData(0,0,canvas.width,canvas.height).data
            let dark=0
            for(let i=0;i<d.length;i+=4)if(d[i]<185&&d[i+3]===255)dark++
            return dark
          },'data:image/'+(format==='png'?'png':'jpeg')+';base64,'+picture.toString('base64'))
          if(trial)assert.ok(count>130,'missing trial label on '+format+' footer: '+count)
          else assert.equal(count,0,'paid export must not have a trial label')
        }
      }
      console.log('Downloaded PNG and both PDF pages verified for '+(trial?'trial':'active plan'))
    }finally {
      await close(page)
      for(const item of fs.readdirSync(folder))fs.unlinkSync(path.join(folder,item))
      fs.rmdirSync(folder)
    }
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
