// Runs only with the isolated accounts from test-team-rights.cjs. Never creates a real invitation.
const {randomUUID}=require('node:crypto')
const assert=require('node:assert/strict')
const path=require('node:path'), fs=require('node:fs')

module.exports=async function assignments({db,api,url,token,limited,advanced,commenter,outsider,dir}) {
  const D='2026-12-', stamp=d=>D+String(d).padStart(2,'0')+'T00:00:00'
  const group=randomUUID(), own=randomUUID(), hidden=randomUUID(), waiting=randomUUID()
  const milestone=randomUUID(), hour=randomUUID()
  const create=async(name,hourly=false)=>(await api(token,'/projects','POST',{name,start_date:stamp(8),
    status_date:hourly?'2026-12-12T12:00:00':stamp(12),time_granularity:hourly?'hour':'day',progress_mode:'auto',use_template:false},201)).id
  const project=await create('城域网扩容 · 现场实施'), second=await create('数据中心 · 上线窗口',true)
  const day='/projects/'+project, projectTasks='/tasks/'+project, work=day+'/workspace'
  const endpoint=day+'/assigned-duration'
  const mine='/workspace/overview?view=mine&project='+project
  const ownTasks=actor=>api(actor.token,mine)
  const saved=async()=>Object.fromEntries((await api(token,projectTasks)).tasks.map(t=>[t.id,t]))
  const request=(actor,data,status=200)=>api(actor.token,endpoint,'POST',data,status)
  const grant=(actor,access,p=project)=>dir({action:'grant',project:p,members:[actor.user.id],access})
  await grant(limited,'limited');await grant(advanced,'advanced');await grant(commenter,'commenter')
  await grant(limited,'limited',second)
  const allocate=async(taskId,actors,p=project)=>{
    const route='/projects/'+p+'/workspace'
    return api(token,route,'PATCH',{revision:(await api(token,route)).revision,action:'people',taskId,
      people:actors.map(a=>({userId:a.user.id,hours:3}))})
  }
  const dates=(a,b)=>({start_date:stamp(a),end_date:stamp(b),duration:(b-a)*1440})
  for (const [i,t] of [
    {id:group,name:'网络割接',...dates(10,12)},
    {id:own,name:'设备到货与验收',...dates(10,12),parent_id:group},
    {id:hidden,name:'未分配的专属工作',...dates(12,15),assignee:limited.user.username},
    {id:waiting,name:'业务联调',...dates(9,11)},
    {id:milestone,name:'开通确认',...dates(13,13),is_milestone:true},
  ].entries()) await api(token,projectTasks,'POST',{...t,order_index:i+1,task_code:String(i+1),percent_done:22,auto_schedule:false},201)
  await api(token,'/tasks/'+second,'POST',{id:hour,name:'机房布线',start_date:'2026-12-12T10:00:00',
    end_date:'2026-12-12T14:00:00',duration:240,duration_unit:'hour',task_code:'1',percent_done:18,auto_schedule:false},201)
  await db.query('INSERT INTO dependencies(project_id,from_task_id,to_task_id,type,lag) VALUES($1,$2,$3,2,0)',[project,hidden,waiting])
  await allocate(own,[limited,advanced,commenter]);await allocate(waiting,[limited]);await allocate(milestone,[limited])
  await allocate(hour,[limited],second)
  const data=await ownTasks(limited)
  assert.deepEqual(data.tasks.map(t=>t.id),[own,waiting,milestone])
  assert.deepEqual(data.tasks.map(t=>t.outline),['1','2','3'],'limited WBS must be computed from assigned tasks')
  assert.equal((await ownTasks(advanced)).tasks[0].outline,'1.1','ordinary WBS computed before filters')
  assert.deepEqual(data.projects[0].task_meta[waiting].waitingFor,['前置任务'])
  assert.deepEqual((await api(limited.token,work)).taskMeta[waiting].waitingFor,['前置任务'])
  assert.ok(!JSON.stringify(data).includes(hidden))
  assert.ok(!JSON.stringify(data).includes('未分配的专属工作'))
  const basis=(t,amount)=>JSON.stringify([t.name,t.start_date,t.end_date,t.duration,false,'day',String(amount),D+'12'])
  const card=async actor=>(await api(actor,'/projects')).find(p=>p.id===project)
  assert.equal((await card(limited.token)).progress,50,'a hidden predecessor must hold back the user card')
  assert.equal((await card(token)).progress,29,'automatic progress must not close an overdue blocked task')
  const dbBefore=await saved()
  const body={taskId:own,basis:basis(dbBefore[own],2),value:'4'}
  for (const actor of [limited,advanced]) {
    await request(actor,{...body,taskId:hidden},403)
    await request(actor,{...body,taskId:hour},403)
    await request(actor,{...body,percent_done:100},400)
    await request(actor,{...body,end_date:stamp(29)},400)
  }
  await request(commenter,body,403);await request(outsider,body,404)
  await request(limited,{...body,taskId:milestone,basis:basis(dbBefore[milestone],0)},409)
  await request(limited,{...body,value:'2.1'},409)
  const preview=await request(limited,body)
  assert.equal(preview.start,stamp(10));assert.equal(preview.end,stamp(14));assert.equal(preview.percent,50)
  assert.deepEqual(await saved(),dbBefore,'preview is read only')
  assert.ok(!JSON.stringify(preview).includes(hidden))
  await request(advanced,{...body,confirmation:preview.confirmation},409)
  await request(limited,{...body,confirmation:preview.confirmation,value:'5'},409)
  await allocate(own,[advanced,commenter])
  await request(limited,{...body,confirmation:preview.confirmation},403)
  assert.ok(!(await ownTasks(limited)).tasks.some(t=>t.id===own))
  await allocate(own,[advanced,limited,commenter])
  const valid=await request(limited,body)
  await request(limited,{...body,confirmation:valid.confirmation,reason:'现场验收增加两天'})
  const dbAfter=await saved()
  assert.equal(dbAfter[own].duration,5760)
  assert.equal((await card(limited.token)).progress,33)
  assert.equal(dbAfter[own].end_date,stamp(14));assert.equal(dbAfter[group].end_date,stamp(14))
  assert.equal(dbAfter[own].percent_done,dbBefore[own].percent_done)
  assert.deepEqual(dbAfter[hidden],dbBefore[hidden])
  assert.deepEqual(dbAfter[waiting],dbBefore[waiting])
  const audit=await db.query("SELECT old_value,new_value,reason FROM task_change_log WHERE task_id=$1 AND changed_by=$2 AND field='duration'",[own,limited.user.id])
  assert.deepEqual(audit.rows.map(t=>[t.old_value,t.new_value]),[['2880','5760']])
  assert.match(audit.rows[0].reason,/现场验收增加两天/)
  assert.ok((await db.query("SELECT 1 FROM task_lifecycle WHERE task_id=$1 AND created_by=$2 AND field_name='end_date'",[own,limited.user.id])).rowCount>0)
  await request(limited,{...body,confirmation:valid.confirmation},409)
  const back={...body,value:'2',basis:basis(dbAfter[own],4)}
  const beforeMode=await request(advanced,back)
  await api(token,day,'PUT',{progress_mode:'manual'})
  await request(advanced,{...back,confirmation:beforeMode.confirmation},409)
  await api(token,day,'PUT',{progress_mode:'auto'})
  const confirmed=await request(advanced,back)
  await request(advanced,{...back,confirmation:confirmed.confirmation})
  assert.equal((await saved())[own].end_date,stamp(12))
  assert.equal((await api(token,day)).status_date.slice(0,10),D+'12')
  console.log('PASS personal duration: scoped identities, hidden gates, day and hour assignments, preview, concurrency, role changes, cutoff and audit trail')
  if (!process.argv.includes('--browser')) return
  await verifyUI({url,api,limited,advanced,commenter,day,project,second,own,milestone,waiting,hour,hidden,saved,allocate,stamp})
}

