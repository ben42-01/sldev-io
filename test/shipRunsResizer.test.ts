import { beforeEach, describe, expect, it, vi } from 'vitest'

// the divider's logic alone: ShipRunsResizer returns a <Divider> element whose props are what both ship bars get
let stored: { shipRunsHeight?: number } = {}
const updateSettings = vi.fn()
const set = vi.fn()
vi.mock('../src/renderer/src/state/workspace', () => ({ updateSettings: (p: unknown) => updateSettings(p), workspace: { get: () => stored, set: (p: unknown) => set(p) } }))

const { Divider, SHIP_RUNS, ShipRunsResizer, shipRunsHeight } = await import('../src/renderer/src/components/PaneResizer')

interface Props {
  axis: string
  className: string
  label: string
  title: string
  start: () => number
  onSize: (h: number, done: boolean) => void
  onReset: () => void
}

/** the props the shared divider renders with, and the setOpen calls applied to `open` */
function divider(open: boolean): { props: Props; setOpen: ReturnType<typeof vi.fn>; next: () => boolean } {
  let state = open
  const setOpen = vi.fn((v: boolean | ((o: boolean) => boolean)) => {
    state = typeof v === 'function' ? v(state) : v
  })
  const el = ShipRunsResizer({ open, setOpen: setOpen as never }) as unknown as { type: unknown; props: Props }
  expect(el.type).toBe(Divider)
  return { props: el.props, setOpen, next: () => state }
}

describe('the ship runs height', () => {
  it('is 56–520 px, 150 when nothing is stored', () => {
    expect(SHIP_RUNS).toEqual({ min: 56, max: 520, initial: 150 })
    expect(shipRunsHeight(undefined)).toBe(150)
    expect(shipRunsHeight(10)).toBe(56)
    expect(shipRunsHeight(9999)).toBe(520)
    expect(shipRunsHeight(300)).toBe(300)
  })
})

describe('ShipRunsResizer (the line under a mission or PR ship bar)', () => {
  beforeEach(() => {
    stored = {}
    updateSettings.mockReset()
    set.mockReset()
  })

  it('is a horizontal divider with the class and texts review-ship.cjs looks for', () => {
    const { props } = divider(false)
    expect(props.axis).toBe('y')
    expect(props.className).toBe('ship-divider')
    expect(props.label).toBe('Resize the workflow runs')
    expect(props.title).toBe('Drag down to show the workflow runs')
    expect(divider(true).props.title).toBe('Drag to resize the runs · drag up to close · double-click to close')
  })

  it('starts a drag from 0 when the list is closed, from the stored height (clamped) when open', () => {
    stored = { shipRunsHeight: 240 }
    expect(divider(false).props.start()).toBe(0)
    expect(divider(true).props.start()).toBe(240)
    stored = { shipRunsHeight: 4000 }
    expect(divider(true).props.start()).toBe(520)
    stored = {}
    expect(divider(true).props.start()).toBe(150)
  })

  it('dragged down while closed opens the list; while dragging it only sets the height, saving once the drag ends', () => {
    const d = divider(false)
    d.props.onSize(160, false)
    expect(d.next()).toBe(true)
    expect(set).toHaveBeenCalledWith({ shipRunsHeight: 160 })
    expect(updateSettings).not.toHaveBeenCalled()
    d.props.onSize(180, true)
    expect(updateSettings).toHaveBeenCalledWith({ shipRunsHeight: 180 })
  })

  it('clamps what it keeps to 56–520', () => {
    const d = divider(true)
    d.props.onSize(2000, true)
    expect(updateSettings).toHaveBeenLastCalledWith({ shipRunsHeight: 520 })
    d.props.onSize(40, true)
    expect(updateSettings).toHaveBeenLastCalledWith({ shipRunsHeight: 56 })
    expect(d.next()).toBe(true)
  })

  it('closes below half the minimum (28 px) and keeps the stored height', () => {
    const d = divider(true)
    d.props.onSize(27, false)
    expect(d.next()).toBe(false)
    d.props.onSize(-50, true)
    expect(d.next()).toBe(false)
    expect(set).not.toHaveBeenCalled()
    expect(updateSettings).not.toHaveBeenCalled()
    // exactly half the minimum still opens, at the minimum
    divider(false).props.onSize(28, true)
    expect(updateSettings).toHaveBeenCalledWith({ shipRunsHeight: 56 })
  })

  it('a key step on a closed list (0 + 20) stays closed; ↓ on an open one grows it and saves', () => {
    const closed = divider(false)
    closed.props.onSize(closed.props.start() + 20, true)
    expect(closed.next()).toBe(false)
    expect(updateSettings).not.toHaveBeenCalled()
    stored = { shipRunsHeight: 120 }
    const open = divider(true)
    open.props.onSize(open.props.start() + 20, true)
    expect(updateSettings).toHaveBeenCalledWith({ shipRunsHeight: 140 })
  })

  it('double-click toggles the list', () => {
    const shut = divider(true)
    shut.props.onReset()
    expect(shut.next()).toBe(false)
    const opened = divider(false)
    opened.props.onReset()
    expect(opened.next()).toBe(true)
    expect(updateSettings).not.toHaveBeenCalled()
  })
})
