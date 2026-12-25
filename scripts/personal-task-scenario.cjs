// Uses only the temporary team and loopback test database in test-team-rights.cjs.
const assert = require('node:assert/strict')
const {randomUUID} = require('node:crypto')

module.exports = async function personalTaskScenario({db,api,url,token,limited,advanced,commenter,editor,outsider,dir}) {
  const create = async (name,mode) => (await api(token,'/projects','POST',{
    name, start_date:'2026-12-01', status_date:'2026-12-10', time_granularity:'day',
    progress_mode:mode, use_template:false,
  },201)).id
  const project = await create('传输网改造 · 现场施工','auto')
  const empty = await create('新站点 · 现场核查','manual')
  const viewOnly = await create('只读参考计划','manual')
  const route = '/projects/'+project
  const workspace = route+'/workspace'
  const taskPath = '/tasks/'+project
  const grant = (p,actor,access) => dir({action:'grant',project:p,members:[actor.user.id],access})
  await grant(project,limited,'limited')
  await grant(project,advanced,'advanced')
  await grant(project,commenter,'commenter')
  await grant(project,editor,'editor')
  await grant(empty,limited,'limited')
  await grant(viewOnly,limited,'view')
  const settings = {
    calendar:{weekdays:[1,2,3,4,5],startHour:9,endHour:18,breakStart:12,breakEnd:13,exceptions:[]},
    durationStep:'week',autoSchedule:true,autoBudget:true,progressWeight:'duration',workloadMode:'both',resourceCalendar:false,
  }
  await db.query('UPDATE projects SET project_settings=$2::jsonb WHERE id=$1',[project,JSON.stringify(settings)])
  const existing = randomUUID()
  await api(token,taskPath,'POST',{id:existing,task_code:'T-103',name:'设备安装',order_index:7,
    start_date:'2026-12-15T00:00:00',end_date:'2026-12-16T00:00:00',duration:1440,auto_schedule:false},201)
  const work = () => api(token,workspace)
  await api(token,workspace,'PATCH',{action:'people',revision:(await work()).revision,taskId:existing,
    people:[{userId:editor.user.id,hours:4}]})
  const mine = (actor,p=project) => api(actor.token,'/workspace/overview?view=mine&project='+p)
  const submit = (actor,data,status=200,p=project) => api(actor.token,'/projects/'+p+'/personal-tasks','POST',data,status)
  const saved = () => api(token,taskPath+'?save_state=1')
  const before = await saved(), beforeWork = await work()
  const data = {requestId:randomUUID(),name:'核查上联端口',start:'2026-12-16T11:00',hours:4,
    expectedEnd:'2026-12-16T16:00:00',note:'确认配线架端口号'}
  for (const [actor,p,canCreate] of [[limited,empty,true],[limited,project,true],[limited,viewOnly,false],
      [advanced,project,true],[editor,project,true],[commenter,project,false]]) {
    const register = await mine(actor,p)
    assert.equal(register.projects[0].can_create_personal_task,canCreate)
    if (actor===limited) assert.deepEqual(register.tasks,[])
  }
  await submit(commenter,data,403)
  await submit(outsider,data,404)
  await submit(limited,data,403,viewOnly)
  await api(limited.token,taskPath,'POST',{name:'不得绕过分配'},403)
  for (const patch of [{userId:editor.user.id},{parent_id:existing},{assignee:editor.user.username},
    {people:[]},{percent_done:100},{hours:0},{hours:1.5},{hours:'2'},{hours:1e12},{name:' '},
    {start:'2026-12-16T11:30'},{start:'2026-02-30T11:00'},{note:'字'.repeat(2001)},{requestId:'invalid'}])
    await submit(limited,{...data,...patch},400)
  await submit(limited,{...data,expectedEnd:'2026-12-16T15:00:00'},409)
  await submit(limited,{...data,requestId:existing},409)
  assert.deepEqual(await saved(),before)
  assert.deepEqual(await work(),beforeWork)
  const added = await Promise.all([submit(limited,data),submit(limited,data)])
  assert.deepEqual(added[0],{id:data.requestId,projectId:project,name:data.name})
  assert.deepEqual(added[1],added[0])
  await submit(limited,{...data,name:'重复请求不能改名'},409)
  await submit(advanced,data,409)
  const after = await saved(), state = await work()
  assert.notEqual(after.revision,before.revision)
  assert.deepEqual(after.tasks.slice(0,-1),before.tasks)
  for (const key of ['dependencies','statusDate','progressMode','planBaseline','projectSettings']) assert.deepEqual(after[key],before[key])
  const task = after.tasks.at(-1)
  assert.equal(task.id,data.requestId)
  assert.equal(task.task_code,'104')
  assert.equal(task.order_index,8)
  assert.equal(task.note,data.note)
  assert.equal(task.start_date,data.start+':00')
  assert.equal(task.end_date,data.expectedEnd)
  assert.equal(task.duration,300,'four working hours plus a lunch break')
  assert.equal(task.auto_schedule,false)
  assert.equal(task.parent_id,null)
  assert.equal(state.revision,beforeWork.revision+1)
  assert.deepEqual(state.taskMeta[existing],beforeWork.taskMeta[existing])
  const people = state.taskMeta[task.id].people
  assert.deepEqual(people.map(p=>[p.userId,p.hours,p.unestimated]),[[limited.user.id,0,true]])
  const personal = await mine(limited)
  assert.deepEqual(personal.tasks.map(t=>t.id),[task.id])
  assert.deepEqual(personal.notices.map(n=>n.task_id),[task.id])
  assert.deepEqual((await mine(advanced)).tasks,[])
  assert.equal((await db.query("SELECT 1 FROM task_lifecycle WHERE task_id=$1 AND created_by=$2 AND event_type='created'",[task.id,limited.user.id])).rowCount,1)
  assert.equal((await db.query("SELECT 1 FROM workspace_entries WHERE task_id=$1 AND kind='time'",[task.id])).rowCount,0)
  await api(limited.token,workspace,'PATCH',{action:'people',revision:state.revision,taskId:task.id,
    people:[{userId:advanced.user.id,hours:1}]},403)
  const parallel = [advanced,editor].map((actor,i)=>submit(actor,{...data,requestId:randomUUID(),name:['核对光功率','核对现场照片'][i]}))
  const ids = (await Promise.all(parallel)).map(t=>t.id)
  const concurrent = await saved()
  assert.deepEqual(concurrent.tasks.slice(-2).map(t=>t.task_code),['105','106'])
  assert.deepEqual(concurrent.tasks.slice(-2).map(t=>t.order_index),[9,10])
  assert.deepEqual((await mine(advanced)).tasks.map(t=>t.id),[ids[0]])
  assert.deepEqual((await mine(editor)).tasks.map(t=>t.id),[existing,ids[1]])
  await grant(project,limited,'commenter')
  await submit(limited,{...data,requestId:randomUUID()},403)
  assert.equal((await mine(limited)).projects[0].can_create_personal_task,false)
  await grant(project,limited,'limited')
  console.log('PASS personal task API: zero assignments, grants, calendar, retry, concurrent appends, audit and unchanged team plan')
  if (process.argv.includes('--browser')) await verifyUI({api,url,token,limited,commenter,project,viewOnly,empty,task,mine,existing})
}

