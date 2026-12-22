/** Models the installed pi-ai catalog has not shipped yet; see catalog-supplement.ts. */
import type { Api, Model } from '@earendil-works/pi-ai'

/** Supplemental catalog models keyed by provider route, then model id. */
export const CATALOG_SUPPLEMENT: Readonly<Record<string, Readonly<Record<string, Model<Api>>>>> = {
  anthropic: {
    'claude-opus-5-6': {
      id: 'claude-opus-5-6',
      name: 'Claude Opus 5.6',
      api: 'anthropic-messages',
      provider: 'anthropic',
      baseUrl: 'https://api.anthropic.com',
      reasoning: true,
      input: ['text', 'image'],
      cost: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
      contextWindow: 1000000,
      maxTokens: 128000,
      thinkingLevelMap: { off: null, minimal: null, low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' },
      compat: {
        forceAdaptiveThinking: true,
        supportsTemperature: false,
        supportsMidConvoEffort: true,
        supportsMidConvoSystemMessages: true,
        supportsMidConvoToolChanges: true,
        supportsStrictTools: true,
      },
      promptCache: { short: 300, long: 3600 },
      inputLimits: {
        maxRequestBytes: 33554432,
        images: {
          maxPerRequest: 600,
          resize: { maxWidth: 2000, maxHeight: 2000, maxBytes: 4718592, jpegQuality: 80 },
        },
      },
      type: 'chat',
    },
    'claude-sonnet-5-6': {
      id: 'claude-sonnet-5-6',
      name: 'Claude Sonnet 5.6',
      api: 'anthropic-messages',
      provider: 'anthropic',
      baseUrl: 'https://api.anthropic.com',
      reasoning: true,
      input: ['text', 'image'],
      cost: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
      contextWindow: 1000000,
      maxTokens: 128000,
      thinkingLevelMap: { off: null, minimal: null, low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' },
      compat: {
        forceAdaptiveThinking: true,
        supportsTemperature: false,
        supportsMidConvoEffort: true,
        supportsMidConvoSystemMessages: true,
        supportsMidConvoToolChanges: true,
        supportsStrictTools: true,
      },
      promptCache: { short: 300, long: 3600 },
      inputLimits: {
        maxRequestBytes: 33554432,
        images: {
          maxPerRequest: 600,
          resize: { maxWidth: 2000, maxHeight: 2000, maxBytes: 4718592, jpegQuality: 80 },
        },
      },
      type: 'chat',
    },
  },
  openrouter: {
    'deepseek/deepseek-v4.1-flash-1214': {
      id: 'deepseek/deepseek-v4.1-flash-1214',
      name: 'DeepSeek: DeepSeek V4.1 Flash 1214',
      api: 'openai-completions',
      provider: 'openrouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      reasoning: true,
      input: ['text', 'image'],
      cost: { input: 0.15, output: 0.6, cacheRead: 0.003, cacheWrite: 0 },
      contextWindow: 1048576,
      maxTokens: 393216,
      compat: {
        thinkingFormat: 'openrouter',
        supportsStrictMode: true,
        sendSessionAffinityHeaders: true,
        requiresReasoningContentOnAssistantMessages: true,
      },
      thinkingLevelMap: { off: 'none', minimal: null, low: 'low', medium: null, high: 'high', xhigh: null, max: 'max' },
      inputLimits: {
        images: {
          resize: { maxWidth: 2000, maxHeight: 2000, maxBytes: 4718592, jpegQuality: 80 },
        },
      },
      type: 'chat',
    },
  },
}
