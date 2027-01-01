---
kind: upgrade-guide
description: "终端的 `/search` 现在同时保存 `web.searchProvider`，保留无关的 `web-search-deepseek` 设置，并拒绝将明文 API 密钥发送到其他端点。"
---

# 终端 `/search` 保存搜索提供方选择

[English](guide.md) | 中文

## 变更

过去，`/search openrouter` 只写入 `web-search-deepseek` 下的 `baseURL`、`apiKeyEnv` 和 `model`，`/search deepseek` 清空整个分区。网页搜索现在默认使用 DeepSeek Search API（见[网页搜索默认值指南](../../v0.4.1-alpha.1/web-search-default-search-api/guide.zh.md)），仅保存端点不足以让它生效。现在，在 `tui` profile 中：

- `/search openrouter` 同时保存 `web.searchProvider: deepseek-official`。`/search deepseek` 删除它和这三个路由键；`maxUses` 等其他 `web-search-deepseek` 设置保持不变。
- 启动时，若 `web.searchProvider` 和 `DSH_WEB_SEARCH_PROVIDER` 都未选择提供方，终端会为已保存的 OpenRouter 路由保存 `web.searchProvider: deepseek-official`。无法保存时（例如 home patch 或 `--patch` 设置了 `web` 配置，或 `web-search-deepseek.apiKey` 保存了明文密钥），终端照常启动并显示警告，搜索使用默认提供方。
- `/search` 拒绝将明文 `web-search-deepseek.apiKey` 发送到其他端点。过去 `/search openrouter` 会把该密钥发送给 OpenRouter。

## 迁移

1. 若通过 OpenRouter 搜索且终端启动时没有警告，无需改动。确认：`/search` 标记 **OpenRouter DeepSeek**。
2. 若出现警告，在覆盖 `web` 配置的层中设置 `searchProvider: deepseek-official`，或运行 `/search deepseek` 丢弃已保存的路由。若保存了明文密钥，运行 `/search openrouter` 继续将其发送给 OpenRouter，或运行 `/settings reset web-search-deepseek`。
3. 若要像过去的 `/search deepseek` 那样清除所有 `web-search-deepseek` 设置，运行 `/settings reset web-search-deepseek`。
