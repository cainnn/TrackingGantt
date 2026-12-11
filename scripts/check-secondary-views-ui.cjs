// Runs inside the team-directory test with isolated, disposable project data.
const assert=require('node:assert/strict')
module.exports=async function checkSecondaryViews(browser,projectUrl,member){
  const page=await browser.newPage()
  const tab=async name=>{
    await page.waitForSelector('.project-view-nav')
    await page.$eval('.project-view-nav',(nav,n)=>[...nav.querySelectorAll('button')].find(b=>b.textContent===n).click(),name)
  }
  const click=async(scope,name)=>{
    const handle=await page.waitForFunction((scope,name)=>[...document.querySelectorAll(scope+' button')].find(b=>b.getClientRects().length&&!b.disabled&&b.textContent.trim()===name),{},scope,name)
    await handle.asElement().click()
  }
  const create=async name=>{
    await page.type('.view-create-task input',name)
    await click('.view-create-task','添加到计划')
  }
  try{
    await page.setViewport({width:1480,height:920})
    await page.goto(projectUrl)
    await page.waitForSelector('.gantt-load-switch button')
    await page.click('.gantt-load-switch button')
    await page.waitForSelector('.gantt-load-drawer .load-table')
    assert.ok(await page.$('[data-timeline-scroll]'))
    await page.click('.gantt-load-switch button')
    await tab('看板')
    await page.waitForSelector('[aria-label="看板分组"]')
    await page.select('[aria-label="看板分组"]','priority')
    await page.waitForSelector('[aria-label="在紧急中添加任务"]')
    await page.click('[aria-label="在紧急中添加任务"]')
    await create('跨视图紧急任务')
    await tab('日历')
    await page.waitForSelector('[aria-label="2026-12-16 当日任务"]')
    await page.click('[aria-label="2026-12-16 当日任务"]')
    await click('.calendar-agenda','＋ 添加任务')
    await create('日历排期验收')
    await page.select('[aria-label="日历范围"]','week')
    assert.equal((await page.$$('.calendar-week-row')).length,1)
    await page.click('[data-action=save-plan]')
    await click('body','确认并保存')
    const id=new URL(projectUrl).pathname.split('/').pop()
    await page.waitForFunction(async id=>{
      const r=await fetch('/api/projects/'+id+'/workspace').then(r=>r.json())
      return Object.values(r.value.taskMeta).some(m=>m.priority==='urgent')
    },{polling:200},id)
    await page.reload()
    await tab('看板')
    await page.waitForSelector('[aria-label="看板分组"]')
    await page.select('[aria-label="看板分组"]','priority')
    await page.waitForFunction(()=>[...document.querySelectorAll('.board-column')].some(c=>c.querySelector('h3').textContent.includes('紧急')&&c.textContent.includes('跨视图紧急任务')))
    await page.select('[aria-label="跨视图紧急任务看板分组"]','low')
    await page.waitForFunction(()=>[...document.querySelectorAll('.board-column')].some(c=>c.querySelector('h3').textContent.includes('低')&&c.textContent.includes('跨视图紧急任务')))
    await tab('日历')
    await page.waitForSelector('[aria-label="2026-12-16 当日任务"]')
    await page.click('[aria-label="2026-12-16 当日任务"]')
    await page.waitForFunction(()=>document.querySelector('.calendar-agenda')?.textContent.includes('日历排期验收'))
    await tab('人员')
    const sat='[aria-label="'+member+' 周六"]'
    await page.waitForSelector(sat+':enabled')
    const persisted=page.waitForResponse(r=>r.request().method()==='PATCH'&&r.url().endsWith('/workspace')&&r.ok())
    await page.click(sat);await persisted
    await tab('工作负载')
    await page.waitForFunction(name=>[...document.querySelectorAll('.load-table tbody tr')].some(row=>row.querySelector('th').textContent===name&&[...row.querySelectorAll('td button')].some((b,i)=>new Date(document.querySelector('[aria-label="工作负载起始日期"]').value+'T00:00:00Z').getUTCDay()+i===6&&b.title.includes('容量 8 小时'))),{},member)
    await tab('仪表盘')
    await page.waitForFunction(()=>document.querySelector('[aria-label="项目仪表盘"]')?.textContent.includes('8.00'))
    await page.waitForSelector('.dashboard-bar:not(:disabled)')
    await page.click('.dashboard-bar:not(:disabled)')
    assert.ok(await page.$('.view-card .calendar-task'))
    console.log('看板优先级、日历建任务、草稿保存、人员工作日、负载抽屉、仪表盘预算和任务明细通过浏览器验收')
  }finally{await page.close()}
}
