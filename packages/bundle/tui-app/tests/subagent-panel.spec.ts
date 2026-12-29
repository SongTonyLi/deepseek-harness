/** The live subagent panel's rows, its overflow, and the two ways it is drawn. */

import { visibleWidth } from '@earendil-works/pi-tui'
import { describe, expect, it } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { SubagentDescendantListEntry } from '@deepseek-ai/dsh-subagent'
import { createPalette } from '../src/style.ts'
import {
  SUBAGENT_PANEL_MAX_ROWS,
  renderSubagentPanel,
  subagentPanelView,
  type SubagentLiveFacts,
  type SubagentPanelInputs,
  type SubagentPanelView,
} from '../src/subagent-panel.ts'

/** One key as a colored palette draws its chip: accent, italic. */
const chip = (label: string): string => `\u001b[3m\u001b[38;5;111m${label}\u001b[39m\u001b[23m`

/** A fixed instant the running elapsed values are measured against. */
const NOW = Date.UTC(2026, 1, 3, 14, 25, 0)

/** A terminal wide enough for the heading's widest legend step. */
const WIDE = 100

/** One resident one-shot child at the given depth. */
function child(id: string, extra: Partial<SubagentDescendantListEntry> = {}): SubagentDescendantListEntry {
  return {
    kind: 'child',
    id: id as SessionId,
    activity: 'running',
    mode: 'one-shot',
    hasChildren: false,
    parentId: 'session-root' as SessionId,
    depth: 1,
    ...extra,
  } as SubagentDescendantListEntry
}

/** A view over `entries`, with `facts` keyed by the ids that have any. */
function view(
  entries: readonly SubagentDescendantListEntry[],
  facts: Record<string, SubagentLiveFacts> = {},
  addresses?: ReadonlyMap<SessionId, string>,
): SubagentPanelView {
  const inputs: SubagentPanelInputs = {
    entries,
    ...addresses === undefined ? {} : { addresses },
    facts: new Map(Object.entries(facts) as [SessionId, SubagentLiveFacts][]),
    now: NOW,
  }
  return subagentPanelView(inputs)
}

/** The row texts of a view. */
function texts(entries: readonly SubagentDescendantListEntry[], facts: Record<string, SubagentLiveFacts> = {}): string[] {
  return view(entries, facts).rows.map(row => row.text)
}

