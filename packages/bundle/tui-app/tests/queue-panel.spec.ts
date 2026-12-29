/** Follow-up panel rows and framed listing. */

import { visibleWidth } from '@earendil-works/pi-tui'
import { describe, expect, it } from 'vitest'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { createCredentialMasker } from '@deepseek-ai/dsh-util-credential-mask'
import { createPalette } from '../src/style.ts'
import { queuePanelRows, renderQueuePanel } from '../src/queue-panel.ts'
import { testContextSource } from './message-sources.ts'

const masker = createCredentialMasker()

/** One ordinary user prompt for the panel. */
function message(text: string) {
  return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' as const } })
}

describe('follow-up panel', () => {
  it('lists next-step input first as pending rows under a follow-ups title', () => {
    const rows = queuePanelRows([message('steer now')], [message('later\nsecond line')])
    expect(rows.map(row => [row.target, row.text])).toEqual([
      ['next-step', 'steer now'],
      ['next-turn', 'later'],
    ])
    const shown = renderQueuePanel(rows, { palette: createPalette(false), width: 60, masker })
    expect(shown).toContain('follow-ups')
    expect(shown).not.toContain('QUEUE')
    expect(shown).toContain('  ○ steer now')
    expect(shown).toContain('  ○ later')
    expect(shown).not.toContain('next step ·')
    expect(shown).not.toContain('next turn ·')
    expect(shown).toContain('↑ edit · Shift+↑ select')
    expect(shown).not.toContain('shift+↓ select')
    expect(shown.indexOf('  ○ steer now')).toBeLessThan(shown.indexOf('  ○ later'))
  })

  it('marks the selected row with ❯ in NO_COLOR without shifting labels and names its keys', () => {
    const rows = queuePanelRows([message('first item')], [message('revise this')])
    const zero = renderQueuePanel(rows, { palette: createPalette(false), width: 72, masker, selected: 0 })
    const one = renderQueuePanel(rows, { palette: createPalette(false), width: 72, masker, selected: 1 })
    expect(zero).toContain('❯ ○ first item')
    expect(zero).toContain('  ○ revise this')
    expect(one).toContain('  ○ first item')
    expect(one).toContain('❯ ○ revise this')
    const colOf = (screen: string, needle: string): number => {
      const line = screen.split('\n').find(row => row.includes(needle)) ?? ''
      return line.indexOf(needle)
    }
    expect(colOf(zero, 'first item')).toBe(colOf(one, 'first item'))
    expect(colOf(zero, 'revise this')).toBe(colOf(one, 'revise this'))
    expect(one).toContain('↑↓ select · Enter steer · E edit · I inject · Esc input')
    expect(one).not.toContain('S steer · I inject · E edit')
    const narrow = renderQueuePanel(rows, { palette: createPalette(false), width: 8, masker, selected: 0 })
    // The heading string (`follow-ups`) is 10 columns; every framed body/rule row fits width 8 without wrapping into blank rows.
    expect(narrow.split('\n').slice(1).every(line => visibleWidth(line) <= 8)).toBe(true)
    const cjkNarrow = renderQueuePanel(queuePanelRows([message('中文测试')], []), { palette: createPalette(false), width: 8, masker, selected: 0 })
    expect(cjkNarrow.split('\n').slice(1).filter(line => line.startsWith('│'))).toHaveLength(2)
  })

  it('wraps a long follow-up under the pending glyph', () => {
    const text = 'also implement similar scratch out, listing effect exactly like in the image'
    const shown = renderQueuePanel(queuePanelRows([], [message(text)]), {
      palette: createPalette(false),
      width: 44,
      masker,
      selected: 0,
    })
    expect(shown).toContain('❯ ○ also implement')
    expect(shown).toMatch(/│ {5}\S/u)
    expect(shown).toContain('↑↓ · Enter steer · E edit · Esc input')
  })

  it('draws a credential in a queued follow-up masked while the row keeps the sent text', () => {
    const key = 'sk-a1b2c3d4e5f6g7h8i9j0'
    const rows = queuePanelRows([], [message(`use ${key} now`)])
    const shown = renderQueuePanel(rows, { palette: createPalette(false), width: 60, masker })
    expect(shown).toContain('  ○ use sk-a1b2c')
    expect(shown).toContain('*')
    expect(shown).not.toContain(key)
    expect(rows[0]?.text).toBe(`use ${key} now`)
  })

  it('draws nothing for an empty inbox', () => {
    expect(renderQueuePanel([], { palette: createPalette(true), width: 40, masker })).toBe('')
  })

  it('omits injected notices so a ! result waiting for the next prompt is not a queued prompt', () => {
    const notice = createUserMessage({
      content: [{ type: 'text', text: 'The user ran `ls` in the terminal.' }],
      source: testContextSource({ form: 'notice', summary: '! ls' }),
    })
    expect(queuePanelRows([notice], [message('ask about it')]).map(row => row.text)).toEqual(['ask about it'])
  })
})
