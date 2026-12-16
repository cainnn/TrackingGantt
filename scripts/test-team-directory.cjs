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
const key=randomUUID().slice(0,8),password=randomUUID(),name='invite_'+key,email=name+'@example.invalid'
const colleagueName='colleague_'+key, colleagueEmail=colleagueName+'@example.invalid'
let checked=0,team,original,rootId,browser
async function api(token,path,method='GET',data,status=200){
  const res=await fetch(new URL('/api'+path,url),{method,signal:AbortSignal.timeout(30000),headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:data?JSON.stringify(data):undefined})
  const result=await res.json()
  assert.equal(res.status,status,path+' '+(result.error||''));checked++
  return result.value
}
async function run(){
  const admin=await api(null,'/auth/login','POST',{login:'admin',password:process.env.WORKSPACE_TEST_PASSWORD||'admin123'})
  original=admin.user.teamId;rootId=admin.user.id
  const workspace=await api(admin.token,'/teams','POST',{action:'create',name:'Team QA '+key})
  const token=workspace.token;team=workspace.user.teamId
  const dir=(data,status)=>api(token,'/team-directory','POST',data,status)
  const get=()=>api(token,'/team-directory')
  await dir({action:'seats',limit:2})
  const project=(await api(token,'/projects','POST',{name:'Team QA '+key,start_date:'2026-12-08',end_date:'2026-12-11',status_date:'2026-12-08',time_granularity:'day',use_template:false},201)).id
  await dir({action:'invite',emails:email+',extra@example.invalid'},409)
  assert.equal((await get()).seats.reserved,0)
  const first=(await dir({action:'invite',emails:email.toUpperCase(),role:'member',project,access:'view'})).links[0]
  const initial=await get(); assert.equal(initial.seats.reserved,1)
  const renewed=(await dir({action:'renew',invite:initial.invites[0].id,project})).links[0]
  const accept=(link,action,extra={},status)=>api(null,'/team-invitations/accept','POST',{token:link.path.split('#')[1],action,...extra},status)
  await accept(first,'preview',{},410)
  assert.equal((await accept(renewed,'preview')).email,email)
  const member=await accept(renewed,'accept',{password,username:name})
  await accept(renewed,'accept',{password,username:name},410)
  assert.deepEqual((await get()).seats,{active:2,reserved:0,seat_limit:2})
  assert.equal((await api(member.token,'/projects/'+project)).project_access,'view')
  await api(member.token,'/workspace/activity','POST',{project,kind:'message',note:'read only'},403)
  await api(member.token,'/tasks/'+project,'POST',{name:'read only'},403)
  await api(member.token,'/team-directory','POST',{action:'seats',limit:100},403)
  await api(member.token,'/team-mail','GET',undefined,403)
  const existing=(await dir({action:'invite',emails:email,project})).links[0]
  assert.equal((await accept(existing,'preview')).existing,true)
  await accept(existing,'accept',{password:randomUUID()},403)
  await accept(existing,'accept',{password})
  await dir({action:'grant',members:[member.user.id],access:'edit',project})
  assert.equal((await api(member.token,'/projects/'+project)).project_access,'edit')
  await api(member.token,'/workspace/activity','POST',{project,kind:'message',note:'@'+name+' 联调'})
  await dir({action:'seats',limit:3})
  const second=(await api(token,'/projects','POST',{name:'第二项目 '+key,use_template:false},201)).id
  const secondLink=(await dir({action:'invite',emails:colleagueEmail,project:second})).links[0]
  const colleague=await accept(secondLink,'accept',{username:colleagueName,password})
  const projectDirectory='/team-directory?project='+project
  const roster=await api(member.token,projectDirectory)
  assert.deepEqual(roster.members.map(m=>m.id).sort(),[rootId,member.user.id].sort())
  assert.equal(roster.seats,null)
  assert.deepEqual(roster.resources,[])
  assert.deepEqual(roster.invites,[])
  assert.deepEqual((await api(member.token,'/teams')).members.map(m=>m.id),[member.user.id])
  await api(member.token,'/team-directory','GET',undefined,403)
  await api(member.token,projectDirectory+'&candidates=1','GET',undefined,403)
  await api(member.token,'/team-directory?project='+second,'GET',undefined,404)
  const candidates=await api(token,projectDirectory+'&candidates=1')
  assert.deepEqual(candidates.members,[{id:colleague.user.id,username:colleagueName}])
  await dir({action:'invite',project,emails:'outside@example.invalid',role:'manager'},400)
  // An imported project can have a different creator. The system administrator
  // may manage this project without being listed or assigned as a participant.
  const imported=(await db.query('INSERT INTO projects(user_id,team_id,name) VALUES($1,$2,$3) RETURNING id',[member.user.id,team,'历史项目 '+key])).rows[0].id
  assert.deepEqual((await api(token,'/team-directory?project='+imported)).members.map(m=>m.id),[member.user.id])
  assert.deepEqual((await api(token,'/projects/'+imported+'/workspace')).members.map(m=>m.id),[member.user.id])
  await dir({action:'grant',project:imported,members:[colleague.user.id],access:'view'})
  assert.deepEqual((await api(colleague.token,'/projects/'+imported+'/workspace')).members.map(m=>m.id).sort(),[member.user.id,colleague.user.id].sort())
  await dir({action:'removeFromProject',project:imported,member:colleague.user.id})
  await api(colleague.token,'/team-directory?project='+imported,'GET',undefined,404)
  const mail={action:'save',sender:'sender@example.invalid',username:'sender',host:'smtp.example.invalid',port:465,tls:'implicit',public_url:url.origin,password:randomUUID()}
  await api(token,'/team-mail','POST',mail)
  const mailConfig=await api(token,'/team-mail')
  assert.ok(!JSON.stringify(mailConfig).includes(mail.password));assert.ok(!('secret' in mailConfig))
  const stored=(await db.query('SELECT secret FROM team_mail_settings WHERE team_id=$1',[team])).rows[0].secret
  assert.notEqual(stored,mail.password)
  await api(token,'/team-mail','POST',{...mail,host:'another.example.invalid',password:''},400)
  await api(token,'/team-mail','POST',{...mail,password:''})
  await dir({action:'resource',name:'周末设备',kind:'labor',rate:2,capacity:4,workdays:[6,0]})
  const resource=(await get()).resources[0]
  const field={id:randomUUID(),name:'验收台数',type:'number',unit:'台'}
  const task=randomUUID(),work='/projects/'+project+'/workspace'
  await api(token,'/tasks/'+project,'POST',{id:task,name:'小时拖动',custom_fields:[field],custom_values:{[field.id]:'0'},task_code:'1',start_date:'2026-12-08T00:00:00',end_date:'2026-12-09T00:00:00',duration:1440,auto_schedule:false},201)
  const patch={action:'people',taskId:task,people:[{userId:member.user.id,hours:3}],virtual:[{id:resource.id,quantity:4}],resourceRevision:0,revision:0}
  await api(token,work,'PATCH',{...patch,people:[{userId:colleague.user.id,hours:1}]},409)
  const saved=await api(token,work,'PATCH',patch);assert.deepEqual(saved.taskMeta[task].virtualNames,['周末设备'])
  await api(token,work,'PATCH',{...patch,people:[],revision:saved.revision},409)
  assert.equal((await api(token,work)).taskMeta[task].people[0].userId,member.user.id)
  const resourceData=await api(token,'/workspace/resources?project='+project)
  assert.equal(resourceData.assignments[0].quantity,4);assert.deepEqual(resourceData.resources[0].workdays,[6,0])
  await api(token,'/workspace/activity','POST',{project,task,kind:'time',date:'2026-12-08',minutes:45,note:'工时验收'})
  await api(token,'/workspace/activity','POST',{project,task,kind:'time',date:'2026-12-09',minutes:90,note:'后续记录'})
  const summary='/workspace/dashboard?project='+project+'&date=2026-12-08'
  const metrics=await api(token,summary)
  assert.equal(metrics.costs[task],800);assert.equal(metrics.minutes[task],45)
  assert.equal((await api(member.token,summary)).minutes[task],undefined)
  await api(colleague.token,summary,'GET',undefined,404)
  console.log(checked+' API requests passed before browser verification')
  if(process.argv.includes('--browser')){
    const puppeteer=require('puppeteer');browser=await puppeteer.launch({headless:true,args:['--no-sandbox']})
    const page=await browser.newPage();page.on('dialog',async dialog=>{console.log('Browser dialog:',dialog.message().slice(0,150));await dialog.accept()});await page.setViewport({width:1550,height:940})
    await page.setCookie({name:'token',value:token,url:url.origin})
    const card='.project-card:has(a[href="/projects/'+project+'"])'
    const trigger=card+' .card-health-trigger', options=card+' .card-health-options'
    await page.goto(new URL('/dashboard',url))
    await page.waitForSelector(trigger)
    for(const width of [1550,390]){
      await page.setViewport({width,height:840})
      await page.click(trigger)
      await page.waitForSelector(options)
      assert.ok(await page.$eval(card,el=>{
        const r=selector=>el.querySelector(selector).getBoundingClientRect()
        const menu=r('.card-health-options'),name=r('h3')
        return menu.top>=r('.card-health-trigger').bottom && menu.top>name.bottom
          && menu.left>=0 && menu.right<=innerWidth && menu.bottom<=el.getBoundingClientRect().bottom
      }),'status choices should fit below the title and inside the card')
      await page.keyboard.press('Escape')
      await page.waitForSelector(options,{hidden:true})
    }
    await page.click('.mobile-workspace-toggle')
    await page.waitForSelector('.workspace-shell.nav-open')
    await page.click('.directory-control button[aria-current=page]')
    await page.waitForSelector('.workspace-shell.nav-open',{hidden:true})
    assert.ok(await page.$(card),'returning to the current section keeps the project list visible')
    await page.setViewport({width:1550,height:940})
    await page.click(trigger)
    const labels=await page.$$eval(options+' button',buttons=>buttons.map(b=>b.textContent.replace('✓','')))
    assert.deepEqual(labels,['无状态','按计划进行','有风险','偏离计划'])
    const progress=await page.$eval(card+' [role=progressbar]',el=>el.getAttribute('aria-valuenow'))
    await page.click(options+' button:last-child')
    await page.waitForFunction(sel=>document.querySelector(sel)?.textContent.includes('偏离计划'),{},trigger)
    await page.reload()
    await page.waitForFunction(sel=>document.querySelector(sel)?.textContent.includes('偏离计划'),{},trigger)
    assert.equal(await page.$eval(card+' [role=progressbar]',el=>el.getAttribute('aria-valuenow')),progress)
    await page.click(card+' input[type=checkbox]')
    assert.ok(await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(b=>b.textContent.includes('批量删除 (1)')&&!b.disabled)))
    await page.click(card+' input[type=checkbox]')
    await page.waitForSelector('.selection-delete',{hidden:true})
    const byHealth=status=>'.project-health-tabs button[data-health="'+status+'"]'
    await page.click(byHealth('off_track'))
    await page.waitForSelector(byHealth('off_track')+'[aria-pressed=true]')
    await page.click(card+' input[type=checkbox]')
    await page.waitForSelector('.selection-delete')
    await page.click(byHealth('on_track'))
    await page.waitForSelector(card,{hidden:true})
    assert.equal(await page.$('.selection-delete'),null,'hidden projects cannot be bulk deleted')
    await page.click('.project-health-tabs button:first-child')
    await page.waitForSelector(card)
    assert.equal(await page.$eval(card+' input[type=checkbox]',el=>el.checked),false,'filters clear the previous selection')
    await page.click('button[aria-label="展开项目目录"]')
    await page.waitForSelector('.project-directory a[href="/projects/'+project+'"]')
    await page.click('.project-directory a[href="/projects/'+project+'"]')
    await page.waitForFunction(id=>location.pathname==='/projects/'+id,{},project)
    await page.goto(new URL('/dashboard?view=teams',url))
    await page.waitForFunction(()=>document.body.textContent.includes('发件邮箱设置'))
    await page.goto(new URL('/projects/'+project,url))
    const projectTeam = 'button.workspace-team[aria-label="Team QA '+key+' · 当前项目成员"]'
    await page.waitForSelector(projectTeam,{visible:true})
    assert.equal(await page.$eval(projectTeam+' strong',el=>el.textContent),'Team QA '+key)
    await page.click(projectTeam)
    await page.waitForFunction(name=>document.querySelector('.team-panel tbody')?.textContent.includes(name),{},name)
    assert.equal(new URL(page.url()).pathname,'/projects/'+project)
    assert.ok(!(await page.$eval('.team-panel',el=>el.textContent)).includes(colleagueName))
    const add=await page.waitForFunction(()=>[...document.querySelectorAll('.team-panel button')].find(b=>b.textContent==='从工作区添加'))
    await add.asElement().click()
    await page.waitForFunction(name=>document.querySelector('.member-choices')?.textContent.includes(name),{},colleagueName)
    const gantt=await page.waitForFunction(()=>[...document.querySelectorAll('.project-view-nav button')].find(b=>b.textContent==='甘特图'))
    await gantt.asElement().click()
    await page.waitForSelector('[aria-label="放大时间轴"]')
    const marker='[data-status-date-handle=label]',line='[data-status-date-handle=body]'
    await page.waitForSelector(marker)
    assert.equal(await page.$eval(marker+' text',el=>el.textContent),'状态日期')
    assert.equal(await page.$eval(marker,el=>el.dataset.date.slice(0,10)),'2026-12-08')
    const initialX=await page.$eval(line,el=>Number(el.getAttribute('x1')))
    await page.$eval(line,el=>el.focus())
    await page.keyboard.press('ArrowRight')
    await page.waitForFunction(sel=>document.querySelector(sel)?.dataset.date?.startsWith('2026-12-09'),{},marker)
    assert.ok(await page.$eval(line,el=>Number(el.getAttribute('x1')))>initialX)
    assert.equal(await page.$eval('[data-project-progress]',el=>el.textContent),'100%')
    await page.click('button[title^=撤销]')
    await page.waitForFunction(sel=>document.querySelector(sel)?.dataset.date?.startsWith('2026-12-08'),{},marker)
    assert.equal(await page.$eval('[data-project-progress]',el=>el.textContent),'0%')
    const taskRow='[data-task-row="'+task+'"]'
    await page.hover(taskRow+' [data-col=name]')
    await page.click(taskRow+' .task-row-shortcuts button[title="复制任务到下方"]')
    await page.waitForFunction(()=>document.querySelectorAll('[data-task-row]').length===2)
    await page.click('button[title^=撤销]')
    await page.waitForFunction(()=>document.querySelectorAll('[data-task-row]').length===1)
    await page.click(taskRow+' [data-col=name]')
    await page.click('.chart-field-button')
    await page.waitForSelector('[role=dialog][aria-label="编辑任务"] section[aria-label="自定义字段"] input')
    await page.waitForFunction(()=>document.querySelector('.detail-recorded')?.textContent.includes('2 小时 15 分钟'))
    assert.ok(await page.$eval('.detail-fields',section=>section.contains(document.activeElement)||section.getBoundingClientRect().bottom<=innerHeight))
    await page.$eval('[role=dialog][aria-label="编辑任务"]',el=>[...el.querySelectorAll('button')].find(b=>b.textContent.trim()==='取消').click())
    await page.click('button[aria-label="级联排序"]')
    await page.$eval('[role=menu][aria-label="级联排序"]',el=>[...el.querySelectorAll('button')].find(b=>b.textContent.includes('按开始时间')).click())
    // The reference toolbar places Fit immediately before the graduated slider.
    assert.deepEqual(await page.$eval('.timeline-zoom',el=>[el.previousElementSibling?.textContent,
      el.previousElementSibling?.getAttribute('aria-label'),el.querySelectorAll('[data-time-mark]').length]),['显示全部','显示全部',6])
    for(let i=0;i<8;i++){const plus=await page.$('[aria-label="放大时间轴"]');if(await plus.evaluate(e=>e.disabled))break;await plus.click()}
    await page.waitForFunction(()=>document.querySelector('.timeline-scale')?.textContent==='小时')
    const bar='[data-task-bar="'+task+'"]'
    await page.waitForSelector(bar)
    assert.ok(await page.$('[data-hour-grid] line'))
    await page.evaluate(sel=>{
      const viewport=document.querySelector('[data-timeline-scroll]'),rect=document.querySelector(sel).getBoundingClientRect()
      viewport.scrollLeft+=rect.left-viewport.getBoundingClientRect().left-25
    },bar+' rect[fill=transparent]')
    await page.waitForFunction(selector=>{
      const plot=document.querySelector('[data-timeline-scroll]').getBoundingClientRect()
      const label=document.querySelector(selector)
      const bounds=label?.getBoundingClientRect()
      return label?.textContent.includes('小时拖动') && bounds.width>0
        && bounds.left>=plot.left && bounds.right<=plot.right
    },{timeout:10000},bar+' > text')
    await page.waitForFunction(selector=>{
      const plot=document.querySelector('[data-timeline-scroll]').getBoundingClientRect()
      const badge=document.querySelector(selector).getBoundingClientRect()
      const inside=el=>{const x=el.getBoundingClientRect().x;return x>plot.left && x<plot.right}
      const header=document.querySelector(selector).ownerSVGElement
      return badge.left>=plot.left && badge.right<=plot.right
        && [...header.querySelectorAll('text')].some(el=>/^\d{2}$/.test(el.textContent) && inside(el))
        && [...document.querySelectorAll('[data-hour-grid] line')].some(inside)
    },{timeout:10000},marker)
    const beforeDrag=await page.$eval(bar,e=>Number(e.querySelector('rect[fill=transparent]').getAttribute('x')))
    const point=await page.$eval(bar+' rect[fill=transparent]',e=>{const r=e.getBoundingClientRect();return {x:r.x+90,y:r.y+r.height/2}})
    await page.mouse.move(point.x,point.y);await page.mouse.down();await page.mouse.move(point.x+60,point.y,{steps:8});await page.mouse.up()
    await page.waitForFunction(()=>document.body.textContent.includes('撤销')||!!document.querySelector('[title*=撤销]:not(:disabled)'))
    const moved=await page.$eval(bar,e=>Number(e.querySelector('rect[fill=transparent]').getAttribute('x')))
    assert.equal(moved-beforeDrag,60,'one hour at 1440 pixels/day')
    console.log('Chrome verified an hour of movement; saving the draft')
    await page.click('[data-action="save-plan"]')
    const confirm=await page.waitForFunction(()=>[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='确认并保存'))
    await confirm.asElement().click()
    await page.waitForFunction(async({project,task})=>{
      const result=await fetch('/api/tasks/'+project+'/'+task).then(r=>r.json())
      return result.value?.task?.start_date?.includes('T01:00')
    },{timeout:15000,polling:300},{project,task})
    await page.click('[aria-label="缩小时间轴"]')
    const menu='[data-task-context-menu]'
    async function command(tab,label) {
      const item=await tab.waitForFunction(label=>[...document.querySelectorAll('[data-task-context-menu] [role=menuitem]')].find(el=>!el.disabled&&el.querySelector('span').textContent===label),{},label)
      await item.asElement().click()
    }
    const row='[data-task-row="'+task+'"]'
    await page.click(row+' .task-row-menu-trigger')
    await command(page,'任务颜色')
    await command(page,'自定义颜色')
    const hex=menu+' input[pattern]'
    await page.click(hex,{clickCount:3})
    await page.type(hex,'#4ca777')
    await page.click(menu+' [type=submit]')
    await page.waitForFunction(async({project,task})=>(await (await fetch('/api/projects/'+project+'/workspace')).json()).value?.taskMeta?.[task]?.color==='#4ca777',{timeout:10000,polling:250},{project,task})
    await page.$eval(bar,el=>el.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:innerWidth-1,clientY:innerHeight-1,button:2})))
    await page.waitForSelector(menu)
    assert.ok(await page.$eval(menu,el=>{const r=el.getBoundingClientRect();return r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight}))
    await command(page,'复制')
    await page.click(row+' [data-col=name]',{button:'right'})
    await command(page,'粘贴')
    await command(page,'粘贴到下方')
    await page.waitForFunction(()=>document.querySelectorAll('[data-task-row]').length===2)

    await dir({action:'grant',project,members:[member.user.id],access:'view'})
    const viewerContext=await browser.createBrowserContext()
    const viewer=await viewerContext.newPage()
    await viewer.setCookie({name:'token',value:member.token,url:url.origin})
    await viewer.goto(new URL('/dashboard',url))
    await viewer.waitForSelector(trigger+':disabled')
    assert.equal(await viewer.$(card+' input[type=checkbox]'),null)
    await viewer.goto(new URL('/projects/'+project,url))
    await viewer.waitForSelector(row+' .task-row-menu-trigger')
    await viewer.click(row+' .task-row-menu-trigger')
    assert.deepEqual(await viewer.$$eval(menu+' [role=menuitem] span',els=>els.map(e=>e.textContent)),['查看自定义字段'])
    await command(viewer,'查看自定义字段')
    assert.ok(await viewer.waitForSelector('[role=dialog][aria-label="自定义字段"]'))
    await viewer.click('[aria-label="关闭自定义字段"]')
    const savedDate=(await api(token,'/projects/'+project)).status_date
    await viewer.$eval(line,el=>el.focus())
    await viewer.keyboard.press('ArrowRight')
    await viewer.waitForFunction(sel=>document.querySelector(sel)?.dataset.date?.startsWith('2026-12-09'),{},marker)
    assert.equal((await api(token,'/projects/'+project)).status_date,savedDate)
    await viewer.$eval('.project-view-nav',el=>[...el.querySelectorAll('button')].find(b=>b.textContent==='列表').click())
    await viewer.waitForSelector('[data-list-task] [data-column=stage] select:disabled')
    assert.equal(await viewer.$('[aria-label="在打开中添加任务"]'),null)
    assert.ok(await viewer.$('[data-list-task] .list-assigned:disabled'))
    await viewer.select('[data-list-task="'+task+'"] .list-actions select','custom')
    const panel='[role=dialog][aria-label="自定义字段"]'
    await viewer.waitForSelector(panel)
    assert.ok((await viewer.$eval(panel,e=>e.textContent)).includes('0 台'))
    assert.equal(await viewer.$(panel+' input'),null)
    await viewerContext.close()

    const minuteProject=(await api(token,'/projects','POST',{name:'状态日期小时刻度 '+key,time_granularity:'hour',start_date:'2026-12-08T09:00',status_date:'2026-12-08T13:00',use_template:false},201)).id
    await api(token,'/tasks/'+minuteProject,'POST',{id:randomUUID(),name:'小时计划',task_code:'1',start_date:'2026-12-08T09:00',end_date:'2026-12-08T17:00',duration:480,auto_schedule:false},201)
    const minutePage=await browser.newPage()
    await minutePage.goto(new URL('/projects/'+minuteProject,url))
    await minutePage.waitForSelector(line)
    assert.equal(await minutePage.$eval(marker+' text',el=>el.textContent),'状态日期')
    assert.equal(await minutePage.$eval(line,el=>el.getAttribute('aria-valuetext')),'2026-12-08 13:00')
    assert.equal(await minutePage.$eval('[data-project-progress]',el=>el.textContent),'50%')
    await db.query('UPDATE projects SET status_date=NULL WHERE id=$1',[minuteProject])
    await minutePage.reload()
    await minutePage.waitForSelector('[data-task-row]')
    assert.equal(await minutePage.$(marker),null)
    assert.equal(await minutePage.$(line),null)
    await minutePage.close()
    await require('./check-task-list-ui.cjs')(browser,new URL('/projects/'+project,url).href,task)
    await require('./check-secondary-views-ui.cjs')(browser,new URL('/projects/'+project,url).href,name)
    await require('./check-project-guide-ui.cjs')(browser,new URL('/projects/'+project,url).href)
    const recipient=await browser.newPage()
    await recipient.goto(new URL(first.path,url).href)
    await recipient.waitForFunction(()=>document.body.textContent.includes('已失效'))
    const fresh=(await dir({action:'invite',emails:email,project})).links[0]
    await recipient.goto('about:blank')
    await recipient.goto(new URL(fresh.path,url).href)
    await recipient.waitForSelector('input[name=password]')
    await recipient.type('input[name=password]',password)
    await recipient.click('form button')
    await recipient.waitForFunction(project=>location.pathname==='/projects/'+project,{},project)

  }
  console.log(checked+' API requests passed, seat, access, credentials and resource assertions passed'+(browser?', Chrome flows passed':''))
}
run().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{
  if(browser)await browser.close()
  if(team){
    await db.query('UPDATE users SET last_team_id=$2 WHERE id=$1 AND last_team_id=$3',[rootId,original,team])
    await db.query('DELETE FROM projects WHERE team_id=$1',[team])
    await db.query('DELETE FROM team_resources WHERE team_id=$1',[team])
    await db.query('DELETE FROM teams WHERE id=$1',[team])
    await db.query('DELETE FROM users WHERE (username=$1 AND email=$2) OR (username=$3 AND email=$4)',[name,email,colleagueName,colleagueEmail])
  }
  await db.end()
})