describe('subagentPanelView', () => {
  it('keeps the children whose session record is resident and drops the ones that settled out of it', () => {
    const entries = [child('session-live'), child('session-gone', { activity: 'inactive' })]
    expect(view(entries).rows.map(row => row.id)).toEqual(['session-live'])
    expect(view([child('session-gone', { activity: 'inactive' })]).rows).toEqual([])
  })

  it('keeps an external execution out even when a stale listing marks it running', () => {
    const external = child('external-run', { mode: 'external', activity: 'running' })
    expect(view([external]).rows).toEqual([])
  })

  it('reads a running child, a completed resident child, and one with no live facts at all', () => {
    const entries = [
      child('session-busy'),
      child('session-waiting', { depth: 2, mode: 'continuable', label: 'reviewer' }),
      child('session-elsewhere'),
    ]
    expect(texts(entries, {
      'session-busy': { running: true, settledMs: 4000, activeSince: NOW - 72_000, usage: { inputTokens: 1200, outputTokens: 300 } },
      'session-waiting': { running: false, lastTurnCompleted: true, settledMs: 8000 },
    })).toEqual([
      'session-busy · one-shot · resident · running · 1m12s · ↑1.2k ↓300',
      '  reviewer · continuable · resident · completed · 8s',
      'session-elsewhere · one-shot · resident · idle',
    ])
    const stopped = view([child('session-stopped')], { 'session-stopped': { running: false, lastTurnCompleted: false, settledMs: 3000 } })
    expect(stopped.rows[0]?.state).toBe('stopped')
    expect(stopped.rows[0]?.text).toBe('session-stopped · one-shot · resident · stopped · 3s')
  })

  it('shows supplied root addresses beside duplicate descriptions', () => {
    const entries = [
      child('first', { mode: 'continuable', path: 'reviewer', label: 'Review code' }),
      child('nested', { depth: 2, mode: 'continuable', path: 'reviewer/checker', label: 'Review code' }),
      child('old', { mode: 'continuable', label: 'Old work' }),
      child('external', { mode: 'external', path: 'external', label: 'External work' }),
    ]
    const addresses = new Map<SessionId, string>([['first' as SessionId, 'parent/reviewer'], ['nested' as SessionId, 'parent/reviewer/checker']])
    const built = view(entries, {}, addresses)
    expect(built.rows.map(row => [row.id, row.text])).toEqual([
      ['first', 'parent/reviewer · Review code · continuable · resident · idle'],
      ['nested', '  parent/reviewer/checker · Review code · continuable · resident · idle'],
      ['old', 'Old work · continuable · resident · idle'],
    ])
    expect(renderSubagentPanel(built, { palette: createPalette(false), width: WIDE }))
      .toBe('subagents · 3 listed · parent/reviewer')
    expect(view(entries).rows[1]?.text).toBe('  Review code · continuable · resident · idle')
  })

  it('times the open turn from its start and falls back to the settled total between turns', () => {
    const running = view([child('session-kid')], { 'session-kid': { running: true, settledMs: 60_000, activeSince: NOW - 5000 } })
    expect(running.rows[0]?.text).toContain('5s')
    expect(running.ticking).toBe(true)
    const settled = view([child('session-kid')], { 'session-kid': { running: false, settledMs: 60_000 } })
    expect(settled.rows[0]?.text).toContain('1m00s')
    expect(settled.ticking).toBe(false)
  })

  it('explains a candidate the listing could not read and refuses to enter it', () => {
    const entries: SubagentDescendantListEntry[] = [{
      kind: 'diagnostic',
      id: 'session-broken' as SessionId,
      reason: 'corrupt',
      parentId: 'session-root' as SessionId,
      depth: 2,
    }]
    const built = view(entries)
    expect(built.rows[0]?.text).toBe('  session-broken · unreadable: corrupt')
    expect(built.rows[0]?.enterable).toBe(false)
    expect(built.rows[0]?.ticking).toBe(false)
    const named = view(entries, {}, new Map([['session-broken' as SessionId, 'reviewer/checker']]))
    expect(named.rows[0]).toMatchObject({ id: 'session-broken', enterable: false, text: '  reviewer/checker · session-broken · unreadable: corrupt' })
  })

  it('draws the first rows and counts the children it left out', () => {
    const entries = Array.from({ length: SUBAGENT_PANEL_MAX_ROWS + 2 }, (_, index) => child(`session-${String(index)}`))
    const built = view(entries)
    expect(built.rows).toHaveLength(SUBAGENT_PANEL_MAX_ROWS)
    expect(built.hidden).toBe(2)
    expect(view(entries.slice(0, SUBAGENT_PANEL_MAX_ROWS)).hidden).toBe(0)
  })
})

