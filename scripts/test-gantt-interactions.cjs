// Browser regression with every /api route intercepted. Safe on a deployed URL:
// fixture edits never reach its database. Real API persistence is tested by test:save.
const { openSavedLayouts } = require('./view-menu-ui.cjs');
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const output = fs.mkdtempSync(path.join(os.tmpdir(), 'gantt-interactions-'));
console.log('Artifacts:', output);
const base = process.env.INTERACTION_TEST_URL || 'http://127.0.0.1:3117';
const project = { id: 'interaction-fixture', name: '交互回归', user_id: 'fixture', start_date: '2026-11-01', end_date: '2026-11-06', status_date: '2026-11-02', time_granularity: 'day' };
const task = (id, parent_id = null) => ({ id, project_id: project.id, parent_id, task_code: id, name: `任务${id}`, assignee: null, start_date: '2026-11-02T00:00:00', end_date: '2026-11-03T00:00:00', duration: 1440, duration_unit: 'minute', percent_done: 0, is_milestone: false, order_index: Number(id), auto_schedule: false, is_deleted: false, deleted_at: null, created_at: '', updated_at: '', note: null });
let browser;
const errors = [], writes = [];
const waitFrame = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
async function fill(page, selector, value) {
  await page.$eval(selector, (e, value) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, value);
    e.dispatchEvent(new Event('input', { bubbles: true }));
  }, value);
  await waitFrame(page);
  assert.equal(await page.$eval(selector, e => e.value), value);
}
let eventFallbacks = 0;
async function clickElement(page, handle, options = {}) {
  const type = options.clickCount === 2 ? 'dblclick' : 'click';
  await page.evaluate(type => {
    window.__probeCount = 0;
    window.__probe = () => window.__probeCount++;
    document.addEventListener(type, window.__probe, true);
  }, type);
  await handle.click({ delay: 40, ...options }); await waitFrame(page);
  const delivered = await page.evaluate(type => {
    document.removeEventListener(type, window.__probe, true); return window.__probeCount;
  }, type);
  // Some macOS headless sessions drop CDP pointer events entirely. Only fall
  // back when no event reached the document; never bypass app event handlers.
  if (!delivered) {
    eventFallbacks++;
    await handle.evaluate((el, { type, mods }) => {
      el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, ...mods }));
    }, { type, mods: page.testModifiers || {} });
    await waitFrame(page);
  }
}
async function button(page, label) {
  const h = await page.evaluateHandle(label => [...document.querySelectorAll('button')].find(b => (b.textContent.trim() === label || b.getAttribute('aria-label') === label)), label);
  assert.ok(h.asElement(), `button: ${label}`);
  assert.equal(await h.evaluate(b => b.disabled), false, `${label} disabled`);
  await clickElement(page, h.asElement()); await h.dispose();
}
const cell = (id, col) => `[data-task-cell="${id}"][data-col="${col}"]`;
async function text(page, selector) { return page.$eval(selector, e => e.textContent.trim()); }
async function expectText(page, selector, expected, contains = false) { await page.waitForFunction((selector, expected, contains) => { const actual = document.querySelector(selector)?.textContent.trim(); return contains ? actual?.includes(expected) : actual === expected }, {}, selector, expected, contains); }
async function undo(page) { await page.click('button[title^="撤销"]'); await waitFrame(page); }
async function redo(page) { await page.click('button[title^="重做"]'); await waitFrame(page); }
async function selected(page) { return page.$$eval('[data-task-row]', rows => rows.filter(r => r.getAttribute('aria-selected') === 'true').map(r => r.dataset.taskRow)); }
async function fixture(role = 'admin', minute = false, history = false) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport({ width: 1680, height: 1100 });
  page.setDefaultTimeout(15000);
  // A deployed server may deliver its initial bundles over a slow connection.
  // Keep interaction assertions at 15s; only navigation gets a larger budget.
  page.setDefaultNavigationTimeout(60000);
  page.testModifiers = {};
  const keyDown = page.keyboard.down.bind(page.keyboard), keyUp = page.keyboard.up.bind(page.keyboard);
  const modifierKey = { Shift: 'shiftKey', Control: 'ctrlKey', Meta: 'metaKey' };
  page.keyboard.down = async key => { if (modifierKey[key]) page.testModifiers[modifierKey[key]] = true; return keyDown(key); };
  page.keyboard.up = async key => { if (modifierKey[key]) page.testModifiers[modifierKey[key]] = false; return keyUp(key); };
  const nativePress = page.keyboard.press.bind(page.keyboard);
  page.keyboard.press = async (key, options) => {
    await page.evaluate(() => { window.__keyCount = 0; window.__keyProbe = () => window.__keyCount++; document.addEventListener('keydown', window.__keyProbe, true); });
    await nativePress(key, options); await waitFrame(page);
    const delivered = await page.evaluate(() => { document.removeEventListener('keydown', window.__keyProbe, true); return window.__keyCount; });
    if (!delivered) {
      eventFallbacks++;
      await page.evaluate(({ key, mods }) => document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, bubbles: true, cancelable: true, ...mods })), { key, mods: page.testModifiers });
      await waitFrame(page);
    }
  };
  page.click = async (selector, options = {}) => {
    const element = await page.$(selector); assert.ok(element, selector);
    await clickElement(page, element, options); await element.dispose();
  };
  page.on('pageerror', e => { console.error('Page error',e.message); errors.push(e.message) });
  page.on('dialog', d => d.accept().catch(e => errors.push(e.message)));
  page.pendingRequests = new Set();
  page.on('request', r => page.pendingRequests.add(r.url()));
  page.on('requestfinished', r => page.pendingRequests.delete(r.url()));
  page.on('requestfailed', r => page.pendingRequests.delete(r.url()));
  await page.setRequestInterception(true);
  const p = { ...project, project_access: role==='view'?'view':'edit', project_right:role==='view'?null:'admin', status_date: minute ? '2026-11-02T09:00:00' : project.status_date, time_granularity: minute ? 'minute' : 'day' };
  const tasks = [task('1'), task('2'), task('3'), task('4', '3')].map(t => minute ? { ...t, start_date: '2026-11-02T09:00:00', end_date: '2026-11-02T14:00:00', duration: 300 } : t);
  let preferences = { revision: 0, currentView: null, views: [] };
  page.testPreferences = () => preferences;
  page.on('request', async req => {
    const url = new URL(req.url()), path = url.pathname;
    if (!path.startsWith('/api/')) return req.continue();
    let value = [];
    if (path === '/api/auth/login') value = { user: { id: 'fixture', username: 'fixture', teamId:'test-team',teamName:'测试工作区',teamRole:'owner',subscription:{plan:'legacy',expired:false},role }, token: 'fixture-token' };
    else if (path.endsWith('/workspace')) value={taskMeta:{},resources:[],revision:0,members:[],health:'none'};
    else if (path === '/api/workspace/overview') value={tasks:[],projects:[],notices:[],members:[],logs:[],allocations:[]};
    else if (path === `/api/projects/${p.id}/view-preferences`) {
      if (req.method() === 'PUT') preferences = { ...JSON.parse(req.postData()), revision: preferences.revision + 1 };
      value = preferences;
    }
    else if (req.method() !== 'GET') { writes.push({ method: req.method(), path }); value = null; }
    else if (path === '/api/projects/import') value = { teamId:'test-team', members:[], resources:[] };
    else if (path === '/api/projects') value = [p];
    else if (path === `/api/projects/${p.id}`) value = p;
    else if (path === `/api/tasks/${p.id}`) value = { tasks, dependencies: [], lines:[], statusDate:p.status_date, progressMode:'auto', planningStatus:'draft', revision:'d'.repeat(64) };
    else if (history && path === `/api/versions/${p.id}`) {
      const version = { id: 'version-fixture', project_id: p.id, version_number: 1, name: '历史快照', status_date: p.status_date, is_autosave: false, created_at: '2026-11-02T00:00:00' };
      value = url.searchParams.has('id') ? { ...version, snapshot: { tasks, dependencies: [], lines: [] } } : [version];
    }
    // Empty versions explicitly verifies that entering a project never creates an initial snapshot.
    await req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, value }) });
  });
  await page.goto(`${base}/login`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('button[type=submit]'); await waitFrame(page);
  await page.waitForFunction(() => { const form = document.querySelector('form'); return form && Object.keys(form).some(k => k.startsWith('__reactProps$')); });
  await fill(page, 'input[type=text]', 'fixture'); await fill(page, 'input[type=password]', 'fixture');
  await page.click('button[type=submit]');
  await page.waitForSelector('button[title="所有项目"]'); await page.click('button[title="所有项目"]');
  await page.waitForSelector(`a[href="/projects/${project.id}"]`);
  await page.click(`a[href="/projects/${project.id}"]`);
  await page.waitForSelector(cell('4', 'name')); await waitFrame(page);
  await page.waitForSelector('.project-star'); await page.waitForNetworkIdle({idleTime:350}); await waitFrame(page);
  if (history) return page; // Only the date and version controls are exercised on these pages.
  await page.waitForSelector('button[aria-label=添加或隐藏任务列]'); await page.$eval('button[aria-label=添加或隐藏任务列]',el=>el.click()); await page.waitForSelector('.task-column-menu label');
  for(const title of ['持续时间','开始时间','完成时间']){
    const input=await page.evaluateHandle(title=>[...document.querySelectorAll('.task-column-menu label')].find(el=>el.innerText.trim()===title)?.querySelector('input'),title);
    assert.ok(input.asElement(),title+' / '+(await page.$$eval('.task-column-menu label',els=>els.map(el=>el.innerText.trim()))).join());
    if(!await input.evaluate(el=>el.checked)) await input.evaluate(el=>el.click());
    await page.waitForFunction(el=>el.checked,{},input); await input.dispose();
  }
  await button(page,'关闭任务显示列'); await waitFrame(page);
  return page;
}
async function wideImport(page) {
  const {wizard,openImport,step,advance} = require('./import-wizard-ui.cjs');
  const picker = wizard+' .pi-picker[open]';
  const filename = path.join(output,'wide.csv');
  const columns = Array.from({length:197},(_,i)=> '预留列'+(i+1));
  fs.writeFileSync(filename,[
    ['任务编码','任务名称',...columns,'交付说明'].join(','),
    ['1','验收设备',...columns.map(()=>''),'待复核'].join(','),
  ].join('\n'));
  await openImport(page);
  await (await page.waitForSelector(wizard+' input[type=file]')).uploadFile(filename);
  await step(page,1); await advance(page); await step(page,2); await advance(page); await step(page,3);
  await page.click(wizard+' [aria-label="选择字段"]');
  await page.waitForSelector(picker);
  assert.equal((await page.$$(picker+' .pi-picker-row')).length,200);
  await fill(page,picker+' [type=search]','待复核');
  assert.equal((await page.$$(picker+' .pi-picker-row')).length,1);
  const target = picker+' [aria-label="目标字段 交付说明"]';
  const box = picker+' [aria-label="选择 交付说明"]';
  await page.select(target,'note');
  await page.click(box);
  assert.equal(await page.$eval(target,el=>el.value),'skip');
  await page.click(box);
  assert.equal(await page.$eval(target,el=>el.value),'note');
  await page.click(picker+' .pi-primary');
  await page.waitForSelector(picker,{hidden:true});
  await advance(page); await step(page,5);
  assert.match(await text(page,wizard+' .pi-review summary'),/已选 3 项，跳过 197 项/);
  await page.click(wizard+' [aria-label="关闭导入"]');
  await page.waitForSelector(wizard,{hidden:true});
  await page.waitForSelector('[data-action=save-plan]:disabled');
  assert.deepEqual(writes,[]);
  console.log('PASS 200-column import, last-column search and remapping, cancellation with no drafts or writes');
}
async function main() {
  browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
  const page = await fixture();
  await wideImport(page);
  assert.deepEqual(writes, []);
  await page.click(cell('1', 'name'));
  await page.keyboard.down('Shift'); await page.click(cell('3', 'name')); await page.keyboard.up('Shift');
  assert.deepEqual(await selected(page), ['1', '2', '3']);
  await button(page, '任务操作'); await button(page, '批量修改任务');
  await fill(page, '[aria-label="批量移动量"]', '1');
  await button(page, '应用到草稿');
  await expectText(page, cell('4', 'start'), '11-03', true);
  await undo(page); await expectText(page, cell('4', 'start'), '11-02', true);
  await redo(page); await expectText(page, cell('4', 'start'), '11-03', true);
  await undo(page);
  // Dragging a selected bar moves the selection together and undoes in one step.
  await page.click(cell('1', 'name'));
  await page.keyboard.down('Shift'); await page.click(cell('2', 'name')); await page.keyboard.up('Shift');
  await button(page, '显示全部');
  await page.waitForFunction(() => {
    const viewport = document.querySelector('[data-timeline-scroll]').getBoundingClientRect();
    const bar = document.querySelector('[data-task-bar="1"]').getBoundingClientRect();
    return bar.x > viewport.x && bar.right < viewport.right;
  });
  const dragPoint = await page.$eval('[data-task-bar="1"] rect[fill=transparent]', e => {
    const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, step: Number(document.querySelector('[data-timeline-scroll]').dataset.colWidth) };
  });
  await page.$eval('[data-task-bar="1"] rect[fill=transparent]', (e, p) => e.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: p.x, clientY: p.y, button: 0 })), dragPoint);
  await waitFrame(page);
  await page.evaluate(p => window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: p.x + p.step, clientY: p.y, buttons: 1 })), dragPoint);
  await expectText(page, cell('2', 'start'), '11-03', true);
  await page.evaluate(p => window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: p.x + p.step, clientY: p.y, button: 0 })), dragPoint);
  await waitFrame(page);
  await expectText(page, cell('1', 'start'), '11-03', true);
  await expectText(page, cell('4', 'start'), '11-02', true);
  await undo(page); await expectText(page, cell('1', 'start'), '11-02', true);
  await expectText(page, cell('2', 'start'), '11-02', true);
  // A two-column, two-row paste is one history step.
  await page.click(cell('1', 'name'));
  assert.deepEqual(await selected(page), ['1']);
  await page.evaluate(() => {
    const clipboardData = new DataTransfer(); clipboardData.setData('text/plain', '粘贴甲\t2\n粘贴乙\t3');
    document.querySelector('[data-gantt-grid]').dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
  });
  await waitFrame(page);
  await expectText(page, cell('2', 'name'), '粘贴乙', true);
  await expectText(page,cell('2','duration'),'72小时');
  await undo(page); await expectText(page, cell('1', 'name'), '任务1', true);
  // Enter starts editing; Esc cancels; Tab commits and moves to the next editable column.
  await page.click(cell('1', 'name')); await page.keyboard.press('Enter');
  await page.waitForSelector(`${cell('1', 'name')} input`);
  await page.keyboard.type('取消编辑'); await page.keyboard.press('Escape');
  await expectText(page, cell('1', 'name'), '任务1', true);
  await page.keyboard.press('Enter'); await page.keyboard.type('键盘编辑'); await page.keyboard.press('Tab');
  await waitFrame(page); await expectText(page, cell('1', 'name'), '键盘编辑', true);
  await undo(page);
  // Lines are local, including undo/redo and discarding.
  await button(page,'更多工具'); await button(page,'项目线管理'); await page.waitForSelector('.project-line-tools');
  await page.type('input[placeholder="名称"]', '本地节点');
  await page.$eval('input[placeholder="名称"]', name => { const e = name.parentElement.querySelector('input[type=date]'); const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; setter.call(e, '2026-11-05'); e.dispatchEvent(new Event('input', { bubbles: true })); });
  await button(page, '添加');
  assert.ok((await page.$eval('body', e => e.textContent)).includes('本地节点'));
  await undo(page);
  assert.equal((await page.$eval('body', e => e.textContent)).includes('本地节点'), false);
  await redo(page);
  await button(page, '放弃全部更改');
  assert.equal((await page.$eval('body', e => e.textContent)).includes('本地节点'), false);
  await button(page,'关闭项目线管理');
  // Task bar double click uses the same editor as the table.
  await button(page, '显示全部');
  await page.click('[data-task-bar="1"] rect[fill=transparent]', { clickCount: 2 });
  await page.waitForSelector('[role=dialog][aria-label="编辑任务"]');
  await button(page, '取消');
  // Core status-date line: preview updates progress before mouseup, then is
  // one undoable draft edit. Neither preview nor undo sends a write request.
  await button(page, '定位到状态日期');
  const point = await page.$eval('[data-status-date-handle=body]', e => {
    const r = e.getBoundingClientRect(); const timeline = document.querySelector('[data-timeline-scroll]');
    return { x: r.x, y: r.y + 24, step: Number(timeline.dataset.colWidth) };
  });
  await page.$eval('[data-status-date-handle=body]', (e, p) => e.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: p.x, clientY: p.y, button: 0 })), point);
  await waitFrame(page);
  await page.evaluate(p => window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: p.x + p.step, clientY: p.y, buttons: 1 })), point);
  await page.waitForFunction(() => document.querySelector('[data-project-progress]').textContent.includes('100%'));
  assert.equal(await page.$eval('.project-progress-slot input[type=text]', e => e.value), '2026-11-03');
  await page.evaluate(p => window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: p.x + p.step, clientY: p.y, button: 0 })), point);
  await page.waitForFunction(() => document.querySelector('.project-progress-slot input[type=text]').value === '2026-11-03');
  assert.equal(await page.$eval('button[title^="撤销"]', b => b.disabled), false);
  await undo(page);
  await page.waitForFunction(() => document.querySelector('.project-progress-slot input[type=text]').value === '2026-11-02' && document.querySelector('[data-project-progress]').textContent.includes('0%'));
  await page.$eval('[data-status-date-handle=body]', e => e.focus());
  await page.keyboard.press('ArrowRight');
  await page.waitForFunction(() => document.querySelector('.project-progress-slot input[type=text]').value === '2026-11-03');
  await undo(page);
  // Esc cancels an in-flight status preview without adding a history step.
  await page.$eval('[data-status-date-handle=body]', (e, p) => e.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: p.x, clientY: p.y, button: 0 })), point);
  await waitFrame(page);
  await page.evaluate(p => window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: p.x + p.step, clientY: p.y, buttons: 1 })), point);
  await page.waitForFunction(() => document.querySelector('[data-project-progress]').textContent.includes('100%'));
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })));
  await page.waitForFunction(() => document.querySelector('[data-project-progress]').textContent.includes('0%'));
  assert.equal(await page.$eval('button[title^="撤销"]', b => b.disabled), true);
  assert.deepEqual(writes, []);
  console.log('PASS status-date line: live progress preview, release to draft, keyboard adjustment, undo; zero writes');
  // Saving and applying views persists only UI preferences.
  await page.click('[aria-controls=workspace-filter-panel]'); await fill(page, 'input[aria-label=筛选任务名称]', '任务1'); await page.keyboard.press('Escape');
  await openSavedLayouts(page); await button(page, '保存当前布局');
  await page.waitForFunction(() => document.querySelector('[role=dialog]')?.textContent.includes('布局已保存'));
  assert.equal(page.testPreferences().currentView.search, '任务1');
  await button(page, '另存为常用布局');
  await fill(page, 'input[aria-label="布局名称"]', '我的视图');
  await button(page, '保存布局');
  await page.waitForSelector('select[aria-label="已保存布局"]');
  const stored = page.testPreferences().views;
  assert.equal(stored[0].search, '任务1'); assert.equal('tasks' in stored[0], false);
  await page.keyboard.press('Escape');
  await page.click('[aria-controls=workspace-filter-panel]'); await fill(page, 'input[aria-label=筛选任务名称]', ''); await page.keyboard.press('Escape');
  await openSavedLayouts(page);
  await page.select('select[aria-label="已保存布局"]', stored[0].id);
  await page.keyboard.press('Escape'); await page.click('[aria-controls=workspace-filter-panel]');
  assert.equal(await page.$eval('input[aria-label=筛选任务名称]', e => e.value), '任务1');
  assert.deepEqual(writes, []);
  await page.screenshot({ path: path.join(output, 'gantt-interactions.png') });
  console.log('PASS day UI: shift selection, bulk subtree edits, grid paste, Enter/Tab/Esc, undo/redo, local project lines, double-click editor, saved views; zero writes');
  await page.close();
  const minutePage = await fixture('admin', true);
  await button(minutePage, '显示全部');
  await minutePage.click(cell('1', 'duration'), { clickCount: 2 });
  const input = await minutePage.$('input[aria-label="工期（小时）"]');
  assert.ok(input);
  await input.evaluate(e => { e.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, '3'); e.dispatchEvent(new Event('input', {bubbles:true})); }); await minutePage.keyboard.press('Enter');
  await waitFrame(minutePage);
  await expectText(minutePage, cell('1', 'duration'), '3小时');
  await undo(minutePage); await expectText(minutePage, cell('1', 'duration'), '5小时');
  await minutePage.$eval('[data-status-date-handle=body]', e => e.focus());
  await minutePage.keyboard.press('ArrowRight');
  await minutePage.waitForFunction(() => document.querySelector('[data-project-progress]').textContent.includes('20%'));
  await undo(minutePage);
  await minutePage.waitForFunction(() => document.querySelector('[data-project-progress]').textContent.includes('0%'));
  await minutePage.close();
  const versionPage = await fixture('admin', false, true);
  await button(versionPage,'更多工具'); await versionPage.click('button[title="历史版本"]'); await versionPage.waitForSelector('button[title="编辑"]');
  await versionPage.click('button[title="编辑"]');
  await versionPage.keyboard.type('改名'); await versionPage.keyboard.press('Enter');
  await versionPage.waitForSelector('[aria-label="历史版本管理确认更改"]');
  assert.deepEqual(writes, []);
  await versionPage.$eval('[aria-label="历史版本管理确认更改"] button', e => e.click());
  await button(versionPage, '取消');
  await versionPage.click('button[title="查看此版本（只读浏览，不影响工作状态）"]');
  await versionPage.waitForFunction(() => document.body.textContent.includes('恢复预览'));
  await versionPage.$eval('[data-status-date-handle=body]', e => e.focus());
  await versionPage.keyboard.press('ArrowRight');
  await versionPage.waitForFunction(() => document.querySelector('[data-project-progress]').textContent.includes('100%'));
  assert.deepEqual(writes, []);
  await versionPage.close();
  const viewPage = await fixture('view', false, true);
  assert.equal(await viewPage.$('button[title="创建任务"]'), null);
  await viewPage.$eval('[data-status-date-handle=body]', e => e.focus());
  await viewPage.keyboard.press('ArrowRight');
  await viewPage.waitForFunction(() => document.querySelector('[data-project-progress]').textContent.includes('100%'));
  assert.equal(await viewPage.$eval('.project-progress-slot input[type=text]', e => e.value), '2026-11-03', 'read-only preview follows the red line');
  await viewPage.keyboard.press('Escape');
  await viewPage.waitForFunction(() => document.querySelector('[data-project-progress]').textContent.includes('0%'));
  assert.equal(await viewPage.$eval('.project-progress-slot input[type=text]', e => e.value), '2026-11-02', 'Escape restores the saved date');
  assert.equal(await viewPage.$('button[title="历史版本"]'), null);
  assert.equal(await viewPage.$$eval('button', buttons => buttons.some(b => b.textContent.trim() === '+ 创建快照')), false);
  await viewPage.close();
  assert.deepEqual(errors, []); assert.deepEqual(writes, []);
  console.log('PASS minute UI and read-only access; no page errors or business API writes. Dropped native event fallbacks:', eventFallbacks);
}
main().catch(async error => {
  console.error(error);
  process.exitCode = 1;
  if (browser) {
    const pages = await browser.pages();
    console.error('Pending browser requests:', [...(pages.at(-1)?.pendingRequests || [])]);
    await pages.at(-1)?.screenshot({ path: path.join(output, 'gantt-interactions-failure.png') });
  }
}).finally(async () => { if (browser) await browser.close(); });