async function verifyUI({url,api,limited,advanced,commenter,day,project,second,own,milestone,waiting,hour,hidden,saved,allocate,stamp}) {
  const browser=await require('puppeteer').launch({headless:true,args:['--no-sandbox']})
  const errors=[]
  const out=process.env.TEAM_PREVIEW_DIR
  if(out)fs.mkdirSync(out,{recursive:true,mode:0o700})
  let current
  async function open(actor,route,width=1440) {
    const context=await browser.createBrowserContext()
    const page=current=await context.newPage()
    await page.setViewport({width,height:width===1440?900:844})
    await page.setCookie({name:'token',value:actor.token,url:url.origin})
    page.on('pageerror',e=>errors.push(e.message.slice(0,130)))
    page.on('response',r=>{if(r.status()>=400&&new URL(r.url()).pathname.startsWith('/api/'))errors.push([r.status(),new URL(r.url()).pathname])})
    page.setDefaultTimeout(16000)
    await page.goto(new URL(route,url).href,{waitUntil:'domcontentloaded'})
    return page
  }
  const close=p=>p.browserContext().close()
  const shot=async(page,name)=>{
    if(!out)return
    await page.evaluate(()=>document.fonts.ready)
    await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
    await page.screenshot({path:path.join(out,name+'.png')})
  }
  const row=id=>'[data-register-task="'+id+'"]'
  const modal='.assigned-duration[open]',submit=modal+' button[type=submit]'
  async function preview(page,quantity,newEnd,percent) {
    const field=modal+' input[type=number]'
    await page.waitForSelector(field,{visible:true})
    await page.click(field,{clickCount:3})
    await page.keyboard.type(quantity)
    await page.click(submit)
    await page.waitForSelector('.duration-preview',{visible:true})
    const summary=await page.$eval('.duration-preview',e=>e.innerText)
    assert.ok(summary.includes(newEnd),summary)
    assert.ok(summary.includes(percent+'%'),summary)
  }
  async function confirm(page) {
    await page.click(submit)
    await page.waitForSelector(modal,{hidden:true})
  }
  async function fits(page,selectors) {
    const bad=await page.$$eval(selectors,nodes=>nodes.filter(n=>{
      const box=n.getBoundingClientRect()
      return box.width>0&&(box.x<-.9||box.right>innerWidth+.9||n.scrollWidth>n.clientWidth+2)
    }).map(n=>[n.tagName,n.className,n.scrollWidth,n.clientWidth]))
    assert.deepEqual(bad,[])
  }
  try {
    const register=await open(limited,'/dashboard?view=mine')
    await register.waitForSelector(row(own))
    assert.ok(await register.$(row(hour)))
    assert.equal(await register.$(row(hidden)),null)
    assert.equal(await register.$(row(milestone)+' .duration-trigger'),null)
    assert.ok((await register.$eval(row(waiting),e=>e.innerText)).includes('等待前置'))
    const notices='.assignment-updates'
    assert.equal(await register.$$eval(notices+' a',a=>a.length),1)
    await register.click(notices+' button[aria-expanded=false]')
    assert.ok(await register.$$eval(notices+' a',a=>a.length>1))
    await register.click(notices+' button[aria-expanded=true]')
    await shot(register,'assignments')
    await register.type('.task-register input[aria-label="搜索任务"]','搜索不到的任务')
    const emptyResults='.task-register .project-gallery-empty'
    await register.waitForSelector(emptyResults,{visible:true})
    assert.match(await register.$eval(emptyResults,e=>e.innerText),/没有符合条件的任务/)
    await register.click(emptyResults+' button')
    await register.waitForSelector(row(own))
    assert.equal(await register.$eval('.task-register input[aria-label="搜索任务"]',e=>e.value),'')
    await register.select('[aria-label=任务分组]','wbs')
    assert.ok((await register.$eval(row(own)+' .register-title',n=>n.innerText)).includes('1 '))
    await register.select('[aria-label=任务状态]','incomplete')
    await register.waitForSelector(row(own),{hidden:true})
    assert.ok(await register.$(row(waiting)))
    await register.click('[aria-label=完成情况] button:first-child')
    await register.waitForSelector(row(own))
    await register.select('[aria-label=任务分组]','project')
    for(const width of [320,390]){
      await register.setViewport({width,height:844})
      await register.waitForFunction(()=>document.documentElement.scrollWidth<=innerWidth+1)
      await register.$eval(row(own),n=>n.scrollIntoView({block:'center'}))
      await fits(register,'.task-register,.register-heading,.task-register .load-table-scroll,.task-register table,[data-register-task],.duration-trigger')
    }
    await shot(register,'assignments-phone')
    await register.click(row(own)+' .duration-trigger')
    await preview(register,'4','2026-12-14',50)
    await fits(register,modal+',.duration-preview')
    await shot(register,'duration-phone')
    await register.keyboard.press('Escape')
    await register.waitForSelector(modal,{hidden:true})
    assert.equal((await saved())[own].duration,2880)
    await register.click(row(hour)+' .duration-trigger')
    await preview(register,'2','2026-12-12 12:00',100)
    await confirm(register)
    await register.waitForFunction(s=>document.querySelector(s)?.innerText.includes('2 小时')&&document.querySelector(s)?.innerText.includes('100%'),{},row(hour))
    assert.equal((await api(limited.token,'/tasks/'+second)).tasks[0].duration,120)
    await close(register)
    const member=await open(limited,day+'?task='+own)
    await member.waitForSelector('.assigned-switch:enabled')
    const name=id=>'[data-task-row="'+id+'"] [data-col=name]'
    await member.click('.project-guide-entry button')
    await member.waitForSelector('.project-guide-cards')
    assert.equal(await member.$('.critical-guide'),null)
    await member.click('.project-guide-cards button:last-child')
    await member.waitForSelector('.task-participation .project-guide-highlight')
    assert.match(await member.$eval('.project-guide h3',e=>e.textContent),/分配给我的任务/)
    await member.click('.project-guide .guide-primary')
    await member.waitForSelector('.task-participation .join-task.project-guide-highlight')
    await member.click('.project-guide .guide-primary')
    const instructions=await member.$eval('.project-guide p',e=>e.innerText)
    assert.match(instructions,/校正计划工期.*预览调整.*确认并保存工期.*状态日期保持不变/)
    assert.doesNotMatch(instructions,/保存进度/)
    await shot(member,'duration-guide')
    await member.keyboard.press('Escape')
    await member.waitForSelector('.project-guide',{hidden:true})
    await member.waitForSelector(name(own))
    await member.click(name(own),{clickCount:2})
    await member.waitForSelector('.choose-task select')
    assert.equal(await member.$eval('.choose-task select',e=>e.value),own)
    await member.click('[aria-label="关闭任务协作"]')
    await member.click(name(waiting))
    await member.keyboard.down('Shift');await member.keyboard.press('Enter');await member.keyboard.up('Shift')
    await member.waitForSelector('.choose-task select')
    assert.equal(await member.$eval('.choose-task select',e=>e.value),waiting)
    await member.click('[aria-label="关闭任务协作"]')
    await member.click(name(own))
    await member.click('.assigned-switch')
    await member.waitForSelector('.choose-task select')
    assert.equal(await member.$$eval('.choose-task option',options=>options.length),3)
    assert.equal(await member.$eval('.choose-task select',e=>e.value),own)
    await shot(member,'member-panel')
    await member.click('.duration-open')
    await preview(member,'4','2026-12-14',50)
    await member.type(modal+' input[type=text]','现场工期核对')
    await shot(member,'duration')
    await confirm(member)
    assert.equal((await saved())[own].end_date,stamp(14))
    await member.waitForFunction(()=>document.querySelector('[data-state=synced]'),{timeout:20000})
    await member.waitForSelector('.assigned-switch:enabled')
    await member.click('.assigned-switch')
    await member.waitForFunction(()=>document.querySelector('.progress-entry-title')?.innerText.includes('50%'))
    assert.ok((await member.$eval('.assignment-duration',n=>n.innerText)).includes('4 天'))
    await member.select('.choose-task select',milestone)
    assert.equal(await member.$('.duration-open'),null)
    await member.select('.choose-task select',waiting)
    assert.ok((await member.$eval('.progress-entry',n=>n.innerText)).includes('前置任务'))
    await member.click('.locate-assignment')
    await member.waitForSelector('.task-participant-dialog',{hidden:true})
    assert.ok(!await member.evaluate(id=>document.body.innerHTML.includes(id),hidden))
    await close(member)
    const restricted=await open(commenter,'/dashboard?view=mine')
    await restricted.waitForSelector(row(own))
    assert.equal(await restricted.$(row(own)+' .duration-trigger'),null)
    await close(restricted)
    const advancedView=await open(advanced,day+'?task='+hidden)
    await advancedView.waitForSelector('.task-participation>.join-task:enabled')
    await advancedView.click('.workspace-filter>button')
    await advancedView.waitForSelector('.workspace-filter-panel')
    const mineOnly=await advancedView.waitForFunction(()=>[...document.querySelectorAll('.workspace-filter-panel label')].find(l=>l.textContent.includes('只看分配给我'))?.querySelector('input'))
    await mineOnly.asElement().click()
    await advancedView.waitForSelector(name(hidden),{hidden:true})
    assert.ok(await advancedView.$(name(own)))
    await shot(advancedView,'assignment-filter')
    await mineOnly.asElement().click()
    await advancedView.keyboard.press('Escape')
    await advancedView.waitForSelector(name(hidden))
    await advancedView.click('.task-participation>.join-task')
    await advancedView.waitForSelector('.choose-task select')
    await advancedView.select('.choose-task select',hidden)
    assert.equal(await advancedView.$('.duration-open'),null)
    await advancedView.click('[aria-label="关闭任务协作"]')
    await advancedView.click('.assigned-switch')
    await advancedView.waitForSelector('.duration-open')
    assert.deepEqual(await advancedView.$$eval('.choose-task option',rows=>rows.map(n=>n.value)),[own])
    await advancedView.click('[aria-label="关闭任务协作"]')
    await allocate(waiting,[limited,advanced])
    await advancedView.evaluate(()=>window.dispatchEvent(new Event('focus')))
    await advancedView.waitForFunction(()=>document.querySelector('.assigned-switch')?.innerText.includes('2 项'))
    const listTab=await advancedView.waitForFunction(()=>[...document.querySelectorAll('.project-view-nav button')].find(b=>b.innerText.trim()==='列表'))
    await listTab.asElement().click()
    const link='[data-list-task="'+own+'"] .list-task-name'
    await advancedView.waitForSelector(link)
    await advancedView.click(link)
    await advancedView.waitForSelector('.open-assignment')
    await advancedView.click('.open-assignment')
    await advancedView.waitForSelector('.duration-open')
    assert.equal(await advancedView.$eval('.choose-task select',e=>e.value),own)
    await close(advancedView)
    assert.deepEqual(errors,[])
    console.log('PASS real browser: desktop and mobile assignments, hour and day edits, progress refresh, Escape, role gates and live reassignments')
  } catch(error) {
    if(current&&!current.isClosed()){
      console.error('UI scope',await current.evaluate(()=>[location.pathname,document.querySelector('[role=alert]')?.innerText,document.querySelector('.assignment-duration')?.innerText,document.querySelector('.task-register')?.innerText?.slice(0,240)]),errors)
      await shot(current,'duration-failure')
    }
    throw error
  } finally { await browser.close() }
}
