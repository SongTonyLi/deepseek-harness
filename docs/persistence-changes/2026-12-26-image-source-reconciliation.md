---
description: "Records same-version compatibility for image coordinates and message source attribution."
kind: persistence-change
---

# 2026-12-26-image-source-reconciliation

English | [中文](2026-12-26-image-source-reconciliation.zh.md)

## Summary

Four Session event roots retain both optional image coordinates and message source attribution.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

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
## Compatibility

Relative to the message source record, image references add optional `coordinateSpace`. Older readers can ignore it; newer readers omit the conversion notice when it is absent. Relative to the screenshot record, `compaction-basic`, `goal-round-driver`, `no-progress-reminder` and `tui-app` identify message sources only. Older readers preserve unknown sources and replay the message content; newer readers accept the existing sources. Both transitions retain Session format V4.

<a id="verification"></a>
## Verification

`pnpm run persistence-review` compared each parent inventory with the current inventory. `pnpm run test:snapshot` passed 315 tests and skipped three.

<a id="dev-note"></a>
## Dev Note

None.
