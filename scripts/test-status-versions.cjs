// Use only an isolated local service with "npm run check" already run.
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const puppeteer = require('puppeteer')
const { makeCurrentPlanBaseline } = require('../.test-dist/lib/planBaseline.js')

const base = new URL(process.argv[2] || 'http://127.0.0.1:3186')
assert.ok(['127.0.0.1', 'localhost'].includes(base.hostname))
const password = process.env.WORKSPACE_TEST_PASSWORD
assert.ok(password, 'Set WORKSPACE_TEST_PASSWORD for the local test administrator')
const login = process.env.WORKSPACE_TEST_USER || 'admin'
const projects = [], users = [], errors = []
let admin, browser, page

async function api(path, body, options = {}) {
  const { token = admin, method = body ? 'POST' : 'GET', status, revision } = options
  const response = await fetch(new URL('/api' + path, base), { method,
    signal: AbortSignal.timeout(45000),
    headers: { 'Content-Type': 'application/json', 'x-gantt-confirmed-save': '1',
      ...(token && { Authorization: 'Bearer ' + token }), ...(revision && { 'x-gantt-plan-revision': revision }) },
    ...(body && { body: JSON.stringify(body) }),
  })
  const result = await response.json()
  const message = [method, path, response.status, result.error].join(' ')
  if (status != null) assert.equal(response.status, status, message)
  else assert.ok(response.ok && result.ok, message)
  return result.value
}
async function person(role) {
  const username = 'status_' + randomUUID().slice(0, 10)
  const password = randomUUID()
  const user = await api('/users', { username, role, email: username + '@example.invalid', password })
  users.push(user.id)
  return { id: user.id, username, password, token: (await api('/auth/login', { login: username, password }, { token: null })).token }
}
const state = id => api('/tasks/' + id + '?save_state=1')
const endpoint = id => '/projects/' + id + '/status-versions'
const read = id => api(endpoint(id) + '?prepare=1')
const bodyFor = (s, checks, extra = {}) => ({ id: randomUUID(), statusDate: s.plan.statusDate, progressMode: s.plan.progressMode,
  workspaceRevision: s.workspaceRevision, latestId: s.latestId, note: '截至本期核对', checks, ...extra })

async function makeProject(hourly = false, manual = false, token = admin) {
  const unit = hourly ? 60 : 1440
  const at = n => new Date(Date.UTC(2026, 11, hourly ? 8 : 1, hourly ? 19 : 0) + n * unit * 60000).toISOString().slice(0, 19)
  const { id } = await api('/projects', {
    name: '进度核对 · ' + (hourly ? '设备联调' : '机房扩容') + ' ' + randomUUID().slice(0, 6),
    status_date: at(5), progress_mode: manual ? 'manual' : 'auto', time_granularity: hourly ? 'hour' : 'day', use_template: false,
  }, { token })
  projects.push(id)
  const task = (index, name, start, end, extra = {}) => ({ id: randomUUID(), task_code: String(index), name,
    order_index: index - 1, start_date: at(start), end_date: at(end), duration: (end - start) * unit, duration_unit: 'minute',
    auto_schedule: false, percent_done: 0, ...extra })
  const a = task(1, '图纸会审', 0, 1, { percent_done: manual ? 100 : 33 })
  const b = task(2, '设备到货', 1, 4, { percent_done: 30 })
  const c = task(3, '机房安装', 6, 8, { auto_schedule: true })
  const d = task(4, '验收里程碑', 5, 5, { is_milestone: true, percent_done: manual ? 100 : 0 })
  await api('/tasks/' + id, [a, b, c, d])
  await api('/dependencies/' + id, { id: randomUUID(), from_task_id: b.id, to_task_id: c.id, type: 2, lag: unit })
  const before = await state(id)
  const baseline = makeCurrentPlanBaseline(before.tasks, before.revision, randomUUID(), '锁定原始排期', at(0))
  await api('/projects/' + id, { plan_baseline: baseline }, { method: 'PUT', revision: before.revision })
  return { id, path: endpoint(id), a, b, c, d, at, baseline, unit }
}

