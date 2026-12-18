// Integration check for an isolated loopback app and PostgreSQL only. No mail is sent.
const assert=require('node:assert/strict')
const {randomUUID}=require('node:crypto')
const {Pool}=require('pg')
const fs=require('node:fs')
const path=require('node:path')
const bcrypt=require('bcryptjs')
const env=process.env
const url=new URL(env.TEAM_TEST_URL)
assert.equal(url.hostname,'127.0.0.1')
assert.ok(env.DB_HOST?.startsWith('/')||env.DB_HOST==='127.0.0.1')
assert.match(env.DB_NAME,/^[a-z0-9_]+_test$/)
assert.ok(env.WORKSPACE_TEST_PASSWORD)
const db=new Pool({host:env.DB_HOST,port:Number(env.DB_PORT),user:env.DB_USER,password:env.DB_PASSWORD,database:env.DB_NAME})
const query=(s,args)=>db.query(s,args)
const one=async(s,args)=>(await query(s,args)).rows[0]
const key=randomUUID().slice(0,7),password=randomUUID(),teams=[],ids=new Set()
const endpoint='/team-directory/project-viewer'
let checks=0
async function fetchApi(actor,route,data,headers={},method){
  checks++
  const res=await fetch(new URL('/api'+route,url),{method:method||(data?'POST':'GET'),redirect:'error',signal:AbortSignal.timeout(25000),
    headers:{'Content-Type':'application/json',...(actor&&{Authorization:'Bearer '+actor.token}),...headers},
    body:data?JSON.stringify(data):undefined})
  const json=await res.json()
  if(res.status>=400){
    assert.ok(!json.value?.token&&!json.token&&json.ok===false)
    assert.equal(res.headers.get('set-cookie'),null)
  }
  if(route.includes("/sheets")||route.startsWith(endpoint))assert.match(res.headers.get('cache-control')||'',/no-store/)
  return {status:res.status,json}
}
async function api(actor,route,data,status=200,headers,method){
  const res=await fetchApi(actor,route,data,headers,method)
  assert.equal(res.status,status,route+' '+(res.json.error||res.status))
  assert.equal(res.json.ok,status<400)
  return res.json.value
}
async function register(label){
  const username=label+key
  const actor=await api(null,'/auth/register',{username,email:username+'@example.invalid',password},201)
  teams.push(actor.user.teamId)
  ids.add(actor.user.id)
  return actor
}
const project=async(actor,name)=>(await one("INSERT INTO projects(team_id,user_id,name,start_date,status_date) VALUES($1,$2,$3,'2026-12-01','2026-12-10') RETURNING id",
  [actor.user.teamId,actor.user.id,name])).id
