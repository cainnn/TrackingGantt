// Called by test-team-smtp.py --admin. Only synthetic accounts and private loopback sinks.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const {randomUUID} = require('node:crypto')
const {Pool} = require('pg')
const puppeteer = require('puppeteer')

const env = process.env
const origin = new URL(env.TEAM_TEST_URL)
assert.equal(origin.hostname, '127.0.0.1')
assert.match(env.TEAM_TEST_DATABASE, /^[a-z0-9_]+_test$/)
assert.ok(env.TEAM_TEST_SOCKET === '127.0.0.1' || path.isAbsolute(env.TEAM_TEST_SOCKET))
const smtp = JSON.parse(env.TEAM_TEST_SMTP_PORTS)
const imap = JSON.parse(env.TEAM_TEST_IMAP_PORTS)
for (const port of [...Object.values(smtp), ...Object.values(imap)]) {
  assert.ok(Number.isInteger(port) && port >= 1024 && port <= 65535)
}
const db = new Pool({host:env.TEAM_TEST_SOCKET, port:+env.TEAM_TEST_PORT,
  user:env.TEAM_TEST_USER, database:env.TEAM_TEST_DATABASE})
const sender = 'sender@example.invalid'
const endpoint = '/api/team-mail'
const testEmail = 'settings-'+randomUUID().slice(0,8)+'@example.invalid'
const adminPage = '/dashboard?view=users&tab=mail'
const preview = env.TEAM_MAIL_PREVIEW_DIR
let browser, workspace, initial, userId, token
const problems = []

async function request(session, route, body, status=200) {
  const res = await fetch(new URL(route, origin), {
    method:body?'POST':'GET', signal:AbortSignal.timeout(40000),
    headers:{'Content-Type':'application/json', ...(session ? {Authorization:'Bearer '+session}:{})},
    body:body?JSON.stringify(body):undefined,
  })
  const result=await res.json()
  assert.equal(res.status,status,route+' '+(result.error||''))
  if (route.startsWith(endpoint)) {
    if (status===200) assert.match(res.headers.get('Cache-Control')||'',/no-store/)
    for (const forbidden of ['fixture-only','wrong-fixture','"password"','"secret"']) {
      assert.ok(!JSON.stringify(result).includes(forbidden),'private values must stay on server')
    }
  }
  return result.value
}

async function pageAs(session) {
  const context=await browser.createBrowserContext()
  const page=await context.newPage()
  page.setDefaultTimeout(20000)
  await page.setViewport({width:1580,height:1140,deviceScaleFactor:1})
  await page.setCookie({name:'token',value:session,url:origin.origin})
  page.on('pageerror',error=>problems.push(error.message.slice(0,140)))
  await page.goto(new URL(adminPage,origin).href,{waitUntil:'domcontentloaded'})
  return page
}
async function capture(page,name) {
  if (!preview) return
  fs.mkdirSync(preview,{recursive:true,mode:0o700})
  await page.evaluate(()=>document.fonts.ready)
  await page.screenshot({path:path.join(preview,name+'.png')})
}
const field = key=>'.mail-config [name="'+key+'"]'
async function fill(page,key,value) {
  const selector=field(key)
  await page.focus(selector)
  await page.keyboard.down('Control')
  await page.keyboard.press('a')
  await page.keyboard.up('Control')
  await page.keyboard.press('Backspace')
  if (value) await page.type(selector,String(value))
}
async function click(page,caption) {
  const handle=await page.waitForFunction(name=>[...document.querySelectorAll('.mail-editor button')].find(
    button=>button.textContent.trim()===name && !button.disabled && button.getClientRects().length),{},caption)
  await handle.asElement().click()
}
async function notice(page,part) {
  await page.waitForFunction(text=>document.querySelector('.mail-feedback')?.innerText.includes(text),{},part)
}
async function layout(page) {
  await page.setViewport({width:1366,height:768,deviceScaleFactor:1})
  await page.evaluate(()=>document.querySelector('.dashboard-content').scrollTop=0)
  await page.waitForFunction(()=>{
    const footer=document.querySelector('.mail-save-footer').getBoundingClientRect()
    return footer.top>0 && Math.abs(footer.bottom-innerHeight)<2
  })
  await capture(page,'mail-1366')
  for (const width of [1580,1220,1024,850,768,540,390,320]) {
    await page.setViewport({width,height:width<=540?1860:1140,deviceScaleFactor:1})
    const cropped=await page.evaluate(()=>{
      const elements=document.querySelectorAll('.system-console-toolbar [role=tab],.mail-editor,.mail-layout,.mail-editor label,.mail-editor button,.mail-fields,.mail-editor form,.mail-diagnostics')
      return [...elements].filter(el=>{
        const r=el.getBoundingClientRect()
        return r.width>0 && (r.left < -0.8 || r.right > innerWidth+0.8 || el.scrollWidth>el.clientWidth+2)
      }).map(el=>[el.tagName,el.className,el.clientWidth,el.scrollWidth])
    })
    assert.deepEqual(cropped,[], 'controls at '+width+'px: '+JSON.stringify(cropped))
    if ([1580,1024,390].includes(width)) await capture(page,'mail-'+width)
  }
  await page.setViewport({width:390,height:844,deviceScaleFactor:1})
  await click(page,'去测试')
  await page.waitForFunction(()=>document.querySelector('.mail-diagnostics').getBoundingClientRect().top<innerHeight/2)
  await page.setViewport({width:1580,height:1140,deviceScaleFactor:1})
}

