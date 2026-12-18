// Real project header, responsive toolbar and downloads on an isolated local instance.
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const puppeteer = require('puppeteer')
const XLSX = require('xlsx')

const base = process.argv[2] || 'http://127.0.0.1:3176'
assert.equal(new URL(base).hostname, '127.0.0.1', 'Use the isolated local test server')
const output = fs.mkdtempSync(path.join(os.tmpdir(), 'gantt-project-header-'))
console.log('Output:', output)
const errors = [], projects = [], mutations = []
const downloadDialog = 'dialog[aria-label="导出甘特图"][open]'
const title = '.project-workspace-header'
const tasks = '.gantt-tool-row'
const nav = '.project-view-nav'
const fields = '.list-field-menu'
const save = '[data-action=save-plan]'
const more = '.chart-more-tools'
const projectMenu = '[aria-label="更多项目操作"]'
const settings = '.project-settings-dialog[open]'
const today = new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date())
const date = day => new Date(Date.parse(today+'T00:00:00Z') + (day-14)*86400000).toISOString().slice(0,10)
let page, browser, token
const frames = () => page.evaluate(() => new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))))
const visible = selector => page.waitForSelector(selector, {visible:true})
const gone = selector => page.waitForSelector(selector, {hidden:true})
const shot = async name => {
  await page.mouse.move(1,1)
  await frames()
  await page.screenshot({path:path.join(output, name+'.png')})
}
async function click(scope, label) {
  const button = await page.waitForFunction((scope, label) =>
    [...document.querySelectorAll(scope+' button')].find(el=>el.textContent.trim()===label && !el.disabled && el.getClientRects().length),
    {}, scope, label)
  await button.asElement().click()
}
async function api(route, method='GET', body) {
  const res = await fetch(base+'/api'+route, {
    method, headers:{ 'Content-Type':'application/json', 'x-gantt-confirmed-save':'1', ...(token && {Authorization:'Bearer '+token}) },
    body:body && JSON.stringify(body), signal:AbortSignal.timeout(30000),
  })
  const data = await res.json()
  assert.ok(res.ok && data.ok, route+' '+(data.error || res.status))
  return data.value
}

async function fixture(hourly) {
  const at = d => date(d) + (hourly ? 'T09:00' : '')
  const project = await api('/projects', 'POST', {
    name:hourly ? '网络扩容工程 · 工时与排程联调' : '网络扩容工程 【实施计划 '+today+'】',
    planning_status:'draft', start_date:at(1), status_date:at(14), time_granularity:hourly?'hour':'day', use_template:false,
  })
  projects.push(project.id)
  const rows = []
  function add(name, parent_id, start, end) {
    const id = randomUUID()
    rows.push({ id, name, task_code:String(rows.length+1), parent_id, order_index:rows.length,
      start_date:at(start), end_date:at(end), duration:(end-start)*1440, duration_unit:hourly?'hour':'day',
      is_milestone:start===end, auto_schedule:false })
    return id
  }
  const group = add('柳州',null,4,22)
  const children = ['现场勘查','配套采购申请','设备到货验收','机柜安装','电源线布放','光缆接续','服务器上架','交换机联调','业务连通测试']
    .map((name,i)=>add(name,group,4+i*2,6+i*2))
  const second = add('玉林',null,22,27)
  const target = add('现场复核',second,22,24)
  add('联合验收',second,24,27)
  add('资料齐备',second,27,27)
  add('工程移交',null,27,29)
  if (hourly) for (let i=0; i<70; i++) add('小时检查 '+i, null, 27,28)
  await api('/tasks/'+project.id,'POST',rows)
  await api('/dependencies/'+project.id,'POST',{from_task_id:children.at(-1),to_task_id:target,type:2,lag:0})
  return {project, rows, group, children, second}
}

async function open(f) {
  await page.goto(base+'/projects/'+f.project.id,{waitUntil:'networkidle2'})
  await visible('[data-task-row="'+f.group+'"]')
  await visible('.project-star')
  await visible('.chart-export-button')
  await frames()
}

