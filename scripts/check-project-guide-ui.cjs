// Uses the disposable plan created by the team or critical path UI test.
const assert = require('node:assert/strict')

async function checkGanttRows(page) {
  const viewport = page.viewport()
  const menu = '.project-view-bar'
  const tools = '[data-toolbar-row=tasks]'
  const more = tools + ' .chart-more-tools'
  const popup = '[data-toolbar-row=extra]'
  const chartTop = () => page.$eval('[data-gantt-grid]', el => el.getBoundingClientRect().top)
  for (const width of [1920, 1728, 1605, 1500, 1465, 1366, 1345, 1280, 1185, 1075, 1024, 954, 900, 780, 540, 391, 390, 351, 320]) {
    await page.setViewport({ width, height: 720 })
    // Wait for the workspace ResizeObserver to move compact controls.
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    const layout = await page.evaluate((menu, tools) => {
      const rect = selector => {
        const node=document.querySelector(selector)
        if(!node)throw new Error('Missing '+selector+' at '+innerWidth+'px, progress controls '+document.querySelector('[data-toolbar-row=progress]')?.innerText)
        return node.getBoundingClientRect()
      }
      const tabs = rect(menu)
      const fullscreen = rect(menu + ' [data-action="toggle-fullscreen"]')
      const commands = rect(tools)
      const nav = document.querySelector(menu + ' .project-view-nav')
      const mobile = window.matchMedia('(max-width: 540px)').matches
      const sameLine = (selector, row) => [...document.querySelectorAll(selector)].every(el => {
        const box = el.getBoundingClientRect()
        return !box.width || Math.abs(box.top + box.height / 2 - row.top - row.height / 2) < 2
      })
      return {
        adjacent: Math.abs(tabs.bottom - commands.top) <= 1,
        oneMenu: mobile
          ? nav.children.length === 8 && [...nav.children].some(b=>b.textContent==='共享表格')
            && nav.scrollWidth <= nav.clientWidth + 1
            && sameLine('.project-view-nav button,.project-guide-entry button,.project-fullscreen-toggle', nav.getBoundingClientRect())
            && sameLine('.project-menu-tools button,.project-menu-tools input', rect('.project-menu-tools'))
            && rect('.project-menu-tools').bottom <= nav.getBoundingClientRect().top + 1
          : sameLine(menu + ' button', tabs),
        oneToolbar: sameLine(tools + ' button', commands),
        fits: document.querySelector(tools).scrollWidth <= commands.width + 1,
        fullscreenVisible: fullscreen.width >= 28 && fullscreen.left >= tabs.left && fullscreen.right <= tabs.right + 1,
        dateVisible: rect(menu + ' [data-toolbar-row=progress] input[type=text]').width > 0,
        zoomVisible: rect(tools + ' input[aria-label="时间轴缩放"]').width > 0,
        criticalVisible: rect(tools + ' > button[aria-label="关键路径"]').width > 0,
      }
    }, menu, tools)
    for (const [key, value] of Object.entries(layout)) assert.ok(value, key + ' at ' + width + 'px')
    const critical = tools + ' > [data-critical-toggle]'
    if (await page.evaluate(() => matchMedia('(hover:hover)').matches)) {
      await page.hover(critical)
    } else {
      // Headless devices with no hover expose this tooltip on keyboard focus.
      await page.keyboard.press('Tab')
      await page.focus(critical)
    }
    await page.waitForSelector(critical + ' .critical-path-hint', { visible: true })
    const hint = await page.$eval(critical + ' .critical-path-hint', el => el.getBoundingClientRect().toJSON())
    assert.ok(hint.width && hint.left >= 0 && hint.right <= width, 'critical path tooltip at ' + width + 'px')
    const before = await chartTop()
    await page.click(more)
    await page.waitForSelector(popup, { visible: true })
    assert.equal(await chartTop(), before, 'More tools must not move the chart')
    const bounds = await page.$eval(popup, el => el.getBoundingClientRect().toJSON())
    assert.ok(bounds.left >= 0 && bounds.right <= width && bounds.bottom <= 720)
    assert.equal(await page.$$eval(tools + ' [aria-label="级联排序"]', els => els.length), 1)
    assert.equal(await page.$$eval(tools + ' button[aria-label="关键路径"]', els => els.length), 1)
    assert.equal(await page.$(popup + ' [data-critical-toggle]'), null)
    if (width === 390) {
      await page.click(popup + ' button[aria-label="任务操作"]')
      await page.waitForSelector(popup + ' [role=menu]')
      await page.keyboard.press('Escape')
      await page.waitForSelector(popup + ' [role=menu]', { hidden: true })
      assert.ok(await page.$(popup), 'Escape closes the nested menu first')
    }
    await page.keyboard.press('Escape')
    await page.waitForSelector(popup, { hidden: true })
  }
  await page.setViewport(viewport)
}

