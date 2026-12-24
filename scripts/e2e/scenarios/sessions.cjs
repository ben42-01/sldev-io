// The Sessions sidebar: New session starts an agent or a shell with one Enter, rows show live state and number,
// Alt+number and Ctrl+Tab move between them, CLI keys (Ctrl-b) work once turned on, and the mission form
// starts with the brief, offers the project's checks and gives one tip.
module.exports = async (h) => {
  await h.openFixture({ rightPanelVisible: false })
  const rows = () => h.js(`[...document.querySelectorAll('.session-row')].map(r => ({ title: r.querySelector('.session-title').textContent, sub: r.querySelector('.session-sub').textContent, n: r.querySelector('.session-n')?.textContent, active: r.classList.contains('active') }))`)
  const activeN = async () => (await rows()).find((r) => r.active)?.n
  h.expect(await h.js(`!!document.querySelector('[data-testid="sessions"]')`), 'the app opens on Sessions')
  await h.shot('0-empty')

  h.key('N', ['control', 'shift'])
  h.expect(await h.until(() => h.js(`document.querySelector('.palette-item.active')?.textContent.includes('Claude Code')`), 5000), 'New session offers the default agent first')
  await h.shot('1-new-session')
  h.key('Enter')
  h.expect(await h.until(async () => (await rows())[0]?.sub.includes('Claude Code'), 10000), 'one Enter starts the agent, without a brief')
  h.expect(await h.until(async () => (await rows())[0]?.sub.includes('Ready for you'), 20000), `and it is ready for you, not stuck on Starting (${JSON.stringify(await rows())})`)
  const m = (await h.js(`window.api.store.get('missions')`)).missions[0]
  h.expect(m.prompt === '' && !m.worktree, 'it got no prompt and works in the project folder')

  h.key('N', ['control', 'shift'])
  await h.until(() => h.js(`document.querySelectorAll('.palette-item').length > 1`), 5000)
  h.type('shell')
  await h.wait(300)
  h.key('Enter')
  h.expect(await h.until(async () => (await rows()).length === 2 && (await activeN()) === '2', 5000), 'a shell is the second row, in front')

  h.key('1', ['alt'])
  h.expect(await h.until(async () => (await activeN()) === '1', 2000), 'Alt+1 goes to the first')
  h.key('Tab', ['control'])
  h.expect(await h.until(async () => (await activeN()) === '2', 2000), 'Ctrl+Tab goes to the next')

  // the layout is saved half a second after the last change
  await h.wait(1000)
  // CLI keys: off until turned on
  h.key('B', ['control'])
  await h.wait(200)
  h.expect(await h.js(`!document.querySelector('.prefix-bar')`), 'Ctrl-b goes to the terminal by default')
  await h.js(`window.api.settings.set({ prefixKeys: true })`)
  await h.reload()
  h.expect(await h.until(async () => (await rows()).length === 2, 5000), 'both sessions come back after a restart')
  await h.js(`document.querySelectorAll('.session-pick')[1].click()`)
  h.expect(await h.until(async () => (await activeN()) === '2', 2000), 'a click goes to a session')
  h.key('B', ['control'])
  h.expect(await h.until(() => h.js(`!!document.querySelector('.prefix-bar')`), 2000), 'with CLI keys on, Ctrl-b lists the keys')
  await h.shot('2-cli-keys')
  h.key('1')
  h.expect(await h.until(async () => (await activeN()) === '1', 2000), 'and 1 goes to the first session')
  h.expect(await h.js(`!document.querySelector('.prefix-bar')`), 'the keys go away again')
  await h.wait(300)
  await h.shot('2b-restored-agent')

  h.key('M', ['control', 'shift'])
  await h.until(() => h.js(`!!document.querySelector('dialog[open] .mission-form')`), 3000)
  h.expect(await h.js(`document.querySelector('.mission-form .field').querySelector('textarea') === document.activeElement`), 'the mission form starts with the brief, in focus')
  await h.setValue('.mission-form textarea', 'Add pagination to src/app.js')
  h.expect(await h.until(() => h.js(`document.querySelector('.mission-form [data-tip]')?.dataset.tip === 'check'`), 2000), 'a brief with no way to check it gets that tip')
  await h.shot('3-brief-tip')
  await h.click('.check-chips button')
  h.expect(await h.until(() => h.js(`/test passes$/.test(document.querySelectorAll('.mission-form textarea')[1].value)`), 2000), "a click adds the project's test script to the criteria")
  h.expect(await h.js(`document.querySelector('.mission-form [data-tip]') === null`), 'and the tip is gone')
  await h.shot('4-brief-checked')
  h.key('Escape')
  await h.js(`window.api.settings.set({ theme: 'light' })`)
  await h.reload()
  await h.shot('5-light')
}
