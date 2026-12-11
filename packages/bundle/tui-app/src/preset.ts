/**
 * Agent-preset roster rows and selection for `/preset`. The registry owns the
 * pre-turn lock, composition swap, and durable selection record.
 * @module @deepseek-ai/dsh-tui-app/preset
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { AgentPreset } from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type { PickItem } from './prompts.ts'

/** Picker rows for the declared presets, including each activation diagnostic. */
export interface AgentPresetItems {
  /** Selectable rows in registry order. */
  readonly items: readonly PickItem[]
  /** The live Agent's composed preset, when one is bound. */
  readonly current: string | undefined
}

/**
 * Convert the registry roster into picker rows. Broken declarations remain
 * visible with their diagnostic but cannot be selected.
 * @param presets - declared presets in registry order.
 * @param current - the live Agent's composed preset, if any.
 * @returns picker rows and the current value.
 */
export function agentPresetItems(presets: readonly AgentPreset[], current: string | undefined): AgentPresetItems {
  return {
    current,
    items: presets.filter(preset => preset.broken === undefined).map(preset => ({
      value: preset.id,
      label: preset.name ?? preset.id,
      ...preset.description === undefined ? {} : { description: preset.description },
    })),
  }
}

/**
 * Select a preset through the real registry operation. The registry rejects a
 * running turn and a Session whose recorded preset has already started a turn.
 * @param ctx - application context carrying the optional registry.
 * @param agent - bound Agent to recompose.
 * @param id - requested preset identity.
 * @returns the committed identity.
 * @throws when no registry is composed or selection is rejected.
 */
export async function selectAgentPreset(ctx: Context, agent: Agent, id: string): Promise<string> {
  const presets = ctx.get('agentPresets')
  if (presets === undefined) throw new Error('no agent preset registry is composed')
  return presets.select(agent, id)
}
