/** Executor-enforced web-only tool policy for the terminal chat preset. @module */
import type { Context } from '@deepseek-ai/cordis'

/** Cordis plugin name. */
export const name = 'tui-chat-policy'
/** Tool registry whose scoped view is restricted. */
export const inject = ['tools']

/** Restrict every tool contribution to the web tools, including later additions. */
export function apply(ctx: Context): void {
  // The web tools may be unavailable when chat mounts (no authenticated provider),
  // so the two names are allowed in advance and admitted if tool-web registers later.
  ctx.effect(() => ctx.tools.restrict({ allow: ['web_search', 'web_fetch'] }, { includeOwn: true, allowFuture: true }), 'tui-chat-policy.tools')
}
