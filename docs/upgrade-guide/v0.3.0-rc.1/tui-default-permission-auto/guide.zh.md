---
description: "当启用实验性 Auto review 且未设置 `DSH_PERMISSION_MODE` 与 `permission.defaultPreset` 时，`dsh tui` 的新会话现在默认使用 `auto` 权限预设。"
kind: upgrade-guide
---

# `dsh tui` 新会话默认使用 `auto` 权限

[English](guide.md) | 中文

## 变更

此前，`dsh tui`（`dsh --profile tui`）中的全新会话——包括首次启动、`/new` 与 `/clear`——在未通过 `DSH_PERMISSION_MODE` 或 `permission.defaultPreset` 覆盖时，均以 `workspace-write` 权限预设启动，需要使用 `/permission auto` 按会话手动切换 Auto review。

现在，当 TUI profile 启用了 `@deepseek-ai/dsh-experimental-auto-review`，且未设置 `DSH_PERMISSION_MODE` 与显式的 `permission.defaultPreset` 时，全新的 TUI 会话默认以 `auto` 启动。在限制读取的后端（例如 macOS 上的 Apple container 运行时）上，`auto` 会保持 `workspace-write` 容器约束；在不限制读取的后端上，`auto` 会选用 `danger-full-access`。每次原生工具调用与内部 PTC 工具调用执行前，Auto review 都会使用当前 agent 模型评估该调用，并在拒绝时回退为 `ask` 请求确认。恢复（`/resume`、`/sessions`）、派生（`/fork`）与旁路（`/btw`）会话保持各自恢复或继承的权限；停用或移除 Auto review 时回退到 `workspace-write`。Web、headless、SDK 与 ACP profile 仍默认使用 `workspace-write`，设置中的 `permission.defaultPreset` 与 Web 通用设置也依然只接受配置预设（`read-only`、`workspace-write`、`danger-full-access`）。

## 迁移

1. 若希望保留 `/permission auto` 供手动切换，同时将后续 TUI 会话的持久默认值恢复为 `workspace-write`，请在 `dsh tui` 中运行 `/settings permission defaultPreset workspace-write`（或在配置的 `permission-presets` 行下设置 `defaultPreset: workspace-write`）。
2. 若只想单次启动临时覆盖默认值而不保存设置，请使用 `DSH_PERMISSION_MODE=workspace-write dsh tui`。
3. 若希望在 TUI profile 中彻底停用 Auto review，请在 `dsh tui` 中运行 `/plugins disable @deepseek-ai/dsh-experimental-auto-review`（或在 profile 的 `cordis.patch.yml` 中为 `auto-review` 行添加 `disabled: true`）；新会话将回到 `workspace-write`，且不再注册 `/permission auto`。
4. 启动 `dsh tui` 后运行 `/status`（或按 `Shift+Down` 聚焦状态栏）验证：默认配置下显示 `permission: auto`，应用上述任一覆盖或停用 Auto review 后显示 `permission: workspace-write`。
