/**
 * Display masking for credentials recognized by the shared text scanner.
 * @module @deepseek-ai/dsh-util-credential-mask
 */

import { CredentialScanner } from '@deepseek-ai/dsh-util-text-secrets'
import { CredentialMasks } from './credential-masks.ts'

export { MASK, CredentialMasks } from './credential-masks.ts'

/**
 * Draws the display form of user text. An owner creates one with
 * {@link createCredentialMasker} and passes it to the code that draws text.
 */
export interface CredentialMasker {
  /**
   * Draw recognized credentials masked, as the browser draws sent user text.
   * The input is never changed: copy, export, and model requests keep the original.
   * @param text - the user text to draw.
   * @returns the display text; line breaks stay in place and each credential keeps its provider prefix.
   */
  mask(text: string): string
}

/**
 * Create a masker that owns one scanner. The scanner memoizes the text it last
 * drew, so an owner creates one masker and reuses it for every draw.
 * @returns a masker with its own scanner; no draw state is shared between maskers.
 */
export function createCredentialMasker(): CredentialMasker {
  const scanner = new CredentialScanner()
  const masks = new CredentialMasks()
  return {
    mask(text: string): string {
      let shown = ''
      let from = 0
      while (scanner.find(text, from)) {
        const { start, end, kind, privateKey } = scanner
        shown += text.slice(from, start) + masks.masked(text, kind, !privateKey, start, end)
        from = end
      }
      return shown + text.slice(from)
    },
  }
}