async function checkSizes() {
  const widths = [1920,1700,1600,1500,1465,1455,1454,1440,1400,1395,1370,1345,1344,1310,1280,1265,
    1200,1185,1184,1150,1135,1100,1075,1074,1024,992,960,955,954,953,900,851,850,800,772,
    771,768,740,700,660,570,541,540,500,440,431,430,412,391,390,375,360,351,350,340,320]
  const mistakes=[]
  for(const width of widths) {
    await page.setViewport({width,height:844})
    await frames()
    const layout = await page.evaluate(()=>{
      const $ = s => document.querySelector(s)
      const rect = s => $(s).getBoundingClientRect()
      const check = s => $(s).scrollWidth <= $(s).clientWidth+1
      const fits = s => {
        const e=$(s), b=e?.getBoundingClientRect()
        return b && b.width>0 && b.left>=0 && b.right<=innerWidth+1 && e.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2))
      }
      const area=rect('.project-view-bar')
      const row=rect('.gantt-tool-row')
      const date=rect('.project-progress-slot input[type=text]')
      const save=rect('[data-action=save-plan]')
      const heading=rect('.project-workspace-header')
      return {
        top:heading.top===0 && Math.abs(heading.bottom-area.top)<2 && Math.abs(area.bottom-row.top)<2,
        height:innerWidth<=540 || row.bottom<=120,
        fits:['.project-view-bar','.project-workspace-header','.gantt-tool-row'].every(check),
        mobileTabs:innerWidth>540 || check('.project-view-nav'),
        end:fits('.chart-more-tools') && fits('[data-action=toggle-fullscreen]') && fits('.project-star')
          && fits('.gantt-view-trigger') && !document.querySelector('[aria-label="显示设置"]') && fits('.chart-project-link'),
        links:rect('.chart-project-link').right <= rect('.gantt-view-trigger').left
          && (row.width < 450 || (fits('.chart-export-button')
            && rect('.chart-export-button').right <= rect('.chart-project-link').left)),
        reachable:fits('.project-heading-actions button[aria-haspopup=menu]') && fits('[aria-label="时间轴缩放"]'),
        date:date.width>0 && date.right<=save.left+1 && save.right<=innerWidth+1 && Math.abs(date.y-save.y)<3,
      }
    })
    for(const [name,ok] of Object.entries(layout)) if(!ok) mistakes.push([width,name])
  }
  assert.deepEqual(mistakes,[])
  console.log('PASS '+widths.length+' viewport widths, reachable controls, separate date and save')
}