async function run() {
  const admin=await request(null,'/api/auth/login',{login:'admin',password:env.WORKSPACE_TEST_PASSWORD})
  userId=admin.user.id
  initial=admin.user.teamId
  assert.equal((await db.query("SELECT 1 FROM users WHERE username='admin' AND id=$1",[userId])).rowCount,1)
  const team=await request(admin.token,'/api/teams',{action:'create',name:'项目协作中心'})
  workspace=team.user.teamId
  token=team.token
  assert.notEqual(initial,workspace)
  const invite=await request(token,'/api/team-directory',{action:'invite',role:'manager',emails:testEmail})
  const manager=await request(null,'/api/team-invitations/accept',{
    action:'accept',token:invite.links[0].path.split('#')[1],password:randomUUID(),username:testEmail.split('@')[0],
  })
  assert.equal(manager.user.teamRole,'manager')
  await request(null,endpoint,undefined,401)
  await request(manager.token,endpoint+'?defaults=1',undefined,403)
  for (const action of ['save','verify','probe','selfTest','receipt']) await request(manager.token,endpoint,{action},403)
  const defaults=await request(token,endpoint+'?defaults=1')
  assert.equal(defaults.settings,null)
  assert.equal(defaults.workspace,workspace)
  const mail=(body,status)=>request(token,endpoint,body,status)
  const stats=async()=>(await db.query('SELECT COUNT(*) AS count, COUNT(sent_at) AS sent FROM team_email_invites WHERE team_id=$1',[workspace])).rows[0]
  const before=await stats()
  browser=await puppeteer.launch({headless:true,args:['--no-sandbox','--disable-dev-shm-usage']})
  const forbidden=await pageAs(manager.token)
  await forbidden.waitForFunction(()=>location.pathname==='/dashboard'&&!location.search&&
    document.querySelector('.dashboard-title h1')?.textContent==='所有项目')
  assert.equal(await forbidden.$('.mail-editor,[title="超级管理中心"]'),null)
  await forbidden.browserContext().close()
  console.log('Administrator-only controls, including workspace manager denial, verified.')
  const page=await pageAs(token)
  await page.waitForSelector(field('sender'))
  assert.equal(await page.$eval('.system-console [aria-selected=true]',el=>el.textContent),'邮箱设置')
  assert.equal(await page.$eval(field('sender'),el=>el.value),sender)
  assert.equal(await page.$eval(field('password'),el=>el.value),'')
  await fill(page,'username','account')
  await fill(page,'host','localhost')
  await page.click(field('enableImap'))
  await fill(page,'imap_host','localhost')
  await fill(page,'imap_username','account-imap')
  await fill(page,'public_url','https://gantt.example.invalid')
  for (const mode of ['implicit','starttls']) {
    await page.select(field('tls'),mode)
    await page.select(field('imap_tls'),mode)
    await fill(page,'port',smtp[mode])
    await fill(page,'imap_port',imap[mode])
    await fill(page,'password','fixture-only')
    await click(page,'测试当前配置')
    await notice(page,'SMTP 和 IMAP 登录成功')
    if (mode==='implicit') assert.equal(await mail(),null)
    await click(page,'保存邮箱设置')
    await notice(page,'设置已保存')
    assert.equal(await page.$eval(field('password'),el=>el.value),'')
    await click(page,'测试已保存的连接')
    await notice(page,'登录成功')
    const config=await mail()
    assert.equal(config.port,smtp[mode])
    assert.equal(config.imap.port,imap[mode])
    assert.equal(config.imap.tls,mode)
    assert.equal(config.imap.username,'account-imap')
    assert.ok(!JSON.stringify(config).includes('fixture-only'))
    const saved=(await db.query('SELECT secret FROM team_mail_settings WHERE team_id=$1',[workspace])).rows[0]
    assert.notEqual(saved.secret,'fixture-only')
    const save={...config,workspace,action:'save',password:''}
    await mail({...save,workspace:initial},409)
    await mail({...save,revision:randomUUID()},409)
    await mail({...save,revision:undefined,imap:null},409)
    await mail({...save,host:'invalid.example.invalid'},400)
    await mail({...save,imap:{...save.imap,host:'invalid.example.invalid'}},400)
    await mail({...save,imap:{...save.imap,username:'unauthorized'}},400)
    await mail({...save,imap:{...save.imap,tls:'plain'}},400)
    await mail({...save,imap:{...save.imap,port:0}},400)
    await mail({...save,public_url:'javascript:void(0)'},400)
    await mail({...save,public_url:'https://name:pass@example.invalid'},400)
    await mail({...save,password:'fixture-only',imap:{...config.imap,username:'invalid-fixture'}},502)
    assert.deepEqual(await mail(),config)
    await fill(page,'password','wrong-fixture')
    await click(page,'保存邮箱设置')
    await notice(page,'SMTP 登录失败')
    assert.deepEqual(await mail(),config)
    await click(page,'撤销修改')
    assert.equal(await page.$eval(field('password'),el=>el.value),'')
    await fill(page,'public_url','https://'+mode+'.example.invalid')
    await click(page,'保存邮箱设置')
    await notice(page,'设置已保存')
    assert.equal((await db.query('SELECT secret FROM team_mail_settings WHERE team_id=$1',[workspace])).rows[0].secret,saved.secret)
    const persisted=await mail()
    assert.notEqual(persisted.revision,config.revision)
    await mail(save,409)
    assert.equal(persisted.public_url,'https://'+mode+'.example.invalid')
    await page.reload({waitUntil:'domcontentloaded'})
    await page.waitForSelector(field('imap_host'))
    assert.equal(await page.$eval(field('password'),el=>el.value),'')
    assert.equal(await page.$eval(field('public_url'),el=>el.value),persisted.public_url)
    const send={action:'selfTest',workspace,confirmSender:sender,revision:persisted.revision}
    await mail({...send,confirmSender:'other@example.invalid'},400)
    await mail({...send,recipient:'other@example.invalid'},400)
    await click(page,'发送测试邮件')
    await page.waitForSelector('.mail-confirm[open]')
    await click(page,'取消')
    assert.equal((await mail()).test,null)
    await click(page,'发送测试邮件')
    await click(page,'确认发送')
    await notice(page,'暂未查到')
    const confirmed=await mail()
    assert.equal(confirmed.test.state,'accepted')
    await mail(send,409)
    await mail({action:'receipt',workspace,revision:persisted.revision,testId:randomUUID()},409)
    await click(page,'再次核对收件箱')
    await notice(page,'已在收件箱找到')
    const received=await mail()
    assert.equal(received.test.state,'received')
    assert.equal(received.test.id,confirmed.test.id)
    assert.deepEqual(await stats(),before)
    if (mode==='implicit') await layout(page)
    console.log(mode,'draft, credential preservation, version checks, self delivery and inbox recheck passed.')
  }
  await page.select('.system-console-summary select',initial)
  await page.waitForFunction(()=>document.querySelector('.mail-state')?.textContent.includes('待配置 SMTP'))
  assert.equal(await page.$eval(field('host'),el=>el.value),'')
  assert.equal(await page.$(field('imap_host')),null)
  assert.equal(await page.$('.mail-receipt'),null)
  assert.deepEqual(problems,[])
  console.log('Workspace isolation, direct link and responsive layouts passed.')
}
run().catch(async error=>{
  console.error(error)
  if (browser && preview) {
    const pages=await browser.pages()
    await capture(pages[pages.length-1],'mail-failure').catch(()=>{})
  }
  process.exitCode=1
}).finally(async()=>{
  await browser?.close()
  if (workspace) {
    await db.query('UPDATE users SET last_team_id=$2 WHERE id=$1 AND last_team_id=$3',[userId,initial,workspace])
    await db.query('DELETE FROM teams WHERE id=$1',[workspace])
    await db.query('DELETE FROM users WHERE email=$1',[testEmail])
  }
  await db.end()
})
