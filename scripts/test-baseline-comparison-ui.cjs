// All API responses are fixtures; real project data is never written.
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { makePlanBaseline, makeCurrentPlanBaseline } = require('../.test-dist/lib/planBaseline.js');
const base = process.argv[2] || 'http://127.0.0.1:3147';
const output = fs.mkdtempSync(path.join(os.tmpdir(), 'gantt-baseline-comparison-'));
const errors = [], writes = [];
let browser, page;
const panel = '[role="dialog"][aria-label="任务基线对比"]';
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

const row = id => `${panel} [data-baseline-task="${id}"]`;
const field = (id, name) => `${row(id)} [data-baseline-field="${name}"]`;
async function expectRows(ids) {
  await page.waitForFunction((panel, ids) => JSON.stringify([...document.querySelectorAll(`${panel} [data-baseline-task]`)].map(e => e.dataset.baselineTask)) === JSON.stringify(ids), {}, panel, ids);
}
async function fixture(minute, readOnly = false) {
  page = await browser.newPage(); await page.setViewport({ width: 1680, height: 1080 }); await page.emulateTimezone('America/Los_Angeles');
  page.setDefaultTimeout(20000); page.setDefaultNavigationTimeout(60000);
  page.on('pageerror', e => { console.error('Page error',e.message); errors.push(e.message) }); page.on('dialog', async d => { errors.push(d.message()); await d.dismiss(); });
  const unit = minute ? 60 : 1440, epoch = Date.UTC(2030, 0, 1, minute ? 9 : 0);
  const date = n => new Date(epoch + n * unit * 60000).toISOString().slice(0, 19);
  const project = { id: randomUUID(), name: '任务基线对比验收', planning_status: 'draft', status_date: date(0), start_date: date(0), end_date: date(4), project_right:readOnly?null:'admin',project_access:readOnly?'view':'edit', time_granularity: minute ? 'hour' : 'day' };
  const task = (id, name, from, to, order_index) => ({ id, name, parent_id: null, project_id: project.id, order_index, task_code: id,
    start_date: date(from), end_date: date(to), duration: (to - from) * unit, duration_unit: 'minute', is_milestone: from === to, auto_schedule: false, baseline_end_date: date(to), percent_done: 0, is_deleted: false, assignee: null });
  const originalA = task('a', '安装任务', 0, 1, 0);
  const tasks = [readOnly ? { ...originalA, end_date: date(2), duration: 2 * unit } : originalA, task('b', '联调任务', 1, 2, 1), task('c', '新增里程碑', 2, 2, 2),
    { ...task('m', '待安排任务', 0, 1, 3), start_date: null, end_date: null, duration: null }];
  const version = { id: randomUUID(), project_id: project.id, version_number: 1, name: '批准计划', created_at: date(0), status_date: date(0), is_autosave: false,
    snapshot: { tasks: [originalA, task('b', '联调任务', -90, 3, 1), task('r', '已移除任务', 3, 4, 4), tasks[3]], dependencies: [], lines: [] } };
  const fixed = makePlanBaseline(version, randomUUID(), '批准初始计划');
  const baseline = { tasks, dependencies: [], lines: [], statusDate: project.status_date, planningStatus: 'draft', customFields: [], planBaseline: readOnly ? fixed : null, revision: 'a'.repeat(64) };
  let prefs = { revision: 0, views: [], currentView: { id: 'current', name: '基线对比布局', search: '', columns: ['status', 'duration', 'start', 'end', 'baselineStart', 'baselineFinish', 'baselineDuration'], colW: minute ? 1440 : 28,
    critical: false, indicators: { deadlineDate: false, constraintDate: false }, chart: { expanded: {}, filters: {}, sortCol: null, sortDir: null, widths: {}, nameWidth: 180,
      panelWidth: 880, panelCollapsed: false, rightCollapsed: false, centerTime: epoch, scrollTop: 0 } } };
  await page.setRequestInterception(true);
  page.on('request', async request => {
    const url = new URL(request.url()); if (!url.pathname.startsWith('/api/')) return request.continue();
    let value = [];
    if (url.pathname === '/api/auth/login') value = { user: { id: 'fixture', username: 'fixture', teamId:'test-team',teamName:'测试工作区',teamRole:'owner',subscription:{plan:'legacy',expired:false},role: readOnly ? 'view' : 'admin' }, token: 'fixture' };
    else if (url.pathname.endsWith('/workspace')) value={taskMeta:{},resources:[],revision:0,members:[],health:'none'};
    else if (url.pathname === '/api/workspace/overview') value={tasks:[],projects:[],notices:[],members:[],logs:[],allocations:[]};
    else if (url.pathname.endsWith('/view-preferences')) {
      if (request.method() !== 'GET') { const body = JSON.parse(request.postData()); prefs = { ...body, revision: prefs.revision + 1 }; }
      value = prefs;
    } else if (request.method() !== 'GET') { writes.push({ path: url.pathname, method: request.method() }); value = null; }
    else if (url.pathname === '/api/projects') value = [{ ...project, plan_baseline: baseline.planBaseline }];
    else if (url.pathname === `/api/projects/${project.id}`) value = { ...project, plan_baseline: baseline.planBaseline };
    else if (url.pathname === `/api/tasks/${project.id}`) value = baseline;
    else if (url.pathname === `/api/versions/${project.id}`) value = url.searchParams.has('id') ? version : [version];
    await request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, value }) });
  });
  await page.goto(`${base}/login`, { waitUntil: 'networkidle2' });
  await page.waitForFunction(() => document.querySelector('form') && Object.keys(document.querySelector('form')).some(k => k.startsWith('__reactProps$')));
  await fill('input[type=text]', 'fixture'); await fill('input[type=password]', 'fixture'); await button('登录');
  await page.waitForSelector('button[title="所有项目"]'); await page.click('button[title="所有项目"]');
  await click(`a[href="/projects/${project.id}"]`); await page.waitForSelector(cell('a', 'name')); await frame();
  await page.waitForSelector('.project-star'); await page.waitForNetworkIdle({idleTime:350}); await frame();
  await button('添加或隐藏任务列');
  for (const label of ['状态','持续时间','开始时间','完成时间','基线开始偏差','基线完成偏差','基线工期偏差']) {
    const box=await page.evaluateHandle(label=>[...document.querySelectorAll('.task-column-menu label')].find(el=>el.innerText.trim()===label)?.querySelector('input'),label);
    assert.ok(box.asElement(),label);
    if(!await box.evaluate(el=>el.checked))await box.evaluate(el=>el.click());
    await page.waitForFunction(el=>el.checked,{},box); await box.dispose();
  }
  await button('关闭任务显示列');
  await page.waitForSelector(cell('a', 'duration')); await frame();
  if (!readOnly) {
    await edit('a', 'duration', '2');
    await expectText(cell('a', 'duration'), minute ? '2小时' : '48小时');
  }
  await click('[data-task-row="a"] button.task-outline-number');
  await button('基线'); await button('任务基线'); await page.waitForSelector(panel);
  if (!readOnly) {
    assert.match(await page.$eval(panel, e => e.textContent), /尚未设定基线/);
    assert.equal(await page.$eval('select[aria-label="基线来源版本"]', e => e.value), 'current');
    await fill('input[aria-label="基线设定原因"]', '固定已保存计划的起止时间与工期'); await button('应用基线到草稿');
    await page.waitForSelector(row('a'));
    assert.match(await page.$eval(panel, e => e.textContent), /基线待保存/);
    assert.match(await page.$eval(field('a', 'duration'), e => e.textContent), minute ? /基线1小时当前2小时/ : /基线1天当前2天/);
    assert.equal(await page.$eval(field('a', 'durationVariance'), e => e.textContent), minute ? '增加 1小时' : '增加 1天');
    await button('关闭任务基线对比'); await click('button[title^="撤销"]');
    await expectText(cell('a', 'baselineFinish'), '—');
    await click('button[title^="重做"]'); await expectText(cell('a', 'baselineFinish'), minute ? '+1小时' : '+1天');
    await button('基线'); await button('任务基线'); await page.waitForSelector(panel); await button('设定／更换基线');
    await page.select('select[aria-label="基线来源版本"]', version.id);
    await fill('input[aria-label="基线设定原因"]', '与批准计划比较'); await button('应用基线到草稿');
    await page.waitForSelector(row('r'));
  }
  await expectRows(['a', 'b', 'c', 'm', 'r']);
  assert.match(await page.$eval(panel, e => e.textContent), /批准计划/);
  assert.equal(await page.$eval(field('a', 'startVariance'), e => e.textContent), '无偏差');
  assert.equal(await page.$eval(field('a', 'finishVariance'), e => e.textContent), minute ? '延后 1小时' : '延后 1天');
  assert.equal(await page.$eval(field('a', 'durationVariance'), e => e.textContent), minute ? '增加 1小时' : '增加 1天');
  assert.equal(await page.$eval(field('b', 'finishVariance'), e => e.textContent), minute ? '提前 1小时' : '提前 1天');
  assert.match(await page.$eval(row('c'), e => e.textContent), /新增任务 · 无基线/);
  assert.match(await page.$eval(row('r'), e => e.textContent), /已从当前计划移除/);
  assert.equal(await page.$eval(field('m', 'durationVariance'), e => e.textContent), '—');
  assert.equal(await page.$eval(`${row('r')} button`, e => e.disabled), true);
  await page.screenshot({ path: path.join(output, `${minute ? 'minute' : 'day'}-${readOnly ? 'read-only' : 'editor'}-comparison.png`), fullPage: true });
  await page.select('select[aria-label="基线对比筛选"]', 'longer'); await expectRows(['a']);
  await page.select('select[aria-label="基线对比筛选"]', 'scope'); await expectRows(['c', 'r']);
  await page.select('select[aria-label="基线对比筛选"]', 'all');
  await click(`${panel} input[type=checkbox]`); await expectRows(['a']);
  await click(`${panel} input[type=checkbox]`);
  await fill('input[aria-label="搜索基线对比任务"]', '联调'); await expectRows(['b']);
  await fill('input[aria-label="搜索基线对比任务"]', '');
  if (readOnly) {
    await button('查看基线来源'); assert.equal(await page.$('input[aria-label="基线设定原因"]'), null);
    await button('查看基线来源');
  }
  await page.setViewport({ width: 900, height: 720 }); await frame();
  const bounds = await page.$eval(panel, e => { const r = e.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; });
  assert.ok(bounds.left >= 0 && bounds.right <= 900 && bounds.top >= 0 && bounds.bottom <= 720);
  await page.screenshot({ path: path.join(output, `${minute ? 'minute' : 'day'}-compact.png`), fullPage: true });
  await page.setViewport({ width: 1680, height: 1080 }); await frame();
  await button('在甘特图中对比'); await page.waitForSelector(panel, { hidden: true });
  await page.waitForSelector('[data-baseline-bar="a"][data-baseline-source="fixed"]');
  assert.match(await page.$eval(cell('a', 'status'), e => e.textContent), minute ? /延期.*\+1小时/ : /延期.*\+1天/);
  await button('基线'); await click('.chart-baseline-visibility input:checked'); await page.waitForSelector('[data-baseline-bar="a"]', { hidden: true });
  await click('.chart-baseline-visibility input:not(:checked)'); await button('关闭基线对照'); await page.waitForSelector('[data-baseline-bar="a"][data-baseline-source="fixed"]');
  const tooltip = await page.$eval('[data-baseline-bar="a"] title', e => e.textContent);
  assert.match(tooltip, /基线开始：/); assert.match(tooltip, /当前完成：/); assert.match(tooltip, minute ? /工期偏差：\+1小时/ : /工期偏差：\+1天/);
  assert.match(await page.$eval('[data-baseline-bar="a"]', e => e.textContent), minute ? /工期\+1h/ : /工期\+1d/);
  // Fitting all includes the old baseline start, beyond the old 60-day padding.
  await button('显示全部'); await frame();
  const origin = await page.$eval('[data-timeline-scroll]', e => e.dataset.origin);
  assert.ok(origin <= date(-90), `${origin} must contain baseline start ${date(-90)}`);
  await button('基线'); await button('任务基线'); await page.waitForSelector(panel); await click(`${row('b')} button`); await page.waitForSelector(panel, { hidden: true });
  assert.equal(await page.$eval('[data-task-row="b"]', e => e.getAttribute('aria-selected')), 'true');
  console.log(`PASS ${minute ? 'minute' : 'day'} ${readOnly ? 'read-only' : 'editor'}: source selection, dates/duration, immutable drafts, filters, missing/new/removed tasks, baseline bars, fit, locate and zero business writes`);
  if (!readOnly) {
    await edit('a', 'duration', '3');
    await expectText(cell('a', 'baselineFinish'), minute ? '+2小时' : '+2天');
    assert.match(await page.$eval(cell('a', 'status'), e => e.textContent), minute ? /延期.*\+2小时/ : /延期.*\+2天/);
    await button('更多工具'); await click('details.workspace-analysis-menu summary'); await button('变更跟踪');
    const impact = '[data-impact-task="a"]';
    await page.waitForSelector(impact);
    const summary = `${impact} [data-task-baseline-summary="a"]`;
    assert.match(await page.$eval(impact, e => e.textContent), /本次修改：.*延后/);
    assert.match(await page.$eval(summary, e => e.textContent), minute ? /\+2小时/ : /\+2天/);
    await button('逐步审阅');
    const total = await page.$$eval('select[aria-label="选择变更步骤"] option', rows => rows.length);
    assert.ok(total >= 4);
    await page.select('select[aria-label="选择变更步骤"]', String(total - 1));
    await page.waitForSelector(summary);
    assert.match(await page.$eval(summary, e => e.textContent), minute ? /\+2小时/ : /\+2天/);
    await button('上一步记录');
    assert.equal(await page.$eval('select[aria-label="选择变更步骤"]', e => e.value), String(total - 2));
    await button('下一步记录');
    await page.screenshot({ path: path.join(output, `${minute ? 'minute' : 'day'}-change-tracking.png`), fullPage: true });
    await button('撤销最近一步');
    await expectText(cell('a', 'baselineFinish'), minute ? '+1小时' : '+1天');
    await button('关闭影响预览');
  }
  await page.close();
}
(async () => {
  console.log(`Artifacts: ${output}`);
  browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
  await fixture(false); await fixture(true); await fixture(true, true);
  assert.deepEqual(errors, []); assert.deepEqual(writes, []);
  console.log(JSON.stringify({ passed: true, output }));
})().catch(async error => {
  console.error(error); process.exitCode = 1;
  if (page && !page.isClosed()) { console.error(await page.$eval('body', e => e.innerText).catch(() => '')); await page.screenshot({ path: path.join(output, 'failure.png'), fullPage: true }).catch(() => {}); }
}).finally(async () => { if (browser) await browser.close(); });