async function checkHeader(f) {
  await page.setViewport({width:1700,height:928})
  await open(f)
  assert.deepEqual(await page.$$eval(nav+' button',els=>els.map(e=>e.innerText)), ['甘特图','看板','列表','共享表格','日历','工作负载','人员','仪表盘'])
  assert.equal(await page.$(nav+' svg'),null)
  assert.equal(await page.$eval('.project-title-row h1',el=>el.textContent), f.project.name)
  assert.equal(await page.$eval('.project-star',el=>el.getAttribute('aria-pressed')),'false')
  await page.click('[data-task-toggle="'+f.second+'"]')
  await gone('[data-group-add="'+f.second+'"]')
  await shot('01-desktop')
  await page.setViewport({width:1700,height:928,deviceScaleFactor:2})
  await frames()
  const clip=await page.evaluate(()=>{
    const main=document.querySelector('main').getBoundingClientRect()
    const bottom=document.querySelector('.gantt-tool-row').getBoundingClientRect().bottom
    return {x:main.x, y:0, width:main.width, height:bottom+1}
  })
  await page.screenshot({path:path.join(output,'02-header.png'),clip})
  await page.setViewport({width:1700,height:928})
  await page.click('.project-star')
  await page.waitForSelector('.project-star[aria-pressed=true]')
  assert.equal(await page.$eval(save,el=>el.disabled),true)
  await page.reload({waitUntil:'networkidle2'})
  await visible('.project-star[aria-pressed=true]')
  await page.click('.project-folder-link')
  await visible('select[aria-label="项目排序"]')
  await page.select('select[aria-label="项目排序"]','starred')
  await visible('.project-card:first-child .project-starred')
  assert.equal(await page.$eval('.project-card:first-child h3',el=>el.innerText),f.project.name)
  await open(f)
  await page.click('.project-settings-trigger')
  await visible(settings)
  assert.equal(await page.$eval(settings+' h3',el=>el.textContent), f.project.name)
  await shot('03-settings')
  await page.click(settings+' input[value=manual]')
  await page.waitForSelector(title+' input[value=manual]:checked')
  await page.waitForSelector(save+':enabled')
  await page.click(settings+' input[value=auto]')
  await page.waitForSelector(title+' input[value=auto]:checked')
  await page.waitForSelector(save+':disabled')
  await page.keyboard.press('Escape')
  await gone(settings)
  assert.ok(await page.$eval('.project-settings-trigger',el=>el===document.activeElement))
  await page.click('button'+projectMenu)
  await visible('[role=menu]'+projectMenu)
  await page.keyboard.press('End')
  await page.keyboard.press('Escape')
  await gone('[role=menu]'+projectMenu)
  assert.ok(await page.$eval('button'+projectMenu,el=>el===document.activeElement))
  await page.click('.project-star')
  await visible('.project-star[aria-pressed=false]')
  await page.click(title+' [data-action=status-versions]')
  await visible('[data-status-versions][open]')
  await page.keyboard.press('Escape')
  await gone('[data-status-versions][open]')
  await page.click(tasks+' .chart-field-button')
  await visible(fields)
  await visible(fields+' select:focus')
  assert.equal(await page.$eval(nav+' [aria-current=page]',el=>el.innerText),'列表')
  assert.equal(await page.$eval(fields+' select',e=>e.value),'')
  await page.keyboard.press('Escape')
  await gone(fields)
  await click(nav,'甘特图')
  await visible('.chart-field-button')
  await click(nav,'列表')
  await visible('.task-list-toolbar')
  await frames()
  assert.equal(await page.$(fields),null,'ordinary list navigation must not reopen fields')
  await click(nav,'甘特图')
  await visible('.chart-field-button')
  await page.click('[data-task-cell="'+f.children[0]+'"][data-col=name]')
  await page.click('.chart-field-button')
  // The task drawer scrolls to the requested section and moves focus on the next frame.
  await visible('[aria-label="编辑任务"] section[aria-label="自定义字段"]:focus-within')
  await page.keyboard.press('Escape')
  await gone('[role=dialog][aria-label="编辑任务"]')
  await page.click('.sidebar-toggle')
  await page.waitForSelector('.workspace-shell.is-collapsed')
  await frames()
  await shot('04-wide-chart')
  await page.click('.sidebar-toggle')
  await gone('.workspace-shell.is-collapsed')
  await page.evaluate(()=>history.replaceState(null,'',location.pathname+'?unrelated=test#chart'))
  await page.click('.chart-project-link')
  await visible('.chart-member-link')
  assert.deepEqual(mutations,[], 'opening links never creates a temporary share')
  assert.equal(await page.evaluate(()=>window.copiedProjectLink),undefined)
  await page.click('.chart-member-link')
  await gone('.chart-link-panel')
  const expected = base+'/projects/'+f.project.id
  await page.waitForFunction(url => window.copiedProjectLink===url,{},expected)
  assert.deepEqual(mutations,[],'project links and personal settings never create shares or save changes')
  console.log('PASS favorites, account gallery, history, settings, Escape, project link, both custom field paths')
}

async function download(format,scope,settingsShot=false) {
  // Headless Chrome can overwrite a previous download with the same filename.
  const folder = fs.mkdtempSync(path.join(output,format+'-'+scope+'-'))
  await browser.defaultBrowserContext().setDownloadBehavior({policy:'allow',downloadPath:folder})
  await page.click('.chart-export-button')
  await visible(downloadDialog)
  const suffix = format==='jpeg'?'jpg':format
  await page.click(downloadDialog+' input[value="'+scope+'"]')
  await page.select(downloadDialog+' select', format)
  assert.equal(await page.$eval(downloadDialog+' select', el=>el.value),format)
  if(settingsShot)await shot('05-export')
  await page.click('[data-action=download-plan]')
  await page.waitForFunction(s=>!document.querySelector(s)||document.querySelector(s+' [role=alert]'),{timeout:65000},downloadDialog)
  assert.equal(await page.evaluate(s=>document.querySelector(s+' [role=alert]')?.innerText,downloadDialog),undefined)
  const file = () => fs.readdirSync(folder).find(name=>name.endsWith('.'+suffix))
  for(let i=0;i<150 && !file();i++)await new Promise(done=>setTimeout(done,100))
  assert.ok(file(),format+' file downloaded')
  const bytes=fs.readFileSync(path.join(folder,file()))
  assert.ok(bytes.length>1000,format+' file is not empty')
  if(format==='xlsx') {
    const book=XLSX.read(bytes)
    return XLSX.utils.sheet_to_json(book.Sheets['任务'])
  }
  if(format==='xml')assert.match(bytes.toString('utf8'),/<Project[ >]/)
  else assert.ok(bytes.subarray(0,4).toString('hex').startsWith({png:'89504e47',jpeg:'ffd8',pdf:'25504446',mpp:'d0cf11e0'}[format]),format+' file header')
}

