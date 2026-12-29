---
kind: upgrade-guide
description: "Fresh dsh tui sessions default to Agent Mode (ptc) with response-level Auto review that reviews every tool-calling response and omits temperature."
---

# `dsh tui` defaults to Agent Mode (`ptc`) and response-level Auto review

English | [中文](guide.zh.md)

## Change

Previously, fresh `dsh tui` sessions defaulted to the `standard` preset (exposing native tools directly) and ran the fork's per-call Auto classifier, which asked the user after a denial.

Now fresh `dsh tui` sessions default to `ptc` (Agent Mode) via [`presets/ptc.patch.yml`](../../../../packages/bundle/tui-app/presets/ptc.patch.yml), exposing `run_code` as the only directly callable tool over the global TUI tool composition (including Agent Teams tools) without Computer Use. `standard` and `chat` remain selectable through `/preset`, and resumed or forked sessions keep their recorded preset.

In `tui`, [`auto-review`](../../../../packages/experimental/auto-review/cordis.patch.yml) uses the upstream response-level reviewer with `safeCalls: false` (every tool-calling response is reviewed) and `temperature: 'provider-default'` (the parameter is omitted). A denial stops the whole response without prompting; only a technical review failure asks an attended user. On backends that confine reads, Auto keeps `workspace-write`, and a verdict's one-shot approval grant applies only to the first approval raised by a directly approved call whose downstream listeners returned `allow`. Manually switching to `auto` prints a non-blocking disclosure naming the review model, extra token usage, and sandbox mode. Final turn failures append terminal next-step guidance for known codes and `HTTP_*` statuses while keeping retry notices separate.

Terminal users and automation expecting direct native tool calls or per-call Auto prompts in stock `dsh tui` are affected.

## Migration

1. To keep native tools for a new terminal session, select `/preset standard` before the first turn, or patch `agent-preset-registry` `config.default: standard` in your profile overlay.
2. To skip reviewing responses whose calls are all safe in `tui`, set `safeCalls: true` on the `auto-review` row. To set an explicit temperature, set `config.temperature` to a finite number in `[0, 2]`.
3. Update scripts that expect `AUTO_REVIEW_DENIED` to prompt the user or that match only `standard` in fresh `dsh tui` session headers; check `snapshots/tui/` for updated replay expectations.
4. Start a fresh `dsh tui` session and confirm `/preset` shows `ptc` active, `/preset standard` remains selectable, and `/permission auto` prints the review model, token cost, and sandbox line without blocking.
