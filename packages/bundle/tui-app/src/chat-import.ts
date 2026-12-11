/** Human-only DeepSeek chat ZIP import for the terminal. @module */
import { Readable } from 'node:stream'
import { open } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-deepseek-chat-import'
import type {} from '@deepseek-ai/dsh-workspace'
import { workspaceForDirectory } from './workspace.ts'

/** Cordis plugin name. */
export const name = 'tui-chat-import'
/** Services required by the local importer. */
export const inject = ['commands', 'deepseekChatImport', 'workspaceRegistry']

/** Register the local-file command; no archive content enters the model request. */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.commands.register({
    name: 'import-chat',
    description: 'Import a DeepSeek chat export ZIP into this directory',
    input: { hint: 'path-to-deepseek-export.zip' },
    handler: async (invocation) => {
      const path = invocation.rawInput.trim()
      if (path === '') return { kind: 'error', text: 'Use /import-chat <path-to-deepseek-export.zip>.' }
      const cwd = invocation.agent.session.header.cwd
      if (cwd === undefined) return { kind: 'error', text: 'This Session has no Workspace directory for imported chats.' }
      let handle: FileHandle
      try {
        handle = await open(path, 'r')
      } catch (error: unknown) {
        /* v8 ignore next -- Node's fs rejects only Error values; the fallback keeps the template total. */
        const detail = error instanceof Error ? error.message : String(error)
        return { kind: 'error', text: `Cannot open the archive: ${detail}` }
      }
      try {
        const workspace = await workspaceForDirectory(ctx, cwd)
        if (workspace === undefined) return { kind: 'error', text: 'No Workspace is available for imported chats.' }
        // Node types this adapter as ReadableStream<any>; the chunks are the file's Uint8Array buffers.
        const source = Readable.toWeb(handle.createReadStream()) as ReadableStream<Uint8Array>
        const result = await ctx.deepseekChatImport.importZip(source, workspace.id, invocation.signal)
        const lines = [`Imported ${result.sessionIds.length} session(s) into ${workspace.title}.`]
        if (result.skipped.length > 0) {
          lines.push(`${result.skipped.length} conversation(s) were skipped.`)
          for (const skip of result.skipped) lines.push(`${skip.title ?? skip.conversationId}: ${skip.reason}`)
        }
        if (result.omittedByLimit > 0) lines.push(`${result.omittedByLimit} conversation(s) exceeded the import limit.`)
        return { kind: 'success', text: lines.join('\n') }
      } catch (error: unknown) {
        return { kind: 'error', text: `Import failed: ${error instanceof Error ? error.message : String(error)}` }
      } finally {
        await handle.close()
      }
    },
  }), 'tui-chat-import.command')
}
