// Uses the disposable plan created by test-team-directory.cjs.
const assert = require('node:assert/strict')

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
    await page.click('.project-guide-entry button')
    assert.match(await page.$eval('.project-guide', el => el.textContent), /视频 2:13.*分步教程 5 步/)
    await page.setRequestInterception(true)
    page.on('request', request => {
      if (new URL(request.url()).hostname === 'www.youtube-nocookie.com') return request.respond({status:200, contentType:'text/html', body:''})
      return request.continue()
    })
    await page.click('.project-guide-cards button:first-child')
    assert.equal(await page.$eval('.project-guide iframe', frame => frame.src), 'https://www.youtube-nocookie.com/embed/oHvYxFjI0B0')
    assert.equal(await page.$eval('.project-guide a', link => link.href), 'https://www.youtube.com/watch?v=oHvYxFjI0B0')
    await click('.project-guide', '返回')
    await page.click('.project-guide-cards button:last-child')
    for (let i = 1; i <= 5; i++) {
      await page.waitForFunction(n => document.querySelector('.project-guide small')?.textContent.includes('第 '+n+' 步'), {}, i)
      await page.waitForSelector('.project-guide-highlight')
      if (i === 5) assert.ok(await page.$('[data-toolbar-row="progress"].project-guide-highlight'))
      if (i === 3) {
        await click('.project-guide', '上一步')
        await click('.project-guide', '下一步')
      }
      await click('.project-guide', i === 5 ? '完成' : '下一步')
    }
    assert.ok(await page.$eval('.project-guide-entry button', b => document.activeElement === b))
    assert.equal(await page.$('.project-guide-highlight'), null)
    await click('[data-toolbar-row=tasks]', '更多工具')
    await page.waitForSelector('[data-toolbar-row=extra] [title="显示/隐藏关键路径"]')
    const toolbar = await page.$eval('.gantt-workspace-toolbar', el => el.textContent)
    assert.doesNotMatch(toolbar, /浮动|导出/)
    await click('[data-toolbar-row=tasks]', '更多工具')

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
