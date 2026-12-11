// Uses the disposable plan created by test-team-directory.cjs.
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')

module.exports = async function checkProjectGuide(browser, url) {
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', err => errors.push(err.message))
  page.on('dialog', async dialog => { errors.push(dialog.message()); await dialog.dismiss() })
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'project-guide-'))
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
      if (i === 3) {
        await click('.project-guide', '上一步')
        await click('.project-guide', '下一步')
      }
      await click('.project-guide', i === 5 ? '完成' : '下一步')
    }
    assert.ok(await page.$eval('.project-guide-entry button', b => document.activeElement === b))
    assert.equal(await page.$('.project-guide-highlight'), null)
    await click('[data-toolbar-row=tasks]', '浮动')
    await page.waitForFunction(() => document.querySelector('[data-gantt-grid] [data-col="freeSlack"]'))
    await click('[data-toolbar-row=tasks]', '浮动')
    const all = await page.$$('[data-task-row]')
    assert.ok(all.length > 1)
    await page.click('.workspace-filter button')
    await page.type('[aria-label="筛选任务名称"]', '小时拖动')
    await page.click('[aria-label="关闭筛选器"]')
    await page.waitForFunction(() => document.querySelectorAll('[data-task-row]').length === 1)
    await page.click('[data-guide-export] button')
    await page.select('[data-guide-export] select', 'chart')
    const client = await page.createCDPSession()
    await client.send('Page.setDownloadBehavior', {behavior:'allow', downloadPath:directory})
    await click('[data-guide-export]', '导出图片 (PNG)')
    const filename = await (async () => {
      for (let n = 0; n < 100; n++) {
        const file = (await fs.readdir(directory)).find(f => f.endsWith('.png'))
        if (file) return file
        await new Promise(r => setTimeout(r, 100))
      }
      throw new Error('PNG download did not finish: '+errors.join(', '))
    })()
    const file = await fs.readFile(path.join(directory, filename))
    assert.deepEqual([...file.subarray(0,8)], [137,80,78,71,13,10,26,10])
    assert.ok(file.readUInt32BE(16) > 800 && file.readUInt32BE(20) === 272)
    await click('.project-view-nav', '列表')
    await page.waitForSelector('.task-list-toolbar')
    await page.setViewport({width:390, height:720})
    await page.click('.project-guide-entry button')
    await page.click('.project-guide-cards button')
    const box = await page.$eval('.project-guide', el => el.getBoundingClientRect().toJSON())
    assert.ok(box.left >= 0 && box.right <= 390 && box.bottom <= 720)
    await page.keyboard.press('Escape')
    await page.waitForSelector('.project-guide', {hidden:true})
  } finally {
    await page.close()
    await fs.rm(directory, {recursive:true, force:true})
  }
}
