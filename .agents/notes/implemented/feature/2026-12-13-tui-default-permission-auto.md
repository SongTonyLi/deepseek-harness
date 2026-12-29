# Agent Note: Default fresh TUI sessions to Auto permission

Status: implemented

English | [中文](2026-12-13-tui-default-permission-auto.zh.md)

## Problem

Stock `dsh tui` ships `@deepseek-ai/dsh-experimental-auto-review` enabled ([TUI Auto review note](2026-09-24-tui-auto-review.md)), yet fresh terminal sessions started in `workspace-write` because `dsh-base` omits `permission.defaultPreset` so `PermissionPresetService` falls back to `DSH_PERMISSION_MODE ?? 'workspace-write'` with `ask`. Users launching the interactive terminal had to run `/permission auto` in every new session. At the same time, Web, Headless, SDK, ACP, and the `permission` settings schema (`permission.defaultPreset` and Web General Settings) restrict configured defaults to `read-only`, `workspace-write`, and `danger-full-access`, and disallow `auto` as a schema-validated `defaultPreset`.

## Decision

- `@deepseek-ai/dsh-interaction-permission-presets` exposes a read-only getter `configuredDefaultPreset` on `PermissionPresetService` returning `config.defaultPreset.get()` without resolving the inferred composition fallback (`DSH_PERMISSION_MODE ?? 'workspace-write'`).
- In `@deepseek-ai/dsh-tui-app`, `sessionHost.create` splits `freshSetup` (`seed === undefined`) from `agentSetup` (seeded `/fork` and `/btw` children plus `resume`). Before Agent publication triggers `pinInitialPermission`, `applyTuiDefaultPermission(ctx, session)` sets `permissionPresets.set(session, AUTO_PRESET_ID)` only when all four conditions hold: `permissionPresets` is composed, `launchEnvironmentOf(ctx).get('DSH_PERMISSION_MODE')` is `undefined`, `permissionPresets.configuredDefaultPreset` is `undefined`, and `'auto'` is present in `permissionPresets.names`.
- Both initial startup and `/new` and `/clear` call `sessionHost.create` with `seed === undefined`, so all fresh TUI sessions follow the same rule while `/resume`, `/fork`, and `/btw` skip `freshSetup`. When `@deepseek-ai/dsh-experimental-auto-review` is disabled or absent, or when either env/config override is set, `applyTuiDefaultPermission` returns without writing and `PermissionPresetService` pins its configured/inferred default.

## Alternatives considered

**Allow `auto` in `PermissionPresetService` config/settings `defaultPreset` schema.** Because `dsh-base` is shared by Web and Headless, adding `auto` to `defaultPreset` would either expose Auto review in Web General Settings (which must keep the three configured presets only) or fail startup when `auto-review` is absent or loads later. Keeping `defaultPreset` restricted to configured presets and applying `auto` inside `tui-app` preserves Web General Settings invariants and graceful fallback when `auto-review` is disabled.

**Apply `auto` inside `auto-review` via an `agent/created` listener.** A listener in `auto-review` has no distinction between TUI and Web/Headless profiles that explicitly enable Auto review and cannot tell `freshSetup` apart from seeded TUI sessions without duplicating profile knowledge. Placing the rule in `tui-app`'s `freshSetup` keeps profile behavior owned by the TUI bundle.

## Consequences

- Fresh `dsh tui` sessions (`dsh tui`, `/new`, `/clear`) record `permission/preset: auto` along with `autoSandbox` (`workspace-write` when the backend confines reads, `danger-full-access` otherwise) and `approval/policy: ask`, with no extra startup transcript notice beyond the existing `permission auto` footer segment.
- Setting `DSH_PERMISSION_MODE` or `/settings permission defaultPreset <preset>` continues to take precedence cleanly, and disabling `@deepseek-ai/dsh-experimental-auto-review` reverts fresh TUI sessions to `workspace-write`.

## Related decisions

- [Ship Auto review on the TUI profile](2026-09-24-tui-auto-review.md) — ships `@deepseek-ai/dsh-experimental-auto-review` on the stock `tui` template and attaches `rpcId` to TUI user messages.
- [Auto review](../../archived/feature/2026-08-28-auto-review.md) — risk policy, admission lifecycle, and child inheritance.
- [User-approval fallback](../../archived/feature/2026-09-24-auto-review-user-approval-fallback.md) — `ask` fallback on reviewer denial.
