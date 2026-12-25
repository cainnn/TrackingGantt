// Uses the local test server and browser session from test-gantt-link-handles.cjs.
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')

// Use a historical status date so the future-start repair prompt is not involved.
const day = n => new Date(Date.UTC(2025, 0, n + 1)).toISOString().slice(0, 10)

module.exports = async function checkCriticalPath({ browser, api, base }) {
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', err => errors.push(err.message))
  const unexpectedDialog = async dialog => { errors.push(dialog.message()); await dialog.dismiss() }
  page.on('dialog', unexpectedDialog)
  page.setDefaultTimeout(10000)
  const { id } = await api('/projects', {
    name: '关键路径验收 ' + Date.now(), start_date: day(0), status_date: day(4), time_granularity: 'day',
  })
  const url = new URL('/projects/' + id, base).href
  const ids = {}
  const links = {}
  const bar = task => '[data-task-bar="' + ids[task] + '"]'
  const cell = (task, col) => '[data-task-cell="' + ids[task] + '"][data-col="' + col + '"]'
  const text = selector => page.$eval(selector, el => el.textContent.trim())
  const toggle = '[data-critical-toggle]'
  const columnMenu = '[aria-label="添加或隐藏任务列"]'
  const shortcut = '.task-column-shortcut'
  const milestoneX = () => page.$eval(bar('open') + ' polygon[data-link-body]', el => el.points[0].x)
  const orderPath = ['order', 'plumbing', 'install', 'prepare', 'open']
  const permitPath = ['permits', 'demolition', 'plumbing', 'install', 'prepare', 'open']
  // Routes outside the viewport are virtualized. Keep all 31 days on screen.
  async function showPlan() {
    await page.$eval('[data-timeline-scroll]', (el, selector) => {
      el.scrollLeft = el.querySelector(selector).x.baseVal.value - +el.dataset.colWidth
    }, bar('order') + ' [data-link-body]')
    await page.waitForFunction(n => document.querySelectorAll('[data-dependency-id]').length === n, {}, Object.keys(links).length)
  }
  async function assertPath(path) {
    await page.waitForSelector(bar(path[0]) + '[data-critical=true]')
    await showPlan()
    for (const attr of ['data-task-bar', 'data-task-row']) {
      const actual = await page.$$eval('[' + attr + '][data-critical=true]', (els, a) => els.map(e => e.getAttribute(a)), attr)
      assert.deepEqual(actual.sort(), path.map(task => ids[task]).sort(), attr + ' on ' + path.join(' → '))
    }
    assert.ok(await page.$(bar('phase') + '[data-critical-summary=true]'))
    const edges = await page.$$eval('[data-dependency-id][data-critical=true]', els => els.map(el => el.dataset.dependencyId))
    assert.deepEqual(edges.sort(), path.slice(1).map((to, i) => links[path[i] + '-' + to]).sort())
  }
  async function toggleFilter() {
    await page.click('[aria-controls="workspace-filter-panel"]')
    await page.click('.critical-only-filter input')
    await page.click('[aria-label="关闭筛选器"]')
  }
  async function switchTo(view) {
    const tab = await page.waitForFunction(text => [...document.querySelectorAll('.project-view-nav button')]
      .find(b => b.textContent.trim() === text), {}, view)
    await tab.asElement().click()
  }
  try {
    const rows = []
    function task(key, name, start, duration, parent = 'phase') {
      ids[key] = randomUUID()
      rows.push({
        id: ids[key], name, parent_id: ids[parent] ?? null, task_code: String(rows.length + 1), order_index: rows.length,
        start_date: day(start), end_date: day(start + duration), duration: duration * 1440, duration_unit: 'day',
        auto_schedule: true, is_milestone: duration === 0, percent_done: 0,
      })
    }
    task('phase', '开业筹备', 0, 30, null)
    task('permits', '手续审批', 0, 10)
    task('order', '设备采购', 0, 5)
    task('demolition', '拆除', 10, 4)
    task('plumbing', '管道施工', 14, 6)
    task('decor', '装饰', 20, 4)
    task('install', '设备安装', 20, 5)
    task('prepare', '开业准备', 25, 5)
    task('open', '开业', 30, 0)
    task('extra', '小时拖动', 0, 1, null)
    await api('/tasks/' + id, rows)
    for (const [from, to] of [
      ['permits','demolition'], ['demolition','plumbing'], ['order','plumbing'], ['plumbing','decor'],
      ['plumbing','install'], ['decor','prepare'], ['install','prepare'], ['prepare','open'],
    ]) {
      const result = await api('/dependencies/' + id, {from_task_id: ids[from], to_task_id: ids[to], type: 2, lag: 0})
      links[from + '-' + to] = result.dependency.id
    }
    await page.setViewport({width: 1970, height: 820})
    await page.emulateTimezone('Asia/Shanghai')
    await page.goto(url)
    await page.waitForSelector(bar('phase'))
    await page.click('button[title="全部展开"]')
    await page.waitForSelector(bar('order'))
    assert.equal(await page.$('[data-critical=true]'), null)
    await page.click(toggle)
    await assertPath(permitPath)
    // First verify the exact cutoff and handle overlap. Then undo this move
    // before testing ordinary cascading on a task that has not yet finished.
    const marker = '[data-status-date-handle=label]'
    const status = '[data-status-date-handle=body]'
    await page.$eval(status,line=>line.focus())
    await page.keyboard.press('ArrowRight')
    await page.waitForSelector(marker + '[data-date^="' + day(5) + '"]')
    const progress = await page.$eval(bar('permits'), el => {
      const base = el.querySelector('[data-bar-background]')
      const done = el.querySelector('[data-bar-progress]')
      return [base.getAttribute('fill'), done.getAttribute('fill'), done.width.baseVal.value / base.width.baseVal.value]
    })
    assert.deepEqual(progress, ['#ffcbc1', '#f55d46', 0.5])
    await page.click('button[title="全部折叠"]')
    await page.waitForSelector(bar('order'), {hidden: true})
    assert.ok(await page.$(bar('phase') + '[data-critical-summary=true]'))
    assert.equal((await page.$$('[data-dependency-id]')).length, 0, 'collapsed groups have no self-links')
    await page.click('button[title="全部展开"]')
    await assertPath(permitPath)
    await toggleFilter()
    await page.waitForSelector(bar('order'), {hidden: true})
    assert.equal((await page.$$('[data-task-row]')).length, permitPath.length + 1)
    assert.equal((await page.$$('[data-dependency-id]')).length, permitPath.length - 1, 'filtered links do not attach to a parent')
    await page.click(toggle)
    assert.equal(await page.$('[data-critical=true]'), null)
    assert.equal((await page.$$('[data-task-row]')).length, permitPath.length + 1)
    await switchTo('列表')
    await page.waitForSelector('[data-list-task]', {visible: true})
    assert.deepEqual((await page.$$eval('[data-list-task]', els => els.map(el => el.dataset.listTask))).sort(),
      permitPath.map(task => ids[task]).sort())
    await switchTo('甘特图')
    await page.waitForSelector(toggle, {visible: true})
    await toggleFilter()
    await page.waitForSelector(bar('order'))
    assert.equal((await page.$$('[data-task-row]')).length, rows.length)
    await page.click(toggle)
    await page.click(columnMenu)
    await page.click(shortcut)
    const duration = await page.waitForFunction(() => [...document.querySelectorAll('.task-column-menu label')]
      .find(el => el.textContent.trim() === '持续时间'))
    await duration.asElement().click()
    await page.keyboard.press('Escape')
    // Column changes animate the split pane. Wait until the resize handle
    // has reached its actual screen position before measuring the drag.
    await page.$eval('[data-gantt-grid]', async grid => {
      await new Promise(resolve => requestAnimationFrame(resolve))
      const panel = grid.parentElement.parentElement
      await Promise.all(panel.getAnimations().map(animation => animation.finished))
    })
    await showPlan()
    const positions = await page.$eval(cell('order', 'duration'), el => {
      const actions = el.parentElement.querySelector('.task-action-cell').getBoundingClientRect()
      const plus = document.querySelector('[aria-label="添加或隐藏任务列"]').getBoundingClientRect()
      return { aligned: Math.abs(plus.left - actions.left) < 1, last: actions.left >= el.getBoundingClientRect().right - 1 }
    })
    assert.deepEqual(positions, {aligned: true, last: true})
    const colWidth = await page.$eval('[data-timeline-scroll]', el => +el.dataset.colWidth)
    const initialX = await milestoneX()
    for (const [task, days] of [['order', 9], ['decor', 1]]) {
      for (const [key, kind] of [['slack', 'total'], ['freeSlack', 'free']]) {
        assert.equal(await text(cell(task, key)), '+' + days + '天')
        const hatch = '[data-slack-for="' + ids[task] + '"] [data-float="' + kind + '"]'
        assert.equal(await page.$eval(hatch, rect => rect.width.baseVal.value), days * colWidth)
      }
    }
    if (process.env.GANTT_CRITICAL_SCREENSHOTS) await page.screenshot({path: process.env.GANTT_CRITICAL_SCREENSHOTS + '-before.png'})
    const box = await (await page.$(bar('order') + ' [data-link-body]')).boundingBox()
    const x = box.x + box.width - 5
    const y = box.y + box.height / 2
    const handle = await page.$eval(status, el => el.getBoundingClientRect().toJSON())
    assert.ok(Math.abs(handle.x - (x + 5)) < 1, 'status date coincides with equipment delivery')
    // Dates remain draggable from either the label or an empty part of the line.
    const badge = await (await page.$(marker)).boundingBox()
    for (const [left, top] of [[handle.x, handle.bottom - 34], [badge.x + badge.width / 2, badge.y + badge.height / 2]]) {
      await page.mouse.move(left, top)
      await page.mouse.down()
      await page.mouse.move(left + colWidth, top, {steps: 3})
      await page.waitForSelector(marker + '[data-date^="' + day(6) + '"]')
      await page.keyboard.press('Escape')
      await page.mouse.up()
      await page.waitForSelector(marker + '[data-date^="' + day(5) + '"]')
    }
    await page.mouse.move(x, y)
    const hit = await page.evaluate((x, y) => {
      const el = document.elementFromPoint(x, y)
      return el.closest('[data-task-bar]')?.dataset.taskBar ?? el.outerHTML.slice(0, 160)
    }, x, y)
    assert.equal(hit, ids.order, 'the status marker must not intercept a bar resize')
    await page.mouse.down()
    // At exactly nine days both branches drive the finish. A throttled
    // preview may still show that tie when the pointer reaches day ten.
    const dragDays = async days => {
      await page.mouse.move(x + days * colWidth, y, {steps: 4})
      await page.waitForFunction((selector, width) => document.querySelector(selector)?.width.baseVal.value === width,
        {}, bar('order') + ' [data-link-body]', (days + 5) * colWidth)
    }
    await dragDays(10)
    assert.equal(await milestoneX(), initialX, 'corrections at the cutoff leave successors in place')
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await page.click('button[title^="撤销"]')
    await page.waitForSelector(marker + '[data-date^="' + day(4) + '"]')
    await assertPath(permitPath)
    await page.mouse.move(x,y)
    await page.mouse.down()
    await dragDays(9)
    assert.ok(await page.$(bar('order') + '[data-critical=true]'))
    assert.ok(await page.$(bar('permits') + '[data-critical=true]'))
    assert.equal(await milestoneX(), initialX)
    await dragDays(10)
    await assertPath(orderPath)
    assert.ok(await page.$(marker + '[data-date^="' + day(4) + '"]'))
    assert.equal(await milestoneX(), initialX + colWidth)
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await assertPath(permitPath)
    assert.equal(await milestoneX(), initialX)
    assert.ok(await page.$('[data-action="save-plan"]:disabled'), 'cancelled preview does not dirty the plan')
    assert.equal(await text(cell('order','duration')), '120小时')
    await page.click(cell('order', 'duration'), {clickCount: 2})
    const input = await page.waitForSelector('input[aria-label="工期（天）"]')
    assert.equal(await input.evaluate(el => el.value), '5')
    await page.keyboard.type('15')
    assert.equal(await input.evaluate(el => el.value), '15')
    await page.keyboard.press('Enter')
    await assertPath(orderPath)
    assert.equal(await text(cell('order','duration')), '360小时')
    if (process.env.GANTT_CRITICAL_SCREENSHOTS) await page.screenshot({path: process.env.GANTT_CRITICAL_SCREENSHOTS + '-after.png'})
    assert.equal(await milestoneX(), initialX + colWidth)
    assert.equal(await text(cell('order', 'slack')), '0天')
    assert.equal(await text(cell('permits', 'slack')), '+1天')
    assert.equal(await text(cell('permits', 'freeSlack')), '0天')
    assert.equal(await page.$('[data-slack-for="' + ids.order + '"]'), null)
    await page.click('button[title^="撤销"]')
    await assertPath(permitPath)
    assert.equal(await milestoneX(), initialX)
    await page.click('button[title^="重做"]')
    await assertPath(orderPath)
    const saved = async () => (await api('/tasks/' + id)).tasks
    assert.equal((await saved()).find(task => task.id === ids.order).duration, 5 * 1440)
    await page.click('[data-action="save-plan"]')
    const confirm = await page.waitForFunction(() => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === '确认并保存' && !b.disabled))
    await confirm.asElement().click()
    await page.waitForFunction(() => {
      const save = document.querySelector('[data-action="save-plan"]')
      return save?.disabled && !save.textContent.includes('保存中')
    }, {timeout: 20000})
    const tasks = await saved()
    assert.equal(tasks.find(task => task.id === ids.order).duration, 15 * 1440)
    assert.equal(tasks.find(task => task.id === ids.open).start_date.slice(0, 10), day(31))
    await page.reload()
    await page.waitForSelector(bar('order'))
    if (await page.$(toggle + '[aria-pressed=false]')) await page.click(toggle)
    await assertPath(orderPath)
    await page.click(columnMenu)
    await page.click(shortcut + '[aria-pressed=true]')
    await page.keyboard.press('Escape')
    await page.waitForSelector('[data-slack-for]', {hidden: true})
    assert.equal(await page.$('[data-col="freeSlack"]'), null)
    assert.ok(await page.$(cell('order', 'duration')))
    await assertPath(orderPath)
    console.log('PASS critical branch ties, status drag, hidden links, filter, float overlays, 5→15 days, undo, redo and save')
    page.off('dialog', unexpectedDialog)
    await require('./check-schedule-import-ui.cjs')(page, bar('order'))
    assert.deepEqual((await saved()).map(t => t.id).sort(), tasks.map(t => t.id).sort(), 'imports stay in the draft')
    await assertPath(orderPath)
    assert.deepEqual(errors, [])
    await require('./check-project-guide-ui.cjs')(browser, url)
    console.log('PASS responsive commands and guided tours')
  } finally {
    await page.close()
    await api('/projects/' + id, {}, 'DELETE')
  }
}