async function task(actor,p,index,assignee,status=201){
  const id=randomUUID()
  await api(actor,'/tasks/'+p,{id,name:'工序 '+index,assignee,order_index:index,task_code:String(index),start_date:'2026-12-09T00:00:00',
    end_date:'2026-12-11T00:00:00',duration:2880,auto_schedule:false},status)
  return id
}
async function existing(team,username,displayName){
  const u=await one("INSERT INTO users(username,display_name,email,password_hash,role) VALUES($1,$2,$3,$4,'admin') RETURNING id",
    [username,displayName,username+key+'@example.invalid',await bcrypt.hash(password,5)])
  ids.add(u.id)
  await query("INSERT INTO team_members(team_id,user_id,role) VALUES($1,$2,'member')",[team,u.id])
  return u.id
}
const login=(login,password,status=200)=>api(null,'/auth/login',{login,password},status)
const route=p=>'/projects/'+p+'/sheets'
const active=state=>state.sheets.find(s=>s.id===state.active)
const create=(sheet,name,cells={},audience='project')=>({action:'create',sheet,name,rows:24,cols:8,cells,audience,requestId:randomUUID()})
const edit=(sheet,changes,layout=1)=>({action:'cells',sheet,layout,requestId:randomUUID(),changes:changes.map(([cell,before,after])=>({cell,before,after}))})
const mutate=(sheet,action,revision,extra={})=>({sheet,action,revision,requestId:randomUUID(),...extra})
async function member(owner,p,name,right,username=right+key){
  const id=await existing(owner.user.teamId,username,name)
  await query('INSERT INTO project_memberships(project_id,user_id,access_mode,project_right) VALUES($1,$2,$3,$4)',[p,id,['editor','admin'].includes(right)?'edit':'view',right])
  return login(username,password)
}
async function leader(owner,p,username='review_'+key){
  const receipt=await api(owner,endpoint,{action:'create',project:p,username})
  return login(username,receipt.password)
}
async function run(){
  const admin=await login('admin',env.WORKSPACE_TEST_PASSWORD)
  assert.ok(await one("SELECT id FROM users WHERE id=$1 AND username='admin' AND role='administrator'",[admin.user.id]),
    'Test server must use the same isolated database')
  const owner=await register('sheet'),alien=await register('outside')
  const p=await project(owner,'工程项目'),b=await project(owner,'其他项目')
  await task(owner,p,1,'周建')
  await task(owner,p,2,'张三')
  const editor=await member(owner,p,'林晨','editor'),advanced=await member(owner,p,'苏雨','advanced')
  const limited=await member(owner,p,'张三','limited'),review=await member(owner,p,'叶青','commenter')
  const read=await member(owner,p,'只读用户',null,'readonly'+key)
  const viewer=await leader(owner,p)
  const link=await api(owner,'/share-links',{projectId:p})
  const guest=await api(null,'/share-links/'+link.code)
  const s=randomUUID(),other=randomUUID(),url=route(p),sel=url+'?sheet='+s
  const first=create(s,'周报',{A1:'负责人',B1:'数量',A2:'张三',C2:'=SUM(B2:B10)'})
  const plan=async()=>({tasks:await api(owner,'/tasks/'+p+'?save_state=1'),workspace:await api(owner,'/projects/'+p+'/workspace'),
    status:(await api(owner,'/projects/'+p)).status_date})
  const before=await plan()
  await api(null,url,null,401)
  await api(alien,url,null,404)
  await api(guest,url,null,403)
  await api(guest,url,first,403)
  await api(owner,url,first,403,{'sec-fetch-site':'cross-site'})
  for(const u of [advanced,limited,read,review,viewer])await api(u,url,first,403)
  for(const patch of [{rows:0},{cols:53},{name:'   '},{cells:{A99:'bad'}},{audience:'world'}])await api(owner,url,{...first,...patch},400)
  const created=await api(owner,url,first)
  assert.equal(created.active,s)
  assert.equal(active(created).manage,true)
  assert.equal(active(created).revision,1)
  assert.equal((await api(owner,url,first)).sheets.length,1)
  await api(owner,url,{...first,name:'changed'},409)
  assert.equal((await api(editor,sel)).cells.A2,'张三')
  assert.equal(active(await api(editor,sel)).manage,false)
  await api(editor,url,mutate(s,'archive',1),403)
  await api(editor,sel+'&panel=permissions',null,403)
  assert.equal((await api(limited,url)).sheets.length,0)
  await api(limited,sel,null,404)
  await api(limited,sel+'&panel=history',null,404)
  await api(owner,route(b)+'?sheet='+s,null,404)
  await api(owner,route(b),edit(s,[['A1','负责人','修改']]),404)
  await api(viewer,route(b),null,404)
  for(const u of [advanced,review,read,viewer]){
    const state=await api(u,sel)
    assert.ok(!state.canCreate&&!active(state).edit&&!active(state).manage)
    await api(u,url,edit(s,[['A2','张三','违规']]),403)
    await api(u,url,{action:'presence',sheet:s,cell:'A1'},403)
  }
  const [mine,peers]=await Promise.all([
    api(owner,url,edit(s,[['B2','','12']])),
    api(editor,url,edit(s,[['D2','','已提交']]))
  ])
  assert.deepEqual([active(mine).revision,active(peers).revision].sort(),[2,3])
  const merged=await api(editor,sel)
  assert.equal(merged.cells.B2,'12')
  assert.equal(merged.cells.D2,'已提交')
  assert.ok(!('cells' in await api(editor,sel+'&since=3')))
  await api(editor,url,{action:'presence',sheet:s,cell:'D2'})
  assert.equal((await api(owner,sel+'&since=3')).peers[0].cell,'D2')
  await api(editor,url,{action:'presence',sheet:s,cell:'Z22'},400)
  const priorRoster=await api(owner,sel+'&panel=permissions')
  const races=await Promise.all(['14','16'].map(v=>fetchApi(editor,url,edit(s,[['B2','12',v]]))))
  assert.deepEqual(races.map(r=>r.status).sort(),[200,409])
  const conflict=races.find(r=>r.status===409).json
  assert.deepEqual(conflict.conflicts,['B2'])
  assert.equal(active(conflict.current).revision,4)
  const stale=await fetchApi(owner,url,edit(s,[['A2','张三','李四'],['B2','12','99']]))
  assert.equal(stale.status,409)
  assert.equal(stale.json.current.cells.A2,'张三')
  const retry=edit(s,[['B2',conflict.current.cells.B2,'19'],['A2','张三','李四']])
  await api(owner,url,retry)
  assert.equal(active(await api(owner,url,retry)).revision,5)
  for(const changes of [[['A3','','x'],['A3','','y']],[['XFD1','','1']],[['B9','','Z'.repeat(4001)]],[['A1',{},'new']]])
    await api(editor,url,edit(s,changes),400)
  const op={axis:'row',mode:'insert',index:2,count:1}
  await api(owner,url,mutate(s,'structure',4,{op}),409)
  const moved=await api(owner,url,mutate(s,'structure',5,{op}))
  assert.equal(moved.cells.B3,'19')
  assert.equal(moved.cells.C3,'=SUM(B3:B11)')
  assert.equal(moved.tabs[0].layout,2)
  await api(editor,url,edit(s,[['A2','','过期编辑']]),409)
  assert.equal((await api(owner,sel)).cells.A2,undefined)
  console.log('PASS scope and cross-project guards, independent cell merge, same-cell conflicts, atomic paste, idempotent retry and moved rows')
  const access=await api(owner,sel+'&panel=permissions')
  assert.ok(!access.members.some(m=>m.id===viewer.user.id))
  assert.equal(access.members.find(m=>m.id===limited.user.id).inherited,null)
  const share=(revision,grants,audience='selected')=>mutate(s,'share',revision,{audience,grants})
  const grant=(u,access='edit')=>({id:u.user.id,access})
  for(const u of [review,read])await api(owner,url,share(6,[grant(u)]),403)
  for(const u of [viewer,alien])await api(owner,url,share(6,[grant(u)]),409)
  await api(owner,url,share(6,[grant(limited),grant(limited)]),409)
  assert.match(priorRoster.accessVersion,/^[a-f0-9]{64}$/)
  assert.equal(priorRoster.accessVersion,access.accessVersion)
  await api(owner,url,{...share(priorRoster.revision,[grant(limited),grant(advanced),grant(editor,'view')]),accessVersion:priorRoster.accessVersion})
  await api(owner,url,{...share(7,[]),accessVersion:priorRoster.accessVersion},409)
  for(const u of [review,read,viewer]){
    assert.equal((await api(u,url)).sheets.length,0)
    await api(u,sel,null,404)
  }
  await api(editor,url,edit(s,[['A2','','x']],2),403)
  assert.equal((await api(limited,sel)).peers.length,0)
  await api(limited,url,edit(s,[['A2','','张三']],2))
  const filled=await api(advanced,url,edit(s,[['B2','','10']],2))
  assert.equal(filled.cells.A2,'张三')
  assert.equal(active(filled).revision,9)
  await api(limited,url,share(9,[]),403)
  await api(limited,'/projects/'+p+'/workspace',{action:'health',revision:0,health:'none'},403,{},'PATCH')
  await api(owner,url,share(8,[]),409)
  await api(owner,url,share(9,[grant(limited,'view')]))
  await api(advanced,url,edit(s,[['A2','张三','x']],2),404)
  await api(limited,url,edit(s,[['A2','张三','x']],2),403)
  await query('DELETE FROM project_memberships WHERE project_id=$1 AND user_id=$2',[p,limited.user.id])
  await api(limited,url,null,404)
  await query("INSERT INTO project_memberships(project_id,user_id,access_mode,project_right) VALUES($1,$2,'view','limited')",[p,limited.user.id])
  await api(limited,sel,null,404)
  assert.equal((await api(owner,sel+'&panel=history')).length,10)
  const renamed=await api(owner,url,mutate(s,'rename',10,{name:'材料领用'}))
  assert.equal(active(renamed).name,'材料领用')
  assert.equal((await api(editor,url,create(other,'项目反馈'))).active,other)
  const archived=await api(owner,url,mutate(s,'archive',11))
  assert.equal(archived.active,other)
  assert.equal(archived.archived.length,1)
  await api(owner,sel,null,404)
  const restored=await api(owner,url,mutate(s,'restore',12))
  assert.equal(restored.cells.B3,'19')
  // One shared book has independently editable worksheets under one permission check.
  const tab=randomUUID(),copy=randomUUID(),second=url+'?sheet='+other
  const add=mutate(other,'addTab',1,{nextTab:tab,name:'进度确认'})
  await api(viewer,url,add,403)
  const fresh=await api(editor,url,add)
  assert.equal(fresh.tabs.length,2)
  assert.equal(fresh.tab,tab)
  assert.equal((await api(editor,url,add)).tabs.length,2)
  await api(owner,url,mutate(other,'addTab',2,{nextTab:randomUUID(),name:'进度确认'}),409)
  await api(editor,url,mutate(other,'renameTab',2,{tab,name:'???'}),400)
  await api(owner,sel+'&tab='+tab,null,404)
  await api(owner,url,{...edit(s,[['B3','19','非法']],2),tab},404)
  await api(limited,second+'&panel=workbook',null,404)
  const format={labels:{1:'设备名称',2:'到货数'},widths:{1:242},heights:{2:60},
    styles:{A1:{bold:true,fill:'#c4e4f3',align:'center'},B2:{number:'currency',border:15}},
    merges:[{top:1,left:1,bottom:1,right:3}]}
  const design=(version,value)=>mutate(other,'format',2,{layout:1,tab,design:version,format:value})
  await api(viewer,url,design(1,format),403)
  await api(owner,url,design(1,{...format,labels:{99:'非法'}}),400)
  await api(owner,url,design(1,{...format,styles:{A1:{fill:'url(test)'}}}),400)
  const [styled]=await Promise.all([api(owner,url,design(1,format)),api(editor,url,{...edit(other,[['A2','','机柜']]),tab})])
  assert.deepEqual(styled.format,format)
  const readTab=await api(editor,second+'&tab='+tab)
  assert.equal(readTab.cells.A2,'机柜')
  assert.deepEqual(readTab.format,format)
  assert.deepEqual((await api(editor,second)).cells,{})
  await api(editor,url,design(1,{}),409)
  await api(editor,url,{...edit(other,[['B1','','不能覆盖']]),tab},400)
  await api(editor,url,design(2,{...format,merges:[{top:1,bottom:2,left:1,right:3}]}),400)
  const movedTab=await api(editor,url,mutate(other,'moveTab',4,{tab,step:-1}))
  assert.equal(movedTab.tabs[0].id,tab)
  const duplicate=await api(editor,url,mutate(other,'duplicateTab',5,{tab,nextTab:copy,name:'验收确认'}))
  assert.equal(duplicate.tab,copy)
  assert.deepEqual(duplicate.format,format)
  const inserted=await api(editor,url,mutate(other,'structure',6,{tab:copy,op:{axis:'col',mode:'insert',index:1,count:1}}))
  assert.equal(inserted.format.labels[2],'设备名称')
  assert.equal(inserted.format.styles.C2.border,15)
  assert.equal(inserted.format.widths[2],242)
  assert.equal(inserted.format.merges[0].right,4)
  assert.equal(inserted.cells.B2,'机柜')
  const hidden=await api(editor,url,mutate(other,'archiveTab',7,{tab:copy}))
  assert.equal(hidden.archivedTabs.length,1)
  await api(viewer,second+'&tab='+copy,null,404)
  const exported=await api(viewer,second+'&panel=workbook')
  assert.deepEqual(exported.tabs.map(t=>t.name),['进度确认','工作表1'])
  const recovered=await api(editor,url,mutate(other,'restoreTab',8,{tab:copy}))
  assert.equal(recovered.tabs.length,3)
  assert.equal(recovered.cells.B2,'机柜')
  await api(owner,url,mutate(s,'archiveTab',13,{tab:s}),400)
  console.log('PASS workbook permissions, multiple tabs, formatting conflicts, column labels, merge safety and export scope')
  assert.deepEqual(await plan(),before)
  await query("UPDATE projects SET archived_at=now() WHERE id=$1",[p])
  await api(owner,url,null,404)
  await query("UPDATE projects SET archived_at=NULL WHERE id=$1",[p])
  assert.equal((await api(owner,sel)).cells.B3,'19')
  await query('DELETE FROM projects WHERE id=$1',[p])
  assert.ok(!await one('SELECT 1 FROM project_sheet_events WHERE sheet_id=$1',[s]))
  console.log('PASS scoped sharing, revocation, restricted contributors, archive, restore and unchanged Gantt state')
  if(process.argv.includes('--ui'))await browserFlow(owner)
  console.log('PASS '+checks+' sheet API requests')
}

