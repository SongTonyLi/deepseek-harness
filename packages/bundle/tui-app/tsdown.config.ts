import { defineConfig, type UserConfig } from 'tsdown'

/**
 * Emit each Node entry as its own bundle, so inlined local modules never become
 * a shared chunk outside the files the package exports.
 * @param entry - the compiled `lib/types` entry to bundle.
 * @returns the Host bundle options for that entry.
 */
function hostBundle(entry: string): UserConfig {
  return {
    entry: [entry],
    outDir: 'lib',
    format: ['esm'],
    platform: 'node',
    target: 'es2024',
    fixedExtension: false,
    dts: false,
    clean: false,
  }
}

export default defineConfig([
  hostBundle('lib/types/index.js'),
  hostBundle('lib/types/startup.js'),
  hostBundle('lib/types/chat-import.js'),
  hostBundle('lib/types/chat-policy.js'),
])
