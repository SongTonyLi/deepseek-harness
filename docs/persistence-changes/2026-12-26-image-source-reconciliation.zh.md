---
description: "记录图片坐标与消息来源归属的同版本兼容性。"
kind: persistence-change
---

# 2026-12-26-image-source-reconciliation

[English](2026-12-26-image-source-reconciliation.md) | 中文

## 概述

四个 Session 事件根同时保留图片的可选坐标信息和消息来源归属。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 2
id: 2026-12-26-image-source-reconciliation
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    after: "7331ad6577b136bbef45e9703ddc0341d14a00c2678b072637b7cf34c385aa25"
    parents:
      - previous: "2026-11-26-message-source-reconciliation"
        decision: same-version
      - previous: "2026-12-16-browser-screenshot-css-viewport"
        decision: same-version
  - root: "event:developer/message"
    after: "6063c40a4b8bc71ae3efccc7aaaa3a5cd1ea1e35d67361fe12c96effaca95d6a"
    parents:
      - previous: "2026-11-26-message-source-reconciliation"
        decision: same-version
      - previous: "2026-12-16-browser-screenshot-css-viewport"
        decision: same-version
  - root: "event:session/title-llm-request"
    after: "9b884bfd25da8ffcc6f44170889baa225ffaea8c657c450b92b2c8ab80ebd60f"
    parents:
      - previous: "2026-11-26-message-source-reconciliation"
        decision: same-version
      - previous: "2026-12-16-browser-screenshot-css-viewport"
        decision: same-version
  - root: "event:user/message"
    after: "54442d15939d98e82b859681ca34ab817b1846f73c7373d491c1a33fef9eafee"
    parents:
      - previous: "2026-11-26-message-source-reconciliation"
        decision: same-version
      - previous: "2026-12-16-browser-screenshot-css-viewport"
        decision: same-version
```

<a id="compatibility"></a>
## 兼容性

相对于消息来源记录，图片引用增加可选的 `coordinateSpace`。旧读取器可忽略该字段；新读取器在字段缺失时不提示坐标换算。相对于截图记录，`compaction-basic`、`goal-round-driver`、`no-progress-reminder` 和 `tui-app` 仅标明消息来源。旧读取器保留未知来源并按消息内容回放，新读取器接受原有来源。两条路径均保留 Session 格式 V4。

<a id="verification"></a>
## 验证

`pnpm run persistence-review` 分别对比两个前驱清单与当前清单。`pnpm run test:snapshot` 通过 315 项测试，跳过 3 项。

<a id="dev-note"></a>
## 开发备注

无。