async function checkExports(f) {
  await page.setViewport({width:1440,height:900})
  await open(f)
  await page.click('[data-task-toggle="'+f.second+'"]')
  await gone('[data-group-add="'+f.second+'"]')
  await shot('06-laptop')
  const collapsed = await download('xlsx','chart',true)
  assert.deepEqual(collapsed.map(r=>r['任务名称']),f.rows.filter(t=>t.parent_id!==f.second).map(t=>t.name))
  const all=await download('xlsx','all')
  assert.deepEqual(all.map(r=>r['任务名称']),f.rows.map(t=>t.name))
  assert.ok(all.find(r=>r['任务名称']==='现场复核')['前置依赖'])
  await page.click('[aria-controls=workspace-filter-panel]')
  await visible('#workspace-filter-panel')
  const query='[aria-label="筛选任务名称"]'
  await page.type(query,'设备到货')
  await page.click('[aria-label="关闭筛选器"]')
  await page.waitForFunction(()=>document.querySelector('[data-gantt-grid]').dataset.rowCount==='2')
  const filtered=await download('xlsx','chart')
  assert.deepEqual(filtered.map(r=>r['任务名称']),['柳州','设备到货验收'])
  assert.equal(filtered[0]['完成度'],all[0]['完成度'],'filtering does not change group progress')
  await page.click('[aria-controls=workspace-filter-panel]')
  await page.type(query,'无匹配')
  await page.click('[aria-label="关闭筛选器"]')
  await page.waitForFunction(()=>document.querySelector('[data-gantt-grid]').dataset.rowCount==='0')
  await page.click('.chart-export-button')
  await visible(downloadDialog)
  await page.click(downloadDialog+' input[value=chart]')
  assert.ok(await page.$('[data-action=download-plan]:disabled'))
  await page.keyboard.press('Escape')
  await gone(downloadDialog)
  await page.click('[aria-controls=workspace-filter-panel]')
  await click('#workspace-filter-panel','清除筛选器')
  await page.click('[aria-label="关闭筛选器"]')
  await visible('[data-task-row]')
  for(const format of ['png','jpeg','pdf','xml','mpp'])await download(format,'all')
  assert.deepEqual(mutations,[])
  console.log('PASS six formats, Excel row content, filter/empty filter, collapse, dependency and group context')
}

async function checkHistory(f) {
  await page.setViewport({width:1440,height:900})
  await open(f)
  await page.click('[data-action=status-versions]')
  for (const action of ['preview-status-version','save-status-version']) {
    const button=await visible('[data-action="'+action+'"]:enabled')
    await button.click()
  }
  await visible('[data-action=view-status-gantt]')
  await page.keyboard.press('Escape')
  await gone('[data-status-versions][open]')
  const endpoint='/projects/'+f.project.id+'/status-versions'
  assert.deepEqual(mutations,[['POST','/api'+endpoint]])
  const [version]=await api(endpoint)
  const {snapshot}=await api(endpoint+'?id='+version.id)
  const records=new Map(snapshot.records.map(row=>[row.taskId,row.percent]))
  await api('/tasks/'+f.project.id,'PUT',[{id:f.children[0],name:'当前计划的新任务名'}])
  await open(f)
  await click(nav,'看板')
  await visible('.project-multi-view')
  await page.click(title+' [data-action=status-versions]')
  await click('[data-status-versions]','已存版本')
  await visible('[data-status-version="1"] button')
  await page.click('[data-status-version="1"] button')
  await visible('[data-action=view-status-gantt]')
  await page.click('[data-action=view-status-gantt]')
  await visible('[data-status-review]')
  await visible('.chart-export-button')
  assert.equal(await page.$eval(nav+' [aria-current=page]',el=>el.innerText),'甘特图')
  assert.equal(await page.$(save),null)
  await page.click('.chart-project-link')
  await visible('.chart-link-notice')
  assert.match(await page.$eval('.chart-link-notice',el=>el.textContent),/当前已保存的计划.*历史版本/)
  assert.equal(await page.$('.chart-share-link'),null)
  await page.keyboard.press('Escape')
  await gone('.chart-link-panel')
  await visible('[data-status-review]')
  const history=await download('xlsx','all')
  assert.equal(history.length,f.rows.length)
  for(const row of f.rows) {
    const old=history.find(item=>item['任务名称']===row.name)
    assert.ok(old,row.name+' should remain in the historical version')
    assert.equal(old['完成度'],records.get(row.id))
  }
  await page.click('[data-status-review] button')
  await gone('[data-status-review]')
  await page.waitForFunction(()=>document.querySelector('[data-gantt-grid]')?.innerText.includes('当前计划的新任务名'))
  assert.deepEqual(mutations,[['POST','/api'+endpoint]])
  console.log('PASS opening historical versions from the board, frozen names and percentages on export, exit back to the current plan')
}

