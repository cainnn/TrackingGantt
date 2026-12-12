// Exercise the actual import menu in a disposable, local critical-path plan.
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const XLSX = require('xlsx')

module.exports = async function checkScheduleImports(page, originalBar) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gantt-critical-import-'))
  const dialogs = []
  const confirmImport = async dialog => {
    dialogs.push(dialog.message())
    if (dialog.type() === 'prompt' && dialog.message().includes('替换导入')) await dialog.accept('1')
    else if (dialog.type() === 'confirm' && dialog.message().includes('替换导入')) await dialog.accept()
    else await dialog.dismiss()
  }
  const importDraft = async (title, file) => {
    dialogs.length = 0
    await page.click('[data-toolbar-row=tasks] .chart-more-tools')
    await page.click('[data-toolbar-row=extra] [aria-label="导入"]')
    const entry = await page.waitForFunction(title => [...document.querySelectorAll('[data-toolbar-row=extra] [role=menu] button')]
      .find(button => button.textContent.trim() === title), {}, title)
    const [chooser] = await Promise.all([page.waitForFileChooser(), entry.asElement().click()])
    await chooser.accept([file])
    await page.waitForSelector(originalBar, {hidden: true, timeout: 30000}).catch(error => {
      throw new Error(title + ' ' + dialogs.join(' / '), {cause: error})
    })
    assert.equal(dialogs.length, 3)
    assert.match(dialogs[2], /导入成功/)
    assert.ok(await page.$('[data-action=save-plan]:enabled'))
  }
  const undo = async () => {
    await page.click('button[title^="撤销"]')
    await page.waitForSelector(originalBar)
    assert.ok(await page.$('[data-action=save-plan]:disabled'))
  }
  page.on('dialog', confirmImport)
  try {
    const workbook = XLSX.utils.book_new()
    const sheet = XLSX.utils.aoa_to_sheet([
      ['任务编码', '任务名称', '开始日期', '结束日期', '工期(天)', '前置依赖'],
      ['1', '安装准备', '2025-01-01', '2025-01-05', 4, ''],
      ['2', '物料采购', '2025-01-01', '2025-01-03', 2, ''],
      ['3', '安装设备', '2025-01-05', '2025-01-06', 1, '1FS,2FS'],
    ])
    XLSX.utils.book_append_sheet(workbook, sheet, '任务')
    const file = path.join(dir, '并行计划.xlsx')
    XLSX.writeFile(workbook, file)
    await importDraft('导入 Excel', file)
    await page.waitForSelector('[data-dependency-id][data-critical=true]')
    assert.equal((await page.$$('[data-dependency-id]')).length, 2)
    assert.equal((await page.$$('[data-dependency-id][data-critical=true]')).length, 1)
    const names = await page.$$eval('[data-task-row][data-critical=true] [data-col=name]', els => els.map(el => el.textContent))
    assert.equal(names.length, 2)
    assert.match(names[0], /安装准备/)
    assert.match(names[1], /安装设备/)
    await undo()
    console.log('PASS Excel import, critical path selection and undo')
    if (process.env.GANTT_TEST_MPP) {
      await importDraft('导入 MS Project (.mpp)', path.resolve(process.env.GANTT_TEST_MPP))
      await page.waitForSelector('[data-task-bar]')
      await undo()
      console.log('PASS MS Project import and undo')
    }
  } finally {
    page.off('dialog', confirmImport)
    await fs.rm(dir, {recursive: true, force: true})
  }
}
