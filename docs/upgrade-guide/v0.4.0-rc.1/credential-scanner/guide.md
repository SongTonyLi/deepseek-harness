---
kind: upgrade-guide
description: "CredentialScanner moves from dsh-util-credential-mask to dsh-util-text-secrets and reports ranges instead of masked nodes."
---

# Scan credentials with `dsh-util-text-secrets`

English | [中文](guide.zh.md)

## Change

`@deepseek-ai/dsh-util-credential-mask` no longer exports `CredentialScanner` or `formatTables`. Callers of `createCredentialMasker()` need no changes.

## Migration

1. Add `@deepseek-ai/dsh-util-text-secrets` to `package.json` and import `CredentialScanner` from it.
2. Replace `new CredentialScanner(formatTables())` with `new CredentialScanner()`. Replace `match(text, from)` with `find(text, from)` and read `start`, `end`, `kind` and `privateKey` only on success.
3. For a masked range, call `new CredentialMasks().masked(text, scanner.kind, !scanner.privateKey, scanner.start, scanner.end)` using `CredentialMasks` from `@deepseek-ai/dsh-util-credential-mask`. Verify that a password in a connection URL is hidden and the host stays readable.
