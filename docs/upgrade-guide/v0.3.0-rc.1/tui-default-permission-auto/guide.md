---
description: "Fresh sessions in `dsh tui` now default to the `auto` permission preset when experimental Auto review is enabled and neither `DSH_PERMISSION_MODE` nor `permission.defaultPreset` is set."
kind: upgrade-guide
---

# `dsh tui` defaults fresh sessions to `auto` permission

English | [中文](guide.zh.md)

## Change

Previously, fresh sessions in `dsh tui` (`dsh --profile tui`), including initial startup, `/new`, and `/clear`, started in the `workspace-write` permission preset unless `DSH_PERMISSION_MODE` or `permission.defaultPreset` specified another preset. Selecting Auto review required switching per session with `/permission auto`.

Now, when `@deepseek-ai/dsh-experimental-auto-review` is enabled in the TUI profile and neither `DSH_PERMISSION_MODE` nor an explicit `permission.defaultPreset` is set, fresh TUI sessions start in `auto`. On backends that confine file reads (such as Apple's container runtime on macOS), `auto` keeps `workspace-write` containment; on backends without read confinement, `auto` selects `danger-full-access`. Before every native tool call and inner PTC tool call, Auto review evaluates the pending call with the current agent model and falls back to `ask` when denied. Resumed (`/resume`, `/sessions`), forked (`/fork`), and side (`/btw`) sessions keep their restored or inherited permissions, and disabling or removing Auto review falls back to `workspace-write`. Web, headless, SDK, and ACP profiles keep `workspace-write`, and `permission.defaultPreset` in settings and Web General Settings still accepts only configured presets (`read-only`, `workspace-write`, `danger-full-access`).

## Migration

1. To restore `workspace-write` as the persistent default for future TUI sessions while keeping `/permission auto` available, run `/settings permission defaultPreset workspace-write` inside `dsh tui` (or set `defaultPreset: workspace-write` under the `permission-presets` row in configuration).
2. To override the preset for a single launch without saving settings, run `DSH_PERMISSION_MODE=workspace-write dsh tui`.
3. To remove Auto review from the TUI profile completely, run `/plugins disable @deepseek-ai/dsh-experimental-auto-review` inside `dsh tui` (or add `disabled: true` on the `auto-review` row in your profile's `cordis.patch.yml`); fresh sessions revert to `workspace-write` and `/permission auto` is no longer registered.
4. Launch `dsh tui` and run `/status` (or press `Shift+Down` to focus the status bar): a stock profile reports `permission: auto`, whereas any override or disabled Auto review reports `permission: workspace-write`.
