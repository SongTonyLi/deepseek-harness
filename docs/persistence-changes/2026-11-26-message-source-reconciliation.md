---
description: "Records reconciliation of message source attribution histories."
kind: persistence-change
---

# 2026-11-26-message-source-reconciliation

English | [中文](2026-11-26-message-source-reconciliation.zh.md)

## Summary

Reconciles the message source attribution histories for four Session event roots.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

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
## Compatibility

Relative to the attribution-kinds parent, each root adds the qualified `latest-reminder` attribution kind. Relative to the latest-reminder parent, each root adds the qualified `compaction-basic`, `goal-round-driver`, `no-progress-reminder`, and `tui-app` attribution kinds. Both transitions retain the existing source variants and Session format V4. Readers preserve unknown source kinds and their metadata and derive messages from their content without attribution-specific validation, replay, or authority projection; current readers retain the existing variants from both parents.

<a id="verification"></a>
## Verification

The current-source schema inventory was generated with `pnpm run gen-persistence-catalog`. The persistence change suite passed 85 tests on the host. Comparing each parent snapshot with the generated inventory classified every difference in the four roots as an attribution-only kind addition.

<a id="dev-note"></a>
## Dev Note

None.
