---
kind: upgrade-guide
description: "CredentialScanner 从 dsh-util-credential-mask 移至 dsh-util-text-secrets，返回凭据范围而非遮蔽节点。"
---

# 使用 `dsh-util-text-secrets` 扫描凭据

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-util-credential-mask` 不再导出 `CredentialScanner` 和 `formatTables`。使用 `createCredentialMasker()` 的调用方无需修改。

## 迁移

1. 在 `package.json` 中添加 `@deepseek-ai/dsh-util-text-secrets`，并从中导入 `CredentialScanner`。
2. 将 `new CredentialScanner(formatTables())` 替换为 `new CredentialScanner()`。将 `match(text, from)` 替换为 `find(text, from)`，仅在匹配成功时读取 `start`、`end`、`kind` 和 `privateKey`。
3. 如需遮蔽匹配范围，从 `@deepseek-ai/dsh-util-credential-mask` 导入 `CredentialMasks` 并调用 `new CredentialMasks().masked(text, scanner.kind, !scanner.privateKey, scanner.start, scanner.end)`。确认连接 URL 中的密码已隐藏且主机名仍可读。
