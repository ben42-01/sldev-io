import type { ReactNode } from 'react'

// A small Markdown renderer for SKILL.md files: headings, paragraphs, lists, quotes, code blocks, tables, inline
// code, bold, italics and links. It builds React elements (never HTML strings), so a skill's text can't inject markup.

function inline(text: string, key = 'i'): ReactNode[] {
  const out: ReactNode[] = []
  const re = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*\s][^*]*\*)|(\[[^\]]+\]\([^)\s]+\))/g
  let last = 0
  let m: RegExpExecArray | null
  let n = 0
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index))
    const t = m[0]
    const k = `${key}-${n++}`
    if (m[1]) out.push(<code key={k}>{t.slice(1, -1)}</code>)
    else if (m[2]) out.push(<strong key={k}>{inline(t.slice(2, -2), k)}</strong>)
    else if (m[3]) out.push(<em key={k}>{inline(t.slice(1, -1), k)}</em>)
    else {
      const [, label, url] = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(t) ?? []
      const safe = /^(https?:|\/|#)/.test(url ?? '')
      out.push(safe ? <a key={k} href={url} rel="noreferrer">{inline(label, k)}</a> : label)
    }
    last = m.index + t.length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

const isList = (l: string): RegExpExecArray | null => /^(\s*)([-*]|\d+\.)\s+(.*)$/.exec(l)
const isTableRow = (l: string): boolean => /^\s*\|.*\|\s*$/.test(l)
const cells = (l: string): string[] => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim())

export function Markdown({ text }: { text: string }) {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  const blocks: ReactNode[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    const k = `b${i}`
    if (!line.trim()) {
      i++
      continue
    }
    const fence = /^```(\w*)/.exec(line)
    if (fence) {
      const body: string[] = []
      i++
      while (i < lines.length && !lines[i].startsWith('```')) body.push(lines[i++])
      i++
      blocks.push(
        <pre key={k} className="md-code">
          <code>{body.join('\n')}</code>
        </pre>
      )
      continue
    }
    const h = /^(#{1,4})\s+(.*)$/.exec(line)
    if (h) {
      // the page has its own h1; a skill's # becomes h2
      const level = Math.min(h[1].length + 1, 4)
      const Tag = `h${level}` as 'h2' | 'h3' | 'h4'
      blocks.push(<Tag key={k}>{inline(h[2], k)}</Tag>)
      i++
      continue
    }
    if (line.startsWith('>')) {
      const body: string[] = []
      while (i < lines.length && lines[i].startsWith('>')) body.push(lines[i++].replace(/^>\s?/, ''))
      blocks.push(
        <blockquote key={k}>
          <Markdown text={body.join('\n')} />
        </blockquote>
      )
      continue
    }
    if (isTableRow(line) && i + 1 < lines.length && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1])) {
      const head = cells(line)
      i += 2
      const rows: string[][] = []
      while (i < lines.length && isTableRow(lines[i])) rows.push(cells(lines[i++]))
      blocks.push(
        <div key={k} className="md-table">
          <table>
            <thead>
              <tr>{head.map((c, j) => <th key={j}>{inline(c, `${k}h${j}`)}</th>)}</tr>
            </thead>
            <tbody>
              {rows.map((r, ri) => (
                <tr key={ri}>{r.map((c, j) => <td key={j}>{inline(c, `${k}r${ri}c${j}`)}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      )
      continue
    }
    if (isList(line)) {
      const ordered = /^\s*\d+\./.test(line)
      const items: string[][] = []
      while (i < lines.length && (isList(lines[i]) || (/^\s{2,}\S/.test(lines[i]) && items.length) || (!lines[i].trim() && isList(lines[i + 1] ?? '')))) {
        const m = isList(lines[i])
        if (m && m[1].length < 2) items.push([m[3]])
        else if (lines[i].trim()) items.at(-1)?.push(lines[i].replace(/^\s{2,3}/, ''))
        i++
      }
      const List = ordered ? 'ol' : 'ul'
      blocks.push(
        <List key={k} className="md-list">
          {items.map((it, j) => (
            <li key={j}>{it.every((l) => !isList(l) && !l.startsWith('```')) ? inline(it.join(' '), `${k}l${j}`) : <Markdown text={it.join('\n')} />}</li>
          ))}
        </List>
      )
      continue
    }
    const para: string[] = []
    while (i < lines.length && lines[i].trim() && !/^(#{1,4}\s|```|>)/.test(lines[i]) && !isList(lines[i]) && !isTableRow(lines[i])) para.push(lines[i++].trim())
    blocks.push(<p key={k}>{inline(para.join(' '), k)}</p>)
  }
  return <>{blocks}</>
}
