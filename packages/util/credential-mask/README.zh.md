---
description: "面向用户文本的凭据识别与显示遮蔽，由终端与浏览器共用：基于公开凭据格式的线性扫描器，以及它绘制的遮蔽文本。"
kind: "package-library"
---

# @deepseek-ai/dsh-util-credential-mask

[English](README.md) | 中文

## 概述

调用方可以按公开凭据格式识别用户文本中的凭据，并在不引入 UI 插件的情况下以遮蔽形式绘制。遮蔽文本保留换行与每个服务商前缀，输入文本从不被修改，因此复制、导出与模型请求仍使用原文。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

### 为显示遮蔽文本

`createCredentialMasker()` 返回 `CredentialMasker`，其 `mask(text)` 返回 `text` 的显示形式：服务商密钥保留前八个字符，其余替换为 `MASK`；携带凭据的地址中的密码整体遮蔽；私钥块保留首行与末行。所有者创建一个遮蔽器并将其传给绘制文本的代码；每个遮蔽器拥有自己的扫描器，并保留它最近绘制的文本，直到绘制另一段文本。

```ts
import { createCredentialMasker } from '@deepseek-ai/dsh-util-credential-mask'

const masker = createCredentialMasker()
const sample = `sk-${'0123456789abcdef'.repeat(2)}`
// The first eight characters of the key stay readable; the rest mask.
const shown = masker.mask(`use ${sample} for the call`)
```

### 扫描凭据

如只需查找凭据范围，请使用 [`dsh-util-text-secrets`](../text-secrets/README.zh.md) 的 `CredentialScanner`。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

`CredentialMasks` 按扫描器给出的凭据类型和范围生成显示文本。Web 和 TUI 使用相同的遮蔽规则，各自保留扫描状态。

### 源码地图

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | `createCredentialMasker()`、`CredentialMasker` 与包导出 |
| [`src/credential-masks.ts`](src/credential-masks.ts) | 凭据范围的显示形式，由共享标记字符串构成 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [工具包地图](../README.zh.md) — 相邻的无状态辅助模块。
- [客户端 secret 规则](../../client/ui-secret-mask/README.zh.md) — 使用这些遮蔽规则的浏览器 `secret` 用户文本规则。
- [凭据匹配性能](../../../.agents/notes/archived/testing/2026-10-11-user-text-credential-matching.md) — 线性匹配器及其时间与分配门禁。

-----

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **识别基于格式** — 没有公开格式的自由形式密码与 `name=value` 赋值保持原样。
- **备忘录只保留一段文本** — 遮蔽器或扫描器会保留它最近查询的文本，直到查询另一段文本。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
