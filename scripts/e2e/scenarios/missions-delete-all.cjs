// Mission Control → Delete all: asks once, deletes every stopped mission with its worktree, and keeps the one still
// running (working, or waiting for you) and (unless "discard" is ticked) the ones with uncommitted files.
const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')

module.exports = async (h) => {
  const git = (...args) => execFileSync('git', args, { cwd: h.fixture, encoding: 'utf8' })
  const now = Date.now()
  const tree = (name) => {
    const p = path.join(path.dirname(h.fixture), `${path.basename(h.fixture)}-wt-${name}`)
    git('worktree', 'add', '-q', '-b', `sldev/${name}`, p)
    return { path: p, branch: `sldev/${name}`, base: 'main', repo: h.fixture }
  }
  const clean = tree('clean')
  const dirty = tree('dirty')
  fs.writeFileSync(path.join(dirty.path, 'unsaved.txt'), 'not committed\n')
  const ended = (id, title, extra = {}) => ({ id, title, prompt: title, root: h.fixture, cwd: extra.worktree?.path ?? h.fixture, options: { agent: 'claude' }, status: 'ended', createdAt: now - 60000, updatedAt: now - 60000, ...extra })
  const seeded = [
    ...Array.from({ length: 22 }, (_, i) => ended(`p${i}`, `In place ${i + 1}`)),
    ended('clean', 'Clean worktree', { worktree: clean }),
    ended('dirty', 'Dirty worktree', { worktree: dirty }),
    ended('elsewhere', 'Other project', { root: '/nowhere/else', cwd: '/nowhere/else' })
  ]
  await h.js(`window.api.store.set('missions', ${JSON.stringify({ missions: seeded })})`)
  await h.openFixture({ rightPanelVisible: false })
  const titles = () => h.js(`window.api.store.get('missions').then(s => s.missions.map(m => m.title).sort())`)
  const dialog = () => h.js(`document.querySelector('dialog[open]')?.textContent ?? ''`)
  const openDelete = async () => {
    await h.click('.mc .btn', 'Delete all')
    return h.until(async () => (await dialog()).includes('Delete all missions?'), 5000)
  }

  await h.click('.activitybar:not(.right) .activity-btn[aria-label^="Mission Control"]')
  h.expect(await h.until(() => h.js(`!!document.querySelector('.mc')`), 3000), 'Mission Control opens')
  await h.click('.mc .btn.primary', 'New mission')
  await h.until(() => h.js(`!!document.querySelector('dialog[open] .mission-form')`), 2000)
  await h.setValue('dialog[open] .form select', 'codex', `e.querySelector('option[value=codex]')`)
  await h.setValue('dialog[open] .form textarea', 'Busy one')
  await h.click('dialog[open] .form .btn.primary', 'Launch')
  h.expect(await h.until(() => h.js(`document.querySelector('[data-column="working"]')?.textContent.includes('Busy one')`), 8000), 'one mission is working')
  // launching shows the agent's terminal: back to the board
  await h.click('.activitybar:not(.right) .activity-btn[aria-label^="Mission Control"]')
  h.expect(await h.until(() => h.js(`[...document.querySelectorAll('.mc .btn')].some(b => b.textContent.includes('Delete all') && b.checkVisibility() && !b.disabled)`), 3000), 'the board offers Delete all')
  await h.wait(300)
  await h.shot('1-board')

  h.expect(await openDelete(), 'Delete all asks first')
  let text = await dialog()
  h.expect(text.includes('24 missions in '), `counts this project's stopped missions (${text.slice(0, 120)})`)
  h.expect(text.includes('“Busy one” is still working'), 'says the working one stays')
  h.expect(text.includes(clean.path) && /Discard uncommitted work: 1 untracked file in sldev\/dirty/.test(text), 'names the worktrees and what would be lost')
  await h.shot('2-confirm')
  await h.click('dialog[open] .btn', 'Keep them')
  await h.wait(300)
  h.expect((await titles()).length === 26, 'cancelling deletes nothing')

  // without discard: everything but the dirty and the working one
  await openDelete()
  await h.click('dialog[open] .btn.danger-solid', 'Delete missions')
  h.expect(await h.until(async () => (await titles()).join() === 'Busy one,Dirty worktree,Other project', 15000), `only the dirty, the working and the other project's stay (${await titles()})`)
  h.expect(!fs.existsSync(clean.path) && fs.existsSync(path.join(dirty.path, 'unsaved.txt')), 'the clean worktree is gone, the uncommitted file is untouched')
  h.expect(!!git('branch', '--list', clean.branch).trim(), 'branches are kept by default')

  // codex waits for an answer: its agent still runs, so it stays until it is stopped
  h.expect(await h.until(() => h.js(`document.querySelector('[data-column="needs"]')?.textContent.includes('Busy one')`), 20000), 'the working mission waits for an answer now')
  await openDelete()
  text = await dialog()
  h.expect(text.includes('1 mission in ') && text.includes('“Busy one” is still running, waiting for you'), 'an agent waiting for you is kept too')
  await h.shot('3-waiting-kept')
  await h.click('dialog[open] .btn', 'Keep them')
  await h.wait(300)
  await h.click('.mc .mission-card .icon-btn[title=Stop]')
  h.expect(await h.until(() => h.js(`!document.querySelector('.mc .mission-card .icon-btn[title=Stop]')`), 8000), 'stopped')
  await openDelete()
  h.expect((await dialog()).includes('2 missions in '), 'once stopped it can go')
  await h.js(`[...document.querySelectorAll('dialog[open] label.check input')].forEach(i => i.click())`)
  await h.wait(200)
  await h.shot('4-discard')
  await h.click('dialog[open] .btn.danger-solid', 'Delete missions')
  h.expect(await h.until(async () => (await titles()).join() === 'Other project', 15000), `the board is empty, the other project untouched (${await titles()})`)
  h.expect(!fs.existsSync(dirty.path) && !git('branch', '--list', dirty.branch).trim(), 'the dirty worktree and its branch are gone')
  h.expect(await h.until(() => h.js(`document.querySelector('.mc')?.textContent.includes('No missions yet')`), 3000), 'the empty state shows')
  h.expect(await h.js(`[...document.querySelectorAll('.mc .btn')].find(b => b.textContent.includes('Delete all')).disabled`), 'and Delete all is disabled')
  await h.shot('5-empty')
}
