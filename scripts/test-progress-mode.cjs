// End-to-end regression using only disposable projects on a local test server.
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const puppeteer = require('puppeteer')

const base = process.argv[2] || 'http://127.0.0.1:3193'
assert.equal(new URL(base).hostname, '127.0.0.1')
let token, browser, projectId
async function api(path, method = 'GET', body, expectedError) {
  const response = await fetch(base + '/api' + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const data = await response.json()
  if (expectedError) {
    assert.equal(response.status, expectedError)
    assert.equal(data.ok, false)
    return data.error
  }
  assert.ok(response.ok && data.ok, method + ' ' + path + ': ' + (data.error || response.status))
  return data.value
}

async function run() {
  const auth = await api('/auth/login', 'POST', {
    login: process.env.SAVE_TEST_ROOT || 'admin', password: process.env.SAVE_TEST_PASSWORD || 'admin123',
  })
  token = auth.token
  const project = await api('/projects', 'POST', { name: '进度模式验收-' + randomUUID(), time_granularity: 'day',
    start_date: '2030-06-01', status_date: '2030-06-02' })
  projectId = project.id
  assert.equal(project.progress_mode, 'auto')
  const id = randomUUID()
  await api('/tasks/' + projectId, 'POST', [{ id, task_code: 'A', name: '两天任务', auto_schedule:false,
    start_date:'2030-06-01', end_date:'2030-06-03', duration:2880, duration_unit:'day', percent_done:0 }])
  browser = await puppeteer.launch({ headless:true, args:['--no-sandbox'] })
  const page = await browser.newPage()
  await page.setViewport({ width:1800, height:1000 })
  await page.emulateTimezone('Asia/Shanghai')
  page.setDefaultTimeout(16000)
  page.on('dialog', async dialog => { console.log(dialog.message()); await dialog.accept() })
  await page.setCookie({ name:'token', value:token, url:base })
  await page.goto(base + '/projects/' + projectId)
  const mode = '[data-mode-switch="project"] input[type=radio]'
  const choose = async value => {
    await page.click(mode + '[value=' + value + ']:enabled')
    await page.waitForSelector(mode + '[value=' + value + ']:checked')
  }
  const modal = '[role="dialog"][aria-label="编辑任务"]'
  const progress = '[data-project-progress]'
  const waitPercent = value => page.waitForFunction((s, p) => document.querySelector(s)?.textContent === p + '%', {}, progress, value)
  const waitForWork = () => page.waitForFunction(taskId => {
    const bar = document.querySelector('[data-task-bar="' + taskId + '"] [data-bar-background]')?.getBoundingClientRect()
    const view = document.querySelector('[data-timeline-scroll]')?.getBoundingClientRect()
    return bar && view && bar.right > view.left && bar.left < view.right
  }, {}, id)
  async function verifyTodayLayout() {
    const desktop = page.viewport()
    for (const width of [320, 390, 690]) {
      await page.setViewport({ width, height: 844 })
      await page.waitForFunction(() =>
        !!document.querySelector('.project-menu-tools [data-mode-switch=project]') === matchMedia('(max-width:540px)').matches)
      const layout = await page.$eval('[data-action=jump-today]', button => {
        // The text can overflow a fixed-width button without widening the document.
        const range = document.createRange()
        range.selectNodeContents(button)
        const text = range.getBoundingClientRect()
        const box = button.getBoundingClientRect()
        const save = document.querySelector('[data-action=save-plan]').getBoundingClientRect()
        return {
          label: button.innerText,
          fits: text.left >= box.left - 1 && text.right <= box.right + 1,
          separate: box.right <= save.left && save.right <= innerWidth,
        }
      })
      assert.ok(layout.fits && layout.separate, `Today overlaps save controls at ${width}px: ${JSON.stringify(layout)}`)
      assert.match(layout.label, /今天\s*\d{4}-\d{2}-\d{2}/)
    }
    await page.setViewport(desktop)
    await page.waitForSelector('.project-workspace-header [data-mode-switch=project]')
  }
  const verifyMarker = async (manual, cutoff) => {
    if (manual) {
      await page.waitForSelector('[data-today-marker=body]')
      assert.equal(await page.$('[data-status-date-handle]'), null)
      assert.equal(await page.$('[aria-label="状态日期"]'), null)
      const today = await page.evaluate(() => new Intl.DateTimeFormat('sv-SE', { timeZone:'Asia/Shanghai' }).format(new Date()))
      assert.equal(await page.$eval('[data-today-marker=label]', el => el.dataset.date.slice(0,10)), today)
      assert.equal(await page.$eval('[data-today-marker=label] text', el => el.textContent), '今天')
      await page.click('[data-action=jump-today]')
      await page.waitForFunction(() => {
        const label = document.querySelector('[data-today-marker=label]')?.getBoundingClientRect()
        return label?.left > 0 && label.right < innerWidth
      })
    } else {
      await page.waitForSelector('[data-status-date-handle=body]')
      assert.equal(await page.$('[data-today-marker]'), null)
      assert.equal(await page.$eval('[data-status-date-handle=label]', el => el.dataset.date.slice(0,10)),cutoff)
    }
  }
  async function button(label, root = 'body') {
    const find = (root,label) => [...(document.querySelector(root)?.querySelectorAll('button') || [])].find(b =>
      !b.disabled && b.getClientRects().length && [b.textContent.trim(), b.title, b.getAttribute('aria-label')].includes(label))
    await page.waitForFunction(find, {}, root, label)
    const handle = await page.evaluateHandle(find, root, label)
    await handle.evaluate(el => el.click())
    await handle.dispose()
  }
  async function saveAndVerify(expectedMode, expectedPercent) {
    await button('保存')
    await button('确认并保存')
    await page.waitForFunction(() => {
      const save = document.querySelector('[data-action=save-plan]')
      return save?.disabled && save.textContent.trim() === '保存'
    })
    const state = await api('/tasks/' + projectId + '?save_state=1')
    assert.equal(state.progressMode, expectedMode)
    assert.equal(state.tasks.find(t => t.id === id).percent_done, 35)
    const card = (await api('/projects')).find(p => p.id === projectId)
    assert.equal(card.progress, expectedPercent)
    await page.reload()
    await page.waitForSelector(mode + ':enabled')
    assert.equal(await page.$eval(mode + ":checked", el => el.value), expectedMode)
    await waitPercent(expectedPercent)
  }
  await page.waitForSelector(mode + ':enabled')
  await page.waitForSelector('[data-task-cell="' + id + '"][data-col=name]', {visible:true})
  await waitPercent(50)
  await verifyMarker(false, '2030-06-02')
  assert.equal(await page.$eval(mode + ':checked', e => e.value), 'auto')
  await page.focus(mode + '[value=auto]')
  await page.keyboard.press('ArrowRight')
  await waitPercent(0)
  await page.keyboard.press('ArrowLeft')
  await waitPercent(50)
  await page.waitForSelector('[data-action=save-plan]:disabled')
  await choose('manual')
  await waitPercent(0)
  await verifyTodayLayout()
  await verifyMarker(true)
  await page.click('[data-task-cell="' + id + '"][data-col="name"]')
  await button('编辑任务')
  const input = modal + ' input[aria-label="填报完成比例"]'
  await page.waitForSelector(input)
  await page.focus(modal + ' input[aria-label="调整任务完成比例"]')
  await page.keyboard.press('ArrowRight')
  assert.equal(await page.$eval(input, e => e.value), '10')
  await page.click(input, {clickCount:3})
  await page.keyboard.press('Backspace')
  await page.type(input, '35')
  await button('保存', modal)
  await waitPercent(35)
  await saveAndVerify('manual', 35)
  await waitForWork()
  await verifyTodayLayout()
  await verifyMarker(true)
  assert.equal((await api('/tasks/' + projectId + '?save_state=1')).statusDate.slice(0,10), '2030-06-02')
  await api('/projects/' + projectId, 'PUT', { status_date: '2030-06-04' })
  await page.reload()
  await page.waitForSelector(mode + ':enabled')
  await waitPercent(35)
  await choose('auto')
  await waitPercent(100)
  await saveAndVerify('auto', 100)
  await waitForWork()
  await verifyMarker(false, '2030-06-04')
  const dated = (await api('/versions/' + projectId + '?list=1')).find(v => v.status_date)
  assert.ok(dated)
  await choose('manual')
  await waitPercent(35)
  await saveAndVerify('manual', 35)
  await verifyMarker(true)
  assert.equal((await api('/tasks/' + projectId + '?save_state=1')).statusDate.slice(0,10), '2030-06-04')
  const snapshots = await api('/versions/' + projectId + '?list=1')
  assert.equal(snapshots[0].status_date, null)
  const latest = (await api('/versions/' + projectId + '?id=' + snapshots[0].id)).snapshot
  assert.equal(latest.tracking_status_date.slice(0,10), '2030-06-04')
  assert.equal(latest.progress_mode,'manual')
  assert.equal((await api('/versions/' + projectId + '?id=' + dated.id)).snapshot.progress_mode, 'auto')
  const workspace = '/projects/' + projectId + '/workspace'
  const rev = (await api(workspace)).revision
  const patch = { action:'task', taskId:id, patch:{stage:'done'}, revision:rev, progressMode:'manual', expectedPercent:35 }
  for (const bad of [{expectedPercent:40},{progressMode:'auto'},{revision:rev + 1}]) {
    await api(workspace, 'PATCH', {...patch,...bad}, 409)
    assert.equal((await api(workspace)).revision, rev)
    assert.equal((await api('/tasks/' + projectId + '?save_state=1')).tasks[0].percent_done, 35)
  }
  const board = '[aria-label="两天任务看板分组"]', list = '[aria-label="两天任务的流程状态"]'
  async function updateStage(selector, stage, percent) {
    await page.waitForSelector(selector + ':enabled')
    const saved = page.waitForResponse(r => r.url().endsWith(workspace) && r.request().method() === 'PATCH')
    await page.select(selector, stage)
    const result = await saved
    assert.equal(result.status(),200)
    await page.waitForSelector(selector + ':enabled')
    await waitPercent(percent)
    assert.equal(await page.$eval(selector,el => el.value),stage)
    const state = await api('/tasks/' + projectId + '?save_state=1')
    assert.equal(state.tasks[0].percent_done, percent)
    assert.equal(state.statusDate.slice(0,10),'2030-06-04')
    assert.equal((await api('/projects')).find(p => p.id === projectId).progress, percent)
  }
  await button('看板', '.project-view-nav')
  await page.waitForSelector(board + ':enabled')
  assert.equal(await page.$eval(board,el=>el.value),'in_progress')
  await updateStage(board,'done',100)
  await button('列表', '.project-view-nav')
  await page.waitForSelector(list + ':enabled')
  assert.equal(await page.$eval(list,el=>el.value),'done')
  await updateStage(list,'closed',100)
  await updateStage(list,'open',0)
  await updateStage(list,'in_progress',1)
  await button('甘特图', '.project-view-nav')
  await page.waitForSelector('[data-action=save-plan]:disabled')
  await page.reload()
  await waitPercent(1)
  await choose('auto')
  await waitPercent(100)
  await verifyMarker(false,'2030-06-04')
  await choose('manual')
  await waitPercent(1)
  await page.waitForSelector('[data-action=save-plan]:disabled')
  // Restore a disposable ordinary snapshot after switching the stored cutoff.
  await api('/projects/' + projectId, 'PUT', { status_date:'2030-06-20', progress_mode:'auto' })
  await api('/versions/' + projectId + '/restore', 'POST', {id:snapshots[0].id})
  const restored = await api('/tasks/' + projectId + '?save_state=1')
  assert.equal(restored.statusDate.slice(0,10), '2030-06-04')
  assert.equal(restored.progressMode, 'manual')
  assert.equal(restored.tasks[0].percent_done, 35)
  console.log('PASS today, retained cutoff, snapshot isolation and restore, slider, stale edits and board/list progress')
  console.log('Browser, saved tasks, project cards and reloads agree across auto → manual → auto → manual')
}

run().catch(err => { console.error(err); process.exitCode = 1 }).finally(async () => {
  if (browser) await browser.close()
  if (projectId) await api('/projects/' + projectId, 'DELETE')
})
