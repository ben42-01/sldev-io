// The fake gh's issues (FAKE_GH_ISSUES=<file>, a JSON { labels: [names], issues: [{ number, title, body, url, labels:
// [names], state, comments: [bodies] }] }): issue list/edit/comment/view/create and label list/create, the calls the board's
// tracker and suggested issues make. Exits 2 for a call it doesn't know, so the fake gh goes on to its other answers.
const fs = require('fs')
const file = process.env.FAKE_GH_ISSUES
const db = JSON.parse(fs.readFileSync(file, 'utf8'))
const save = () => fs.writeFileSync(file, JSON.stringify(db, null, 2))
const a = process.argv.slice(2)
const opt = (name) => (a.includes(name) ? a[a.indexOf(name) + 1] : undefined)
const find = (n) => db.issues.find((i) => i.number === Number(n))
const out = (v) => process.stdout.write(JSON.stringify(v) + '\n')
const cmd = `${a[0]} ${a[1]}`
if (cmd === 'issue list' && opt('--label')) {
  const label = opt('--label')
  out(db.issues.filter((i) => i.state === 'OPEN' && i.labels.includes(label)).map((i) => ({ number: i.number, title: i.title, body: i.body, url: i.url, labels: i.labels.map((name) => ({ name })) })))
} else if (cmd === 'issue list' && opt('--json') === 'number,title') {
  // every open issue's title: the duplicate check of a suggested issue
  out(db.issues.filter((i) => i.state === 'OPEN').map((i) => ({ number: i.number, title: i.title })))
} else if (cmd === 'issue edit') {
  const i = find(a[2])
  if (!i) process.exit((process.stderr.write(`no issue #${a[2]}\n`), 1))
  const add = opt('--add-label')
  const remove = (opt('--remove-label') ?? '').split(',').filter(Boolean)
  for (const l of [add, ...remove]) if (l && !db.labels.includes(l)) process.exit((process.stderr.write(`'${l}' not found\n`), 1))
  i.labels = [...new Set([...i.labels.filter((l) => !remove.includes(l)), ...(add ? [add] : [])])]
  save()
  out(i.url)
} else if (cmd === 'issue comment') {
  const i = find(a[2])
  if (!i) process.exit((process.stderr.write(`no issue #${a[2]}\n`), 1))
  i.comments.push(opt('--body'))
  save()
  out(`${i.url}#issuecomment-${i.comments.length}`)
} else if (cmd === 'issue view' && /^\d+$/.test(a[2] ?? '')) {
  const i = find(a[2])
  if (!i) process.exit((process.stderr.write(`no issue #${a[2]}\n`), 1))
  out({ state: i.state })
} else if (cmd === 'issue create') {
  const label = opt('--label')
  if (label && !db.labels.includes(label)) process.exit((process.stderr.write(`could not add label: '${label}' not found\n`), 1))
  const number = Math.max(0, ...db.issues.map((i) => i.number)) + 1
  const url = `https://github.com/acme/shop/issues/${number}`
  db.issues.push({ number, title: opt('--title'), body: opt('--body') ?? '', url, labels: label ? [label] : [], state: 'OPEN', comments: [] })
  save()
  // like gh: the new issue's URL as plain text
  process.stdout.write(url + '\n')
} else if (cmd === 'label list') {
  out(db.labels.map((name) => ({ name })))
} else if (cmd === 'label create') {
  if (db.labels.includes(a[2])) process.exit((process.stderr.write(`label "${a[2]}" already exists\n`), 1))
  db.labels.push(a[2])
  save()
} else process.exit(2)
