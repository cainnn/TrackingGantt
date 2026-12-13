// End-to-end regression using only disposable projects on a local test server.
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const puppeteer = require('puppeteer')

const base = process.argv[2] || 'http://127.0.0.1:3193'
assert.equal(new URL(base).hostname, '127.0.0.1')
let token, browser, projectId
async function api(path, method = 'GET', body) {
  const response = await fetch(base + '/api' + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const data = await response.json()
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
  assert.equal(await page.$eval(mode + ':checked', e => e.value), 'auto')
  await page.focus(mode + '[value=auto]')
  await page.keyboard.press('ArrowRight')
  await waitPercent(0)
  await page.keyboard.press('ArrowLeft')
  await waitPercent(50)
  await page.waitForSelector('[data-action=save-plan]:disabled')
  await choose('manual')
  await waitPercent(0)
  await page.click('[data-task-cell="' + id + '"][data-col="name"]')
  await button('编辑任务')
  const input = modal + ' input[aria-label="填报完成比例"]'
  await page.waitForSelector(input)
  await page.click(input, {clickCount:3})
  await page.keyboard.press('Backspace')
  await page.type(input, '35')
  await button('保存', modal)
  await waitPercent(35)
  await saveAndVerify('manual', 35)
  await api('/projects/' + projectId, 'PUT', { status_date: '2030-06-04' })
  await page.reload()
  await page.waitForSelector(mode + ':enabled')
  await waitPercent(35)
  await choose('auto')
  await waitPercent(100)
  await saveAndVerify('auto', 100)
  await choose('manual')
  await waitPercent(35)
  await saveAndVerify('manual', 35)
  console.log('Browser, saved tasks, project cards and reloads agree across auto → manual → auto → manual')
}

run().catch(err => { console.error(err); process.exitCode = 1 }).finally(async () => {
  if (browser) await browser.close()
  if (projectId) await api('/projects/' + projectId, 'DELETE')
})
