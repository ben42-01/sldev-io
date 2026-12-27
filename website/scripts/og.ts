// Draws the link-preview images (public/og/*.png, 1200×630) with headless Chrome: npm run og, then commit them.
// Big type and few words on purpose: a feed shows them about 500px wide. CHROME=<path> picks another browser.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

interface Card {
  name: string
  line1: string
  line2: string
  foot: string
  rows: { tone: keyof typeof tones; tag: string; title: string }[]
}

const tones = { amber: '#f5b53d', green: '#2ee6a8', blue: '#6aa6ff', violet: '#a970ff' }

const agents: Card['rows'] = [
  { tone: 'amber', tag: 'Codex · needs you', title: 'Fix flaky checkout test' },
  { tone: 'green', tag: 'Claude Code · working', title: 'Invite people by email' },
  { tone: 'green', tag: 'Gemini CLI · working', title: 'Add rate limiting' },
  { tone: 'blue', tag: 'Cursor Agent · review', title: 'Team settings page' }
]

const cards: Card[] = [
  { name: 'sldev', line1: 'Lead your', line2: 'coding agents.', foot: 'Desktop app · CLI · Skills', rows: agents },
  { name: 'sldev-io', line1: 'Every coding agent.', line2: 'One team.', foot: 'Free desktop app · Linux, Windows, macOS', rows: agents },
  { name: 'sldev CLI', line1: 'All your agents.', line2: 'One terminal.', foot: '$ npm install -g sldev-cli', rows: agents },
  {
    name: 'sldev skills',
    line1: 'Skills for',
    line2: 'any agent.',
    foot: 'Skills, packs and MCP servers',
    rows: [
      { tone: 'green', tag: 'Skill', title: 'Reproduce the bug first' },
      { tone: 'blue', tag: 'Skill', title: 'Release notes from git' },
      { tone: 'violet', tag: 'Pack', title: 'Ship it' },
      { tone: 'amber', tag: 'MCP server', title: 'Playwright' }
    ]
  },
  {
    name: 'sldev-io docs',
    line1: 'Guides, step',
    line2: 'by step.',
    foot: 'Missions · Board · Factory · Evals',
    rows: [
      { tone: 'green', tag: 'Guide', title: 'Getting started' },
      { tone: 'blue', tag: 'Guide', title: 'Software Factory recipes' },
      { tone: 'violet', tag: 'Guide', title: 'Lead missions' },
      { tone: 'amber', tag: 'Guide', title: 'Reviewing pull requests' }
    ]
  }
]
const files = ['home', 'app', 'cli', 'skills', 'docs']

const at = (path: string): string => fileURLToPath(new URL(`../${path}`, import.meta.url))
const data = (path: string, type: string): string => `data:${type};base64,${readFileSync(at(path)).toString('base64')}`
const font = (family: string, pkg: string, weight: number): string =>
  `@font-face{font-family:'${family}';font-weight:${weight};src:url(${data(`node_modules/@fontsource/${pkg}/files/${pkg}-latin-${weight}-normal.woff2`, 'font/woff2')})}`
const fonts = [font('Inter', 'inter', 500), font('Inter', 'inter', 600), font('Mono', 'jetbrains-mono', 500)].join('')
const gradient = 'linear-gradient(90deg,#4d8dff,#2ee6a8 50%,#a970ff)'

const html = (c: Card): string => `<!doctype html><meta charset="utf-8"><style>${fonts}
*{box-sizing:border-box;margin:0}
body{width:1200px;height:630px;overflow:hidden;position:relative;background:radial-gradient(700px 420px at 78% 0,#17344a 0,#10251f 50%,#0a0a0a 100%);color:#f2f2f2;font-family:Inter}
.left{position:absolute;left:64px;top:60px;bottom:68px;width:640px;display:flex;flex-direction:column}
.brand{display:flex;align-items:center;gap:16px;font-size:34px;font-weight:600}.brand img{width:60px;height:60px;border-radius:10px}
h1{margin:auto 0;font-size:70px;line-height:1.12;font-weight:600;letter-spacing:-.035em;white-space:nowrap}
h1 span{background:${gradient};-webkit-background-clip:text;color:transparent;padding-bottom:.1em}
.foot{font:500 25px Mono;color:#a8a8a8;white-space:nowrap}
.rows{position:absolute;left:744px;top:60px;width:520px;display:flex;flex-direction:column;gap:18px}
.row{height:114px;padding:20px 26px;background:#141414;border:1px solid #303030;border-left:5px solid var(--t);border-radius:12px;box-shadow:0 12px 32px #0008}
.tag{font-size:20px;font-weight:500;color:var(--t);margin-bottom:9px}.title{font-size:28px;font-weight:600;white-space:nowrap}
.bar{position:absolute;inset:auto 0 0;height:8px;background:${gradient}}
</style><div class="left"><div class="brand"><img src="${data('public/favicon.svg', 'image/svg+xml')}">${c.name}</div><h1>${c.line1}<br><span>${c.line2}</span></h1><div class="foot">${c.foot}</div></div>
<div class="rows">${c.rows.map((r) => `<div class="row" style="--t:${tones[r.tone]}"><div class="tag">${r.tag}</div><div class="title">${r.title}</div></div>`).join('')}</div><div class="bar"></div>`

const tmp = mkdtempSync(join(tmpdir(), 'sldev-og-'))
mkdirSync(at('public/og'), { recursive: true })
try {
  cards.forEach((card, i) => {
    const page = join(tmp, `${files[i]}.html`)
    writeFileSync(page, html(card))
    const out = at(`public/og/${files[i]}.png`)
    execFileSync(process.env.CHROME ?? 'google-chrome', ['--headless', '--hide-scrollbars', '--force-device-scale-factor=1', `--user-data-dir=${join(tmp, 'profile')}`, '--window-size=1200,630', `--screenshot=${out}`, `file://${page}`], { stdio: 'ignore' })
    console.log(out)
  })
} finally {
  rmSync(tmp, { recursive: true, force: true })
}
