// Every API is intercepted; these browser tests never write real project data.
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const base = process.argv[2] || 'http://127.0.0.1:3147';
const output = fs.mkdtempSync(path.join(os.tmpdir(), 'gantt-planning-wizard-'));
const errors = [], writes = [];
let browser, page;
const wizard = '[role="dialog"][aria-labelledby="planning-wizard-title"]';
const cell = (id, col) => `[data-task-cell="${id}"][data-col="${col}"]`;
const frame = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
async function clickElement(handle) {
  await handle.evaluate(el => { el.__traceClicked = false; el.addEventListener('click', () => { el.__traceClicked = true; }, { once: true }); });
  await handle.click();
  // Some local headless Chrome runs acknowledge native input without delivering
  // it to the document. Retry only an undelivered event on a visible hit target.
  await handle.evaluate(el => {
    if (el.__traceClicked) return;
    const r = el.getBoundingClientRect();
    const assertVisible = el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    if (!assertVisible) throw new Error(`Obscured element: ${el.textContent}`);
    el.click();
  });
  await frame();
}
async function click(selector) {
  await page.waitForSelector(selector);
  const handle = await page.$(selector); await clickElement(handle); await handle.dispose();
}
async function button(label) {
  const match = label => [...document.querySelectorAll('button')].find(b => !b.disabled && b.getClientRects().length
    && (b.textContent.trim() === label || b.getAttribute('aria-label') === label || b.title === label));
  await page.waitForFunction(match, {}, label);
  const handle = await page.evaluateHandle(match, label);
  await clickElement(handle.asElement()); await handle.dispose();
}
async function fill(selector, value) {
  await page.waitForSelector(selector);
  await page.$eval(selector, (el, value) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })); }, value);
  await frame();
}
async function enter(input) {
  await page.focus(input);
  await page.$eval(input, el => { window.__traceLookupKey = null; el.addEventListener('keydown', e => { window.__traceLookupKey = { key: e.key, composing: e.isComposing, code: e.code, value: el.value }; }, { once: true }); });
  await page.keyboard.press('Enter');
  if (!await page.evaluate(() => window.__traceLookupKey)) await page.$eval(input, el => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true })));
  await frame();
}

