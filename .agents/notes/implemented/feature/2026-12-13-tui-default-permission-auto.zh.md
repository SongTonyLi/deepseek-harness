# Agent Note: TUI 新会话默认启用 Auto 权限

Status: implemented

[English](2026-12-13-tui-default-permission-auto.md) | 中文

## Problem

原样 `dsh tui` 默认启用 `@deepseek-ai/dsh-experimental-auto-review`（[TUI Auto review 记录](2026-09-24-tui-auto-review.zh.md)），但由于 `dsh-base` 省略了 `permission.defaultPreset`，`PermissionPresetService` 会回退为 `DSH_PERMISSION_MODE ?? 'workspace-write'` 搭配 `ask`，导致新开的终端会话仍以 `workspace-write` 启动，用户不得不在每个新会话中手动执行 `/permission auto`。与此同时，Web、Headless、SDK、ACP 以及 `permission` 设置 schema（`permission.defaultPreset` 与 Web 通用设置）要求配置默认值仅限于 `read-only`、`workspace-write` 和 `danger-full-access`，不允许把 `auto` 作为受 schema 校验的 `defaultPreset`。

## Decision

- `@deepseek-ai/dsh-interaction-permission-presets` 在 `PermissionPresetService` 上暴露只读 getter `configuredDefaultPreset`，直接返回 `config.defaultPreset.get()`，不解析组合推断后备值（`DSH_PERMISSION_MODE ?? 'workspace-write'`）。
- 在 `@deepseek-ai/dsh-tui-app` 中，`sessionHost.create` 将 `freshSetup`（`seed === undefined`）与 `agentSetup`（带种子的 `/fork`、`/btw` 子会话及 `resume`）分离。在 Agent 发布触发 `pinInitialPermission` 之前，`applyTuiDefaultPermission(ctx, session)` 仅在同时满足四项条件时调用 `permissionPresets.set(session, AUTO_PRESET_ID)`：组合了 `permissionPresets`、`launchEnvironmentOf(ctx).get('DSH_PERMISSION_MODE')` 为 `undefined`、`permissionPresets.configuredDefaultPreset` 为 `undefined`，且 `'auto'` 存在于 `permissionPresets.names` 中。
- 初次启动以及 `/new`、`/clear` 均以 `seed === undefined` 调用 `sessionHost.create`，因此所有全新 TUI 会话遵循同一规则，而 `/resume`、`/fork` 与 `/btw` 会跳过 `freshSetup`。当停用或缺少 `@deepseek-ai/dsh-experimental-auto-review`，或设置了环境变量／配置覆盖时，`applyTuiDefaultPermission` 直接返回，`PermissionPresetService` 随后固定其配置或推断的默认值。

## Alternatives considered

**在 `PermissionPresetService` 的 config/settings `defaultPreset` schema 中允许 `auto`。** 由于 Web 与 Headless 共用 `dsh-base`，若把 `auto` 加入 `defaultPreset`，要么会使其进入仅应保留三个配置预设的 Web 通用设置，要么会在未安装或晚注册 `auto-review` 时导致启动失败。将 `defaultPreset` 保持为仅限配置预设，并由 `tui-app` 应用 `auto`，既守住 Web 通用设置的不变量，又能在停用 `auto-review` 时优雅回退。

**在 `auto-review` 内通过 `agent/created` 监听器自举设置 `auto`。** `auto-review` 内的监听器无法区分 TUI 与显式启用 Auto review 的 Web／Headless profile，也无法在不复制 profile 知识的前提下把 `freshSetup` 与带种子的 TUI 会话区分开。将该规则留在 `tui-app` 的 `freshSetup` 中可确保 profile 行为由 TUI 组合包自身拥有。

## Consequences

- 全新的 `dsh tui` 会话（首次启动、`/new`、`/clear`）会记录 `permission/preset: auto`，同时按后端选择 `autoSandbox`（限制读取时为 `workspace-write`，否则为 `danger-full-access`）与 `approval/policy: ask`；界面仅沿用既有的页脚 `permission auto` 分段，不追加额外的启动对话通知。
- 设置 `DSH_PERMISSION_MODE` 或 `/settings permission defaultPreset <preset>` 仍可无缝覆盖默认值，停用 `@deepseek-ai/dsh-experimental-auto-review` 时 TUI 新会话自动回退到 `workspace-write`。

## Related decisions

- [在 TUI profile 中随附 Auto review](2026-09-24-tui-auto-review.zh.md)——在随附 `tui` 模板中挂载 `@deepseek-ai/dsh-experimental-auto-review` 并为 TUI 用户消息附加 `rpcId`。
- [Auto review](../../archived/feature/2026-08-28-auto-review.md)——风险策略、准入生命周期与子会话继承。
- [User-approval 回退](../../archived/feature/2026-09-24-auto-review-user-approval-fallback.md)——reviewer 拒绝时回退为 `ask`。
