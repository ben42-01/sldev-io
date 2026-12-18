import { findSection, parseSpecLine, specPointer } from '@shared/specs'
import { agentPath } from './project'

/**
 * The line a picked-up card's brief gets when its body names a spec section (`Spec: .sldev/specs/x.md#heading`): the
 * spec's path and the section's line as they are now, never the section pasted. '' when it names none or the spec is
 * gone. Its own module so state/board.ts can use it without importing state/specs.ts, which imports the board.
 */
export async function specBriefLine(root: string, body: string): Promise<string> {
  const ref = parseSpecLine(body)
  if (!ref) return ''
  const path = `${root}/${ref.rel}`
  const text = await window.api.specs.read(root, path).catch(() => null)
  if (text === null) return ''
  return specPointer({ path: await agentPath(root, path), section: ref.anchor ? findSection(text, ref.anchor) : undefined })
}
