// The Docs tab: the overview, a guide, links between guides, search, Back, F1, the palette's "go to a section", the
// Guide link in Settings → Phone, keeping your place behind another tab, and the same guide after a restart.
module.exports = async (h) => {
  await h.openFixture()
  const has = (sel) => h.js(`!!document.querySelector(${JSON.stringify(sel)})`)
  const text = (sel) => h.js(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? ''`)
  const scrollTop = () => h.js(`document.querySelector('.docs-scroll')?.scrollTop ?? -1`)
  /** a section is at the top of the page area (or the page is at its end) */
  const atTop = (id) =>
    h.js(`(() => { const b = document.querySelector('.docs-scroll'), s = b?.querySelector('[data-section="${id}"]'); if (!s) return false
      const d = s.getBoundingClientRect().top - b.getBoundingClientRect().top; return Math.abs(d) < 4 || (d > 0 && b.scrollTop + b.clientHeight >= b.scrollHeight - 4) })()`)
  // links that leave the app are recorded, never opened
  const { shell } = require('electron')
  const opened = []
  shell.openExternal = async (url) => void opened.push(url)

  await h.click('.activity-btn[aria-label="Docs"]')
  h.expect(await h.until(() => has('.docs-overview')), 'the activity bar opens the overview')
  h.expect((await h.js(`document.querySelectorAll('.docs-card').length`)) === (await h.js(`document.querySelectorAll('.docs-nav-item').length`)), 'every guide in the list has a card')
  await h.shot('1-overview')

  await h.click('.docs-nav-item', 'Getting started')
  await h.until(() => has('[data-doc="getting-started"]'))
  h.expect(!(await has('[data-section="install"]')) && (await has('[data-section="tools"]')), 'Getting started leaves out installing the app')
  await h.shot('1b-getting-started')
  await h.click('.docs-nav-item', 'Phone')
  h.expect(await h.until(() => has('[data-doc="phone"]')), 'a guide opens from the list')
  h.expect((await scrollTop()) === 0, 'a guide starts at its top')
  await h.shot('2-phone')
  await h.click('.docs-toc a', 'What the phone may do')
  h.expect(await h.until(() => atTop('levels')), '"On this page" scrolls to the section')
  await h.shot('3-levels')
  await h.click('.docs-page a', 'privacy page')
  h.expect(await h.until(() => opened.some((u) => u.endsWith('/privacy'))), 'a link to the rest of the website opens in the browser')

  // behind another tab and back
  const before = await scrollTop()
  await h.js(`window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', code: 'Comma', ctrlKey: true, bubbles: true }))`)
  h.expect(await h.until(() => has('.panel-page.settings')), 'Settings opens in front')
  await h.wait(300)
  await h.click('.activity-btn[aria-label="Docs"]')
  await h.wait(400)
  h.expect(before > 0 && Math.abs((await scrollTop()) - before) < 4, 'the Docs button comes back to the same place in the guide')

  await h.setValue('.docs-search input', 'worktree telegram')
  h.expect(await h.until(async () => (await text('.docs-results')).includes('Phone')), 'search finds the guide that has both words')
  await h.setValue('.docs-search input', 'botfather')
  h.expect(await h.until(async () => (await text('.docs-hit')).includes('Set up Telegram')), 'and the section, with a snippet')
  await h.shot('4-search')
  await h.click('.docs-hit', 'Set up Telegram')
  h.expect(await h.until(() => atTop('telegram')), 'a result opens at its section')
  h.expect((await h.js(`document.querySelector('.docs-search input').value`)) === '', 'and clears the search')
  await h.setValue('.docs-search input', 'zzzznothing')
  h.expect(await h.until(async () => (await text('.docs-scroll')).includes('Nothing in the guides matches')), 'no match says so')
  await h.click('[aria-label="Clear the search"]')

  await h.click('.docs-nav-item', 'Software Factory recipes')
  await h.until(() => has('[data-doc="recipes"] .docs-graph'))
  await h.shot('5-recipes')
  await h.click('.docs-page a[href="/docs/teams"]')
  h.expect(await h.until(() => has('[data-doc="teams"]')), 'a link to another guide stays in the tab')
  await h.click('.docs-bar [aria-label="Back"]')
  h.expect(await h.until(() => has('[data-doc="recipes"]')), 'Back returns to the guide before')
  await h.click('.docs-nav-item', 'Project context')
  await h.until(() => has('.ctx-graph'))
  await h.js(`document.querySelector('.ctx-graph').scrollIntoView({ block: 'center' })`)
  await h.shot('6-context-graph')

  // the guide about a screen
  await h.js(`window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', code: 'Comma', ctrlKey: true, bubbles: true }))`)
  await h.until(() => has('.docs-link'))
  await h.js(`document.querySelector('.docs-link').scrollIntoView({ block: 'center' })`)
  await h.shot('7-settings-link')
  await h.click('.docs-link', 'Nothing arrives?')
  h.expect(await h.until(() => atTop('trouble')), 'Settings → Phone opens the guide at the section it names')

  // F1 with the tab closed
  await h.js(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', code: 'KeyW', ctrlKey: true, shiftKey: true, bubbles: true }))`)
  h.expect(await h.until(async () => !(await has('[data-testid="docs"]'))), 'the tab closes')
  await h.js(`document.activeElement?.blur()`)
  await h.key('F1', [])
  h.expect(await h.until(() => has('[data-testid="docs"]')), 'F1 opens it again')

  await h.key('P', ['control', 'shift'])
  await h.until(() => has('.palette-input'))
  await h.setValue('.palette-input', 'docs go to a guide')
  await h.wait(200)
  await h.click('.palette-item', 'go to a guide or section')
  h.expect(await h.until(async () => (await text('.palette')).includes('Set up Telegram') || (await text('.palette')).includes('Guide')), 'the palette lists guides and sections')
  await h.setValue('.palette-input', 'pick-up')
  await h.wait(200)
  await h.shot('8-palette')
  await h.key('Escape', [])

  await h.click('.docs-nav-item', 'Phone')
  await h.until(() => has('[data-doc="phone"]'))
  await h.wait(900)
  await h.reload()
  h.expect(await h.until(() => has('[data-doc="phone"]'), 10000), 'after a restart the tab is on the same guide')
}
