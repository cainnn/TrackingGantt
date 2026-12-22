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
  assert.equal(res.status,status,path+' '+(result.error||''));checked++
  return result.value
}
async function run(){
  assert.ok(process.env.WORKSPACE_TEST_PASSWORD,'supply the isolated test admin password')
  const admin=await api(null,'/auth/login','POST',{login:'admin',password:process.env.WORKSPACE_TEST_PASSWORD})
  original=admin.user.teamId;rootId=admin.user.id
  assert.equal((await db.query("SELECT 1 FROM users WHERE id=$1 AND username='admin'",[rootId])).rowCount,1,'loopback server must use this test DB')
  const workspace=await api(admin.token,'/teams','POST',{action:'create',name:'跨项目排期示例 '+key})
  const token=workspace.token;team=workspace.user.teamId
  const dir=(data,status,actor=token)=>api(actor,'/team-directory','POST',data,status)
  const teamInfo=()=>api(token,'/team-directory')
  const inviteRoute='/team-invitations/accept'
  const accept=(link,action='preview',extra={},status)=>api(null,inviteRoute,'POST',{token:link.path.split('#')[1],action,...extra},status)

  const monday='2026-12-14',tuesday='2026-12-15',wednesday='2026-12-16'
  const create=async name=>(await api(token,'/projects','POST',{name,start_date:monday,end_date:'2026-12-28',
    status_date:monday,time_granularity:'day',use_template:false},201)).id
  const a=await create('A 项目 · 机房扩容'),b=await create('B 项目 · 网络升级'),c=await create('C 项目 · 设备联调')
  const workPath=project=>'/projects/'+project+'/workspace'
  const work=project=>api(token,workPath(project))
  const directory=project=>api(token,'/workspace/resources?project='+project)
  const load=(actor=token,project='')=>api(actor,'/workspace/overview?view=load&project='+project)
  const resource=async(project,data,status)=>api(token,'/workspace/resources','POST',{
    project,revision:(await directory(project)).revision,...data},status)
  const assign=async(project,taskId,people,virtual,status,actor=token)=>{
    const current=await work(project)
    return api(actor,workPath(project),'PATCH',{revision:current.revision,action:'people',taskId,people,virtual,
      resourceRevision:virtual?(await directory(project)).revision:undefined},status)
  }
  const createTask=async(project,num,name,end=tuesday,start=monday,assignee='')=>{
    const id=randomUUID()
    await api(token,'/tasks/'+project,'POST',{id,name,task_code:String(num),start_date:start+'T00:00:00',
      end_date:end+'T00:00:00',duration:(Date.parse(end)-Date.parse(start))/60000,
      percent_done:0,auto_schedule:false,assignee},201)
    return id
  }
  const email='workload-'+key+'@example.invalid'
  accounts.push(email)
  const link=(await dir({action:'invite',emails:email,project:a,access:'limited'})).links[0]
  const member=await accept(link,'accept',{password,username:'工程师甲'+key.slice(0,4)})
  const uid=member.user.id
  const seats=(await teamInfo()).seats.active
  assert.equal(seats,2)
  await dir({action:'seats',limit:seats})
  const grant=(project,access)=>dir({action:'grant',members:[uid],project,access})
  const first=await createTask(a,1,'复核机架与供电',wednesday)
  const second=await createTask(b,1,'光纤割接')
  const third=await createTask(c,1,'独立施工组验收')
  const hidden=await createTask(a,2,'历史导入任务',tuesday,monday,member.user.username)
  const late=await createTask(b,2,'变更窗口确认','2026-12-24','2026-12-23')
  await assign(b,second,[{userId:uid,hours:6}],undefined,409)
  await grant(b,'limited')
  assert.equal((await teamInfo()).seats.active,seats)
  const weekdays=[1,2,3,4,5],standard={hoursPerDay:8,workdays:weekdays}
  const saveCalendar=(calendar,revision=0,status,actor,project)=>dir({action:'calendar',member:uid,revision,calendar,project},status,actor)
  await saveCalendar(standard,0,403,member.token)
  await saveCalendar(standard,0,400,token,a)
  await saveCalendar({...standard,hoursPerDay:25},0,400)
  await saveCalendar({...standard,workdays:[1,1]},0,400)
  assert.equal((await saveCalendar(standard)).calendarRevision,1)
  await saveCalendar(null,0,409)
  assert.deepEqual((await work(b)).members.find(m=>m.id===uid).calendar,standard)
  const name='现场施工组'
  const base={action:'create',kind:'labor',rate:35,capacity:6,name}
  const crew=(await resource(a,base)).id
  await resource(b,{...base,action:'link',resource:crew,capacity:4})
  const different=(await resource(c,base)).id
  assert.notEqual(crew,different)
  const parts=(await resource(a,{...base,name:'网络跳线',kind:'material'})).id
  await resource(c,{action:'assign',resource:different,task:third,quantity:3})
  assert.equal((await teamInfo()).seats.active,seats)
  const allocation={userId:uid,hours:7,dailyHours:{[monday]:5,[tuesday]:2}}
  const virtual=[{id:crew,quantity:4,dailyHours:{[monday]:3,[tuesday]:1}}]
  await assign(a,first,[allocation],virtual)
  await assign(b,second,[{userId:uid,hours:6}],[{id:crew,quantity:4}])
  await assign(b,late,[{userId:uid,hours:5}])
  assert.deepEqual((await work(a)).taskMeta[first].people[0].dailyHours,allocation.dailyHours)
  for(const dailyHours of [{[monday]:6},{[wednesday]:7},{[monday]:-2,[tuesday]:9},{[monday]:1.001,[tuesday]:5.999}]){
    await assign(a,first,[{...allocation,dailyHours}],virtual,400)
  }
  await assign(a,first,[{userId:uid,hours:25,dailyHours:{[monday]:25}}],virtual,400)
  await assign(a,first,[allocation],[{id:crew,quantity:1,dailyHours:{[wednesday]:1}}],400)
  await assign(a,first,[allocation],[{id:parts,quantity:2,dailyHours:{[monday]:2}}],409)
  await assign(a,first,[allocation],undefined,403,member.token)
  assert.deepEqual((await directory(a)).assignments.find(v=>v.task_id===first).dailyHours,virtual[0].dailyHours)
  assert.equal((await work(a)).taskMeta[first].people[0].hours,7)
  const global=await load()
  assert.deepEqual(global.projects.map(p=>p.id).sort(),[a,b,c].sort())
  for(const id of [a,b]){
    const project=global.projects.find(p=>p.id===id)
    assert.deepEqual(project.members.find(m=>m.id===uid).calendar,standard)
    assert.equal(project.members.filter(m=>m.id===uid).length,1)
  }
  const shared=global.allocations.filter(x=>x.id===crew)
  assert.equal(shared.length,2)
  assert.ok(shared.every(x=>x.teamCapacity===6))
  assert.equal(shared.find(x=>x.project_id===b).capacity,4)
  assert.deepEqual(global.projects.find(p=>p.id===a).task_meta[first].people[0].dailyHours,allocation.dailyHours)
  assert.deepEqual((await load(token,b)).projects.map(p=>p.id),[b])
  const own=await load(member.token)
  assert.deepEqual(own.projects.map(p=>p.id).sort(),[a,b].sort())
  assert.deepEqual(own.tasks.map(t=>t.id).sort(),[first,second,late,hidden].sort())
  assert.ok(own.projects.every(p=>p.members.length===2&&p.members.some(m=>m.id===uid)))
  assert.ok(!JSON.stringify(own).includes(third))
  assert.equal(own.allocations.length,2)
  assert.ok(own.allocations.every(v=>v.id===crew&&v.rate===0))
  assert.equal((await load(member.token,c)).projects.length,0)
  await grant(a,'advanced')
  const advanced=await load(member.token,a)
  assert.ok(advanced.allocations.some(v=>v.id===crew&&v.rate===0))
  assert.ok(!advanced.allocations.some(v=>v.id===parts))
  await grant(a,'limited')
  const portfolio=await api(token,'/portfolios','POST',{name:'扩容与升级',description:'仅含 A、B 两个项目',projectIds:[a,b]},201)
  const subset=await api(token,'/portfolios/'+portfolio.id)
  assert.deepEqual(subset.projects.map(p=>p.id).sort(),[a,b].sort())
  assert.equal(subset.allocations.filter(x=>x.id===crew).length,2)
  assert.ok(!JSON.stringify(subset).includes(third))
  assert.equal(subset.projects.filter(p=>p.members.some(m=>m.id===uid)).length,2)
  await api(member.token,'/portfolios/'+portfolio.id,'GET',undefined,404)
  assert.equal((await teamInfo()).seats.active,seats)
  console.log('PASS one member, two grants, distinct and shared resources, daily validation, calendars, scopes and portfolio',checked,'API requests')
  if(process.argv.includes('--browser')){
    await testUI({token,member,a,b,c,first,second,hidden,crew,different,uid,monday,tuesday,work,directory,load,createTask})
    console.log('PASS workload UI and persisted daily allocation',checked,'API requests including browser fixtures')
  }
  const fixed={calendar:{weekdays:[1,2,3,4,5],startHour:9,endHour:17,breakStart:null,breakEnd:null,exceptions:[]},
    autoSchedule:false,autoBudget:true,durationStep:'day',progressWeight:'duration',workloadMode:'duration',resourceCalendar:false}
  // Switch the isolated fixture to fixed duration. Editing an unrelated field
  // must not erase an existing split when returning to the original mode.
  await db.query('UPDATE projects SET project_settings=$1 WHERE team_id=$2 AND id=$3',[fixed,team,a])
  const current=await work(a)
  const prior=current.taskMeta[first].people[0],qty=prior.hours
  const before=(await directory(a)).assignments.find(x=>x.task_id===first&&x.resource_id===crew)
  await assign(a,first,[allocation],undefined,400)
  await assign(a,first,[{userId:uid,hours:qty}],virtual,400)
  await assign(a,first,[{userId:uid,hours:qty}],[{id:crew,quantity:before.quantity}])
  assert.deepEqual((await work(a)).taskMeta[first].people[0].dailyHours,prior.dailyHours)
  assert.deepEqual((await directory(a)).assignments.find(x=>x.task_id===first).dailyHours,before.dailyHours)
  await db.query('UPDATE projects SET project_settings=NULL WHERE team_id=$1 AND id=$2',[team,a])
  const conversion=await dir({action:'convert',project:a,resource:crew,member:uid,resourceRevision:(await directory(a)).revision})
  assert.deepEqual(conversion.transferred,[first])
  const transferred=(await work(a)).taskMeta[first].people[0]
  assert.equal(transferred.hours,qty+4)
  assert.deepEqual(transferred.dailyHours,prior.dailyHours?{[monday]:8,[tuesday]:3}:{[monday]:6.5,[tuesday]:5.5})
  assert.equal((await directory(b)).assignments.find(v=>v.resource_id===crew).quantity,4)
  assert.equal((await teamInfo()).seats.active,seats)
  console.log('PASS fixed duration and project-specific transfer preserve daily hours',checked,'total API requests')
}
async function testUI({token,member,a,b,c,first,second,hidden,crew,different,uid,monday,tuesday,work,directory,load,createTask}){
  const puppeteer=require('puppeteer')
  const fs=require('node:fs'),path=require('node:path')
  const preview=process.env.WORKLOAD_PREVIEW_DIR
  if(preview)fs.mkdirSync(preview,{recursive:true,mode:0o700})
  browser=await puppeteer.launch({headless:true,args:['--no-sandbox']})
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
  const start='[aria-label="工作负载起始日期"]'
  const end='[aria-label="工作负载结束日期"]'
  const metric='[aria-label="负载统计方式"]'
  const person='[data-load-key="member:'+uid+'"]'
  const crewRow='[data-load-key="virtual:'+crew+'"]'
  const dayCell=' td:not(.wl-total) button'
  const userDay=person+dayCell
  const hours=(p,selector)=>p.$$eval(selector,buttons=>buttons.map(b=>Number(b.dataset.hours)))
  const set=async(p,selector,value)=>{
    await p.waitForSelector(selector,{visible:true})
    await p.$eval(selector,(el,v)=>{
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,v)
      el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}))
    },value)
  }
  const range=async(p,from=monday,to='2026-12-27')=>{
    await set(p,start,from);await set(p,end,to)
    await p.waitForFunction((s,e,d1,d2)=>document.querySelector(s)?.value===d1&&document.querySelector(e)?.value===d2,{},start,end,from,to)
  }
  const expectCell=async(p,h,cap,over)=>{
    await p.waitForFunction((q,hours,capacity,red)=>{
      const b=document.querySelector(q)
      return b&&Number(b.dataset.hours)===hours&&Number(b.dataset.capacity)===capacity&&b.classList.contains('is-overloaded')===red
    },{},userDay,h,cap,over)
  }
  const page=await open(token,'/dashboard?view=load',1536)
  await page.waitForSelector('.wl-grid')
  await range(page)
  await expectCell(page,11,8,true)
  assert.equal(await page.$$eval(person,rows=>rows.length),1)
  assert.deepEqual((await hours(page,userDay)).slice(0,3),[11,2,0])
  assert.equal(await page.$eval(userDay,el=>el.querySelector('em').textContent),'+3h')
  assert.equal(await page.$eval(crewRow+dayCell,b=>b.dataset.hours),'7')
  assert.equal(await page.$eval(crewRow+dayCell,b=>b.dataset.capacity),'6')
  assert.equal(await page.$eval('[data-load-key="virtual:'+different+'"]'+dayCell,b=>b.dataset.hours),'3')
  assert.ok(await page.$eval('[data-load-key^="legacy:"]',tr=>tr.textContent.includes('未关联姓名')))
  await page.click(person+' .wl-person')
  assert.deepEqual((await hours(page,'[data-load-project="'+a+'"]'+dayCell)).slice(0,3),[5,2,0])
  assert.equal((await hours(page,'[data-load-project="'+b+'"]'+dayCell))[0],6)
  assert.deepEqual((await hours(page,'[data-load-task="'+first+'"]'+dayCell)).slice(0,3),[5,2,0])
  await shot(page,'overview')
  await page.click(userDay)
  const dialog='.wl-detail[open]'
  await page.waitForSelector(dialog)
  const info=await page.$eval(dialog,d=>d.innerText)
  assert.match(info,/合计 11 小时.*可用 8 小时/);assert.match(info,/超出容量 3 小时/)
  assert.match(info,/复核机架与供电/);assert.match(info,/光纤割接/)
  assert.deepEqual((await page.$$eval(dialog+' a',links=>links.map(a=>a.getAttribute('href')))).sort(),
    ['/projects/'+a+'?task='+first,'/projects/'+b+'?task='+second].sort())
  await shot(page,'detail')
  await page.keyboard.press('Escape');await page.waitForSelector(dialog,{hidden:true})
  await page.select(metric,'percent')
  assert.equal(await page.$eval(userDay,b=>b.querySelector('span').textContent),'137.5%')
  await click(page,'.wl-switch button','周')
  await expectCell(page,13,40,true)
  assert.equal(await page.$eval(userDay,b=>b.querySelector('span').textContent),'32.5%')
  assert.equal(await page.$eval(userDay,b=>b.querySelector('em').textContent),'1天超载')
  await shot(page,'weekly')
  await page.click(userDay)
  await page.waitForSelector(dialog+' .wl-day-strip')
  assert.equal(await page.$$eval('.wl-day-strip>div.wl-conflict',v=>v.length),1)
  await shot(page,'week-detail')
  await page.click('[aria-label="关闭工作负载明细"]')
  await page.select(metric,'tasks')
  assert.equal(await page.$eval(userDay,b=>b.querySelector('span').textContent),'2')
  await click(page,'.wl-switch button','日')
  await page.select(metric,'hours')
  await page.click('.wl-check:last-of-type input')
  assert.equal(await page.$$eval('[data-load-key]',r=>r.length),2)
  await click(page,'.wl-tools button','清除筛选')
  const filter=async(kind,ids)=>{
    const menu='.wl-filter-menu[open]'
    await page.click('[aria-label="筛选'+kind+'"]')
    await page.waitForSelector(menu)
    await click(page,menu+' button','清空')
    for(const id of ids)await page.click(menu+' input[value="'+id+'"]')
    if(kind==='项目'&&ids.length>1)await shot(page,'projects')
    await click(page,menu+' button','应用')
    await page.waitForSelector(menu,{hidden:true})
  }
  await filter('项目',[a])
  await expectCell(page,5,8,false)
  await filter('项目',[a,b])
  await expectCell(page,11,8,true)
  await filter('人员与资源',['member:'+uid])
  assert.equal(await page.$$eval('[data-load-key]',r=>r.length),1)
  await set(page,end,tuesday)
  assert.deepEqual(await hours(page,userDay),[11,2])
  const refreshed=page.waitForResponse(r=>r.url().includes('/api/workspace/overview?view=load')&&r.status()===200)
  await click(page,'.wl-actions button','刷新')
  await refreshed
  await page.waitForFunction(()=>document.querySelector('.wl-actions button')?.textContent==='刷新')
  assert.deepEqual(await hours(page,userDay),[11,2])
  assert.equal(await page.$$eval('[data-load-key]',r=>r.length),1)
  const download=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'workload-export-'))
  try{
    const client=await page.createCDPSession()
    await client.send('Page.setDownloadBehavior',{behavior:'allow',downloadPath:download})
    await click(page,'.wl-actions button','导出 Excel')
    const file=path.join(download,'工作负载-预计工时-'+monday+'.xlsx')
    for(let i=0;i<100&&!fs.existsSync(file);i++)await new Promise(r=>setTimeout(r,100))
    const XLSX=require('xlsx'),book=XLSX.readFile(file)
    const data=XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]],{header:1})
    assert.deepEqual(data[0].slice(-2),[monday,tuesday])
    assert.deepEqual(data[1].slice(-2),[11,2])
    assert.deepEqual(data[1].slice(5,8),[13,16,monday])
    assert.equal(data.filter(row=>row[4]==='项目小计').length,2)
    assert.ok(!JSON.stringify(data).includes('独立施工组验收'))
    await client.detach()
  }finally{fs.rmSync(download,{recursive:true,force:true})}
  await range(page,monday,'2027-12-31')
  assert.equal((await hours(page,userDay)).length,91)
  await page.click('[aria-label="下一周期"]')
  assert.ok((await hours(page,userDay)).every(n=>!n))
  await page.click('[aria-label="上一周期"]')
  await expectCell(page,11,8,true)
  await range(page)
  await click(page,'.wl-tools button','清除筛选')
  await set(page,'[aria-label="搜索资源"]','现场施工')
  assert.equal(await page.$$eval('[data-load-key]',r=>r.length),2)
  await set(page,'[aria-label="搜索资源"]','')
  console.log('PASS matrix totals, daily overload in light weeks, project/member filters, refresh, Excel contents and pagination')
  const widths=[1260,1024,768,430,390,360,320]
  for(const width of widths){
    await page.setViewport({width,height:844,deviceScaleFactor:1})
    await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))))
    const panels='.cross-load,.wl-tools,.wl-overview,.wl-legend,.wl-date-inputs,.wl-metrics,.wl-filter-trigger'
    await fits(page,panels)
    const fieldWidths=await page.$$eval('.wl-date-inputs input',els=>els.map(el=>el.getBoundingClientRect().width))
    assert.ok(fieldWidths.every(n=>n>=94),'date field space at '+width+' '+fieldWidths)
    if(width===390||width===320){
      const monthVisible=()=>page.$eval('.wl-grid thead th>span',el=>{
        const rect=el.getBoundingClientRect()
        const box=el.closest('.wl-scroll').getBoundingClientRect()
        return rect.left>=el.closest('thead').querySelector('th.wl-name').getBoundingClientRect().right-1&&rect.right<=box.right+1
      })
      assert.ok(await monthVisible(),'visible month at '+width)
      assert.equal(await page.$eval(person+' .wl-mobile-total',s=>s.innerText),'合计 18h')
      await shot(page,'phone-'+width)
      await page.$eval('.wl-scroll',el=>{el.scrollLeft=el.scrollWidth})
      assert.ok(await monthVisible(),'month while scrolling at '+width)
      await page.$eval('.wl-scroll',el=>{el.scrollLeft=0})
      await page.click(userDay)
      await page.waitForSelector(dialog)
      await fits(page,'.wl-detail[open],.wl-detail-task,.wl-detail[open]>div,.wl-day-note')
      if(width===390)await shot(page,'detail-phone')
      await page.click('[aria-label="关闭工作负载明细"]')
      await page.click('[aria-label="筛选人员与资源"]')
      await page.waitForSelector('.wl-filter-menu[open]')
      await fits(page,'.wl-filter-menu[open],.wl-options label')
      if(width===390)await shot(page,'filter-phone')
      await page.keyboard.press('Escape')
      await page.waitForSelector('.wl-filter-menu[open]',{hidden:true})
    }
  }
  await page.setViewport({width:1440,height:900,deviceScaleFactor:1})
  await page.click('.wl-legacy-guide summary')
  await page.click('.wl-legacy-guide .wl-link')
  assert.equal(await page.$$eval('[data-load-key]',rows=>rows.length),1)
  const legacyLink=await page.$eval('[data-load-task="'+hidden+'"] a',el=>el.getAttribute('href'))
  assert.equal(legacyLink,'/projects/'+a+'?task='+hidden+'&allocate=legacy')
  const legacyPage=await open(token,legacyLink)
  await legacyPage.waitForSelector('[aria-label="保留历史责任人"]',{visible:true})
  assert.ok(await legacyPage.$eval('[aria-label="保留历史责任人"]',el=>el.checked))
  assert.equal(await legacyPage.$$eval('.allocation-person input:checked',els=>els.length),0)
  await shot(legacyPage,'legacy')
  await close(legacyPage)
  await close(page)
  const limited=await open(member.token,'/dashboard?view=load')
  await range(limited)
  await expectCell(limited,11,8,true)
  assert.ok(await limited.$(crewRow))
  assert.ok(await limited.$('[data-load-key^="legacy:"]'))
  assert.equal(await limited.$('[data-load-key="virtual:'+different+'"]'),null)
  await limited.click(person+' .wl-person')
  assert.equal(await limited.$$eval('[data-load-task]',rows=>rows.length),3)
  assert.ok(!await limited.$eval('.wl-grid',el=>el.innerText.includes('独立施工组验收')))
  await shot(limited,'limited')
  await close(limited)
  const collection=await open(token,'/dashboard?view=portfolios')
  await collection.waitForSelector('.portfolio-cards button')
  await collection.click('.portfolio-cards button')
  await click(collection,'.portfolio-tabs button','跨项目工作负载')
  await range(collection,monday,tuesday)
  await expectCell(collection,11,8,true)
  assert.equal(await collection.$('[data-load-key="virtual:'+different+'"]'),null)
  await collection.click(person+' .wl-person')
  await collection.$eval('.cross-load',el=>el.scrollIntoView({block:'center'}))
  await shot(collection,'portfolio')
  await close(collection)
  console.log('PASS desktop and mobile layout, restricted-member view, portfolio load')
  const one=await open(token,'/projects/'+a)
  await click(one,'.project-view-nav button','工作负载')
  await one.waitForSelector('.project-multi-view .load-table tbody')
  await set(one,start,monday)
  await one.select(metric,'hours')
  const projectDays=person+' .load-cell'
  await one.waitForFunction(q=>document.querySelector(q)?.textContent==='5.0h',{},projectDays)
  assert.equal(await one.$eval('.open-global-load',el=>el.getAttribute('href')),'/dashboard?view=load')
  assert.deepEqual(await one.$$eval(projectDays,els=>els.slice(0,3).map(b=>b.textContent)),['5.0h','2.0h','—'])
  await one.waitForFunction(q=>document.querySelector(q)?.textContent==='3.0h',{},crewRow+' .load-cell')
  await one.click(projectDays)
  assert.match(await one.$eval('.load-task',el=>el.innerText),/当天 5 小时/)
  await shot(one,'single-project')
  await one.select('.workload-view .resource-tools select',first)
  const openPicker=async()=>{
    await click(one,'.workload-view .resource-tools button','设置人员工时')
    await one.waitForSelector('.allocation-picker fieldset')
  }
  const applyPicker=async()=>{
    await one.click('.allocation-picker [type=submit]')
    await one.waitForSelector('.allocation-picker',{hidden:true})
  }
  await openPicker()
  const name=member.user.username,virtual='现场施工组'
  const toggle=who=>'.allocation-picker [aria-label="'+who+'按天分配"]'
  const entry=(who,date)=>'.allocation-picker input[aria-label="'+who+' '+date+'工时"]'
  await one.click(toggle(name))
  assert.equal(await one.$eval(entry(name,monday),i=>i.value),'5')
  await set(one,entry(name,monday),'6.25')
  await set(one,entry(name,tuesday),'1.75')
  assert.equal(await one.$eval('.daily-tools output',el=>el.textContent),'合计 8 小时')
  await one.click(toggle(virtual))
  assert.equal(await one.$eval(entry(virtual,monday),i=>i.value),'3')
  await set(one,entry(virtual,monday),'2.5')
  await set(one,entry(virtual,tuesday),'1.5')
  await one.$eval('.allocation-picker',el=>{el.scrollTop=0})
  await shot(one,'allocation')
  await applyPicker()
  const saved=await work(a)
  assert.deepEqual(saved.taskMeta[first].people[0].dailyHours,{[monday]:6.25,[tuesday]:1.75})
  assert.equal(saved.taskMeta[first].people[0].hours,8)
  assert.deepEqual((await directory(a)).assignments.find(x=>x.resource_id===crew&&x.task_id===first).dailyHours,
    {[monday]:2.5,[tuesday]:1.5})
  await one.waitForFunction(q=>document.querySelector(q)?.textContent==='6.25h',{},projectDays)
  await openPicker()
  await one.click(toggle(name))
  await one.setViewport({width:390,height:844,deviceScaleFactor:1})
  await fits(one,'.allocation-picker,.daily-fields,.allocation-person,.daily-editor')
  await shot(one,'allocation-phone')
  await one.setViewport({width:1440,height:900,deviceScaleFactor:1})
  await click(one,'.daily-tools button','恢复自动分摊')
  await applyPicker()
  const reset=await work(a)
  assert.equal(reset.taskMeta[first].people[0].hours,8)
  assert.equal(reset.taskMeta[first].people[0].dailyHours,undefined)
  assert.deepEqual((await directory(a)).assignments.find(x=>x.resource_id===crew&&x.task_id===first).dailyHours,
    {[monday]:2.5,[tuesday]:1.5})
  await one.waitForFunction(q=>document.querySelector(q)?.textContent==='4.0h',{},projectDays)
  await one.select('.workload-view .resource-tools select',hidden)
  await openPicker()
  assert.ok(await one.$eval('[aria-label="保留历史责任人"]',el=>el.checked))
  assert.ok(await one.$eval('[aria-label="'+name+'总工时"]',el=>el.disabled))
  await one.$eval('[aria-label="网络跳线分配数量"]',el=>el.closest('.allocation-person').querySelector('[type=checkbox]').click())
  await applyPicker()
  assert.equal((await work(a)).taskMeta[hidden]?.people,undefined)
  assert.equal((await load(member.token)).tasks.some(t=>t.id===hidden),true)
  assert.equal((await api(member.token,'/workspace/overview?view=mine')).tasks.some(t=>t.id===hidden),false)
  assert.ok((await directory(a)).assignments.some(x=>x.task_id===hidden))
  await close(one)
  const roster=await open(token,'/dashboard?view=teams')
  const calendar='[aria-label="'+name+'的工作日历"]'
  await roster.waitForSelector(calendar)
  await roster.click(calendar)
  await roster.waitForSelector('.availability-dialog[open]')
  await set(roster,'.availability-dialog input[type=number]','6.5')
  await roster.click('.availability-dialog fieldset label:nth-child(6)')
  assert.match(await roster.$eval('.availability-dialog output',o=>o.innerText),/39 小时/)
  await shot(roster,'calendar')
  await roster.setViewport({width:390,height:844,deviceScaleFactor:1})
  await fits(roster,'.availability-dialog,.availability-dialog form,.availability-dialog footer')
  await shot(roster,'calendar-phone')
  await roster.click('.availability-dialog button[type=submit]')
  await roster.waitForSelector('.availability-dialog',{hidden:true})
  await roster.waitForFunction(s=>document.querySelector(s)?.textContent.includes('6.5 小时'),{},calendar)
  const newCalendar={workdays:[1,2,3,4,5,6],hoursPerDay:6.5}
  const after=await load()
  for(const id of [a,b])assert.deepEqual(after.projects.find(p=>p.id===id).members.find(m=>m.id===uid).calendar,newCalendar)
  const memberLink='.member-list [aria-label="查看'+name+'的跨项目工作负载"]'
  await roster.waitForSelector(memberLink)
  const link=await roster.$eval(memberLink,el=>el.getAttribute('href'))
  assert.equal(new URL(link,url).searchParams.get('resource'),'member:'+uid)
  const focused=await open(token,link)
  await range(focused)
  await expectCell(focused,10,6.5,true)
  assert.equal(await focused.$$eval('[data-load-key]',rows=>rows.length),1)
  assert.equal(await focused.$$eval('[data-load-project]',rows=>rows.length),2)
  await shot(focused,'from-directory')
  await range(focused,'2027-06-01','2027-06-14')
  await focused.waitForSelector('.wl-hint .wl-link')
  await focused.click('.wl-hint .wl-link')
  assert.equal(await focused.$eval(start,el=>el.value),'2026-12-23')
  assert.equal((await hours(focused,userDay))[0],5)
  await click(focused,'.wl-tools button','清除筛选')
  await focused.waitForFunction(()=>!location.search.includes('resource='))
  await close(focused)
  await click(roster,'.member-directory .resource-tabs button','虚拟资源')
  await roster.waitForSelector('.member-directory .roster-load-link')
  const crewPath=await roster.$$eval('.member-directory .roster-load-link',(links,id)=>links.find(link=>
    new URL(link.href).searchParams.get('resource')==='virtual:'+id)?.getAttribute('href'),crew)
  assert.ok(crewPath)
  const filteredCrew=await open(token,crewPath)
  await range(filteredCrew)
  assert.equal(await filteredCrew.$$eval('[data-load-key]',rows=>rows.length),1)
  assert.equal(await filteredCrew.$$eval('[data-load-project]',rows=>rows.length),2)
  assert.equal((await hours(filteredCrew,crewRow+dayCell))[0],6.5)
  await close(filteredCrew)
  await close(roster)
  const refreshedLoad=await open(token,'/dashboard?view=load')
  await range(refreshedLoad)
  await expectCell(refreshedLoad,10,6.5,true)
  assert.equal(await refreshedLoad.$$eval(userDay,buttons=>buttons[5].dataset.capacity),'6.5')
  await close(refreshedLoad)
  const scoped=await open(token,'/projects/'+a)
  await click(scoped,'.project-view-nav button','人员')
  const localCapacity='[aria-label="'+name+'每日容量"]'
  const resetCalendar='[aria-label="'+name+'恢复工作区日历"]'
  await scoped.waitForSelector(localCapacity)
  assert.equal(await scoped.$eval(localCapacity,el=>el.value),'6.5')
  assert.equal(await scoped.$(resetCalendar),null)
  assert.match(await scoped.$eval(localCapacity,el=>el.closest('article').innerText),/1 项任务/)
  const savedProject=scoped.waitForResponse(r=>r.request().method()==='PATCH'&&r.url().endsWith('/workspace')&&r.ok())
  await scoped.focus(localCapacity);await set(scoped,localCapacity,'3.25')
  await scoped.$eval(localCapacity,el=>el.blur());await savedProject
  await scoped.waitForSelector(resetCalendar)
  await click(scoped,'.project-view-nav button','工作负载')
  await set(scoped,start,monday)
  await scoped.waitForFunction(q=>document.querySelector(q)?.title.includes('容量 3.25 小时'),{},projectDays)
  assert.ok(await scoped.$eval(projectDays,b=>b.classList.contains('is-overloaded')))
  const cross=await open(token,'/dashboard?view=load')
  await range(cross)
  await expectCell(cross,10,6.5,true)
  await close(cross)
  await click(scoped,'.project-view-nav button','人员')
  await scoped.waitForSelector(resetCalendar)
  await scoped.click(resetCalendar)
  await scoped.waitForFunction(s=>document.querySelector(s)?.value==='6.5',{},localCapacity)
  assert.equal(await scoped.$(resetCalendar),null)
  await close(scoped)
  for(let i=2;i<=55;i++)await createTask(c,i,'分组检查 '+i)
  const large=await open(token,'/dashboard?view=load')
  await range(large)
  await set(large,'[aria-label="搜索资源"]','未分配')
  await large.select(metric,'tasks')
  const pending='[data-load-key="unassigned"]'
  await large.click(pending+' .wl-person')
  assert.equal(await large.$eval(pending+dayCell,b=>b.querySelector('span').innerText),'54')
  assert.equal(await large.$$eval('[data-load-task]',rows=>rows.length),50)
  await large.click('.wl-more button')
  assert.equal(await large.$$eval('[data-load-task]',rows=>rows.length),54)
  assert.equal(await large.$('.wl-more button'),null)
  await close(large)
  assert.deepEqual(errors,[])
  assert.deepEqual(denied,[])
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