async function browserFlow(owner){
  const p=await project(owner,'机房扩容 · 二期工程')
  for(const [i,label] of ['赵颖','张三','陈佳','李雪','王五','李明'].entries())
    await task(owner,p,i+1,label)
  for(const [i,title] of ['勘察与设计','设备采购','机架安装','光缆布放','网络调测','竣工验收'].entries())
    await query("UPDATE tasks SET name=$3,start_date=start_date+$4*interval '1 day',end_date=end_date+$4*interval '1 day' WHERE project_id=$1 AND task_code=$2",[p,String(i+1),title,i-2])
  await query("UPDATE tasks t SET parent_id=u.id FROM tasks u WHERE u.project_id=$1 AND u.task_code='2' AND t.project_id=u.project_id AND t.task_code IN ('3','4')",[p])
  const dir=env.SHEET_PREVIEW_DIR
  if(dir)fs.mkdirSync(dir,{recursive:true,mode:0o700})
  const browser=await require('puppeteer').launch({headless:true,args:['--no-sandbox']})
  const errors=[]
  let page,conflicts=0
  async function open(location,actor,width=1440,height=850,touch=false){
    const context=await browser.createBrowserContext()
    page=await context.newPage()
    page.on('pageerror',e=>errors.push(e.message.slice(0,100)))
    page.on('response',res=>{
      const u=new URL(res.url())
      if(res.status()===409&&u.pathname.endsWith('/sheets')){conflicts++;return}
      if(res.status()>=400&&u.pathname.startsWith('/api/')&&u.pathname!=='/api/auth/session')errors.push(res.status()+' '+u.pathname)
    })
    page.setDefaultTimeout(12000)
    await page.setViewport({width,height,hasTouch:touch,isMobile:touch})
    if(actor)await page.setCookie({name:'token',value:actor.token,url:url.origin})
    await page.goto(new URL(location,url).href,{waitUntil:'networkidle2'})
  }
  const waitText=(selector,text)=>page.waitForFunction((s,t)=>document.querySelector(s)?.innerText.includes(t),{},selector,text)
  async function clickText(scope,text){
    const button=await page.waitForFunction((scope,text)=>Array.from(document.querySelectorAll(scope+' button')).find(
      b=>b.textContent.trim()===text&&!b.disabled&&b.offsetWidth>0),{},scope,text)
    await button.asElement().click()
    await button.dispose()
  }
  const shot=async(name)=>{if(dir&&!(await page.$('input[type=password]')))await page.screenshot({path:path.join(dir,name+'.png')})}
  async function fits(selector){
    await page.waitForSelector(selector,{visible:true})
    assert.ok(await page.$$eval(selector,els=>els.every(el=>el.scrollWidth<=el.clientWidth+1&&
      el.getBoundingClientRect().left>=-1&&el.getBoundingClientRect().right<=innerWidth+1)),selector)
  }

  const editor=await member(owner,p,'林晨','editor','editorui'+key)
  const limited=await member(owner,p,'张三','limited','limitedui'+key)
  const viewer=await leader(owner,p,'viewerui'+key)
  const loc='/projects/'+p
  const get=(k)=>'[data-cell="'+k+'"]'
  const textAt=(k,v)=>page.waitForFunction((selector,text)=>document.querySelector(selector+' > span')?.textContent===text,{},get(k),v)
  const bar='.ss-formula input'
  const saved=()=>waitText('.ss-state','已保存')
  async function select(k){
    await page.click(get(k))
    await page.waitForFunction(key=>document.activeElement?.getAttribute('aria-label')==='编辑 '+key,{},k)
  }
  async function fill(k,v){
    await select(k)
    await page.keyboard.sendCharacter(v)
    await page.keyboard.press('Enter')
    await saved()
  }
  async function paste(k,v){
    await select(k)
    await page.evaluate(text=>{
      const data=new DataTransfer()
      data.setData('text/plain',text)
      document.activeElement.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:data}))
    },v)
    await saved()
  }
  const editorUrl=()=>new URL(page.url()).searchParams.get('sheet')
  const modal='.ss-modal'
  async function createTab(){
    await page.click('button[form=ss-create]')
    await page.waitForSelector('.ss-grid',{visible:true})
    await page.waitForSelector(modal,{hidden:true})
    await saved()
  }
  async function focus(tab){
    page=tab
    await tab.bringToFront()
  }
  try{
    await open(loc,owner)
    await clickText('.project-view-nav','共享表格')
    await waitText('.ss-empty','一起填表')
    await fits('.shared-sheets')
    await page.waitForFunction(()=>new URL(location.href).searchParams.get('sheet')==='all')
    await page.reload({waitUntil:'networkidle2'})
    await waitText('.ss-empty','一起填表')
    await shot('empty')
    await clickText('.ss-empty','新建工作簿')
    await page.waitForSelector('#ss-name')
    const title='设备到货与验收台账'
    await page.type('#ss-name',title)
    await createTab()
    const ownerPage=page,sheet=editorUrl()
    assert.ok(sheet)
    const values=[
      ['设备名称','计划数量','已到货','待到货','验收负责人','到货日期','跟进情况'],
      ['核心交换机','4','4','=B2-C2','赵颖','12月7日','已验收'],
      ['计算服务器','32','24','=B3-C3','张三','12月11日','分批到货'],
      ['机柜','8','8','=B4-C4','陈佳','12月8日','已验收'],
      ['光模块','120','96','=B5-C5','李雪','12月13日','待复核'],
      ['光纤跳线','180','160','=B6-C6','王五','12月15日','待补齐'],
      ['配电单元','16','16','=B7-C7','李明','12月9日','已验收'],
      ['合计','=SUM(B2:B7)','=SUM(C2:C7)','=SUM(D2:D7)'],
    ]
    await paste('A1',values.map(r=>r.join('\t')).join('\n'))
    await textAt('D8','52')
    await page.click('.ss-tools button[title=撤销]')
    await textAt('A1','')
    await saved()
    await page.click('.ss-tools button[title=重做]')
    await textAt('D8','52')
    await saved()
    await fill('C3','26')
    await textAt('D8','50')
    await select('D8')
    assert.equal(await page.$eval(bar,e=>e.value),'=SUM(D2:D7)')
    await page.click('.ss-top .ss-primary')
    await page.waitForSelector('select[aria-label=张三的表格权限]')
    const link=await page.$eval('input[aria-label=表格链接]',e=>e.value)
    assert.equal(link,new URL(loc+'?sheet='+sheet,url).href)
    await page.select('select[aria-label=张三的表格权限]','edit')
    await fits(modal)
    await shot('sharing')
    await clickText(modal+' footer','保存权限')
    await page.waitForSelector(modal,{hidden:true})
    assert.equal(active(await api(limited,route(p)+'?sheet='+sheet)).edit,true)
    console.log('PASS UI create, paste, formula, undo/redo, scoped share and copy target')
    await open(link,null,1200,820)
    await page.waitForSelector('.auth-submit')
    assert.equal(new URL(page.url()).searchParams.get('sheet'),sheet)
    await page.type('input[name=username]','limitedui'+key)
    await page.type('input[name=password]',password)
    await page.click('.auth-submit')
    await textAt('D8','50')
    assert.equal(editorUrl(),sheet)
    assert.equal(await page.$('.ss-add'),null)
    assert.equal(await page.$('summary[aria-label=工作簿操作]'),null)
    const contributor=page
    await fill('C3','28')
    await textAt('D3','4')
    await select('C5')
    await page.waitForFunction(()=>document.activeElement?.closest('[data-cell=C5]'))
    await focus(ownerPage)
    await textAt('D3','4')
    await textAt('D8','48')
    await page.waitForSelector('[data-cell=C5][data-peer]')
    await fits('.ss-top')
    await shot('desktop')
    await select('C3')
    await page.keyboard.sendCharacter('30')
    await focus(contributor)
    await fill('C3','29')
    await textAt('D3','3')
    await focus(ownerPage)
    await page.waitForSelector('.ss-formula small')
    await page.keyboard.press('Enter')
    await waitText(modal,'同一单元格有新修改')
    await shot('conflict')
    await clickText(modal+' footer','保留线上内容')
    await textAt('C3','29')
    assert.equal(conflicts,1)
    await page.click('.ss-history-button')
    await waitText('.ss-history','C3')
    await clickText(modal+' footer','关闭')
    console.log('PASS sign-in return, two browsers with live cell, peer selection and same-cell conflict')

    await open(loc+'?sheet=all',viewer,1280,760)
    await page.waitForFunction(sheet=>new URL(location.href).searchParams.get('sheet')===sheet,{},sheet)
    await waitText('.ss-state','只读')
    assert.equal(await page.$eval('.ss-grid',e=>e.getAttribute('aria-readonly')),'true')
    assert.equal(await page.$('.ss-input,.ss-add,.ss-select,.ss-name details,.ss-add-tab,.ss-stylebar,.ss-tab-menu,.ss-col-handle'),null)
    await page.click(get('D3'))
    assert.equal(await page.$eval(bar,e=>e.readOnly),true)
    await page.click('.ss-top .ss-primary')
    await page.waitForSelector(modal)
    assert.equal(await page.$('.ss-people'),null)
    await clickText(modal+' footer','关闭')
    await page.close()
    await open(link,editor,390,844,true)
    await textAt('D3','3')
    await page.tap(get('B2'))
    await page.waitForFunction(()=>document.querySelector('.ss-formula output')?.textContent==='B2')
    await page.tap(bar)
    await page.$eval(bar,e=>e.select())
    await page.keyboard.sendCharacter('6')
    await page.keyboard.press('Enter')
    await saved()
    await textAt('D2','2')
    await fits('.shared-sheets')
    await fits('.ss-top')
    await fits('.ss-bottom')
    await shot('phone')
    await page.setViewport({width:320,height:660,isMobile:true,hasTouch:true})
    await fits('.ss-top')
    await fits('.project-view-nav')
    await shot('compact')
    await page.tap('.ss-top .ss-primary')
    await fits(modal)
    assert.equal(await page.$('.ss-people'),null)
    await clickText(modal+' footer','关闭')
    await page.close()
    await open(link,owner,320,660,true)
    await textAt('B2','6')
    await page.tap('.ss-top .ss-primary')
    await page.waitForSelector('select[aria-label=张三的表格权限]')
    await fits(modal)
    await shot('small')
    await clickText(modal+' footer','取消')
    await page.close()
    await contributor.close()
    await focus(ownerPage)
    await textAt('B2','6')
    await select('C3')
    await page.select('.ss-select select','col')
    await textAt('E3','3')
    await select('E3')
    assert.equal(await page.$eval(bar,e=>e.value),'=B3-D3')
    await textAt('C3','')
    await textAt('D3','29')
    await select('D2')
    await page.select('.ss-select select','remove-row')
    await clickText(modal+' footer','确认删除')
    await textAt('E2','3')
    await textAt('E7','47')
    await page.click('.ss-tools button[title="在表格末尾添加一行"]')
    await page.waitForSelector('[data-cell=A100][data-current]')
    await page.click('.ss-name summary')
    await clickText('.ss-name details','重命名')
    await page.waitForSelector('#ss-rename input')
    await page.$eval('#ss-rename input',e=>e.select())
    await page.keyboard.sendCharacter('验收记录')
    await clickText(modal+' footer','保存')
    await waitText('.ss-name','验收记录')
    console.log('PASS read-only project viewer, phone edits, narrow screens, row/column commands and rename')

    await page.click('.ss-add')
    await clickText('.ss-types','项目任务')
    await createTab()
    await textAt('B2','勘察与设计')
    await textAt('B7','竣工验收')
    await textAt('A4','2.1')
    await textAt('B4','机架安装')
    await textAt('H4','3')
    await shot('snapshot')
    await fill('B2','已确认')
    assert.equal((await one("SELECT name FROM tasks WHERE project_id=$1 AND task_code='1'",[p])).name,'勘察与设计')
    await page.click('.ss-name summary')
    await clickText('.ss-name details','归档工作簿')
    await clickText(modal+' footer','确认归档')
    await waitText('.ss-name','验收记录')
    await page.click('button[aria-label=已归档的工作簿]')
    await clickText(modal,'恢复工作簿')
    await textAt('B2','已确认')
    await page.click('.ss-books-btn')
    await page.waitForSelector('.ss-books-list')
    assert.equal(await page.$$eval('.ss-books-list button',rows=>rows.length),2)
    await page.click('.ss-books-list button:not([aria-current])')
    await textAt('E2','3')
    assert.equal(editorUrl(),sheet)
    await clickText('.project-view-nav','甘特图')
    await page.waitForFunction(()=>!new URL(location.href).searchParams.has('sheet'))
    await clickText('.project-view-nav','共享表格')
    await page.waitForFunction(()=>!!new URL(location.href).searchParams.get('sheet'))
    assert.equal(editorUrl(),sheet)
    console.log('PASS task snapshot independent from plan, archive, restore and navigation')
    const tmp=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'sheet-files-'))
    try{
      const X=require('exceljs'),book=new X.Workbook()
      const ws=book.addWorksheet('项目设置')
      ws.getCell('B2').value='条码'
      ws.getCell('B3').value='000008'
      ws.getCell('D2').value='总价'
      ws.getCell('D3').value={formula:'2*12',result:24}
      ws.getCell('E2').value='备注'
      ws.getCell('E3').value='=1+3'
      const second=book.addWorksheet('安装计划')
      second.getCell('A1').value='任务'
      second.getCell('A2').value='机柜安装'
      book.addWorksheet('内部备注',{state:'hidden'}).getCell('A1').value='隐藏内容'
      const source=path.join(tmp,'材料清单.xlsx')
      await book.xlsx.writeFile(source)
      await page.click('.ss-add')
      await clickText('.ss-types','导入文件')
      const file=await page.waitForSelector('.ss-file input')
      await file.uploadFile(source)
      await waitText('.ss-sample','000008')
      await waitText('.ss-file','导入全部 2 张可见工作表')
      assert.equal(await page.$eval('.ss-file input[type=checkbox]',e=>e.checked),true)
      await page.waitForSelector('button[form=ss-create]:enabled')
      await createTab()
      await textAt('B3','000008')
      await textAt('D3','24')
      await textAt('E3','=1+3')
      await fill('D4','=D3*3')
      await textAt('D4','72')
      await page.browserContext().setDownloadBehavior({policy:'allow',downloadPath:tmp})
      fs.unlinkSync(source)
      await page.click('button[aria-label="导出 Excel"]')
      for(let i=0;!fs.existsSync(source)&&i<100;i++)await new Promise(r=>setTimeout(r,100))
      assert.ok(fs.existsSync(source),'Excel download missing, received '+fs.readdirSync(tmp).join(','))
      const copy=new X.Workbook()
      await copy.xlsx.readFile(source)
      assert.deepEqual(copy.worksheets.map(t=>t.name),['项目设置','安装计划'])
      assert.equal(copy.worksheets[1].getCell('A2').value,'机柜安装')
      const wb=copy.worksheets[0]
      assert.equal(wb.getCell('B3').value,'000008')
      assert.equal(wb.getCell('C3').value,null)
      assert.equal(wb.getCell('D4').value,72)
      assert.equal(wb.getCell('E3').value,'=1+3')
      assert.equal(wb.getCell('D3').value,24)
      console.log('PASS Excel value import/export with column gaps, leading zeros, formulas as values and text')
    }finally{fs.rmSync(tmp,{recursive:true,force:true})}

    // Exercise worksheet navigation, shared column names and layout with two independent logins.
    {
      const bookId=editorUrl()
      const tabSel='.ss-tabs button[aria-current=page]'
      const activeTab=title=>page.waitForFunction((s,t)=>document.querySelector(s)?.textContent===t,{},tabSel,title)
      const tabKey=()=>new URL(page.url()).searchParams.get('tab')
      const switchTab=async name=>{
        await clickText('.ss-tabs',name)
        await activeTab(name)
        await saved()
      }
      const selectRange=async(k,dx,dy=0)=>{
        await select(k)
        await page.keyboard.down('Shift')
        for(let j=0;j<dx;j++)await page.keyboard.press('ArrowRight')
        for(let j=0;j<dy;j++)await page.keyboard.press('ArrowDown')
        await page.keyboard.up('Shift')
      }
      const style=async(name,color)=>{
        const selector='.ss-stylebar button[aria-label="'+name+'"]:enabled'
        await page.waitForSelector(selector)
        await page.click(selector)
        if(color){
          await page.waitForSelector('.ss-swatches')
          await page.click('.ss-swatches button[title="'+color+'"]')
        }
        await saved()
      }
      const rename=async(name,create=false)=>{
        await page.click(create?'.ss-add-tab':'.ss-tab-menu')
        const selector='#ss-tab-name input'
        await page.waitForSelector(selector)
        await page.$eval(selector,e=>e.select())
        await page.keyboard.sendCharacter(name)
        await page.click('button[form=ss-tab-name]')
        await activeTab(name)
        await page.waitForSelector(modal,{hidden:true})
        await saved()
      }
      await switchTab('安装计划')
      await textAt('A2','机柜安装')
      await rename('施工排期')
      await rename('设备验收',true)
      const thirdId=tabKey()
      assert.ok(thirdId&&thirdId!==bookId)
      await page.click('button[aria-label=自定义列名]')
      const headings=['设备名称','计划数量','已验收','完成率','负责人','计划日期','备注']
      const input='input[aria-label="A 列名称"]'
      await page.waitForSelector(input)
      await page.$eval(input,(el,text)=>{
        const clip=new DataTransfer()
        clip.setData('text/plain',text)
        el.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:clip}))
      },headings.join('\t'))
      assert.equal(await page.$eval('input[aria-label="G 列名称"]',el=>el.value),'备注')
      await shot('labels')
      await page.click('button[form=ss-labels]')
      await page.waitForSelector(modal,{hidden:true})
      await waitText('.ss-letters','设备名称')
      await textAt('A1','')
      await paste('A1',[
        ['机房扩容二期 · 到货验收'],
        ['机柜','8','8','=C2/B2','陈佳','12月8日','已完成'],
        ['光模块','120','96','=C3/B3','李雪','12月13日','待复核'],
        ['核心交换机','4','4','=C4/B4','赵颖','12月7日','已完成'],
        ['计算服务器','32','24','=C5/B5','张三','12月11日','分批验收'],
        ['光纤跳线','180','162','=C6/B6','王五','12月15日','第二批到货'],
        ['配电单元','16','16','=C7/B7','李明','12月9日','已完成'],
        ['合计','=SUM(B2:B7)','=SUM(C2:C7)','=C8/B8'],
      ].map(r=>r.join('\t')).join('\n'))
      await textAt('C8','310')
      await selectRange('A1',6)
      await style('合并单元格')
      await page.waitForSelector('[data-cell=A1][aria-colspan="7"]')
      assert.equal(await page.$(get('C1')),null)
      await style('居中')
      await style('加粗')
      await style('填充颜色','#dbeafe')
      await style('文字颜色','#1d4ed8')
      await page.select('.ss-stylebar [aria-label=字号]','16')
      await saved()
      await page.click('.ss-tools button[title=撤销]')
      await saved()
      await page.waitForFunction(()=>document.querySelector('[data-cell=A1]').style.fontSize==='')
      await page.click('.ss-tools button[title=重做]')
      await saved()
      await page.waitForFunction(()=>document.querySelector('[data-cell=A1]').style.fontSize==='16px')
      await select('A1')
      await page.keyboard.press('ArrowRight')
      await page.waitForSelector('[data-current][data-cell=H1]')
      await selectRange('D2',0,6)
      await style('百分比')
      await textAt('D3','80%')
      await selectRange('A8',6)
      await style('加粗')
      await style('填充颜色','#dcfce7')
      const dragSize=async(selector,dx,dy)=>{
        const target=await page.waitForSelector(selector)
        const rect=await target.boundingBox()
        const x=rect.x+rect.width/2-1,y=rect.y+rect.height/2-1
        await page.mouse.move(x,y)
        await page.mouse.down()
        await page.mouse.move(x+dx,y+dy,{steps:6})
        await page.mouse.up()
        await saved()
      }
      const cellSize=async k=>page.$eval(get(k),el=>[el.offsetWidth,el.offsetHeight])
      const [w,h]=await cellSize('A2')
      await dragSize('.ss-letters .ss-col-handle',26,0)
      await dragSize('.ss-line[aria-rowindex="3"] .ss-row-handle',0,12)
      assert.deepEqual(await cellSize('A2'),[w+26,h+12])
      await page.click('.ss-top .ss-primary')
      await page.waitForSelector('input[aria-label=表格链接]')
      const href=await page.$eval('input[aria-label=表格链接]',el=>el.value)
      assert.equal(new URL(href).searchParams.get('tab'),thirdId)
      await clickText(modal+' footer','取消')
      await open(href,editor)
      const peerPage=page
      await waitText('.ss-letters','设备名称')
      await activeTab('设备验收')
      await textAt('A1','机房扩容二期 · 到货验收')
      await textAt('D3','80%')
      assert.deepEqual(await cellSize('A2'),[w+26,h+12])
      assert.equal(await page.$eval(get('A1'),el=>el.style.fontWeight),'700')
      assert.equal(await page.$eval(get('A1'),el=>el.style.backgroundColor),'rgb(219, 234, 254)')
      await fill('C5','30')
      await select('C5')
      await focus(ownerPage)
      await textAt('C8','316')
      await textAt('D5','93.75%')
      await page.waitForSelector('[data-cell=C5][data-peer]')
      await select('D8')
      await shot('workbook')
      console.log('PASS real worksheet tabs, custom column names, merged cells, bold/fill, undo, resizing, peer updates')
      const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'sheet-export-'))
      try{
        const X=require('exceljs'),copy=new X.Workbook()
        const target=path.join(dir,'材料清单.xlsx')
        await page.browserContext().setDownloadBehavior({policy:'allow',downloadPath:dir})
        await page.click('button[aria-label="导出 Excel"]')
        for(let i=0;!fs.existsSync(target)&&i<120;i++)await new Promise(r=>setTimeout(r,100))
        await copy.xlsx.readFile(target)
        assert.deepEqual(copy.worksheets.map(t=>t.name),['项目设置','施工排期','设备验收'])
        const ws=copy.getWorksheet('设备验收')
        assert.deepEqual(ws.getRow(1).values.slice(1),headings)
        assert.equal(ws.getCell('A2').value,'机房扩容二期 · 到货验收')
        assert.equal(ws.getCell('G2').master.address,'A2')
        assert.equal(ws.getCell('A2').font.bold,true)
        assert.equal(ws.getCell('A2').fill.fgColor.argb,'FFDBEAFE')
        assert.equal(ws.getCell('D4').value,.8)
        assert.ok(ws.getCell('D4').numFmt.includes('%'))
        assert.equal(ws.getCell('C9').value,316)
        assert.equal(ws.getRow(3).height,(h+12)*.75)
        assert.ok(Math.abs(ws.getColumn(1).width-(w+26)/7)<.01)
        await page.click('.ss-add')
        await clickText('.ss-types','导入文件')
        const file=await page.waitForSelector('.ss-file input[type=file]')
        await file.uploadFile(target)
        await page.waitForSelector('.ss-file .ss-check')
        await page.click('.ss-file .ss-check input')
        await page.select('.ss-file select','设备验收')
        await page.click('.ss-file .ss-check:last-of-type input')
        await createTab()
        await waitText('.ss-letters','设备名称')
        await textAt('A1','机房扩容二期 · 到货验收')
        await textAt('C8','316')
        assert.equal(await page.$$eval('.ss-tabs .ss-tab',els=>els.length),1)
        await page.goto(href,{waitUntil:'networkidle2'})
        await activeTab('设备验收')
      }finally{fs.rmSync(dir,{recursive:true,force:true})}
      await focus(peerPage)
      await page.setViewport({width:390,height:844,isMobile:true,hasTouch:true})
      await fits('.ss-top')
      await fits('.ss-bottom')
      await page.tap(get('A2'))
      await shot('phone-book')
      await page.close()
      await focus(ownerPage)
      await page.click('.ss-tab-menu')
      await clickText('.ss-tab-actions','复制工作表')
      await activeTab('设备验收 副本')
      await textAt('C8','316')
      await page.click('.ss-tab-menu')
      await clickText('.ss-tab-actions','← 左移')
      await page.waitForSelector(modal,{hidden:true})
      assert.equal(await page.$eval('.ss-tabs .ss-tab:nth-child(3) span',e=>e.textContent),'设备验收 副本')
      await page.click('.ss-tab-menu')
      await clickText('.ss-tab-actions','归档工作表')
      await clickText(modal+' footer','确认归档')
      await page.waitForSelector(modal,{hidden:true})
      await activeTab('项目设置')
      await page.click('.ss-tab-menu')
      await clickText('.ss-archived','恢复工作表')
      await activeTab('设备验收 副本')
      await fill('D10','=$B2-C2')
      await select('D10')
      const start=await (await page.waitForSelector('.ss-fill')).boundingBox()
      const finish=await (await page.waitForSelector(get('D12'))).boundingBox()
      await page.mouse.move(start.x+3,start.y+3)
      await page.mouse.down()
      await page.mouse.move(finish.x+40,finish.y+10,{steps:6})
      await page.mouse.up()
      await saved()
      await textAt('D11','24')
      await textAt('D12','0')
      await select('D11')
      assert.equal(await page.$eval(bar,e=>e.value),'=$B3-C3')
      const go=async text=>{
        await page.click('.ss-formula output button')
        await page.waitForSelector('.ss-formula output input')
        await page.keyboard.sendCharacter(text)
        await page.keyboard.press('Enter')
        await page.waitForFunction(t=>document.querySelector('.ss-formula output')?.textContent===t,{},text.toUpperCase())
      }
      await go('d10:f10')
      await page.keyboard.down('Control')
      await page.keyboard.press('r')
      await page.keyboard.up('Control')
      await saved()
      await textAt('E10','7')
      await go('Z100')
      await page.waitForSelector('[data-current][data-cell=Z100]',{visible:true})
      await page.keyboard.sendCharacter('末行')
      await page.keyboard.press('Enter')
      await saved()
      await textAt('Z100','末行')
      await go('A1:G1')
      await page.waitForSelector('[data-current][data-cell=A1]')
      console.log('PASS drag fill, locked column, fill-right shortcut, and selecting a distant range by name box')
      await switchTab('项目设置')
      await textAt('D4','72')
      assert.equal(editorUrl(),bookId)
      console.log('PASS full XLSX round trip, import first row as labels, phone view, duplicate, move, archive and recover tabs')
    }
    // Drop the network after the server committed a value. The same operation
    // ID must be retried without recording a second edit or losing the next one.
    const imported=editorUrl()
    const original=await api(owner,route(p)+'?sheet='+imported)
    const initial=active(original).revision
    let lost=true,requestId=null,retried=false
    const intercept=async request=>{
      if(request.method()==='POST'&&request.url().endsWith('/sheets')){
        const body=JSON.parse(request.postData())
        if(body.action==='cells'){
          if(lost){
            lost=false
            requestId=body.requestId
            await api(owner,route(p),body)
            await request.abort('failed')
            return
          }
          if(requestId===body.requestId)retried=true
        }
      }
      await request.continue()
    }
    await page.setRequestInterception(true)
    page.on('request',intercept)
    await select('G4')
    await page.keyboard.sendCharacter('已收到')
    await page.keyboard.press('Enter')
    await waitText(modal,'尚未保存')
    assert.match(await page.$eval(modal+' textarea',e=>e.value),/G4\t已收到/)
    await clickText(modal+' footer','重试保存')
    await saved()
    assert.equal(retried,true)
    await textAt('G4','已收到')
    const current=await api(owner,route(p)+'?sheet='+imported)
    assert.equal(active(current).revision,initial+1)
    assert.equal(current.cells.G4,'已收到')
    await page.setRequestInterception(false)
    page.off('request',intercept)
    await fill('G5','已核对')
    await page.reload({waitUntil:'networkidle2'})
    await textAt('G4','已收到')
    await textAt('G5','已核对')
    console.log('PASS lost acknowledgement, exact retry and refresh persistence')

    await open(loc+'?sheet='+imported,editor)
    await textAt('G5','已核对')
    // Finish the editor's cursor announcement before revoking write access.
    // Subsequent requests must be reads only, with no stale write attempt.
    const cursor=page.waitForResponse(res=>{
      if(!res.url().endsWith('/sheets')||res.request().method()!=='POST')return false
      const body=JSON.parse(res.request().postData())
      return body.action==='presence'&&body.cell==='G6'
    })
    await select('G6')
    await page.keyboard.sendCharacter('待确认')
    await page.waitForSelector('.ss-cell.editing')
    assert.equal((await cursor).status(),200)
    const last=await api(owner,route(p)+'?sheet='+imported)
    await api(owner,route(p),mutate(imported,'share',active(last).revision,
      {audience:'project',grants:[{id:editor.user.id,access:'view'}]}))
    await waitText(modal,'尚未保存')
    assert.equal(await page.$eval(modal+' textarea',e=>e.value),'G6\t待确认')
    await clickText(modal+' footer','舍弃待保存内容并刷新')
    await waitText('.ss-state','只读')
    assert.equal(await page.$('.ss-input'),null)
    assert.equal((await api(owner,route(p)+'?sheet='+imported)).cells.G6,undefined)
    console.log('PASS losing write permission mid-edit protects local input without saving a stale change')

    assert.deepEqual(errors,[])
  }catch(e){
    console.error('UI failure',page?.url()?.split('?')[0],errors.slice(0,4))
    if(page&&!page.isClosed()){
      console.error(await page.evaluate(()=>({current:document.querySelector('.project-view-nav [aria-current]')?.textContent,
        status:document.querySelector('.ss-state')?.textContent,active:document.activeElement?.getAttribute('aria-label'),
        issue:document.querySelector('dialog [role=alert],.ss-empty')?.textContent.slice(0,120)})))
      await shot('failure')
    }
    throw e
  }finally{await browser.close()}
}
run().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{
  try{
    for(const r of (await query('SELECT user_id FROM team_members WHERE team_id=ANY($1::uuid[])',[teams])).rows)ids.add(r.user_id)
    await query('DELETE FROM projects WHERE team_id=ANY($1::uuid[])',[teams])
    await query('DELETE FROM team_resources WHERE team_id=ANY($1::uuid[])',[teams])
    await query('DELETE FROM teams WHERE id=ANY($1::uuid[])',[teams])
    await query('DELETE FROM users WHERE id=ANY($1::uuid[])',[[...ids]])
  }finally{await db.end()}
})
