---
kind: upgrade-guide
description: "The terminal's `/search` now also stores `web.searchProvider`, keeps unrelated `web-search-deepseek` settings, and refuses to send a literal API key to another endpoint."
---

# The terminal `/search` stores the search provider choice

English | [中文](guide.zh.md)

## Change

Previously, `/search openrouter` wrote only `baseURL`, `apiKeyEnv` and `model` under `web-search-deepseek`, and `/search deepseek` cleared that whole section. Web search now runs the DeepSeek Search API by default (see [the web search default guide](../../v0.4.1-alpha.1/web-search-default-search-api/guide.md)), so a saved endpoint alone would no longer be used. Now, in the `tui` profile:

- `/search openrouter` also stores `web.searchProvider: deepseek-official`. `/search deepseek` removes it together with the three route keys; other `web-search-deepseek` settings, such as `maxUses`, stay.
- On launch, the terminal stores `web.searchProvider: deepseek-official` for a saved OpenRouter route when no `web.searchProvider` or `DSH_WEB_SEARCH_PROVIDER` selects a provider. When it cannot, for example because a home patch or `--patch` sets the `web` config or `web-search-deepseek.apiKey` holds a literal key, it starts and shows a warning, and searches use the default provider.
- `/search` refuses to send a literal `web-search-deepseek.apiKey` to a different endpoint. Previously `/search openrouter` sent that key to OpenRouter.

## Migration

1. If you search through OpenRouter and the terminal starts without the warning, change nothing. Confirm: `/search` marks **OpenRouter DeepSeek**.
2. If the warning appears, set `searchProvider: deepseek-official` in the `web` config of the layer that overrides it, or run `/search deepseek` to drop the saved route. With a literal key, run `/search openrouter` to keep sending it to OpenRouter, or `/settings reset web-search-deepseek`.
3. To clear every `web-search-deepseek` setting as `/search deepseek` did before, run `/settings reset web-search-deepseek`.