describe('renderSubagentPanel', () => {
  const palette = createPalette(false)

  it('heads the panel with the count and stays quiet while the keyboard is elsewhere', () => {
    const built = view([child('session-kid'), child('session-other')])
    expect(renderSubagentPanel(built, { palette, width: WIDE })).toBe('subagents · 2 listed · session-kid')
  })

  it('names its keys and accents the selected row while it holds the keyboard', () => {
    const built = view([child('session-kid'), child('session-other')])
    const drawn = renderSubagentPanel(built, { palette: createPalette(true), selected: 1, width: WIDE })
    const [heading, first, second] = drawn.split('\n')
    expect(heading).toContain(`${chip('↑')}${chip('↓')}\u001b[2m children · \u001b[22m${chip('Enter')}\u001b[2m opens · \u001b[22m`)
    expect(heading).toContain(`${chip('Tab')}\u001b[2m regions · \u001b[22m${chip('Esc')}\u001b[2m input\u001b[22m`)
    expect(first).toContain('\u001b[2m○\u001b[22m \u001b[2msession-kid')
    expect(second).toContain('\u001b[1m\u001b[38;5;111m❯\u001b[39m\u001b[22m \u001b[2m○\u001b[22m \u001b[1m\u001b[38;5;111msession-other')
    // NO_COLOR keeps the selection gutter visible without shifting row text.
    const plain = renderSubagentPanel(built, { palette, selected: 1, width: WIDE }).split('\n')
    expect(plain[1]).toBe('  ○ session-kid · one-shot · resident · idle')
    expect(plain[2]).toBe('❯ ○ session-other · one-shot · resident · idle')
    expect(plain[1]?.indexOf('session-kid')).toBe(plain[2]?.indexOf('session-other'))
    const states = view([
      child('run'),
      child('done'),
      child('stop'),
      child('wait'),
      { kind: 'diagnostic', id: 'bad' as SessionId, reason: 'corrupt', parentId: 'session-root' as SessionId, depth: 1 },
    ], {
      run: { running: true },
      done: { running: false, lastTurnCompleted: true },
      stop: { running: false, lastTurnCompleted: false },
    })
    const drawnStates = renderSubagentPanel(states, { palette, selected: 0, width: WIDE }).split('\n').slice(1)
    expect(drawnStates[0]).toMatch(/^❯ ● run/)
    expect(drawnStates[1]).toMatch(/^  ✓ done/)
    expect(drawnStates[2]).toMatch(/^  ✗ stop .*stopped/)
    expect(drawnStates[3]).toMatch(/^  ○ wait/)
    expect(drawnStates[4]).toMatch(/^  ⊘ bad/)
  })

  it('takes the legend step its width holds, so the heading never wraps into a second docked row', () => {
    const built = view([child('session-kid'), child('session-other')])
    const heading = (width: number): string =>
      (renderSubagentPanel(built, { palette, selected: 0, width }).split('\n')[0] ?? '')
    expect(heading(WIDE)).toBe('subagents · 2 listed · ↑↓ children · Enter opens · Tab regions · Esc input')
    expect(heading(50)).toBe('subagents · 2 listed · ↑↓ children · Esc input')
    expect(heading(30)).toBe('subagents · 2 listed · Esc input')
    for (const width of [WIDE, 50]) expect(heading(width).length).toBeLessThanOrEqual(width)
  })

  it('draws the selected row in bold accent at rest and clamps deep narrow rows to width', () => {
    const built = view([child('session-kid'), child('session-other', { depth: 3 }), child('session-deep', { depth: 4 })])
    const styled = createPalette(true)
    const rows = renderSubagentPanel(built, { palette: styled, selected: 1, width: WIDE }).split('\n')
    expect(rows[2]).toContain('\u001b[1m\u001b[38;5;111m❯\u001b[39m\u001b[22m')
    expect(rows[2]).toContain('\u001b[1m\u001b[38;5;111msession-other')
    const narrow = renderSubagentPanel(built, { palette, selected: 1, width: 8 }).split('\n').slice(1)
    expect(narrow.every(line => visibleWidth(line) <= 8)).toBe(true)
  })

  it('counts the rows it did not draw and carries the last listing failure', () => {
    const entries = Array.from({ length: SUBAGENT_PANEL_MAX_ROWS + 1 }, (_, index) => child(`session-${String(index)}`))
    const listed = `subagents · ${String(SUBAGENT_PANEL_MAX_ROWS + 1)} listed`
    const unfocused = renderSubagentPanel(view(entries), { palette, width: WIDE, failure: 'the listing timed out' })
    expect(unfocused).toBe(`${listed} · session-0 · listing failed: the listing timed out`)
    expect(unfocused).not.toContain('+1 more')
    const focused = renderSubagentPanel(view(entries), { palette, selected: 0, width: WIDE, failure: 'the listing timed out' })
    expect(focused).toContain(listed)
    expect(focused).toContain('+1 more · /subagents lists them all')
    expect(focused).toContain('listing failed: the listing timed out')
  })
})