module.exports = async function checkProjectGuide(browser, url) {
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', err => errors.push(err.message))
  page.on('dialog', async dialog => { errors.push(dialog.message()); await dialog.dismiss() })
  const click = async (scope, label) => {
    const button = await page.waitForFunction((selector, text) =>
      [...document.querySelectorAll(selector+' button')].find(b => b.textContent.trim() === text && !b.disabled), {}, scope, label)
    await button.asElement().click()
  }
  try {
    await page.setViewport({width: 1500, height: 900})
    await page.goto(url)
    await page.waitForSelector('[data-gantt-grid] [data-task-row]')
    await page.waitForSelector('.project-view-bar [data-toolbar-row=progress] input[type=text]',{visible:true})
    await checkGanttRows(page)
    await page.click('.project-guide-entry button')
    assert.match(await page.$eval('.project-guide', el => el.textContent), /视频 2:13.*分步教程 7 步/)
    await page.setRequestInterception(true)
    page.on('request', request => {
      if (new URL(request.url()).hostname === 'www.youtube-nocookie.com') return request.respond({status:200, contentType:'text/html', body:''})
      return request.continue()
    })
    await page.click('.project-guide-cards button:first-child')
    assert.equal(await page.$eval('.project-guide iframe', frame => frame.src), 'https://www.youtube-nocookie.com/embed/oHvYxFjI0B0')
    assert.equal(await page.$eval('.project-guide a', link => link.href), 'https://www.youtube.com/watch?v=oHvYxFjI0B0')
    await click('.project-guide', '返回')
    await page.click('[aria-label="观看关键路径视频"]')
    assert.equal(await page.$eval('.project-guide iframe', frame => frame.src), 'https://www.youtube-nocookie.com/embed/37cRJakDejY')
    assert.equal(await page.$eval('.project-guide a', link => link.href), 'https://www.youtube.com/watch?v=37cRJakDejY')
    await click('.project-guide', '返回')
    await page.click('[aria-label="关键路径分步教程"]')
    for (const selector of ['[data-timeline-scroll]', '[data-critical-toggle]', '[aria-label="添加或隐藏任务列"]', '[aria-controls="workspace-filter-panel"]']) {
      await page.waitForSelector(selector + '.project-guide-highlight')
      await click('.project-guide', selector.includes('workspace-filter') ? '完成' : '下一步')
    }
    await page.click('.project-guide-entry button')
    await page.click('.project-guide-cards button:last-child')
    for (let i = 1; i <= 7; i++) {
      await page.waitForFunction(n => document.querySelector('.project-guide small')?.textContent.includes('第 '+n+' 步'), {}, i)
      await page.waitForSelector('.project-guide-highlight')
      if (i === 5) assert.ok(await page.$('[data-toolbar-row="progress"].project-guide-highlight'))
      if (i === 6) assert.ok(await page.$('.gantt-view-trigger.project-guide-highlight'))
      if (i === 7) {
        assert.ok(await page.$('.gantt-view-trigger.project-guide-highlight'))
        assert.match(await page.$eval('.project-guide', e => e.innerText), /视图 → 常用布局/)
      }
      if (i === 3) {
        await click('.project-guide', '上一步')
        await click('.project-guide', '下一步')
      }
      await click('.project-guide', i === 7 ? '完成' : '下一步')
    }
    assert.ok(await page.$eval('.project-guide-entry button', b => document.activeElement === b))
    assert.equal(await page.$('.project-guide-highlight'), null)
    const critical = '[data-toolbar-row=tasks] > button[aria-label="关键路径"]'
    const initial = await page.$eval(critical, el => el.getAttribute('aria-pressed'))
    assert.ok(['true', 'false'].includes(initial))
    await page.click(critical)
    await page.waitForSelector(critical + '[aria-pressed="' + (initial !== 'true') + '"]')
    await page.click(critical)
    await page.waitForSelector(critical + '[aria-pressed="' + initial + '"]')
    await click('[data-toolbar-row=tasks]', '更多工具')
    await page.waitForSelector('[data-toolbar-row=extra]')
    assert.equal(await page.$('[data-toolbar-row=extra] [aria-label="关键路径"]'), null)
    const toolbar = await page.$eval('.gantt-workspace-toolbar', el => el.textContent)
    assert.doesNotMatch(toolbar, /浮动/)
    assert.equal(await page.$$eval('.gantt-tool-row [aria-label="导出"]', buttons => buttons.length), 1)
    assert.equal(await page.$('[data-toolbar-row=extra] [aria-label="导出"]'), null, 'Desktop export stays on the main row')
    await click('[data-toolbar-row=tasks]', '更多工具')
    await click('[data-toolbar-row=tasks]', '导出')
    const download = 'dialog[aria-label="导出甘特图"][open]'
    await page.waitForSelector(download)
    assert.deepEqual(await page.$$eval(download + ' select option', els => els.map(el => el.value)), ['xlsx','pdf','png','jpeg','mpp','xml'])
    await page.keyboard.press('Escape')
    await page.waitForSelector(download, {hidden:true})

    // Each slack column is still independently available from the task grid.
    await page.click('[aria-label="添加或隐藏任务列"]')
    const columns = '[role="dialog"][aria-label="任务显示列"]'
    await page.waitForSelector(columns)
    for (const [name, key] of [['自由时差', 'freeSlack'], ['总时差', 'slack']]) {
      const label = await page.evaluateHandle((scope, name) =>
        [...document.querySelectorAll(scope + ' label')].find(el => el.textContent.trim() === name), columns, name)
      const cell = '[data-gantt-grid] [data-task-cell][data-col="' + key + '"]'
      const checked = await label.evaluate(el => el.querySelector('input').checked)
      await label.asElement().click()
      await page.waitForSelector(cell, { hidden: checked })
      await label.asElement().click()
      await page.waitForSelector(cell, { hidden: !checked })
      await label.dispose()
    }
    await page.keyboard.press('Escape')
    const all = await page.$$('[data-task-row]')
    assert.ok(all.length > 1)
    await page.click('.workspace-filter button')
    await page.type('[aria-label="筛选任务名称"]', '小时拖动')
    await page.click('[aria-label="关闭筛选器"]')
    await page.waitForFunction(() => document.querySelectorAll('[data-task-row]').length === 1)
    assert.match(await page.$eval('[data-task-row]', el => el.textContent), /小时拖动/)
    await click('.project-view-nav', '列表')
    await page.waitForSelector('.task-list-toolbar')
    await page.setViewport({width:390, height:720})
    await page.click('.project-guide-entry button')
    await page.click('.project-guide-cards button')
    const box = await page.$eval('.project-guide', el => el.getBoundingClientRect().toJSON())
    assert.ok(box.left >= 0 && box.right <= 390 && box.bottom <= 720)
    await page.keyboard.press('Escape')
    await page.waitForSelector('.project-guide', {hidden:true})
    assert.deepEqual(errors, [])
  } finally {
    await page.close()
  }
}
