// Many tabs on top: once they don't fit, the group header offers a list of all of them (status, filter, close one,
// close others/all), and a tab's right-click menu closes it, the others, the ones to its right or all. Closing tabs
// whose mission still runs asks first; plain shells just close.
const tabs = (h) => h.js(`document.querySelectorAll('.dv-groupview-header-top .dv-tab').length`)
const rows = (h) => h.js(`[...document.querySelectorAll('.tab-list .tab-list-row')].map(r => r.textContent)`)
const rightClickTab = (h, i) =>
  h.js(`(() => { const t = document.querySelectorAll('.dv-tab .tab-wrap')[${i}]; const r = t.getBoundingClientRect(); t.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 10, clientY: r.bottom })) })()`)

module.exports = async (h) => {
  await h.openFixture()
  for (let i = 0; i < 2; i++) {
    h.key('T', ['control', 'shift'])
    await h.wait(500)
  }
  h.expect(await h.until(async () => (await tabs(h)) === 2, 3000), 'two terminals open')
  h.expect(await h.js(`!document.querySelector('.tab-list-btn')`), 'tabs that fit get no list button')

  // a mission among the shells, still live (Ready for you) when the tabs close
  h.key('3', ['control', 'shift'])
  await h.wait(500)
  await h.click('.btn', 'New mission')
  await h.wait(400)
  await h.setValue('.form select', 'claude', `e.querySelector('option[value=claude]')`)
  await h.setValue('.form textarea', 'Overflow task')
  await h.wait(200)
  await h.click('.form .btn.primary', 'Launch')
  h.expect(await h.until(() => h.js(`[...document.querySelectorAll('.mission-card .spill')].some(s => s.textContent === 'Ready for you')`), 15000), 'the mission is ready for you')

  for (let i = 0; i < 12; i++) {
    h.key('T', ['control', 'shift'])
    await h.wait(350)
  }
  await h.wait(600)
  const n = await tabs(h)
  h.expect(n === 15, `fifteen tabs in the group (${n})`)
  h.expect(await h.until(() => h.js(`!!document.querySelector('.tab-list-btn')`), 3000), 'tabs that overflow get the list button')
  h.expect(await h.js(`document.querySelector('.tab-list-btn .tab-list-count')?.textContent === '15'`), 'it counts every tab')
  h.expect(await h.js(`!document.querySelector('.dv-tabs-overflow-dropdown-default')`), "dockview's own overflow chevron is off")
  await h.shot('1-overflow')

  await h.click('.tab-list-btn')
  await h.wait(300)
  const all = await rows(h)
  h.expect(all.length === 15, `the list shows all fifteen (${all.length})`)
  h.expect(await h.js(`document.querySelectorAll('.tab-list-row.active').length === 1`), 'the active tab is marked')
  h.expect(await h.js(`!!document.querySelector('.tab-list-row .sdot')`), "the mission's tab carries its status dot")
  await h.shot('2-list')

  await h.setValue('.tab-list-filter input', 'Overflow')
  await h.wait(200)
  const found = await rows(h)
  h.expect(found.length === 1 && found[0].includes('Overflow task'), `the filter finds the mission's tab (${found})`)
  await h.shot('3-filtered')
  await h.js(`document.querySelector('.tab-list-filter input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`)
  await h.wait(400)
  h.expect(await h.js(`!document.querySelector('.tab-list')`), 'Enter picks it and closes the list')
  h.expect(await h.js(`document.querySelector('.dv-tab.dv-active-tab')?.textContent.includes('Overflow task')`), 'and its tab is the active one')
  h.expect(await h.js(`(() => { const t = document.querySelector('.dv-tab.dv-active-tab').getBoundingClientRect(), s = document.querySelector('.dv-tabs-container').getBoundingClientRect(); return t.left >= s.left - 1 && t.right <= s.right + 1 })()`), 'scrolled into view')

  // close one shell from the list: no question
  await h.click('.tab-list-btn')
  await h.wait(300)
  await h.js(`[...document.querySelectorAll('.tab-list-row')].find(r => !r.textContent.includes('Overflow'))?.querySelector('.tab-list-close').click()`)
  await h.wait(400)
  h.expect((await tabs(h)) === 14, 'a shell closes from the list at once')
  h.expect((await rows(h)).length === 14, 'and the open list follows')
  h.key('Escape')
  await h.wait(200)

  // right-click the first tab: the close actions; Close tabs to the right takes shells only, so no question
  const missionAt = await h.js(`[...document.querySelectorAll('.dv-tab')].findIndex(t => t.textContent.includes('Overflow task'))`)
  await rightClickTab(h, missionAt)
  await h.wait(300)
  h.expect(await h.js(`[...document.querySelectorAll('.ctx-menu .ctx-item')].map(b => b.textContent).join('|').includes('Close others|Close tabs to the right')`), 'a tab has a right-click menu with the close actions')
  await h.shot('4-tab-menu')
  await h.click('.ctx-menu .ctx-item', 'Close tabs to the right')
  await h.wait(500)
  h.expect(await h.js(`!document.querySelector('dialog[open]')`) && (await tabs(h)) === missionAt + 1, `shells to the right close without a question (${await tabs(h)} left)`)

  // Close all in this group: the mission is live, so it asks, naming it; Cancel keeps every tab
  await rightClickTab(h, 0)
  await h.wait(300)
  await h.click('.ctx-menu .ctx-item', 'Close all in this group')
  await h.wait(400)
  h.expect(await h.js(`document.querySelector('dialog[open]')?.textContent.includes('Overflow task')`), 'closing all asks first, naming the live mission')
  await h.shot('5-confirm')
  await h.click('dialog[open] .btn', 'Cancel')
  await h.wait(300)
  h.expect((await tabs(h)) === missionAt + 1, 'Cancel keeps them')
  await rightClickTab(h, 0)
  await h.wait(300)
  await h.click('.ctx-menu .ctx-item', 'Close all in this group')
  await h.wait(400)
  await h.click('dialog[open] .btn', 'Close tabs')
  await h.wait(800)
  h.expect((await tabs(h)) === 0, `and Close tabs closes every one (${await tabs(h)} left, ${await h.js(`[...document.querySelectorAll('.dv-tab')].map(t => t.textContent).join(',')`)})`)
  h.expect(await h.js(`!document.querySelector('.tab-list-btn')`), 'the list button goes with them')
  h.expect(await h.js(`[...document.querySelectorAll('.mission-card .mission-title')].some(t => t.textContent === 'Overflow task')`), 'the mission stays in the list')

  // the list again, after a fresh set of shells
  for (let i = 0; i < 14; i++) {
    h.key('T', ['control', 'shift'])
    await h.wait(300)
  }
  await h.wait(500)
  await h.click('.tab-list-btn')
  await h.wait(300)
  await h.shot('6-list-again')
}