async function verifyUI({api,url,token,limited,commenter,project,viewOnly,empty,task,mine,existing}) {
  const out = process.env.TEAM_PREVIEW_DIR
  const browser = await require('puppeteer').launch({headless:true,args:['--no-sandbox']})
  const errors = []
  let page
  const open = async (actor,route) => {
    if (page) await page.browserContext().close()
    const ctx = await browser.createBrowserContext()
    page = await ctx.newPage()
    await page.setViewport({width:1440,height:900})
    page.setDefaultTimeout(16000)
    page.on('pageerror',e=>errors.push(e.message.slice(0,150)))
    page.on('response',r=>{if (r.status()>=400 && new URL(r.url()).pathname.startsWith('/api/')) errors.push([r.status(),new URL(r.url()).pathname])})
    await page.setCookie({name:'token',value:actor,url:url.origin})
    await page.goto(new URL(route,url).href,{waitUntil:'domcontentloaded'})
  }
  const shot = async name => {
    if (!out) return
    await page.evaluate(()=>document.fonts.ready)
    await page.screenshot({path:require('node:path').join(out,name+'.png')})
  }
  const text = selector => page.$eval(selector,e=>e.innerText)
  const value = selector => page.$eval(selector,e=>e.value)
  const fill = async (selector,amount) => {
    await page.click(selector,{clickCount:3})
    await page.keyboard.press('Backspace')
    await page.keyboard.type(String(amount))
  }
  const fits = async selector => {
    const issues = await page.$$eval(selector,nodes=>nodes.filter(n=>{
      const box=n.getBoundingClientRect()
      return box.width && (box.left<-.9 || box.right>innerWidth+.9 || n.scrollWidth>n.clientWidth+2)
    }).map(n=>[n.className,n.scrollWidth,n.clientWidth]))
    assert.deepEqual(issues,[],selector)
  }
  const add = '.personal-task-add:enabled'
  const form = '.personal-task-dialog[open]'
  const unit = form+' select[name=durationUnit]'
  const amount = form+' input[name=duration]'
  const submit = form+' [type=submit]'
  const conversion = form+' .duration-conversion'
  const row = id => '[data-register-task="'+id+'"]'
  const cell = id => '[data-task-cell="'+id+'"][data-col=duration]'
  const begin = async () => {
    await page.waitForSelector(add,{visible:true})
    await page.click(add)
    await page.waitForSelector(form,{visible:true})
    assert.equal(await page.$eval(submit,e=>e.disabled),true)
  }
  const details = async (name,date,time) => {
    await page.type(form+' [name=name]',name)
    await page.$eval(form+' [name=date]',(el,date)=>{
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,date)
      el.dispatchEvent(new Event('input',{bubbles:true}))
    },date)
    await page.select(form+' [name=time]',time)
    await page.type(form+' [name=note]','拍照并记录核查结果')
    assert.equal(await value(unit),'day')
    assert.equal(await value(amount),'1')
  }
  const save = async (p,hours) => {
    const response = page.waitForResponse(r=>r.url().endsWith('/projects/'+p+'/personal-tasks') && r.request().method()==='POST')
    await page.click(submit)
    const res = await response
    assert.equal(res.status(),200)
    assert.equal(JSON.parse(res.request().postData()).hours,hours)
    const created = (await res.json()).value
    await page.waitForSelector(form,{hidden:true})
    return created
  }
  const showDuration = async id => {
    if (await page.$(cell(id))) return
    await page.click('[aria-label="添加或隐藏任务列"]')
    const box = await page.waitForFunction(()=>[...document.querySelectorAll('.task-column-menu label')]
      .find(label=>label.textContent.trim()==='持续时间')?.querySelector('input'))
    if (!await box.evaluate(e=>e.checked)) await box.asElement().click()
    await page.click('[aria-label="关闭任务显示列"]')
    await page.waitForSelector(cell(id))
  }
  try {
    await open(limited.token,'/projects/'+empty)
    await page.waitForSelector(add)
    assert.match(await text('.task-participation'),/暂未分配任务/)
    await begin()
    await details('核查现场电源','2026-12-24','09:00')
    await fill(amount,'2')
    assert.match(await text(conversion),/48 小时/)
    assert.match(await text(form+' .personal-task-summary'),/2026-12-26 09:00/)
    await page.select(unit,'hour')
    assert.equal(await value(amount),'48')
    await fill(amount,'1.5')
    assert.equal(await page.$eval(submit,n=>n.disabled),true)
    await fill(amount,'3')
    await page.select(unit,'day')
    assert.equal(await value(amount),'0.125')
    await page.select(unit,'hour')
    assert.equal(await value(amount),'3')
    assert.match(await text(form+' .personal-task-summary'),/2026-12-24 12:00/)
    await shot('personal-project-form')
    const first = await save(empty,3)
    await page.waitForSelector('[data-task-row="'+first.id+'"][aria-selected=true]')
    assert.match(await text('.assigned-switch'),/1 项/)
    await showDuration(first.id)
    assert.match(await text(cell(first.id)),/3小时/)
    await shot('personal-project-created')
    await page.click('.task-participation>.join-task')
    await page.waitForSelector('.choose-task select')
    assert.equal(await value('.choose-task select'),first.id)
    assert.match(await text('.task-participant-dialog'),/保存进度/)
    await page.keyboard.press('Escape')
    const personal = (await mine(limited,empty)).tasks
    assert.deepEqual(personal.map(t=>[t.id,t.duration]),[[first.id,180]])
    for (const width of [390,320]) {
      await page.setViewport({width,height:844})
      await fits('.task-participation,.task-participation .personal-task-add,.task-participation>.join-task')
      await begin()
      await fits(form+','+form+' fieldset,'+form+' .duration-controls')
      if (width===390) await shot('personal-project-mobile')
      await page.keyboard.press('Escape')
      await page.waitForSelector(form,{hidden:true})
    }
    assert.equal((await mine(limited,empty)).tasks.length,1)
    await open(limited.token,'/dashboard?view=mine')
    await page.waitForSelector(row(first.id))
    assert.match(await text(row(task.id)),/4 小时/)
    await page.type('input[aria-label=搜索任务]','没有匹配的项')
    await begin()
    const chooser = form+' select[name=project]'
    assert.equal(await value(chooser),'')
    assert.equal(await page.$(chooser+' option[value="'+viewOnly+'"]'),null)
    await page.select(chooser,project)
    await details('复核配线架编号','2026-12-18','09:00')
    await fill(amount,'2')
    assert.match(await text(conversion),/16 小时/)
    assert.match(await text(form+' .personal-task-summary'),/2026-12-21 18:00/)
    await page.select(chooser,empty)
    assert.match(await text(conversion),/48 小时/)
    await page.select(chooser,project)
    await shot('personal-mine-form')
    const second = await save(project,16)
    await page.waitForSelector(row(second.id)+'[data-created]')
    assert.equal(await value('input[aria-label=搜索任务]'),'')
    assert.match(await text(row(second.id)),/16 小时/)
    assert.equal(await page.$eval('.personal-task-created a',a=>a.getAttribute('href')),'/projects/'+project+'?task='+second.id)
    await shot('personal-mine-created')
    const filter = '.team-overview>.resource-tools label select'
    await page.select(filter,viewOnly)
    await page.waitForSelector('.task-register .project-gallery-empty')
    assert.equal(await page.$(add),null)
    await page.select(filter,project)
    await page.waitForSelector(row(task.id))
    await page.setViewport({width:390,height:844})
    await begin()
    assert.equal(await page.$(chooser),null)
    await details('检查机柜标识','2026-12-19','10:00')
    await fill(amount,'0.5')
    assert.match(await text(conversion),/4 小时/)
    assert.match(await text(form+' .personal-task-summary'),/顺延至 2026-12-21 09:00 开始.*2026-12-21 14:00/s)
    await fits(form+','+form+' fieldset,'+form+' .duration-controls')
    await shot('personal-mine-mobile')
    const third = await save(project,4)
    await page.waitForSelector(row(third.id))
    await page.reload({waitUntil:'domcontentloaded'})
    await page.waitForSelector(row(third.id))
    assert.match(await text(row(third.id)),/4 小时/)
    await open(commenter.token,'/projects/'+project)
    await page.waitForSelector('.task-participation>.join-task:enabled')
    assert.equal(await page.$('.personal-task-add'),null)
    await open(limited.token,'/projects/'+viewOnly)
    await page.waitForSelector('.gantt-task-grid')
    assert.equal(await page.$('.personal-task-add'),null)
    await open(limited.token,'/projects/'+project)
    await page.waitForSelector('[data-task-row="'+second.id+'"]')
    await showDuration(second.id)
    assert.equal(await text(cell(second.id)),'16小时')
    await page.click(cell(second.id),{clickCount:2})
    await page.waitForSelector('.duration-open')
    await page.click('.duration-open')
    const adjust = '.assigned-duration[open]'
    await page.waitForSelector(adjust+' [name=durationUnit]')
    assert.equal(await value(adjust+' [name=durationUnit]'),'day')
    assert.equal(await value(adjust+' [name=duration]'),'2')
    await page.select(adjust+' [name=durationUnit]','hour')
    assert.equal(await value(adjust+' [name=duration]'),'16')
    await fill(adjust+' [name=duration]','3')
    await page.click(adjust+' button[type=submit]')
    await page.waitForSelector('.duration-preview')
    assert.match(await text('.duration-preview'),/2026-12-18 12:00/)
    await page.click(adjust+' button[type=submit]')
    await page.waitForSelector(adjust,{hidden:true})
    await page.waitForFunction(s=>document.querySelector(s)?.innerText==='3小时',{},cell(second.id))
    assert.equal((await api(token,'/tasks/'+project)).tasks.find(t=>t.id===second.id).duration,180)
    await open(token,'/projects/'+empty)
    await page.waitForSelector('[data-task-row="'+first.id+'"]')
    await showDuration(first.id)
    const dur = cell(first.id)
    const gridInput = dur+' input'
    await page.click(dur,{clickCount:2})
    await page.waitForSelector(gridInput)
    assert.equal(await value(dur+' select'),'hour')
    assert.equal(await value(gridInput),'3')
    await page.focus(dur+' select')
    await page.select(dur+' select','day')
    assert.equal(await value(gridInput),'0.125')
    await fill(gridInput,'2')
    await page.keyboard.press('Enter')
    await page.waitForFunction(s=>document.querySelector(s)?.innerText==='48小时',{},dur)
    const commit = async expected => {
      await page.click('[data-action=save-plan]:enabled')
      const review = '[role=dialog][aria-label="变更审核"]'
      await page.waitForSelector(review)
      const content = (await text(review)).replace(/\s+/g,'')
      assert.ok(content.includes(expected),content)
      const button = await page.waitForFunction(s=>[...document.querySelectorAll(s+' button')].find(b=>b.textContent.trim()==='确认并保存'&&!b.disabled),{},review)
      await button.asElement().click()
      await page.waitForFunction(()=>{const s=document.querySelector('[data-action=save-plan]');return s?.disabled&&!s.textContent.includes('保存中')})
      await page.reload({waitUntil:'domcontentloaded'})
      await page.waitForSelector(dur)
    }
    await commit('3小时→48小时')
    assert.equal(await text(dur),'48小时')
    assert.equal((await mine(limited,empty)).tasks[0].end_date,'2026-12-26T09:00:00')
    await page.click('[data-task-cell="'+first.id+'"][data-col=name]')
    await page.click('button[title="编辑任务"]')
    await page.waitForSelector('#task-duration')
    const detail = '.detail-duration'
    assert.equal(await value(detail+' select'),'day')
    assert.equal(await value('#task-duration'),'2')
    await page.select(detail+' select','hour')
    assert.equal(await value('#task-duration'),'48')
    await fill('#task-duration','5')
    await shot('personal-task-details')
    const saveDetail = await page.waitForFunction(()=>[...document.querySelectorAll('.task-editor button')].find(b=>b.textContent.trim()==='保存'&&!b.disabled))
    await saveDetail.asElement().click()
    await page.waitForSelector('#task-duration',{hidden:true})
    await page.waitForFunction(s=>document.querySelector(s)?.innerText==='5小时',{},dur)
    await commit('48小时→5小时')
    assert.equal(await text(dur),'5小时')
    const final = (await mine(limited,empty)).tasks[0]
    assert.deepEqual([final.id,final.duration,final.start_date,final.end_date],
      [first.id,300,'2026-12-24T09:00:00','2026-12-24T14:00:00'])
    // Typing 16 one digit at a time must keep a day plan's original midnight
    // anchor even though the one-hour preview starts at the first work shift.
    await open(token,'/projects/'+project)
    const nameCell = '[data-task-cell="'+existing+'"][data-col=name]'
    await page.waitForSelector(nameCell)
    await page.click(nameCell)
    await page.click('button[title="编辑任务"]')
    await page.waitForSelector('#task-duration')
    assert.equal(await value(detail+' select'),'week')
    await page.select(detail+' select','hour')
    assert.equal(await value('#task-duration'),'8')
    await fill('#task-duration','1')
    await page.waitForFunction(()=>document.querySelector('.detail-start input')?.value==='2026-12-15 09:00')
    await page.keyboard.type('6')
    await page.waitForFunction(()=>document.querySelector('.detail-end input')?.value==='2026-12-17')
    assert.equal(await value('.detail-start input'),'2026-12-15')
    assert.equal(await value('#task-duration'),'16')
    await page.select(detail+' select','day')
    assert.equal(await value('#task-duration'),'2')
    assert.deepEqual(errors,[])
    console.log('PASS personal task browser: empty Gantt, project selection, role gates, days and hours, shifts, filters, mobile, correction, editor grid and task detail save/reload')
  } catch (error) {
    if (page && !page.isClosed()) {
      console.error('Personal task UI',errors,await page.evaluate(()=>[location.pathname,document.querySelector('[role=alert]')?.innerText,document.body.innerText.slice(0,520)]))
      await shot('personal-failure')
    }
    throw error
  } finally { await browser.close() }
}
