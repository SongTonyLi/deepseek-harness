---
description: "记录消息来源归属历史的协调结果。"
kind: persistence-change
---

# 2026-11-26-message-source-reconciliation

[English](2026-11-26-message-source-reconciliation.md) | 中文

## 概述

协调四个 Session 事件根的消息来源归属历史。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 2
id: 2026-11-26-message-source-reconciliation
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    after: "4937a7f4f18b6d0bd08046962e9fb14d1aabe959b9d556189050dca6f83d7ddc"
    parents:
      - previous: "2026-09-22-fork-attribution-kinds"
        decision: same-version
      - previous: "2026-11-25-latest-reminder-source"
        decision: same-version
  - root: "event:developer/message"
    after: "793df8dcb962cad29d2aee18f411497a95b98ddf6ae6835c78a36063147fdfec"
    parents:
      - previous: "2026-09-22-fork-attribution-kinds"
        decision: same-version
      - previous: "2026-11-25-latest-reminder-source"
        decision: same-version
  - root: "event:session/title-llm-request"
    after: "3f62bd5025616c9dc64340a2510f1b30674b9c699d6d0ab286933de2bb3f2f81"
    parents:
      - previous: "2026-09-22-fork-attribution-kinds"
        decision: same-version
      - previous: "2026-11-25-latest-reminder-source"
        decision: same-version
  - root: "event:user/message"
    after: "e2a0f10078c8de150efb6ce9e11a759bad053cac72d8370d48644a21c6f3d7b2"
    parents:
      - previous: "2026-09-22-fork-attribution-kinds"
        decision: same-version
      - previous: "2026-11-25-latest-reminder-source"
        decision: same-version
```

<a id="compatibility"></a>
## 兼容性

相对于 attribution-kinds 前驱，每个根添加符合条件的 `latest-reminder` 归属 kind。相对于 latest-reminder 前驱，每个根添加符合条件的 `compaction-basic`、`goal-round-driver`、`no-progress-reminder` 和 `tui-app` 归属 kind。两项转换均保留已有来源分支与 Session 格式 V4。读取器保留未知来源 kind 及其元数据，并从消息内容派生消息，不要求针对归属信息的校验、回放或权限投影；当前读取器保留两个前驱的已有分支。

<a id="verification"></a>
## 验证

当前源码 schema 清单由 `pnpm run gen-persistence-catalog` 生成。持久化变更测试套件在主机上通过 85 项测试。将每个前驱快照与生成清单比较时，四个根的所有差异均被分类为仅含归属信息的 kind 添加。

<a id="dev-note"></a>
## 开发备注

无。