async function verifyApi() {
  const owner = await person('admin')
  const viewer = await person('view')
  const { id, path, a, b, c, d, at, baseline, unit } = await makeProject(false, false)
  const workspace = '/projects/' + id + '/workspace'
  const grant = { project: id, action: 'grant', members: [owner.id], access: 'edit', projectManager: true }
  await api('/team-directory', grant, { token: owner.token, status: 403 })
  await api('/team-directory', { ...grant, members: [viewer.id] }, { status: 400 })
  await api('/team-directory', grant)
  assert.equal((await api('/projects/' + id, undefined, { token: owner.token })).is_project_manager, true)
  assert.equal((await api('/team-directory?project=' + id)).members.find(m => m.id === owner.id).projectManager, true)
  const original = await read(id)
  assert.deepEqual(original.plan.planBaseline, baseline)
  assert.equal(original.latestId, null)
  const checks = [{ taskId: a.id, completed: true }, { taskId: b.id, completed: false, remaining: 3, note: '运输延后' },
    { taskId: d.id, completed: true }]
  const request = bodyFor(original, checks)
  const revision = original.plan.revision
  await api(path, undefined, { token: null, status: 401 })
  await api(path, undefined, { token: viewer.token, status: 404 })
  await api('/users/projects', { projectId: id, userId: viewer.id })
  assert.deepEqual(await api(path, undefined, { token: viewer.token }), [])
  await api(path + '?prepare=1', undefined, { token: viewer.token, status: 403 })
  await api(path, request, { revision, token: viewer.token, status: 403 })
  const share = await api('/share-links', { projectId: id }, { token: owner.token })
  const guest = await api('/share-links/' + share.code, undefined, { token: null })
  await api(path, undefined, { token: guest.token, status: 403 })
  await api(path, request, { revision, token: guest.token, status: 403 })
  await api(path, request, { status: 428 })
  await api(path, { ...request, checks: checks.slice(1) }, { revision, status: 400 })
  await api(path, { ...request, checks: [...checks, checks[0]] }, { revision, status: 400 })
  await api(path, { ...request, checks: [checks[0], { ...checks[1], remaining: 0 }, checks[2]] }, { revision, status: 400 })
  assert.equal((await state(id)).revision, revision)
  assert.deepEqual(await api(path), [])
  for (const [taskId, stage] of [[b.id, 'in_progress'], [c.id, 'done']]) {
    await api(workspace, { revision: original.workspaceRevision, taskId, action: 'task', patch: { stage } },
      { method: 'PATCH', status: 409 })
  }
  await api(workspace, { revision: original.workspaceRevision, taskId: b.id, action: 'task',
    patch: { stage: 'closed', priority: 'high', effortHours: 24 } }, { method: 'PATCH' })
  await api(path, request, { revision, status: 409 })
  const s = await read(id)
  const valid = bodyFor(s, checks, { snapshot: { tasks: [] }, author: 'forged', number: 42 })
  const first = await api(path, valid, { revision, token: owner.token, status: 201 })
  assert.equal(first.version.number, 1)
  assert.equal(first.version.author, owner.username)
  assert.equal(first.version.summary.shifted, 1)
  assert.equal(first.version.summary.unfinished, 1)
  const replay = await api(path, valid, { revision, token: owner.token, status: 200 })
  assert.equal(replay.version.id, first.version.id)
  assert.equal(replay.replay, true)
  await api(path, { ...valid, note: '不同的内容' }, { revision, token: owner.token, status: 409 })
  await api(path, valid, { revision, status: 409 })
  const frozen = await api(path + '?id=' + valid.id, undefined, { token: viewer.token })
  assert.equal(frozen.snapshot.tasks.length, 4)
  assert.equal(frozen.snapshot.dependencies.length, 1)
  assert.equal(frozen.snapshot.records.find(r => r.taskId === b.id).check.note, '运输延后')
  assert.equal(frozen.snapshot.tasks.find(t => t.id === b.id).end_date, at(8))
  assert.equal(frozen.snapshot.tasks.find(t => t.id === c.id).start_date, at(9))
  assert.equal(frozen.snapshot.tasks.find(t => t.id === c.id).duration, 2 * unit)
  assert.equal(first.plan.tasks.find(t => t.id === b.id).percent_done, 30)
  const meta = (await api(workspace)).taskMeta
  assert.equal(meta[a.id].stage, 'done')
  assert.equal(meta[b.id].priority, 'high')
  assert.equal(meta[b.id].effortHours, 24)
  assert.deepEqual(frozen.snapshot.planBaseline, baseline)
  assert.deepEqual(await api('/versions/' + id + '?list=1'), [])
  const after = await read(id)
  assert.equal(after.latestId, first.version.id)
  const repeat = bodyFor(after, [checks[0], checks[2]])
  await api(path, repeat, { revision, status: 409 })
  const attempts = await Promise.allSettled([0, 1].map(() => api(path, { ...repeat, id: randomUUID() }, { revision: after.plan.revision, status: 201 })))
  assert.equal(attempts.filter(r => r.status === 'fulfilled').length, 1)
  assert.match(attempts.find(r => r.status === 'rejected').reason.message, /409/)
  assert.deepEqual((await api(path)).map(v => v.number), [2, 1])
  await api('/tasks/' + id, [{ id: a.id, name: '修改后的任务' }], { method: 'PUT' })
  for (const _ of [0, 1]) await api('/versions/' + id, { status_date: at(5), use_database_snapshot: true, include_snapshot: true })
  assert.deepEqual(await api(path + '?id=' + valid.id), frozen)
  assert.deepEqual((await state(id)).planBaseline, baseline)
  assert.equal((await api('/projects/' + id + '/baseline-history')).length, 1)
  await api('/users/projects', { projectId: id, userId: owner.id }, { method: 'DELETE' })
  await api(path, undefined, { token: owner.token, status: 404 })
  await api('/users/projects', { projectId: id, userId: owner.id })
  await api(path + '?prepare=1', undefined, { token: owner.token, status: 403 })
  assert.equal((await api('/projects/' + id, undefined, { token: owner.token })).is_project_manager, false)
  console.log('PASS project manager and viewer grants, share denial, validation, retry, concurrent reviews, immutable snapshot, baseline isolation')
  const h = await makeProject(true, true)
  await api(h.path + '?id=' + valid.id, undefined, { status: 404 })
  await api('/users/projects', { projectId: h.id, userId: owner.id })
  await api(h.path, undefined, { token: owner.token })
  await api(h.path + '?prepare=1', undefined, { token: owner.token, status: 403 })
  const current = await read(h.id)
  const manual = bodyFor(current, [
    { taskId: h.a.id, completed: true }, { taskId: h.b.id, completed: false, percent: 51, remaining: 4 },
    { taskId: h.d.id, completed: false, remaining: 2, percent: 0 },
  ])
  const headers = { revision: current.plan.revision }
  await api(h.path, manual, { ...headers, token: owner.token, status: 403 })
  await api(h.path, { ...manual, statusDate: '2026-12-09T00:30:00' }, { ...headers, status: 400 })
  // The last INSERT must fail for an existing id from another project. Even
  // though the task and workspace writes come first, none may be committed.
  await api(h.path, { ...manual, id: valid.id, statusDate: h.at(6) }, { ...headers, status: 409 })
  assert.deepEqual(await read(h.id), current)
  assert.deepEqual(await api(h.path), [])
  assert.deepEqual(await api(path + '?id=' + valid.id), frozen)
  console.log('PASS rollback of dates, task progress, board stages and workspace after a late snapshot insert failure')
  const saved = await api(h.path, manual, { ...headers, status: 201 })
  assert.equal(saved.plan.tasks.find(t => t.id === h.b.id).percent_done, 51)
  assert.equal(saved.plan.tasks.find(t => t.id === h.b.id).end_date, h.at(9))
  assert.equal(saved.plan.tasks.find(t => t.id === h.d.id).start_date, h.at(7))
  assert.equal(saved.plan.tasks.find(t => t.id === h.d.id).duration, 0)
  assert.equal(saved.plan.tasks.find(t => t.id === h.c.id).start_date, h.at(10))
  assert.equal(saved.version.summary.hourly, true)
  assert.equal(saved.version.summary.mode, 'manual')
  console.log('PASS cross-project access, manual percentages, hourly cutoff, remaining work, milestone and successor')
  return { viewer, id, owner }
}

