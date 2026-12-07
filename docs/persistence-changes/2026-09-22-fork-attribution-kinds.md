---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-09-22-fork-attribution-kinds

English | [中文](2026-09-22-fork-attribution-kinds.zh.md)

## Summary

Record the terminal, continuation, reminder, and work-state notice attribution kinds alongside the retry message source. This transition follows `2026-11-24-session-auto-resume-source` for each root both records change.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-09-22-fork-attribution-kinds
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-24-session-auto-resume-source"
    after: "e531e29518a919b614e6deb9fd153bd7a00b7eac3b85cc1d6cc467ac8b143e40"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-24-session-auto-resume-source"
    after: "a964ac6ff138ed74e21c5ac1aa56aaf63cf0e1f4c4b041b908bdace8c8ded59d"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-24-session-auto-resume-source"
    after: "06197768ce7236d7936e176f0260efff840ef769fc4ed50525fb47b476ce9cde"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-24-session-auto-resume-source"
    after: "64041d883a44963f5403c3dd4785aa33fe1cf4eef9146f391995ef77266ab073"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing `retry` and earlier message records remain readable, and the Session header remains V4. Each added kind is an attribution-only `MessageSourceMap` entry qualified with `@persistenceAttribution`. Readers without its producer preserve the kind and `form`/`summary` metadata and derive the message from its content without attribution-specific validation, replay, or authority projection. A producer reads its own kind only to avoid injecting the same notice twice. Records written before the Timeline priority notice, and records written after it without these kinds, are read under the same rule.

<a id="verification"></a>
## Verification

Package suites for the eight packages that carry the `@persistenceAttribution` marker passed on the merged tree: no-progress-reminder, goal-round-driver, compaction-basic, tmux-context, action-cards, user-questions, working-directory, and tui-app. 1995 tests passed across 113 files, with one pre-existing skip.

<a id="dev-note"></a>
## Dev Note

None.
