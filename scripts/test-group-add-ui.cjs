// Real API, real browser, temporary projects. Run against a disposable local database.
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const puppeteer = require('puppeteer')
const base = process.argv[2] || 'http://127.0.0.1:3176'
assert.equal(new URL(base).hostname, '127.0.0.1')
const output = fs.mkdtempSync(path.join(os.tmpdir(), 'gantt-group-add-ui-'))
console.log('Output:', output)
const projects = [], errors = []
let browser, page, token
const row = id => '[data-task-row="' + id + '"]'
const bar = id => '[data-task-bar="' + id + '"]'
const add = id => '[data-group-add="' + id + '"]'
const toggle = id => '[data-task-toggle="' + id + '"]'
const cell = id => '[data-task-cell="' + id + '"][data-col=name]'
const grid = '[data-gantt-grid]'
const input = '[data-group-add] input'
// Place the fixture on both sides of today's automatic scheduling boundary.
const today = new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date())
const atDay = day => new Date(Date.parse(today + 'T00:00:00Z') + (day - 14) * 86400000).toISOString().slice(0,10)
const shot = name => page.screenshot({ path: path.join(output, name + '.png') })
const frames = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
const visible = selector => page.waitForSelector(selector, { visible: true })
const gone = selector => page.waitForSelector(selector, { hidden: true })
async function api(route, method = 'GET', body) {
  const r = await fetch(base + '/api' + route, {
    method, headers: { 'Content-Type': 'application/json', 'x-gantt-confirmed-save': '1', ...(token && {Authorization: 'Bearer ' + token}) },
    body: body && JSON.stringify(body), signal: AbortSignal.timeout(20000),
  })
  const d = await r.json()
  assert.ok(r.ok && d.ok, route + ' ' + (d.error || r.status))
  return d.value
}
async function fixture(hourly = false) {
  const date = day => atDay(day) + (hourly ? 'T09:00' : '')
  const project = await api('/projects', 'POST', {name: hourly ? '核心设备联调 · 小时计划' : '网络扩容工程 · 实施计划',
    planning_status: 'draft', time_granularity: hourly ? 'hour' : 'day', status_date: date(14), start_date: date(1), use_template: false})
  projects.push(project.id)
  const tasks = []
  function task(name, parent, position, start, end, milestone = false) {
    const id = randomUUID()
    tasks.push({ id, name, parent_id: parent, order_index: position, task_code: String(tasks.length + 1),
      start_date: date(start), end_date: date(end), duration: (end - start) * 1440,
      duration_unit: hourly ? 'hour' : 'day', is_milestone: milestone, auto_schedule: false })
    return id
  }
  const group = task('柳州', null, 0, 4, 22)
  const children = ['现场勘查', '配套采购申请', '设备到货验收', '机柜安装', '电源线布放', '光缆接续',
    '服务器上架', '交换机联调', '业务连通测试'].map((name, i) => task(name, group, 10 * (i + 1), 4 + i * 2, 6 + i * 2))
  const second = task('玉林', null, 1, 22, 25)
  const target = task('现场复核', second, 10, 22, 25)
  const nested = task('联合验收', second, 40, 25, 25)
  const final = task('资料齐备', nested, 15, 25, 25, true)
  const other = task('工程移交', null, 2, 27, 29)
  if (hourly) for (let i = 0; i < 55; i++) {
    const batch = task('节点 ' + (i + 1), null, i + 3, 18, 19)
    task('回归检查 ' + (i + 1), batch, 1, 18, 19)
  }
  await api('/tasks/' + project.id, 'POST', tasks)
  await api('/dependencies/' + project.id, 'POST', {from_task_id: children.at(-1), to_task_id: target, type: 2, lag: 0})
  return { project, tasks, group, children, second, target, nested, final, other }
}
async function openProject(f) {
  await page.goto(base + '/projects/' + f.project.id, {waitUntil: 'networkidle2'})
  await visible(row(f.group))
  await visible(add(f.group))
  await frames()
}
async function openEditor(id, kind) {
  await page.click(add(id) + ' [data-add-kind=' + kind + ']')
  await visible(add(id) + ' input')
  assert.ok(await page.$eval(input, e => e === document.activeElement))
  assert.equal(await page.$eval(input, e => e.placeholder), kind === 'task' ? '任务名称' : '里程碑名称')
}
async function submit(id, name, enter = true) {
  await page.type(input, ' ' + name + ' ')
  assert.equal(await page.$eval(input, e => e.value.trim()), name)
  if (enter) {
    await page.keyboard.press('Enter')
    await page.waitForFunction(sel => {
      const field = document.querySelector(sel)
      return field && field === document.activeElement && field.value === ''
    }, {}, add(id) + ' input')
    await page.keyboard.press('Escape')
  } else await page.click(add(id) + ' [type=submit]')
  await gone(input)
  await page.waitForFunction((sel, name) => {
    const task = document.querySelector(sel)?.previousElementSibling
    return task?.getAttribute('aria-selected') === 'true' && task.querySelector('[data-col=name] span[title]')?.title === name
  }, {}, add(id), name)
  await frames()
  return page.$eval(add(id), e => e.previousElementSibling.dataset.taskRow)
}
async function save(checkAlignment = false) {
  await page.click('[data-action=save-plan]')
  if (checkAlignment) {
    const prompt = await visible('[aria-label="保存前排程提示"]')
    const text = await prompt.evaluate(el => el.textContent)
    assert.match(text, /资料移交/)
    assert.match(text, /联合验收通过/)
    assert.ok(text.includes(today))
    assert.match(text, /父任务汇总/)
    assert.match(text, /玉林/)
    await page.click('[aria-label="保存前排程提示"] button:last-child')
    await gone('[aria-label="保存前排程提示"]')
  }
  const confirm = await page.waitForFunction(() => [...document.querySelectorAll('button')]
    .find(b => b.textContent.trim() === '确认并保存' && !b.disabled && b.getClientRects().length))
  await confirm.asElement().click()
  await visible('.project-workspace-header[data-plan-status="synced"]')
  await gone('[aria-label="变更审核"]')
}
async function alignment(f) {
  await frames()
  const deltas = await page.evaluate(ids => {
    const center = el => { const r = el.getBoundingClientRect(); return r.top + r.height / 2 }
    const y = id => center(document.querySelector('[data-task-row="' + id + '"]'))
    const differences = ids.map(id => y(id) - center(document.querySelector('[data-task-bar="' + id + '"] :is(rect, polygon)')))
    const path = document.querySelector('[data-dependency-id] path')
    const top = path.ownerSVGElement.getBoundingClientRect().top
    differences.push(top + path.getPointAtLength(0).y - y(ids[0]), top + path.getPointAtLength(path.getTotalLength()).y - y(ids[1]))
    return differences
  }, [f.children.at(-1), f.target, f.second, f.final, f.other])
  assert.ok(deltas.every(d => Math.abs(d) < 1), 'Row/bar/arrow offset: ' + deltas)
}
async function checkDisplay(f) {
  assert.deepEqual(await page.$$eval('[data-group-add]', rows => rows.map(e => e.dataset.groupAdd)), [f.group, f.nested, f.second])
  assert.deepEqual(await page.$eval(add(f.group), e => [e.previousElementSibling.dataset.taskRow, e.nextElementSibling.dataset.taskRow]),
    [f.children.at(-1), f.second])
  assert.equal(await page.$eval(grid, e => Number(e.dataset.rowCount)), f.tasks.length)
  assert.equal(await page.$$eval('[data-task-row]', rows => rows.length), f.tasks.length)
  const number = id => page.$eval(row(id) + ' [data-grid-part=sequence]', e => e.textContent.trim())
  assert.deepEqual(await Promise.all([f.group,f.children.at(-1),f.second,f.target,f.nested,f.final,f.other].map(number)),
    ['1','1.9','2','2.1','2.2','2.2.1','3'])
  assert.equal(await page.$eval(add(f.nested)+' small', el=>el.dataset.number), '2.2')
  const offset = await page.evaluate((last, action) => document.querySelector(last + ' span[title]').getBoundingClientRect().x -
    document.querySelector(action + ' svg').getBoundingClientRect().x, cell(f.children.at(-1)), add(f.group))
  assert.ok(Math.abs(offset) < 3, 'Button indentation: ' + offset)
  await alignment(f)
  await page.click(toggle(f.second))
  await gone(add(f.nested))
  await gone(add(f.second))
  assert.equal(await number(f.other), '3')
  await page.mouse.move(0,0)
  await shot('01-group')
  await page.click(toggle(f.second))
  await visible(add(f.nested))
  await page.click(cell(f.children.at(-1)))
  await page.keyboard.down('Shift')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.up('Shift')
  const copied = await page.$eval(grid, e => {
    const clipboardData = new DataTransfer()
    e.dispatchEvent(new ClipboardEvent('copy', {bubbles:true, cancelable:true, clipboardData}))
    return clipboardData.getData('text/plain')
  })
  assert.deepEqual(copied.split(/\r?\n/), ['业务连通测试', '玉林'])
  await page.$eval(grid, e => {
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', '通信复核\n第二组')
    e.dispatchEvent(new ClipboardEvent('paste', {bubbles:true, cancelable:true, clipboardData}))
  })
  await visible(cell(f.children.at(-1)) + ' span[title="通信复核"]')
  await visible(cell(f.second) + ' span[title="第二组"]')
  await page.click('button[title^="撤销"]')
  await visible(cell(f.second) + ' span[title="玉林"]')
  await page.click(cell(f.children.at(-1)))
  assert.ok(await page.$(row(f.children.at(-1)) + '[aria-selected=true]'))
  assert.equal(await page.$('[data-gantt-gesture]'), null)
  await page.keyboard.press('ArrowDown')
  await page.waitForFunction(sel => document.querySelector(sel)?.className.includes('ring-1'), {}, cell(f.second))
  await page.click('.gantt-schedule > [role=status] button')
  await gone('.gantt-schedule > [role=status] button')
  await page.click(toggle(f.group))
  await gone(add(f.group))
  await gone(row(f.children[0]))
  await page.click(toggle(f.group))
  await visible(add(f.group))
  await alignment(f)
  await page.click('.workspace-filter button[title="筛选器"]')
  await visible('#workspace-filter-panel')
  await page.select('#workspace-filter-panel select', 'task')
  await gone('[data-group-add]')
  await visible(row(f.children[0]))
  await page.select('#workspace-filter-panel select', 'all')
  await visible(add(f.group))
  const query = '[aria-label="筛选任务名称"]'
  await page.type(query, '业务连通')
  await gone('[data-group-add]')
  await visible(row(f.children.at(-1)))
  await page.click(query, {clickCount: 3})
  await page.keyboard.press('Backspace')
  await page.click('[aria-label="关闭筛选器"]')
  await visible(add(f.group))
  await alignment(f)
  console.log('PASS grouping, nested order, folding, filters, keyboard selection, range copy/paste, numbering, task bars and dependency endpoints')
}
async function checkWidth(f) {
  for (const width of [320, 390, 540, 768, 1440]) {
    await page.setViewport({width, height: width < 600 ? 844 : 1000})
    await frames()
    await page.$eval(add(f.group), el => el.scrollIntoView({block:'center', inline:'nearest'}))
    await frames()
    for (const editing of [false, true]) {
      const controls = await page.$eval(add(f.group), el => {
        const panel = el.closest('.gantt-task-panel').getBoundingClientRect()
        return [...el.querySelectorAll('input,button')].map(c => {
          const r = c.getBoundingClientRect()
          return {name:c.title, left:r.left-panel.left, right:panel.right-r.right, overflow:c.scrollWidth-c.clientWidth}
        })
      })
      assert.equal(controls.length, editing ? 3 : 2)
      assert.ok(controls.every(c => c.left >= -1 && c.right >= -1 && c.overflow < 2), JSON.stringify({width,controls}))
      if (width === 390) {
        await page.mouse.move(0,0)
        await shot(editing ? '04-phone-input' : '03-phone')
      }
      if (!editing) await openEditor(f.group,'milestone')
    }
    await page.click('[aria-label="取消新增"]')
    await gone(input)
  }
  await page.setViewport({width: 1600, height: 1000})
  await page.$eval(grid, e => { e.scrollTop = 0 })
  await frames()
  console.log('PASS visible buttons, name entry and cancellation at 320, 390, 540, 768 and 1440 px')
}
async function checkScrolledActions(f) {
  const panel = '.gantt-task-panel'
  const controls = add(f.group)
  async function columns(selector) {
    await page.click('.gantt-grid-head .task-column-add')
    await visible('.task-column-menu')
    await page.click('.task-column-menu ' + selector)
    await page.keyboard.press('Escape')
    await gone('.task-column-menu')
    await frames()
    await page.$eval(panel, el => Promise.allSettled(el.getAnimations().map(a => a.finished)))
  }
  async function inPanel(count) {
    await frames()
    const result = await page.$eval(controls, el => {
      const viewport = el.closest('.gantt-task-panel')
      const panel = viewport.getBoundingClientRect()
      const hits = [...el.querySelectorAll('input, button')].map(control => {
        const rect = control.getBoundingClientRect()
        return rect.left >= panel.left - 1 && rect.right <= panel.right + 1 &&
          control.contains(document.elementFromPoint(rect.x+rect.width/2, rect.y+rect.height/2))
      })
      return { offset: viewport.scrollLeft, max: viewport.scrollWidth-viewport.clientWidth, hits }
    })
    assert.ok(result.max>150 && Math.abs(result.offset-result.max)<2, JSON.stringify(result))
    assert.deepEqual(result.hits, Array(count).fill(true))
  }
  await columns('.column-selection-actions button:first-child')
  for (const width of [1024,390,320]) {
    await page.setViewport({width,height:844})
    await frames()
    await page.$eval(panel, el => Promise.allSettled(el.getAnimations().map(a => a.finished)))
    await page.$eval(panel, el => { el.scrollLeft=el.scrollWidth })
    await inPanel(2)
    const hint = await visible(controls+' small')
    assert.equal(await hint.evaluate(el=>el.title),'柳州')
    await page.mouse.move(1,1)
    if (width === 390) await shot('07-scroll')
    await openEditor(f.group, width === 320 ? 'milestone' : 'task')
    await page.type(input,'横向滚动检查')
    await inPanel(3)
    if (width === 390) await shot('08-scroll-input')
    if (width === 320) {
      await page.click(controls + ' [type=submit]')
      await gone(input)
      const created = await page.$eval(controls,el=>el.previousElementSibling.dataset.taskRow)
      await visible(row(created)+' [title="横向滚动检查"]')
      assert.ok(await page.$(bar(created)+' polygon[data-link-body]'))
      await page.click('button[title^="撤销"]')
      await gone(row(created))
    } else {
      await page.keyboard.press('Escape')
      await gone(input)
      await inPanel(2)
    }
    await page.$eval(panel, el => { el.scrollLeft=0 })
    await frames()
    await gone(controls+' small')
  }
  await page.setViewport({width:1600,height:1000})
  await frames()
  await columns('.task-column-reset')
  await alignment(f)
  assert.ok(await page.$('[data-action=save-plan]:disabled'))
  console.log('PASS task and milestone buttons, group hint, name field, cancel, create and undo with horizontally scrolled columns')
}
async function dragIntoGroup(f) {
  const start = await page.$eval('[data-task-drag-handle="' + f.other + '"]', el => {
    const r = el.getBoundingClientRect()
    return { x:r.x + r.width / 2, y:r.y + r.height / 2 }
  })
  const end = await page.$eval(add(f.group) + ' [data-add-kind=task]', el => {
    const r = el.getBoundingClientRect()
    return { x:r.x + r.width / 2, y:r.y + 4 }
  })
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  await page.mouse.move(end.x, end.y, {steps:15})
  await visible('[data-task-drag-preview]')
  assert.match(await page.$eval('[data-task-drag-preview]', e => e.textContent), /柳州/)
  await page.mouse.up()
  assert.equal(await page.$(input), null)
  await page.waitForFunction((sel, id) => document.querySelector(sel).previousElementSibling.dataset.taskRow === id, {}, add(f.group), f.other)
  await page.click('button[title^="撤销"]')
  await page.waitForFunction((sel, id) => document.querySelector(sel).previousElementSibling.dataset.taskRow === id, {}, add(f.group), f.children.at(-1))
  await alignment(f)
  console.log('PASS real vertical drag to group boundary, correct parent and undo')
}
async function checkDay(f) {
  const savedTasks = async () => (await api('/tasks/' + f.project.id)).tasks
  const before = await savedTasks()
  await openProject(f)
  await checkDisplay(f)
  await checkWidth(f)
  await checkScrolledActions(f)
  await dragIntoGroup(f)
  await page.click(cell(f.children.at(-1)))
  await page.focus(add(f.group) + ' [data-add-kind=task]')
  await page.keyboard.press('Enter')
  await visible(add(f.group) + ' input:focus')
  await page.type(input, '   ')
  await page.keyboard.press('Enter')
  assert.ok(await page.$('[data-group-add] [type=submit]:disabled'))
  await page.keyboard.press('Escape')
  await gone(input)
  await visible(add(f.group) + ' [data-add-kind=task]:focus')
  assert.ok(await page.$('[data-action=save-plan]:disabled'))
  await openEditor(f.group, 'task')
  await page.type(input, '现场验收')
  await shot('02-name')
  await page.keyboard.press('Escape')
  await openEditor(f.group, 'task')
  const task = await submit(f.group, '现场验收')
  assert.ok(await page.$(bar(task) + ' [data-bar-background]'))
  await page.keyboard.down('Shift')
  await page.click(cell(f.second))
  await page.keyboard.up('Shift')
  assert.deepEqual(await page.$$eval('[data-task-row][aria-selected=true]', rows => rows.map(el => el.dataset.taskRow)), [task, f.second])
  await openEditor(f.group, 'milestone')
  const milestone = await submit(f.group, '投产确认', false)
  assert.ok(await page.$(bar(milestone) + ' polygon[data-link-body]'))
  await page.click('button[title^="撤销"]')
  await gone(row(milestone))
  assert.ok(await page.$(row(task)))
  await page.click('button[title^="重做"]')
  await visible(row(milestone))
  await openEditor(f.nested, 'task')
  const nested = await submit(f.nested, '资料移交')
  await openEditor(f.second, 'milestone')
  const outer = await submit(f.second, '联合验收通过')
  await alignment(f)
  await page.mouse.move(0,0)
  await shot('05-result')
  assert.deepEqual(await savedTasks(), before, 'An unconfirmed edit reached the database')
  await save(true)
  const after = await savedTasks()
  assert.equal(after.length, before.length + 4)
  const byId = id => after.find(t => t.id === id)
  for (const [id, parent, isMilestone] of [[task,f.group,false], [milestone,f.group,true], [nested,f.nested,false], [outer,f.second,true]]) {
    const saved = byId(id)
    assert.equal(saved.parent_id, parent)
    assert.equal(saved.is_milestone, isMilestone)
    assert.equal(saved.duration, isMilestone ? 0 : 1440)
    assert.equal(saved.start_date === saved.end_date, isMilestone)
    assert.equal(saved.start_date, byId(parent).start_date)
  }
  assert.equal(byId(task).name, '现场验收')
  assert.equal(byId(milestone).name, '投产确认')
  const children = id => after.filter(t => t.parent_id === id).sort((a,b) => a.order_index - b.order_index).map(t => t.id)
  assert.deepEqual(children(f.group), [...f.children,task,milestone])
  assert.deepEqual(children(f.second), [f.target,f.nested,outer])
  assert.deepEqual(children(f.nested), [f.final,nested])
  assert.equal(byId(nested).start_date.slice(0,10), today)
  assert.equal(byId(outer).start_date.slice(0,10), today)
  assert.equal(byId(f.nested).end_date, byId(f.final).end_date)
  assert.equal(byId(f.second).end_date, byId(f.target).end_date)
  for (const old of before.filter(t => ![f.second, f.nested].includes(t.id))) {
    for (const key of ['name','parent_id','start_date','end_date','task_code']) assert.equal(byId(old.id)[key],old[key], old.name + ' ' + key)
  }
  await openProject(f)
  assert.equal(await page.$eval(add(f.group), e => e.previousElementSibling.dataset.taskRow), milestone)
  assert.equal(await page.$eval(add(f.second), e => e.previousElementSibling.dataset.taskRow), outer)
  const numbers = await Promise.all([task,milestone,f.second,nested,outer,f.other].map(id =>
    page.$eval(row(id)+' [data-grid-part=sequence]', e => e.textContent.trim())))
  assert.deepEqual(numbers, ['1.10','1.11','2','2.2.2','2.3','3'])
  await alignment(f)
  console.log('PASS draft isolation, cancel, task and milestone, undo/redo, parent rollup, confirmed save and reload')
}
async function checkHistory(f) {
  await page.click('[data-action=status-versions]')
  for (const action of ['preview-status-version','save-status-version','view-status-gantt']) {
    const button = await visible('[data-action="' + action + '"]:enabled')
    await button.click()
  }
  await visible('[data-status-review]')
  await visible(row(f.children[0]))
  assert.equal(await page.$('[data-group-add]'), null)
  await alignment(f)
  await page.click('[data-status-review] button')
  await gone('[data-status-review]')
  await visible(add(f.group))
  await alignment(f)
  await shot('06-saved')
  console.log('PASS historical snapshot hides controls and restores row positions when returning to the live plan')
}
async function checkReadOnly(f) {
  const viewer = await api('/auth/login', 'POST', {login: process.env.ATTR_UI_VIEW_USER || 'view', password: process.env.ATTR_UI_VIEW_PASSWORD})
  assert.equal(viewer.user.role, 'view')
  await api('/team-directory','POST',{action:'grant',project:f.project.id,members:[viewer.user.id],access:'view'})
  const context = await browser.createBrowserContext()
  try {
    const guest = await context.newPage()
    await guest.setCookie({name:'token',value:viewer.token,url:base})
    await guest.goto(base + '/projects/' + f.project.id, {waitUntil:'networkidle2'})
    await guest.waitForSelector('.project-plan-badge')
    await guest.waitForSelector(row(f.children[0]))
    assert.equal(await guest.$('[data-group-add]'), null)
    console.log('PASS read-only project has no creation controls')
  } finally { await context.close() }
}
async function checkHourly(f) {
  await openProject(f)
  await openEditor(f.group, 'task')
  await page.type(input, '联调')
  await page.$eval(grid, e => { e.scrollTop = e.scrollHeight })
  await visible(row(f.tasks.at(-1).id))
  await gone(row(f.group))
  assert.equal(await page.$eval(input, e => e.value), '联调')
  assert.ok(await page.$$eval('[data-task-row]', rows => rows.length < 50))
  assert.ok(await page.$(add(f.tasks.at(-2).id)))
  const diff = await page.evaluate(() => document.querySelector('[data-gantt-grid]').scrollTop - document.querySelector('[data-timeline-scroll]').scrollTop)
  assert.ok(Math.abs(diff) < 2)
  await page.$eval(grid, e => { e.scrollTop = 0 })
  await visible(row(f.group))
  await page.click(input, {clickCount:3})
  const task = await submit(f.group, '设备联调')
  await openEditor(f.group, 'milestone')
  const milestone = await submit(f.group, '小时验收')
  await save()
  const saved = (await api('/tasks/' + f.project.id)).tasks
  const child = saved.find(t => t.id === task), mark = saved.find(t => t.id === milestone)
  assert.equal(child.duration, 60)
  assert.equal(mark.duration, 0)
  assert.equal(mark.start_date, mark.end_date)
  assert.equal(child.start_date.slice(0,16), atDay(4) + 'T09:00')
  assert.equal(child.end_date.slice(0,16), atDay(4) + 'T10:00')
  console.log('PASS long virtual scroll, pinned name entry, one-hour task and zero-length milestone')
}
async function main() {
  assert.ok(process.env.ATTR_UI_VIEW_PASSWORD, 'Set ATTR_UI_VIEW_PASSWORD for the isolated viewer account')
  token = (await api('/auth/login', 'POST', {login:process.env.ATTR_UI_USER || 'admin',password:process.env.ATTR_UI_PASSWORD || 'admin123'})).token
  const day = await fixture()
  browser = await puppeteer.launch({headless:true})
  page = await browser.newPage()
  page.setDefaultTimeout(9000)
  page.on('pageerror', e => errors.push(e.message))
  page.on('dialog', async dialog => {errors.push(dialog.message()); await dialog.dismiss()})
  await page.setCookie({name:'token', value:token, url:base})
  await page.setViewport({width:1600, height:1000})
  await checkDay(day)
  await checkHistory(day)
  await checkReadOnly(day)
  await checkHourly(await fixture(true))
  assert.deepEqual(errors, [])
}
main().catch(async error => {
  console.error(error, errors)
  if (page) await shot('error').catch(() => {})
  process.exitCode = 1
}).finally(async () => {
  if (browser) await browser.close()
  for (const id of projects) await api('/projects/' + id, 'DELETE')
})
