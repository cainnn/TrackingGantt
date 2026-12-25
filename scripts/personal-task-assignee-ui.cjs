const assert=require('node:assert/strict')
const path=require('node:path')

module.exports=async function verifyAssigneeUI({api,url,limited,editor,commenter,project,anchor,password,addressee,key,mine,getMeta,invitation}) {
  const browser=await require('puppeteer').launch({headless:true,args:['--no-sandbox']})
  const errors=[],submits=[]
  let page
  const home='/projects/'+project,dialog='.personal-task-dialog[open]',minePath='/dashboard?view=mine'
  const trigger=dialog+' .personal-assignee-trigger',search=dialog+' [role=combobox]'
  const option=dialog+' [role=option]',add='.task-register>.personal-task-add',chooser=dialog+' [name=project]'
  const inviteName=dialog+' [name=inviteName]',emailBox=dialog+' [name=inviteEmail]'
  const email=addressee('browser-assignee'),recipient='现场负责人'+key
  const view=async(actor,route,width=1440)=>{
    if(page)await page.browserContext().close()
    const context=await browser.createBrowserContext()
    page=await context.newPage()
    page.setDefaultTimeout(12000)
    page.on('pageerror',e=>errors.push(e.message.slice(0,100)))
    page.on('response',r=>{
      const p=new URL(r.url()).pathname
      if(p.startsWith('/api/')&&r.status()>=400)errors.push([r.status(),p])
      if(p.endsWith('/personal-tasks')&&r.request().method()==='POST')submits.push(p)
    })
    if(actor)await page.setCookie({name:'token',value:actor.token,url:url.origin})
    await page.setViewport({width,height:width>800?900:844})
    await page.goto(new URL(route,url).href,{waitUntil:'domcontentloaded'})
  }
  const text=s=>page.$eval(s,e=>e.innerText)
  const value=s=>page.$eval(s,e=>e.value)
  const shot=async name=>{
    if(!process.env.TEAM_PREVIEW_DIR)return
    await page.evaluate(()=>document.fonts.ready)
    if(await page.$('.personal-receipt'))await page.addStyleTag({content:'.personal-receipt input{color:transparent!important}'})
    await page.screenshot({path:path.join(process.env.TEAM_PREVIEW_DIR,name+'.png')})
  }
  const fits=async()=>assert.deepEqual(await page.$$eval(
    '.personal-task-dialog[open],.personal-assignee-row,.personal-assignee-options,.personal-invite,.personal-receipt,.personal-task-dialog footer,.invite-links',
    nodes=>nodes.filter(n=>n.scrollWidth>n.clientWidth+2||n.getBoundingClientRect().right>innerWidth+1).map(n=>n.className)),[])
  const save=async()=>{
    const response=page.waitForResponse(r=>r.url().endsWith(home+'/personal-tasks')&&r.request().method()==='POST')
    await page.click(dialog+' button[type=submit]')
    const res=await response,result=await res.json()
    assert.equal(res.status(),200,result.error)
    return result.value
  }
  try {
    await view(limited,home)
    const cell='[data-task-row="'+anchor+'"] [data-col=name]'
    await page.waitForSelector(cell)
    await page.click(cell)
    const insert='[data-add-after="'+anchor+'"]'
    await page.waitForSelector(insert,{visible:true})
    await page.click(insert)
    await page.waitForSelector(trigger)
    assert.ok((await text(trigger)).includes('（我）'))
    await page.type(dialog+' [name=name]','跟进设备进场')
    await page.click(trigger)
    await page.waitForSelector(option)
    assert.ok(!(await text('.personal-assignee-options')).includes(commenter.user.username))
    await page.keyboard.press('Escape')
    await page.waitForSelector(search,{hidden:true})
    await page.click(trigger)
    await page.waitForSelector(option)
    await page.type(search,editor.user.username)
    await page.waitForFunction(s=>document.querySelectorAll(s).length===1,{},option)
    await shot('personal-assignee-search')
    await page.keyboard.press('Enter')
    await page.waitForSelector(search,{hidden:true})
    assert.ok((await text(trigger)).includes(editor.user.username))
    assert.equal(submits.length,0)
    await shot('personal-assignee-chosen')
    const saved=await save()
    assert.equal(saved.assignee.id,editor.user.id)
    await page.waitForSelector('[data-task-row="'+saved.id+'"][aria-selected=true]')
    assert.ok((await text('.task-participation')).includes(editor.user.username))
    assert.ok(!(await mine(limited)).tasks.some(t=>t.id===saved.id))
    assert.ok((await mine(editor)).tasks.some(t=>t.id===saved.id))

    await view(limited,minePath)
    await page.waitForSelector(add)
    await page.click(add)
    await page.waitForSelector(chooser)
    await page.select(chooser,project)
    await page.click(trigger)
    await page.waitForSelector(option)
    await page.type(search,editor.user.username)
    await page.click(option)
    assert.ok((await text(trigger)).includes(editor.user.username))
    const other=await page.$eval(chooser,(s,p)=>Array.from(s.options).find(o=>o.value&&o.value!==p).value,project)
    await page.select(chooser,other)
    assert.ok((await text(trigger)).includes('（我）'))
    await page.select(chooser,project)
    await page.type(dialog+' [name=name]','核对设备清单')
    await page.click('.personal-invite-action')
    await page.type(emailBox,email)
    await page.keyboard.press('Escape')
    await page.waitForSelector(trigger)
    assert.equal(await invitation(email),undefined)
    assert.equal(submits.length,1)
    await page.setViewport({width:390,height:844})
    await page.click(trigger)
    await page.waitForSelector(option)
    await page.type(search,recipient)
    await page.waitForSelector('.personal-assignee-options p button')
    await fits()
    await shot('personal-assignee-empty')
    await page.click('.personal-assignee-options p button')
    assert.equal(await value(inviteName),recipient)
    assert.equal(await page.$eval(dialog+' button[type=submit]',b=>b.disabled),true)
    await page.type(emailBox,email)
    await page.keyboard.press('Enter')
    assert.equal(submits.length,1)
    await fits()
    await shot('personal-assignee-invite')
    await page.setViewport({width:320,height:740})
    await fits()
    const newTask=await save()
    await page.waitForSelector('.personal-receipt .invite-links input')
    await fits()
    const link=await value('.personal-receipt .invite-links input')
    const relative=new URL(link).pathname+new URL(link).hash
    assert.ok(relative===newTask.invitation.link.path)
    assert.equal((await invitation(email)).sent_at,null)
    assert.equal(await page.$('.personal-receipt .primary-action')!==null,process.argv.includes('--smtp'))
    if(process.argv.includes('--smtp')){
      const delivery={action:'send',token:new URL(link).hash.slice(1)}
      await api(editor.token,'/team-mail','POST',delivery,403)
      await page.click('.personal-receipt .primary-action')
      await page.waitForFunction(()=>document.querySelector('.personal-receipt .primary-action')?.innerText==='邮件已提交')
      assert.equal(await page.$eval('.personal-receipt .primary-action',e=>e.disabled),true)
      assert.ok((await invitation(email)).sent_at)
      await api(limited.token,'/team-mail','POST',delivery,409)
      console.log('PASS personal assignee mail: explicit delivery, fixed recipient and actor-only send')
    }
    await page.setViewport({width:390,height:844})
    await shot('personal-assignee-receipt')
    await page.click('.personal-receipt footer button:first-child')
    await page.waitForSelector(trigger)
    assert.ok((await text(trigger)).includes('（我）'))
    await page.type(dialog+' [name=name]','准备验收材料')
    await page.click(trigger)
    await page.waitForSelector(option)
    await page.type(search,recipient)
    await page.waitForFunction(s=>document.querySelectorAll(s).length===1,{},option)
    assert.match(await text(option),/待接受/)
    await page.click(option)
    assert.match(await text(trigger),/待接受/)
    const second=await save()
    assert.equal(second.invitation.link,undefined)
    await page.waitForSelector('.personal-task-created')
    assert.ok((await text('.personal-task-created')).includes(recipient))
    assert.ok(!(await text('.personal-task-created')).includes('分配给你'))
    assert.equal(await page.$('[data-register-task="'+newTask.id+'"]'),null)
    assert.equal(submits.length,3)
    assert.ok(!(await mine(limited)).tasks.some(t=>t.id===newTask.id))
    assert.equal((await getMeta(newTask)).pendingAssignee.name,recipient)

    await view(null,relative,390)
    await page.waitForSelector('.invite-page [name=username]')
    assert.equal(await value('.invite-page [name=username]'),recipient)
    assert.match(await text('.invite-scope'),/受限成员[\s\S]*负责 2 项任务/)
    await page.type('.invite-page [name=password]',password)
    await page.click('.invite-page form button')
    await page.waitForSelector('[data-task-row="'+newTask.id+'"]')
    assert.match(await text('.task-participation'),/受限成员/)
    await page.goto(new URL(minePath,url).href,{waitUntil:'domcontentloaded'})
    await page.waitForSelector('[data-register-task="'+newTask.id+'"]')
    await page.waitForSelector('[data-register-task="'+second.id+'"]')
    assert.equal((await getMeta(newTask)).people[0].username,recipient)
    assert.equal(await page.$('[data-register-task="'+saved.id+'"]'),null)
    await shot('personal-assignee-received')
    assert.deepEqual(errors,[])
    console.log('PASS personal assignee browser: Gantt, search, project switch, mobile invite, accept link and recipient register')
  }catch(e){
    console.error('Assignment UI state',await page.evaluate(()=>[location.pathname,
      document.querySelector('.personal-task-dialog [role=alert],.invite-page [role=alert]')?.innerText,
      document.activeElement?.getAttribute('name')]),errors)
    await shot('personal-assignee-failure')
    throw e
  }finally{await browser.close()}
}