async function checkMobile(f) {
  await page.setViewport({width:1440,height:900})
  await open(f)
  if(f.rows.length>50) {
    const virtual = await page.$$('[data-task-row]')
    assert.ok(virtual.length < f.rows.length)
    const rows = await download('xlsx','chart')
    assert.deepEqual(rows.map(r=>r['任务名称']),f.rows.map(t=>t.name))
    assert.ok(rows.every(r=>Object.hasOwn(r,'工期(小时)')))
  }
  await checkSizes()
  await page.setViewport({width:390,height:844,deviceScaleFactor:2})
  await frames()
  await shot(f.rows.length>50?'09-hourly-phone':'07-phone')
  await page.click(more)
  await visible('[data-toolbar-row=extra]')
  if(f.rows.length<=50)await shot('08-mobile-tools')
  await page.click('[data-toolbar-row=extra] .chart-export-button')
  await visible(downloadDialog)
  assert.ok(await page.$eval(downloadDialog,el=>el.scrollWidth<=el.clientWidth+1))
  await page.keyboard.press('Escape')
  await gone(downloadDialog)
  await gone('[data-toolbar-row=extra]')
  await page.click('button'+projectMenu)
  await click('[role=menu]'+projectMenu,'项目设置')
  await visible(settings)
  assert.ok(await page.$eval(settings,el=>el.scrollWidth<=el.clientWidth+1))
  await page.keyboard.press('Escape')
  await gone(settings)
  assert.deepEqual(mutations,[])
}

async function main() {
  assert.ok(process.env.WORKSPACE_TEST_PASSWORD,'Set the local test administrator password')
  token=(await api('/auth/login','POST',{login:process.env.WORKSPACE_TEST_USER||'admin',password:process.env.WORKSPACE_TEST_PASSWORD})).token
  const day = await fixture(false)
  const hourly = await fixture(true)
  browser=await puppeteer.launch({headless:true})
  page=await browser.newPage()
  page.setDefaultTimeout(10000)
  page.on('pageerror',e=>errors.push(e.message))
  page.on('dialog',async d=>{errors.push(d.message());await d.dismiss()})
  page.on('request',req=>{
    const path = new URL(req.url()).pathname
    if (path.startsWith('/api/') && !['GET','HEAD','OPTIONS'].includes(req.method())
      && path!=='/api/mpp/build' && !path.endsWith('/view-preferences')) mutations.push([req.method(),path])
  })
  await page.setCookie({name:'token',value:token,url:base})
  // Observe exactly what is copied, without replacing the host's clipboard.
  await page.evaluateOnNewDocument(()=>{
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copiedProjectLink=text}}})
  })
  await checkHeader(day)
  await checkExports(day)
  await checkMobile(day)
  await checkMobile(hourly)
  await checkHistory(day)
  assert.deepEqual(errors,[])
  console.log('PASS phone actions and off-screen hourly rows, no unexpected writes or public shares')
}
main().catch(async err=>{
  console.error(err,errors,mutations)
  if(page)await shot('error').catch(()=>{})
  process.exitCode=1
}).finally(async()=>{
  if(browser)await browser.close()
  for (const id of projects) await api('/projects/'+id,'DELETE')
})
