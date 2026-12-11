/** Preset picker rows and selection delegation for `/preset`. */

import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { agentPresetItems, selectAgentPreset } from '../src/preset.ts'

describe('agentPresetItems', () => {
  it('keeps declared metadata, falls back to the id, and marks the current preset', () => {
    const current = agentPresetItems([
      { id: 'standard', name: 'Standard', description: 'Existing terminal tools' },
      { id: 'chat' },
      { id: 'broken', name: 'Broken', broken: 'activation failed' },
    ], 'standard')

    expect(current).toEqual({
      current: 'standard',
      items: [
        { value: 'standard', label: 'Standard', description: 'Existing terminal tools' },
        { value: 'chat', label: 'chat' },
      ],
    })
    expect(agentPresetItems([{ id: 'chat' }], undefined)).toEqual({ current: undefined, items: [{ value: 'chat', label: 'chat' }] })
  })
})

describe('selectAgentPreset', () => {
  it('delegates the selection to the composed registry', async () => {
    const ctx = new Context()
    const selected: string[] = []
    ctx.provide('agentPresets', {
      select: (_agent: unknown, id: string) => { selected.push(id); return Promise.resolve(id) },
    } as never)
    const agent = { ctx } as unknown as Agent

    await expect(selectAgentPreset(ctx, agent, 'chat')).resolves.toBe('chat')
    expect(selected).toEqual(['chat'])
    await ctx.fiber.dispose()
  })

  it('fails loudly when no registry is composed', async () => {
    const ctx = new Context()
    const agent = { ctx } as unknown as Agent

    await expect(selectAgentPreset(ctx, agent, 'chat')).rejects.toThrow('no agent preset registry is composed')
    await ctx.fiber.dispose()
  })
})
