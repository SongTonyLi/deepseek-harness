# Agent Note: Ship Auto review on the TUI profile

Status: implemented

English | [中文](2026-09-24-tui-auto-review.zh.md)

## Problem

[Auto review](../../archived/feature/2026-08-28-auto-review.md) is an optional Web bundle. The terminal has the same permission picker and approval prompt, but a stock TUI profile never mounts the layer, and a prompt typed there has `source.kind === 'user'` with no `rpcId`, so the reviewer does not treat it as a human instruction.

## Decision

The shipped `tui` template selects `@deepseek-ai/dsh-experimental-auto-review` after `dsh-base` and `dsh-tui-app`, then `@deepseek-ai/dsh-experimental-agent-team-profile`. The predecessors are exactly `['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-tui-app']` and that list plus `@deepseek-ai/dsh-experimental-auto-review`; both rewrite to the current template on the next load, and any other list stays as it is. Web, Headless, and General settings stay without Auto review; fresh TUI sessions apply `auto` when Auto review is live and unconfigured ([TUI default Auto note](2026-12-13-tui-default-permission-auto.md)). Default-product isolation allows this optional bundle when the TUI template is its only shipped selection and every other mention is a TUI predecessor tuple.

Each prompt the person submits from the terminal stores `{ kind: 'user', rpcId }` with a new id. Auto review's existing check treats that id as a human instruction. A revised draft keeps a non-user source. Child creation prompts stay without `rpcId`.

## Alternatives considered

**Leave Auto review opt-in through `/plugins enable`.** The terminal can already switch the bundle on, but a stock profile after install never has the mode, and typed instructions still would not authorize medium-risk calls.

**Treat every `{ kind: 'user' }` source as a human instruction.** Headless and child-creation prompts use that source and must stay facts or direct-parent instructions.

## Consequences

- `/permission` on a stock TUI profile lists Auto review, and fresh TUI sessions select `auto` by default unless overridden by `DSH_PERMISSION_MODE`, `permission.defaultPreset`, or disabling Auto review ([TUI default Auto note](2026-12-13-tui-default-permission-auto.md)). Web and Headless future-session defaults still omit it.
- A stock profile that had added another bundle does not gain Auto review until its bundle list includes the package.
- A terminal prompt can authorize a medium-risk call. A prompt recorded before this id does not.

## Related decisions

- [Auto review](../../archived/feature/2026-08-28-auto-review.md) — authority, lifecycle, and the `rpcId` check.
- [Agent Teams on the TUI template](2026-10-22-tui-agent-teams.md) — the following optional bundle on the same template.
- [Optional bundles](../architecture/2026-09-21-experimental-capabilities-as-optional-bundles.md) — Web still switches the layer on from the Plugins page.
- [Default fresh TUI sessions to Auto permission](2026-12-13-tui-default-permission-auto.md) — defaults fresh TUI sessions to `auto` while keeping configured settings defaults free of Auto.
