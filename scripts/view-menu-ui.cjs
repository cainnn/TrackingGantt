const layoutPanel = '[role="dialog"][aria-label="常用布局"]'
const markerMenu = '.gv-sub[aria-label="甘特图标记"]'

async function openViewItem(page, item, panel) {
  const menu = '.gv-menu[aria-label="甘特图视图"]'
  if (!await page.$(menu)) await page.click('.gantt-view-trigger')
  await page.waitForSelector(menu + ' ' + item, { visible: true })
  await page.click(menu + ' ' + item)
  await page.waitForSelector(panel, { visible: true })
}

const openSavedLayouts = page => openViewItem(page, '[data-view-layouts]', layoutPanel)
const openMarkers = page => openViewItem(page, '[data-section="markers"]', markerMenu)
module.exports = { openSavedLayouts, openMarkers, layoutPanel, markerMenu }
