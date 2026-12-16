// Called from the team-directory integration test with a temporary project and team.
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const XLSX = require('xlsx')

module.exports = async function checkList(browser, projectUrl, task) {
  const page = await browser.newPage()
  const files = await fs.mkdtemp(path.join(os.tmpdir(),'gantt-list-export-'))
  const list = '.project-task-list'
  const row = '[data-list-task="'+task+'"]'
  const tab = async name => {
    const handle = await page.waitForFunction(name => [...document.querySelectorAll('.project-view-nav > button')].find(b=>b.textContent===name),{},name)
    await handle.asElement().click()
  }
  const visibleButton = async (label,scope='body')=>{
    const el=await page.waitForFunction((label,scope)=>[...document.querySelectorAll(scope+' button')].find(b=>b.getClientRects().length && !b.disabled && b.textContent.trim()===label),{},label,scope)
    await el.asElement().click()
  }
  try {
    await page.setViewport({width:1520,height:900})
    await page.goto(projectUrl)
    await tab('列表')
    await page.waitForSelector(row)
    assert.equal(await page.$eval(list+' [aria-label="列表格式"]',e=>e.value),'grouped')
    await page.waitForFunction(sel=>document.querySelector(sel+' [data-column=budget]')?.textContent.endsWith('8.00'),{},row)
    assert.ok((await page.$eval(row+' [data-column=assigned]',e=>e.textContent)).includes('周末设备'))
    const shot=process.env.LIST_TEST_SCREENSHOT
    if (shot) await page.screenshot({path:shot})
    // The fixture ends after the status date. Closing it is a manual report.
    const stage = row+' [data-column=stage] select'
    const mode = '[data-mode-switch=project] input'
    await page.waitForSelector(mode+'[value=auto]:checked')
    assert.equal(await page.$(stage+' option[value=closed]:enabled'),null)
    await page.click(mode+'[value=manual]')
    await page.waitForSelector(stage+':disabled')
    await page.click('[data-action=save-plan]')
    await visibleButton('确认并保存')
    await page.waitForSelector(stage+':enabled')
    await page.waitForSelector(stage+' option[value=closed]:enabled')
    await page.select(stage,'closed')
    await page.waitForSelector('[aria-label="收起已关闭"]')
    await page.click('[aria-label="收起已关闭"]')
    assert.equal(await page.$(row),null)
    // Saving the stage refreshes the resource directory. Check the total once
    // the new budget is rendered, while the group still hides its task rows.
    await page.waitForFunction(()=>document.querySelector('.list-total [data-column=budget]')?.textContent.endsWith('8.00'))
    assert.equal(await page.$(row),null)
    assert.ok((await page.$eval('.list-total',e=>e.textContent)).includes('8.00'))
    await page.click('[aria-label="展开已关闭"]')
    await tab('看板')
    await page.waitForFunction(()=>[...document.querySelectorAll('.board-column')].some(col=>col.querySelector('h3')?.textContent.includes('已关闭') && col.textContent.includes('小时拖动')))
    await tab('列表')
    await page.click('[aria-label="在已关闭中添加任务"]')
    await page.type('.list-new-task input','分组新增验收')
    await visibleButton('添加到计划','.list-new-task')
    await page.waitForFunction(()=>document.querySelectorAll('[data-list-task]').length===2)
    await page.click('[data-action=save-plan]')
    await visibleButton('确认并保存')
    await page.waitForFunction(async id=>{
      const state=await fetch('/api/projects/'+id+'/workspace').then(r=>r.json())
      return Object.values(state.value.taskMeta).filter(m=>m.stage==='closed').length===2
    },{timeout:15000,polling:200},new URL(projectUrl).pathname.split('/').pop())
    await page.reload()
    await tab('列表')
    await page.waitForFunction(()=>document.querySelectorAll('[data-list-task]').length===2 && document.querySelectorAll('.list-group').length===1 && document.querySelector('.list-group').textContent.includes('已关闭'))
    await page.select('[aria-label="分组依据"]','assigned')
    await page.waitForFunction(()=>document.querySelectorAll('.list-group').length===2)
    await page.select('[aria-label="列表格式"]','flat')
    assert.equal(await page.$('.list-group'),null)
    await page.click(list+' [aria-label="添加或隐藏任务列"]')
    const columns='[role=dialog][aria-label="任务显示列"]'
    const endColumn=await page.waitForFunction(sel=>[...document.querySelectorAll(sel+' label')].find(l=>l.textContent==='完成日期'),{},columns)
    await endColumn.asElement().click()
    await page.click('[aria-label="关闭任务显示列"]')
    await page.click(list+' [aria-label="自定义字段"]')
    const picker='[role=dialog][aria-label="自定义字段"]'
    await page.click(picker+' input[type=checkbox]')
    await page.click('[aria-label="关闭自定义字段"]')
    const attribute=row+' [aria-label="小时拖动的验收台数"]'
    assert.equal(await page.$eval(attribute,b=>b.textContent),'0 台')
    await page.click(attribute)
    const editor='[role=dialog][aria-label="编辑自定义字段"]'
    const input=editor+' input[aria-label="验收台数"]'
    await page.waitForSelector(input)
    await page.click(input,{clickCount:3});await page.type(input,'12')
    await visibleButton('保存',editor)
    await page.waitForFunction(sel=>document.querySelector(sel)?.textContent==='12 台',{},attribute)
    await page.click('[data-action=save-plan]')
    await visibleButton('确认并保存')
    await page.waitForFunction(async ({project,task})=>{
      const {value}=await fetch('/api/tasks/'+project+'/'+task).then(r=>r.json())
      const field=value.task.custom_fields.find(f=>f.name==='验收台数')
      return field && value.task.custom_values[field.id]==='12' && value.task.start_date.includes('T01:00')
    },{polling:200},{project:new URL(projectUrl).pathname.split('/').pop(),task})
    await page.reload()
    await tab('列表')
    await page.waitForSelector(row+' [data-column=end]')
    assert.equal(await page.$eval(attribute,b=>b.textContent),'12 台')
    assert.equal(await page.$eval('[aria-label="列表格式"]',e=>e.value),'flat')
    await visibleButton('筛选器',list)
    await page.type('[aria-label="筛选任务名称"]','小时拖动')
    await visibleButton('完成','.workspace-filter-panel')
    assert.equal((await page.$$('[data-list-task]')).length,1)
    const cdp=await page.createCDPSession()
    await cdp.send('Page.setDownloadBehavior',{behavior:'allow',downloadPath:files})
    await visibleButton('导出',list)
    const file=path.join(files,'任务列表.xlsx')
    for(let i=0;i<100;i++){
      if(await fs.stat(file).then(s=>s.size>0,()=>false))break
      await new Promise(done=>setTimeout(done,100))
    }
    const book=XLSX.read(await fs.readFile(file))
    const rows=XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]],{header:1})
    assert.deepEqual(rows[0],['任务名称','已分配','开始日期','状态','预算（元）','完成日期','验收台数'])
    assert.equal(rows.length,2)
    assert.equal(rows[1][0],'小时拖动')
    assert.equal(rows[1][4],8)
    assert.equal(rows[1][6],'12 台')
    await page.setViewport({width:390,height:844})
    await page.$eval(row+' .list-actions select',el=>el.scrollIntoView({block:'nearest',inline:'nearest'}))
    await page.select(row+' .list-actions select','locate')
    await page.waitForFunction(()=>document.querySelector('.project-view-nav > [aria-current=page]')?.textContent==='甘特图')
    await page.waitForSelector(mode+'[value=manual]:checked')
    await page.click(mode+'[value=auto]')
    await page.waitForSelector('[data-action=save-plan]:enabled')
    await page.click('[data-action=save-plan]')
    await visibleButton('确认并保存')
    await page.waitForSelector('[data-action=save-plan]:disabled')
    await page.waitForSelector('[data-status-date-handle=body]')
    // The save button is disabled both in flight and after success. Confirm
    // that the next browser session will actually open in status-date mode.
    await page.waitForFunction(async id=>{
      const res=await fetch('/api/projects/'+id,{cache:'no-store'})
      return res.ok && (await res.json()).value?.progress_mode==='auto'
    },{polling:200},new URL(projectUrl).pathname.split('/').pop())
    console.log('列表验收通过：预算、分配、看板同步、分组新增并保存、列偏好、筛选导出及窄屏定位')
  } finally {
    await page.close()
    await fs.rm(files,{recursive:true,force:true})
  }
}
