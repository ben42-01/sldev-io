/**
 * Approximate API list prices in USD per million tokens, for the usage dashboard's cost estimate.
 * They go stale: update them (and PRICES_CHECKED) with each release. A model that matches nothing
 * has no price, and its tokens are shown as unpriced instead of guessed.
 * Sources: Anthropic and OpenAI pricing pages, checked on PRICES_CHECKED.
 */
export const PRICES_CHECKED = '2026-12-26'

export interface Price {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

/** Cache reads at 0.1x and 5-minute cache writes at 1.25x the input price, unless a model says otherwise. */
const p = (input: number, output: number, cacheRead = input * 0.1, cacheWrite = input * 1.25): Price => ({ input, output, cacheRead, cacheWrite })

/** First match wins, so the more specific ids come first. Matched against the lowercased model id. */
const TABLE: Array<[RegExp, Price]> = [
  [/(fable|mythos)-5-2/, p(8, 40, 0.2)],
  [/(fable|mythos)-5-1/, p(10, 50, 0.25)],
  [/(fable|mythos)-5/, p(10, 50)],
  [/opus-5-[56]/, p(4, 20, 0.2)],
  [/opus-5/, p(5, 25)],
  [/opus-4-[5-8]/, p(5, 25)],
  [/sonnet-5-[56]/, p(2, 10, 0.1)],
  [/sonnet-5/, p(2, 10, 0.2)],
  [/sonnet-4/, p(3, 15)],
  [/haiku-5-5/, p(0.1, 0.5, 0.01)],
  [/haiku-4-5/, p(1, 5)],
  // OpenAI, for prompts up to 272K tokens (longer ones cost more)
  [/^gpt-6\.[23]-astra$/, p(8, 40, 0.4)],
  [/^gpt-6-astra$/, p(10, 50)],
  [/^gpt-6\.[12]-sol$/, p(2, 10, 0.1)],
  [/^gpt-6-sol$/, p(2, 10)],
  [/^gpt-6\.1-terra$/, p(1, 5, 0.05)],
  [/^gpt-6-luna$/, p(0.1, 0.5)],
  [/^gpt-5\.6-sol$/, p(5, 30)],
  [/^gpt-5\.6-terra$/, p(2, 12)],
  [/^gpt-5\.6-luna$/, p(0.2, 1.2)],
  // before 5.6, cached input only; there is no separate cache write
  [/^gpt-5\.5$/, p(5, 30, 0.5, 0)],
  [/^gpt-5\.4$/, p(2.5, 15, 0.25, 0)],
  [/^gpt-5\.2$/, p(1.75, 14, 0.175, 0)],
  [/^gpt-5\.1$/, p(1.25, 10, 0.125, 0)],
  [/gpt-5\.3-codex/, p(1.75, 14, 0.175, 0)],
  [/^gpt-5(-codex)?$/, p(1.25, 10, 0.125, 0)]
]

export function priceFor(model: string | undefined): Price | null {
  if (!model) return null
  const id = model.toLowerCase().trim()
  return TABLE.find(([re]) => re.test(id))?.[1] ?? null
}

export function costOf(u: { input: number; output: number; cacheRead: number; cacheWrite: number }, price: Price): number {
  return (u.input * price.input + u.output * price.output + u.cacheRead * price.cacheRead + u.cacheWrite * price.cacheWrite) / 1e6
}
