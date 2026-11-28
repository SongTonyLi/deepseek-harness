---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-09-22-fork-attribution-kinds

English | [中文](2026-09-22-fork-attribution-kinds.zh.md)

## Summary

Record the terminal, continuation, reminder, and work-state notice attribution kinds alongside the retry message source. This transition follows `2026-11-24-todo-reminder-source` for each root both records change.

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
    previous: "2026-11-24-todo-reminder-source"
    after: "0030623a192213525ae7f5d6c91f9dff5d609dc142523a653493fc9e57441a76"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-24-todo-reminder-source"
    after: "c8308b00645507224b25c870212ee55399abfbb7af3ac69e57eb43180b815b0a"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-24-todo-reminder-source"
    after: "ff0d7a8fea85f26beb1a268936f06d96b856857b84a49488ffb354d68a2e509f"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-24-todo-reminder-source"
    after: "3d122b6cb7308c647c51adb132758251fe781ee5a0a3f42e32b89cddf6da3cbe"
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
