// Personal views can hide columns. Exercise the same menu a project member uses.
async function showColumns(page, labels) {
  await page.waitForNetworkIdle({ idleTime: 200 });
  await page.click('[aria-label="添加或隐藏任务列"]');
  for (const label of labels) {
    const input = await page.waitForFunction(name => [...document.querySelectorAll('.task-column-menu label')]
      .find(el => el.textContent.trim() === name)?.querySelector('input'), {}, label);
    if (!await input.evaluate(el => el.checked)) await input.asElement().click();
    await page.waitForFunction(el => el.checked, {}, input);
    await input.dispose();
  }
  await page.click('[aria-label="关闭任务显示列"]');
}

async function renameTask(page, id, value) {
  const cell = `[data-task-cell="${id}"][data-col="name"]`;
  await page.click(cell);
  await page.keyboard.press('F2');
  await page.waitForSelector(cell + ' input');
  await page.$eval(cell + ' input', (input, text) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }, value);
  await page.keyboard.press('Enter');
  await page.waitForFunction((selector, text) => document.querySelector(selector)?.textContent.includes(text), {}, cell, value);
}

module.exports = { showColumns, renameTask };