async function run() {
  admin = (await api('/auth/login', { login, password }, { token: null })).token
  const identities = await verifyApi()
  if (!process.argv.includes('--api-only')) await verifyUi(identities)
}
run().catch(async error => {
  if (page) {
    console.error(await page.evaluate(() => document.querySelector('[data-status-versions]')?.innerText.slice(0, 500)).catch(() => ''))
    if (process.env.STATUS_TEST_DIR) await page.screenshot({ path: process.env.STATUS_TEST_DIR + '/status-failure.png' }).catch(() => {})
  }
  console.error(error)
  process.exitCode = 1
}).finally(async () => {
  await browser?.close()
  const failed = e => { console.error('Fixture cleanup failed:', e.message); process.exitCode = 1 }
  for (const id of projects.reverse()) await api('/projects/' + id, {}, { method: 'DELETE' }).catch(failed)
  for (const userId of users.reverse()) await api('/users', { userId }, { method: 'DELETE' }).catch(failed)
})


async function signIn(account) {
  page = await browser.newPage()
  page.setDefaultTimeout(18000)
  page.on('pageerror', e => errors.push(e.message))
  page.on('dialog', async d => { errors.push(d.message()); await d.dismiss() })
  await page.setViewport({ width: 1450, height: 880 })
  await page.goto(new URL('/login', base).href, { waitUntil: 'networkidle2' })
  await page.waitForSelector('form input[type=text]')
  await page.type('form input[type=text]', account.username)
  await page.type('form input[type=password]', account.password)
  await page.click('button[type=submit]')
  await page.waitForFunction(() => !location.pathname.includes('/login'))
}
async function action(name, scope = 'body') {
  const btn = await page.waitForFunction((name, scope) => [...document.querySelectorAll(scope + ' button')].find(b =>
    b.getBoundingClientRect().width && b.innerText.trim() === name && !b.disabled), {}, name, scope)
  await btn.asElement().click()
}
async function frames() {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))))
}
async function shot(name) {
  if (process.env.STATUS_TEST_DIR) {
    await frames()
    await page.screenshot({ path: process.env.STATUS_TEST_DIR + '/status-' + name + '.png' })
  }
}
async function verifyUi({ id, viewer, owner }) {
  const entry = '[data-action=status-versions]', dialog = '[data-status-versions][open]'
  const save = '[data-action=save-status-version]', preview = '[data-action=preview-status-version]'
  const input = '[aria-label="版本状态日期"]'
  const open = async id => {
    await page.goto(new URL('/projects/' + id, base).href)
    await page.waitForSelector('[data-gantt-grid]', { visible: true })
    await page.waitForSelector(entry, { visible: true })
    await frames()
  }
  const close = async () => {
    await page.keyboard.press('Escape')
    await page.waitForSelector(dialog, { hidden: true })
  }
  const clickOpen = async () => {
    await page.click(entry)
    await page.waitForSelector(dialog, { visible: true })
  }
  const expectSaved = async () => {
    await page.waitForSelector('.sv-success', { visible: true })
    await page.waitForSelector('[data-status-record]')
    await page.waitForSelector('[data-action=save-plan]:disabled')
  }
  const value = async (sel, val) => {
    await page.$eval(sel, (e, val) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, val)
      e.dispatchEvent(new Event('input', { bubbles: true }))
    }, val)
  }
  browser = await puppeteer.launch({ headless: true })
  await signIn(viewer)
  await open(id)
  await clickOpen()
  await page.waitForSelector('[data-status-version="1"]')
  assert.equal(await page.$(preview), null)
  await page.click('[data-status-version="1"] button')
  await page.waitForSelector('[data-status-record]')
  assert.match(await page.$eval(dialog, d => d.innerText), /运输延后/)
  assert.equal(await page.$(save), null)
  await page.click('[data-action=view-status-gantt]')
  await page.waitForSelector('[data-status-review]')
  assert.equal(await page.$('[data-status-date-handle=body]'), null)
  assert.equal(await page.$eval('[data-gantt-grid]', grid => grid.innerText.includes('图纸会审')), true)
  assert.equal(await page.$eval('[data-status-review]', div => div.innerText.includes('恢复预览')), false)
  await action('退出查看', '[data-status-review]')
  await page.waitForSelector('[data-status-review]', { hidden: true })
  assert.equal(await page.$eval('[data-gantt-grid]', grid => grid.innerText.includes('修改后的任务')), true)
  await page.close()
  console.log('PASS read-only member browses the frozen history without write controls')

  const p = await makeProject()
  await api('/users/projects', { projectId: p.id, userId: owner.id })
  await signIn({ username: login, password })
  await open(p.id)
  await action('人员', '.project-view-nav')
  const permission = '.team-panel [aria-label="项目权限"]'
  await page.waitForSelector(permission)
  assert.equal(await page.$eval(permission, el => el.value), 'edit')
  const changed = page.waitForResponse(r => r.url().endsWith('/api/team-directory') && r.request().method() === 'POST')
  await page.select(permission, 'manager')
  assert.equal((await changed).status(), 200)
  await page.waitForFunction(s => document.querySelector(s)?.value === 'manager', {}, permission)
  await shot('permission')
  await page.close()
  await signIn(owner)
  await open(p.id)
  assert.equal(await page.$eval('.project-role', el => el.textContent), '项目经理')
  await shot('toolbar')
  await page.$eval('[data-status-date-handle=body]', line => line.focus())
  await page.keyboard.press('ArrowRight')
  await page.waitForSelector('[data-action=save-plan]:enabled')
  await clickOpen()
  await page.waitForSelector(input)
  assert.equal(await page.$eval(input, e => e.value), p.at(6).slice(0, 10))
  assert.equal((await page.$$('[data-status-task]')).length, 3)
  const noBulkConfirm = async () => assert.equal(await page.$('[data-action=confirm-status-pending]'), null)
  await noBulkConfirm()
  assert.deepEqual(await page.$$eval('[data-status-task] select', el => el.map(e => e.value)), ['yes','yes','yes'])
  await page.click(preview)
  await page.waitForSelector(save)
  assert.match(await page.$eval('.sv-summary', el => el.innerText), /完成\s*3\s*\/\s*4/)
  assert.match(await page.$eval('.sv-summary', el => el.innerText), /到期未完成\s*0/)
  await action('返回核对', dialog)
  await page.select('[aria-label="核实 设备到货"]', 'no')
  await page.click(preview)
  await page.waitForSelector('.sv-issue')
  assert.match(await page.$eval('.sv-issue', e => e.innerText), /剩余工期/)
  await page.type('[aria-label="剩余工期 设备到货"]', '32')
  assert.equal(await page.$eval('[aria-label="剩余工期 设备到货"]', e => e.value), '32')
  await page.keyboard.press('Backspace')
  await page.select('[aria-label="核对范围"]', 'all')
  await page.type('[aria-label="延期说明 设备到货"]', '运输延后')
  await page.type('[aria-label="版本说明"]', '现场周报')
  await noBulkConfirm()
  assert.equal(await page.$eval('[aria-label="核实 设备到货"]', e => e.value), 'no')
  assert.equal(await page.$eval('[aria-label="核实 图纸会审"]', e => e.value), 'yes')
  await shot('review')
  await action('已存版本', dialog)
  await page.waitForFunction(() => document.querySelector('.sv-content:not([hidden])')?.innerText.includes('还没有状态日期版本'))
  await action('核对进度', dialog)
  assert.equal(await page.$eval('[aria-label="剩余工期 设备到货"]', e => e.value), '3')
  await page.click(preview)
  await page.waitForSelector(save)
  assert.equal((await page.$$('[data-status-record]')).length, 2)
  assert.match(await page.$eval(dialog, e => e.innerText), /关联顺延/)
  assert.equal((await state(p.id)).tasks.find(t => t.id === p.b.id).end_date, p.at(4))
  await shot('preview')
  await page.click(save)
  await expectSaved()
  assert.equal((await page.$$('[data-status-record]')).length, 4)
  await shot('saved')
  const plan = await state(p.id)
  assert.equal(plan.statusDate, p.at(6))
  assert.equal(plan.tasks.find(t => t.id === p.b.id).end_date, p.at(9))
  assert.equal(plan.tasks.find(t => t.id === p.c.id).start_date, p.at(10))
  assert.deepEqual(plan.planBaseline, p.baseline)
  await close()
  await page.reload()
  await page.waitForSelector(entry, { visible: true })
  await clickOpen()
  await page.waitForSelector(input)
  assert.equal((await page.$$('[data-status-task]')).length, 2)
  await action('已存版本', dialog)
  await page.waitForSelector('[data-status-version="1"]')
  assert.match(await page.$eval('.sv-history', el => el.innerText), /现场周报/)
  await shot('history')
  await page.click('[data-status-version="1"] button')
  await page.waitForSelector('[data-action=view-status-gantt]')
  await page.click('[data-action=view-status-gantt]')
  await page.waitForSelector('[data-status-review]')
  assert.equal(await page.$('[data-action=save-plan]'), null)
  assert.equal(await page.$eval('[data-status-review]', div => div.innerText.includes('恢复预览')), false)
  assert.equal(await page.$eval('[data-history-status-date]', el => el.innerText), p.at(6).slice(0, 10))
  await shot('chart')
  await action('退出查看', '[data-status-review]')
  await page.waitForSelector('[data-action=save-plan]:disabled')
  console.log('PASS project manager, status-date-only draft, automatic completion and exceptions, preview, save, reload, immutable baseline')

  const cell = '[data-task-cell="' + p.c.id + '"][data-col=name]'
  await page.click(cell)
  await page.keyboard.press('F2')
  await page.waitForSelector(cell + ' input')
  await value(cell + ' input', '机房安装（含布线）')
  await page.keyboard.press('Enter')
  await page.waitForSelector('[data-action=save-plan]:enabled')
  await clickOpen()
  await action('审阅计划更改', dialog)
  await action('确认并保存')
  await page.waitForSelector(input, { visible: true })
  assert.equal((await state(p.id)).tasks.find(t => t.id === p.c.id).name, '机房安装（含布线）')
  assert.equal((await api(p.path)).length, 1)
  await page.click(preview)
  await page.waitForSelector(save)
  await page.click(save)
  await expectSaved()
  assert.deepEqual((await api(p.path)).map(v => v.number), [2, 1])
  await close()
  console.log('PASS unrelated drafts go through ordinary change review and return to a new same-date status review')

  // The first three rows were all confirmed before the predecessor was delayed.
  // Board state from a prior review must not freeze either branch.
  for (const hourly of [false, true]) {
    const at = '2026-12-06T00:00:00'
    const { id } = await api('/projects', { name: '截止时间 ' + randomUUID().slice(0, 6), use_template: false,
      status_date: at, progress_mode: 'auto', time_granularity: hourly ? 'hour' : 'day' })
    projects.push(id)
    await api('/tasks/' + id, [{ id: randomUUID(), task_code: '1', name: '中午交付', auto_schedule: false, percent_done: 13,
      start_date: '2026-12-05T00:00:00', end_date: '2026-12-06T12:00:00', duration: 36 * 60, duration_unit: 'minute' }])
    await api('/team-directory', { action: 'grant', project: id, members: [owner.id], access: 'edit', projectManager: true })
    const progress = hourly ? 67 : 100
    const checkCutoff = async (percent, completed) => {
      const cards = await api('/projects')
      assert.equal(cards.find(p => p.id === id).progress, percent)
      await open(id)
      await page.waitForFunction(p => document.querySelector('[data-project-progress]')?.textContent === p + '%', {}, percent)
      await clickOpen()
      await page.waitForSelector('[data-auto-completion]')
      await noBulkConfirm()
      assert.equal((await page.$$('[data-status-task]')).length, completed)
      await page.click(preview)
      await page.waitForSelector(save)
      assert.equal(await page.$eval('.sv-progress b', e => e.textContent), percent + '%')
      await page.click(save)
      await expectSaved()
      const [version] = await api(endpoint(id))
      assert.equal(version.summary.completed, completed)
      const [record] = (await api(endpoint(id) + '?id=' + version.id)).snapshot.records
      assert.equal(record.percent, percent)
      assert.equal(record.stage, completed ? 'done' : 'in_progress')
      await close()
    }
    await checkCutoff(progress, hourly ? 0 : 1)
    if (hourly) {
      await api('/projects/' + id, { status_date: '2026-12-06T12:00:00' }, { method:'PUT', revision:(await state(id)).revision })
      await checkCutoff(100, 1)
    }
  }
  console.log('PASS day vs midnight vs exact-hour cutoff in cards, Gantt, review, saved versions and board status')

  const chain = await makeProject()
  await api('/team-directory', { action: 'grant', project: chain.id, members: [owner.id], access: 'edit', projectManager: true })
  const relation = (a, b) => api('/dependencies/' + chain.id, { id: randomUUID(), from_task_id: a.id, to_task_id: b.id, type: 2, lag: 0 })
  await relation(chain.a, chain.b)
  await relation(chain.b, chain.d)
  const ws = '/projects/' + chain.id + '/workspace'
  const setCutoff = async n => api('/projects/' + chain.id, { status_date: chain.at(n) },
    { method: 'PUT', revision: (await state(chain.id)).revision })
  // Set real workflow labels at a later cutoff, then roll back to the review date.
  await setCutoff(9)
  for (const [task, stage] of [[chain.b, 'done'], [chain.c, 'closed']]) {
    await api(ws, { action: 'task', revision: (await api(ws)).revision, taskId: task.id, patch: { stage } }, { method: 'PATCH' })
  }
  await setCutoff(5)
  const beforeChain = await read(chain.id)
  const delayed = { taskId: chain.a.id, completed: false, remaining: 3 }
  await api(chain.path, bodyFor(beforeChain, [delayed, { taskId: chain.b.id, completed: true },
    { taskId: chain.d.id, completed: true }]), { revision: beforeChain.plan.revision, status: 400 })
  assert.deepEqual(await read(chain.id), beforeChain)
  await open(chain.id)
  await clickOpen()
  await page.waitForSelector('[aria-label="核实 设备到货"]')
  await noBulkConfirm()
  assert.equal(await page.$eval('[aria-label="核实 设备到货"]', e => e.value), 'yes')
  await page.select('[aria-label="核实 图纸会审"]', 'no')
  await page.waitForSelector('tr[data-deferred]')
  assert.equal((await page.$$('tr[data-deferred]')).length, 2)
  assert.equal(await page.$('[aria-label="核实 设备到货"]'), null)
  assert.match(await page.$eval('tr[data-deferred]', el => el.innerText), /待前置估时/)
  await page.select('[aria-label="核实 图纸会审"]', 'yes')
  assert.equal(await page.$eval('[aria-label="核实 设备到货"]', e => e.value), 'yes')
  await page.select('[aria-label="核实 图纸会审"]', 'no')
  await value('[aria-label="剩余工期 图纸会审"]', '3')
  assert.equal(await page.$('[data-action=confirm-status-pending]'), null)
  const row = '[data-status-task="' + chain.b.id + '"]'
  const rowText = await page.$eval(row, e => e.innerText)
  assert.match(rowText, /等待前置/)
  assert.match(rowText, /0%/)
  assert.ok(rowText.includes(chain.at(8).slice(0,10)))
  assert.ok(rowText.includes(chain.at(11).slice(0,10)))
  await shot('fs-waiting')
  await page.select('[aria-label="核对范围"]', 'unfinished')
  assert.equal((await page.$$('[data-status-task]')).length, 3)
  await page.select('[aria-label="核对范围"]', 'deferred')
  assert.equal((await page.$$('[data-status-task]')).length, 2)
  await page.click(preview)
  await page.waitForSelector(save)
  assert.equal((await page.$$('[data-status-record]')).length, 4)
  await shot('fs-preview')
  for (const [scope, expected] of [['unfinished', 3], ['deferred', 2], ['changes', 4]]) {
    await page.select('[aria-label="版本任务范围"]', scope)
    assert.equal((await page.$$('[data-status-record]')).length, expected)
  }
  await page.click(save)
  await expectSaved()
  const chainFinal = await read(chain.id)
  assert.deepEqual(chainFinal.plan.planBaseline, chain.baseline)
  const detail = await api(chain.path + '?id=' + chainFinal.latestId)
  assert.equal(detail.summary.deferred, 2)
  assert.equal(detail.summary.unfinished, 3)
  assert.equal(detail.summary.shifted, 3)
  assert.equal(detail.summary.completed, 0)
  for (const [task, start, end] of [[chain.b, 8, 11], [chain.c, 12, 14], [chain.d, 11, 11]]) {
    const actual = chainFinal.plan.tasks.find(t => t.id === task.id)
    assert.equal(actual.start_date, chain.at(start))
    assert.equal(actual.end_date, chain.at(end))
    const record = detail.snapshot.records.find(r => r.taskId === task.id)
    assert.equal(record.stage, 'open')
    assert.equal(record.percent, 0)
    assert.equal(record.check, undefined)
    assert.equal(record.driver.waiting, true)
    assert.deepEqual(detail.snapshot.workspace.taskMeta[task.id].waitingFor, record.driver.predecessors)
  }
  assert.equal(chainFinal.stages[chain.b.id], 'open')
  assert.equal(chainFinal.stages[chain.c.id], 'open')
  await close()
  await page.reload()
  await page.waitForSelector(entry)
  await action('看板', '.project-view-nav')
  await page.waitForSelector('[aria-label="设备到货看板分组"]')
  assert.equal(await page.$eval('[aria-label="设备到货看板分组"]', e => e.value), 'open')
  assert.equal(await page.$eval('[aria-label="机房安装看板分组"]', e => e.value), 'open')
  await page.waitForSelector('[aria-label="图纸会审看板分组"]:enabled')
  const allowed = selector => page.$eval(selector, e => Array.from(e.options).filter(o => !o.disabled).map(o => o.value))
  assert.deepEqual(await allowed('[aria-label="图纸会审看板分组"]'), ['open','in_progress'])
  assert.equal(await page.$eval('[aria-label="设备到货看板分组"]', e => e.disabled), true)
  assert.equal(await page.$eval('[aria-label="机房安装看板分组"]', e => e.closest('article').draggable), false)
  assert.match(await page.$eval('[aria-label="设备到货看板分组"]', e => e.closest('article').innerText), /等待前置「图纸会审」/)
  await shot('fs-board')
  await action('列表', '.project-view-nav')
  await page.waitForSelector('[aria-label="设备到货的流程状态"]:disabled')
  assert.deepEqual(await allowed('[aria-label="图纸会审的流程状态"]'), ['open','in_progress'])
  assert.match(await page.$eval('[aria-label="设备到货的流程状态"]', e => e.parentElement.title), /等待前置「图纸会审」/)
  await shot('fs-list')
  const updateStage = (stage, revision, status) => api(ws, { action: 'task', taskId: chain.b.id, revision, patch: { stage } },
    { method: 'PATCH', token: owner.token, status })
  for (const stage of ['in_progress', 'done', 'closed']) await updateStage(stage, chainFinal.workspaceRevision, 409)
  assert.equal((await api(ws)).revision, chainFinal.workspaceRevision)
  const confirmed = bodyFor(chainFinal, [{ taskId: chain.a.id, completed: true }], { statusDate: chain.at(8) })
  await api(chain.path, confirmed, { revision: chainFinal.plan.revision, token: owner.token, status: 201 })
  const released = await read(chain.id)
  await updateStage('in_progress', released.workspaceRevision, 200)
  await setCutoff(15)
  await open(chain.id)
  await action('看板', '.project-view-nav')
  await page.waitForSelector('[aria-label="设备到货看板分组"]:enabled')
  assert.equal(await page.$eval('[aria-label="设备到货看板分组"]', e => e.value), 'done')
  assert.equal(await page.$eval('[aria-label="验收里程碑看板分组"]', e => e.value), 'done')
  assert.deepEqual(await allowed('[aria-label="设备到货看板分组"]'), ['done','closed'])
  await action('列表', '.project-view-nav')
  await page.waitForSelector('[aria-label="设备到货的流程状态"]:enabled')
  assert.equal(await page.$eval('[aria-label="设备到货的流程状态"]', e => e.value), 'done')
  await setCutoff(5)
  await open(chain.id)
  await action('看板', '.project-view-nav')
  await page.waitForSelector('[aria-label="设备到货看板分组"]:disabled')
  assert.equal(await page.$eval('[aria-label="设备到货看板分组"]', e => e.value), 'open')
  assert.deepEqual(await api(chain.path + '?id=' + chainFinal.latestId), detail)
  console.log('PASS blocked FS confirmations withdrawn, estimates propagate to both branches, milestone, board and history')
  console.log('PASS board, list and API reject premature transitions and release after the predecessor finishes')

  const h = await makeProject(true, true)
  await api('/team-directory', { action: 'grant', project: h.id, members: [owner.id], access: 'edit', projectManager: true })
  await open(h.id)
  await page.click('[data-action=toggle-fullscreen]')
  await page.waitForSelector('.project-shell[data-project-fullscreen]')
  await clickOpen()
  await page.waitForSelector('[aria-label="状态日期整点"]')
  await page.select('[aria-label="状态日期整点"]', '01')
  await value('[aria-label="实际进度 设备到货"]', '61')
  await value('[aria-label="剩余工期 设备到货"]', '4')
  await page.setViewport({ width: 390, height: 760 })
  await frames()
  assert.equal(await page.$eval('[data-status-versions] .sv-scroll', e => e.scrollWidth <= e.clientWidth + 1), true)
  await shot('manual-narrow')
  await page.setViewport({ width: 1450, height: 880 })
  await shot('manual')
  await page.click(preview)
  await page.waitForSelector(save)
  const s = await read(h.id)
  await api('/projects/' + h.id + '/workspace', { action: 'task', taskId: h.a.id, patch: { priority: 'low' }, revision: s.workspaceRevision }, { method: 'PATCH' })
  await page.click(save)
  await page.waitForSelector('.sv-issue')
  assert.match(await page.$eval('.sv-issue', e => e.innerText), /已更新/)
  assert.deepEqual(await api(h.path), [])
  await action('重新读取', dialog)
  await page.waitForSelector('[aria-label="状态日期整点"]')
  assert.equal(await page.$eval('[aria-label="状态日期整点"]', e => e.value), '01')
  assert.equal(await page.$eval('[aria-label="实际进度 设备到货"]', e => e.value), '61')
  assert.equal(await page.$eval('[aria-label="剩余工期 设备到货"]', e => e.value), '4')
  assert.match(await page.$eval('.sv-warning', el => el.innerText), /保留了 3 项/)
  await page.click(preview)
  await page.waitForSelector(save)
  await page.click(save)
  await expectSaved()
  const hourly = await state(h.id)
  assert.equal(hourly.statusDate, h.at(6))
  assert.equal(hourly.tasks.find(t => t.id === h.b.id).percent_done, 61)
  assert.equal(hourly.tasks.find(t => t.id === h.b.id).end_date, h.at(10))
  await close()
  await page.waitForSelector('.project-shell[data-project-fullscreen]')
  await page.click('[data-action=toggle-fullscreen]')
  await page.waitForSelector('.project-shell[data-project-fullscreen]', { hidden: true })
  console.log('PASS fullscreen, manual progress, hourly status, concurrent edit rejection and retry')
  for (const width of [1024, 768, 540, 390, 320]) {
    await page.setViewport({ width, height: 740 })
    await frames()
    const visible = await page.$eval(entry, e => e.getBoundingClientRect().width > 0)
    if (!visible) await page.click('button.chart-more-tools')
    await page.click(visible ? entry : '[data-action=status-versions-menu]')
    await page.waitForSelector(preview, { visible: true })
    await frames()
    assert.equal(await page.$eval(dialog, d => {
      const rect = d.getBoundingClientRect()
      const b = d.querySelector('[data-action=preview-status-version]').getBoundingClientRect()
      const box = d.querySelector('.sv-scroll')
      return (innerWidth > 940 || box.scrollWidth <= box.clientWidth + 1) &&
        rect.x >= 0 && rect.y >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight &&
        b.right <= rect.right && b.bottom <= rect.bottom && d.scrollWidth <= d.clientWidth + 1
    }), true, 'dialog width ' + width)
    await shot('narrow-' + width)
    await close()
  }
  assert.deepEqual(errors, [])
  await api('/team-directory', { action: 'grant', project: h.id, members: [owner.id], access: 'view' })
  await api(h.path + '?prepare=1', undefined, { token: owner.token, status: 403 })
  await api('/team-directory', { action: 'grant', project: h.id, members: [owner.id], access: 'edit' })
  await api(h.path + '?prepare=1', undefined, { token: owner.token, status: 403 })
  assert.equal((await api('/projects/' + h.id, undefined, { token: owner.token })).is_project_manager, false)
  console.log('PASS responsive dialog at 320–1024px, scope and revocation')

  await page.setViewport({ width: 1450, height: 880 })
  const large = await makeProject()
  const parent = { ...large.a, id: randomUUID(), task_code: '5', name: '分站验收', order_index: 4 }
  const sites = Array.from({ length: 85 }, (_, i) => ({ ...large.a,
    id: randomUUID(), name: '站点 ' + (i + 1), task_code: '5.' + (i + 1), order_index: i + 5, parent_id: parent.id }))
  const inactive = { ...large.a, id: randomUUID(), task_code: '6', name: '已取消', order_index: 90, inactive: true }
  await api('/tasks/' + large.id, [parent, ...sites, inactive])
  await api('/team-directory', { action: 'grant', project: large.id, members: [owner.id], access: 'edit', projectManager: true })
  await open(large.id)
  await clickOpen()
  await page.waitForSelector(input)
  assert.equal((await page.$$('[data-status-task]')).length, 40)
  await noBulkConfirm()
  assert.equal(await page.$eval('[aria-label="核对范围"] option[value="pending"]', e => e.textContent), '待估时 0')
  assert.equal(await page.$$eval('[data-status-task] select', els => els.every(e => e.value === 'yes')), true)
  await action('下一页', dialog)
  await action('下一页', dialog)
  const last = sites.at(-1)
  await page.waitForSelector('[data-status-task="' + last.id + '"]')
  await page.select('[aria-label="核实 站点 85"]', 'no')
  await value('[aria-label="剩余工期 站点 85"]', '2')
  const query = '[aria-label="搜索核对任务"]'
  await value(query, '站点 85')
  assert.equal((await page.$$('[data-status-task]')).length, 1)
  await noBulkConfirm()
  await value(query, '')
  await noBulkConfirm()
  await page.select('[aria-label="核对范围"]', 'unfinished')
  assert.equal(await page.$eval('[aria-label="剩余工期 站点 85"]', el => el.value), '2')
  await page.click(preview)
  await page.waitForSelector(save)
  assert.equal((await page.$$('[data-status-record]')).length, 2)
  await page.click(save)
  await expectSaved()
  await page.select('[aria-label="版本任务范围"]', 'unfinished')
  assert.equal((await page.$$('[data-status-record]')).length, 1)
  assert.match(await page.$eval('.sv-detail-table', e => e.innerText), /站点 85/)
  const [version] = await api(large.path)
  assert.equal(version.summary.due, 88)
  assert.equal(version.summary.completed, 87)
  assert.equal(version.summary.unfinished, 1)
  const { snapshot } = await api(large.path + '?id=' + version.id)
  assert.equal(snapshot.tasks.length, 91)
  assert.equal(snapshot.tasks.find(t => t.id === parent.id).end_date, large.at(7))
  assert.equal(snapshot.records.find(r => r.taskId === inactive.id).kind, 'inactive')
  assert.equal(snapshot.records.filter(r => r.check?.completed).length, 87)
  assert.deepEqual(errors, [])
  console.log('PASS 91 tasks, 3 review pages, search, automatic completion with one exception, inactive exclusion and summary rollup')
}