async function edit(id, col, value) {
  const selector = cell(id, col);
  await page.$eval(selector, el => el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })));
  await fill(`${selector} input`, value); await enter(`${selector} input`);
}
async function expectText(selector, value) {
  await page.waitForFunction((s, v) => document.querySelector(s)?.textContent.trim() === v, {}, selector, value);
}
async function dismiss(keep) {
  if (keep) await click(`${wizard} input[value="keep"]`);
  await button('确定'); await page.waitForSelector(wizard, { hidden: true });
}
async function fixture(minute, readOnly = false) {
  page = await browser.newPage(); await page.setViewport({ width: 1680, height: 1080 });
  await page.emulateTimezone('America/Los_Angeles'); page.setDefaultTimeout(15000);
  page.on('pageerror', e => errors.push(e.message)); page.on('dialog', async d => { errors.push(d.message()); await d.dismiss(); });
  const unit = minute ? 60 : 1440, epoch = Date.UTC(2030, 0, 1, minute ? 9 : 0);
  const date = n => new Date(epoch + n * unit * 60000).toISOString().slice(0, 19);
  const project = { id: randomUUID(), name: '规划向导验收', planning_status: 'draft', status_date: date(0), start_date: date(0), end_date: date(5), time_granularity: minute ? 'minute' : 'day' };
  const specs = [['a', '设计', 0, 1], ['b', '固定开工任务', 1, 2], ['c', '自动后续', 2, 3], ['d', '手动期限任务', 0, 1], ['e', '较晚的前置任务', 0, 3]];
  const tasks = specs.map(([id, name, from, to], order_index) => ({ id, name, parent_id: null, project_id: project.id, order_index, task_code: id,
    start_date: date(from), end_date: date(to), duration: (to - from) * unit, duration_unit: 'minute', is_milestone: false, auto_schedule: id !== 'd', percent_done: 0, is_deleted: false,
    constraint_type: id === 'b' ? 'muststarton' : 'none', constraint_date: id === 'b' ? date(1) : null, deadline: id === 'd' ? date(1) : null, assignee: null }));
  const dependencies = [['a', 'b'], ['b', 'c']].map(([from, to]) => ({ id: `${from}-${to}`, project_id: project.id, from_task_id: from, to_task_id: to, type: 2, lag: 0 }));
  const prefs = { revision: 0, views: [], currentView: { id: 'current', name: '验收', search: '', columnLayoutVersion: 1, columns: ['duration', 'start', 'end', 'pred'], colW: minute ? 1440 : 28, critical: false,
    indicators: { deadlineDate: true, constraintDate: true }, chart: { expanded: {}, filters: {}, sortCol: null, sortDir: null, widths: {}, nameWidth: 180,
      panelWidth: 720, panelCollapsed: false, rightCollapsed: false, centerTime: epoch, scrollTop: 0 } } };
  const baseline = { tasks, dependencies, lines: [], statusDate: project.status_date, planningStatus: 'draft', customFields: [], planBaseline: null, revision: 'a'.repeat(64) };
  await page.setRequestInterception(true);
  page.on('request', async request => {
    const url = new URL(request.url()); if (!url.pathname.startsWith('/api/')) return request.continue();
    let value = [];
    if (url.pathname === '/api/auth/login') value = { user: { id: 'fixture', username: 'fixture', teamId:'test-team',teamRole:'owner',subscription:{plan:'legacy',expired:false}, role: readOnly ? 'view' : 'admin' }, token: 'fixture' };
    else if (request.method() !== 'GET') { writes.push({ path: url.pathname, method: request.method() }); value = null; }
    else if (url.pathname.endsWith('/view-preferences')) value = prefs;
    else if (url.pathname.endsWith('/workspace')) value = {taskMeta:{},resources:[],revision:0,members:[],health:'none'};
    else if (url.pathname === '/api/workspace/overview') value = {tasks:[],projects:[],notices:[]};
    else if (url.pathname === '/api/projects') value = [project];
    else if (url.pathname === `/api/projects/${project.id}`) value = project;
    else if (url.pathname === `/api/tasks/${project.id}`) value = baseline;
    await request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, value }) });
  });
  await page.goto(`${base}/login`, { waitUntil: 'networkidle2' });
  await page.waitForFunction(() => document.querySelector('form') && Object.keys(document.querySelector('form')).some(k => k.startsWith('__reactProps$')));
  await fill('input[type=text]', 'fixture'); await fill('input[type=password]', 'fixture'); await button('登录');
  await click(`a[href="/projects/${project.id}"]`); await page.waitForSelector(cell('a', 'duration')); await frame();
  assert.equal(await page.$(wizard), null, 'Loading an existing plan must not prompt');
  if (readOnly) {
    await page.$eval(cell('a', 'duration'), el => el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })));
    assert.equal(await page.$(`${cell('a', 'duration')} input`), null);
    assert.equal(await page.$(wizard), null);
    await page.close(); console.log('PASS read-only editing remains unavailable'); return;
  }
  const original = minute ? '1小时' : '24小时', extended = minute ? '2小时' : '48小时';
  await edit('a', 'name', '设计（已有草稿修改）');
  await edit('a', 'duration', '2');
  await page.waitForSelector(wizard);
  assert.equal(await page.$eval(`${wizard} input[value="cancel"]`, e => e.checked), true);
  const text = await page.$eval(wizard, e => e.textContent);
  assert.match(text, /固定开工任务/); assert.match(text, /必须于指定日期开始/);
  assert.match(text, /设计（已有草稿修改）/); assert.match(text, minute ? /相差 1 小时/ : /相差 1 天/);
  await expectText(cell('a', 'duration'), original);
  await page.screenshot({ path: path.join(output, `${minute ? 'minute' : 'day'}-fixed-conflict.png`), fullPage: true });
  // Default confirm cancels only this gesture, preserving the earlier rename.
  await dismiss(false); await expectText(cell('a', 'duration'), original);
  await expectText(`${cell('a', 'name')} span.truncate`, '设计（已有草稿修改）');
  await edit('a', 'duration', '2'); await page.waitForSelector(wizard);
  await dismiss(true); await expectText(cell('a', 'duration'), extended);
  await click('[data-action="save-plan"]');
  await page.waitForSelector('[role="dialog"][aria-label="排程检查"]');
  assert.match(await page.$eval('[role="dialog"][aria-label="排程检查"]', e => e.textContent), /不满足前置/);
  await button('关闭排程检查');
  await click('button[title^="撤销"]'); await expectText(cell('a', 'duration'), original);
  await click('button[title^="重做"]'); await expectText(cell('a', 'duration'), extended);
  assert.equal(await page.$(wizard), null, 'Explicit redo must not repeat an accepted warning');
  await edit('a', 'name', '设计（冲突未加重）'); assert.equal(await page.$(wizard), null);
  await click('button[title^="撤销"]'); await click('button[title^="撤销"]');
  await expectText(cell('a', 'duration'), original);
  // Linking a later predecessor to a fixed task prompts before retaining the link.
  await page.$eval(cell('b', 'pred'), el => el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })));
  const lookup = 'input[aria-label="前置任务编号"]';
  await fill(lookup, '5'); await enter(lookup); await page.waitForSelector(wizard);
  assert.match(await page.$eval(wizard, e => e.textContent), /较晚的前置任务/);
  await page.keyboard.press('Escape'); await frame();
  if (await page.$(wizard)) await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
  await page.waitForSelector(wizard, { hidden: true });
  assert.doesNotMatch(await page.$eval(cell('b', 'pred'), e => e.textContent), /5/);
  await page.$eval(cell('b', 'pred'), el => el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })));
  await fill(lookup, '5'); await enter(lookup); await page.waitForSelector(wizard); await dismiss(true);
  await button('关闭前置任务选择');
  assert.match(await page.$eval(cell('b', 'pred'), e => e.textContent), /5/);
  await click('button[title^="撤销"]');
  assert.doesNotMatch(await page.$eval(cell('b', 'pred'), e => e.textContent), /5/);
  // A deadline warning for a manual task can be retained and checked later.
  await edit('d', 'duration', '2'); await page.waitForSelector(wizard);
  assert.match(await page.$eval(wizard, e => e.textContent), /超过截止日期/);
  assert.match(await page.$eval(wizard, e => e.textContent), /提醒不阻止保存/);
  await page.setViewport({ width: 900, height: 680 }); await frame();
  const bounds = await page.$eval(wizard, e => { const r = e.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, scroll: e.scrollWidth, width: e.clientWidth }; });
  assert.ok(bounds.left >= 0 && bounds.right <= 900 && bounds.top >= 0 && bounds.bottom <= 680 && bounds.scroll <= bounds.width);
  await page.screenshot({ path: path.join(output, `${minute ? 'minute' : 'day'}-compact-deadline.png`), fullPage: true });
  await dismiss(true); await expectText(cell('d', 'duration'), extended);
  await button('更多工具');
  await button('排程检查');
  assert.match(await page.$eval('[role="dialog"][aria-label="排程检查"]', e => e.textContent), /超过截止日期/);
  await button('关闭排程检查'); await click('button[title^="撤销"]'); await expectText(cell('d', 'duration'), original);
  console.log(`PASS ${minute ? 'minute' : 'day'}: fixed-date analysis, atomic cancel/keep, previous drafts, save gate, undo/redo, no repeat, deadlines, compact layout, zero writes`);
  await page.close();
}
(async () => {
  console.log(`Artifacts: ${output}`);
  browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
  await fixture(false); await fixture(true); await fixture(false, true);
  assert.deepEqual(errors, []); assert.deepEqual(writes, []);
  console.log(JSON.stringify({ passed: true, output }));
})().catch(async error => {
  console.error(error); process.exitCode = 1;
  if (page && !page.isClosed()) { console.error(await page.$eval('body', e => e.innerText).catch(() => '')); await page.screenshot({ path: path.join(output, 'failure.png'), fullPage: true }).catch(() => {}); }
}).finally(async () => { if (browser) await browser.close(); });
