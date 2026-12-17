// Shared Chrome driver for the real, editable import wizard.
const assert=require('node:assert/strict')
const wizard='.pi-modal[open]'
async function openImport(page) {
  const entry='[data-toolbar-row=extra] button[aria-label="导入"]'
  if (!await page.$(entry)) await page.click('[data-toolbar-row=tasks] .chart-more-tools')
  await page.click(entry)
  await page.waitForSelector(wizard+' .pi-drop',{visible:true})
  assert.equal(await page.$('[data-toolbar-row=extra]'),null,'One click opens the unified wizard')
  const extensions=await page.$eval(wizard+' [aria-label="选择导入文件"]',el=>el.accept.split(','))
  for(const type of ['.xlsx','.xls','.csv','.mpp']) assert.ok(extensions.includes(type))
}
async function chooseImportFile(page,file) {
  await openImport(page)
  const [chooser]=await Promise.all([page.waitForFileChooser(),page.click(wizard+' .pi-drop button')])
  await chooser.accept([file])
}
async function step(page,n) {
  await page.waitForFunction(n=>document.querySelector('.pi-modal[open] .pi-step-'+n+':not([aria-busy="true"])')
    || document.querySelector('.pi-modal[open] [role="alert"]'),{timeout:90000},n)
  const errors=await page.$$eval(wizard+' [role="alert"]',els=>els.map(e=>e.textContent))
  assert.deepEqual(errors,[],`Import step ${n}: ${errors.join(' / ')}`)
  await page.waitForSelector(wizard+' .pi-step-'+n)
}
async function advance(page) {
  const button=await page.waitForSelector(wizard+' .pi-intro .pi-primary')
  assert.equal(await button.evaluate(b=>b.disabled),false,'Import action enabled')
  await button.click()
}
async function finishDraft(page,mode='merge') {
  const summary=await page.waitForSelector(wizard+' .pi-existing')
  assert.match(await summary.evaluate(el=>el.textContent),/可撤销/)
  await page.click(wizard+' input[value="'+mode+'"]')
  if (await page.$(wizard+' .pi-conflicts input:not(:checked)')) await page.click(wizard+' .pi-conflicts input')
  if(mode==='replace') {
    assert.ok(await page.$(wizard+' .pi-intro .pi-primary:disabled'),'replacement requires acknowledgement')
    await page.click(wizard+' .pi-existing input[type=checkbox]')
  }
  await advance(page)
  await page.waitForFunction(()=>!document.querySelector('.pi-modal[open]') || document.querySelector('.pi-modal[open] [role="alert"]'))
  assert.deepEqual(await page.$$eval(wizard+' [role="alert"]',els=>els.map(e=>e.textContent)),[])
  await page.waitForSelector('[data-action=save-plan]:enabled, #planning-wizard-title',{timeout:15000}).catch(async error=>{
    const details=await page.evaluate(()=>({rows:document.querySelectorAll('[data-task-row]').length,
      buttons:[...document.querySelectorAll('[data-action=save-plan]')].map(b=>[b.disabled,b.title]),
      wizard:document.querySelector('.pi-body')?.className,alerts:[...document.querySelectorAll('[role=alert]')].map(n=>n.textContent.slice(0,80))}))
    throw new Error('Draft after import '+JSON.stringify(details),{cause:error})
  })
  const review='[aria-labelledby="planning-wizard-title"]'
  if (await page.$(review)) {
    const warning=await page.$eval(review,e=>e.innerText)
    assert.match(warning,/导入/)
    await page.click(review+' input[name=schedule-choice][value=keep]')
    const confirm=await page.waitForFunction(selector=>[...document.querySelectorAll(selector+' button')].find(b=>b.innerText.trim()==='确定'),{},review)
    await confirm.asElement().click()
    await page.waitForSelector(review,{hidden:true})
    await page.waitForSelector('[data-action=save-plan]:enabled')
  }
}
async function applyFile(page,mode='merge') {
  await step(page,1)
  if(await page.$(wizard+' .pi-preview')) {
    await advance(page);await step(page,2)
    await advance(page);await step(page,3)
    const hasPeople=await page.$$eval(wizard+' .pi-field select',els=>els.some(el=>el.value==='assignee'))
    await advance(page)
    if(hasPeople) { await step(page,4);await advance(page) }
    await step(page,5)
  } else assert.ok(await page.$(wizard+' .pi-direct'),'MPP direct confirmation')
  await finishDraft(page,mode)
}
module.exports={step,advance,finishDraft,applyFile,wizard,openImport,chooseImportFile}
