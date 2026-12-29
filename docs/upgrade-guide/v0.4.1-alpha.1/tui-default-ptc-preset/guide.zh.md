---
kind: upgrade-guide
description: "全新 dsh tui 会话默认使用 Agent Mode（ptc）与按回复审查的 Auto 模式，关闭 safeCalls 并省略 temperature。"
---

# `dsh tui` 默认使用 Agent Mode（`ptc`）与按回复 Auto 审查

[English](guide.md) | 中文

## 变更

此前，全新 `dsh tui` 会话默认使用 `standard` 预设（直接暴露原生工具），并运行 fork 的逐调用 Auto 分类器（拒绝后询问用户）。

现在，全新 `dsh tui` 会话通过 [`presets/ptc.patch.yml`](../../../../packages/bundle/tui-app/presets/ptc.patch.yml) 默认使用 `ptc`（Agent Mode），在全局 TUI 工具组合（含 Agent Teams 工具）之上仅直接暴露 `run_code`，且不挂载 Computer Use。`standard` 与 `chat` 仍可通过 `/preset` 选择，恢复或分叉的会话保留所记录的预设。

在 `tui` 中，[`auto-review`](../../../../packages/experimental/auto-review/cordis.patch.yml) 使用上游按回复审查器，配置为 `safeCalls: false`（审查每次包含工具调用的回复）与 `temperature: 'provider-default'`（省略该参数）。拒绝会直接停止整次回复且不再询问；仅审查技术故障时询问有人值守的用户。在限制读取的后端上，Auto 保持 `workspace-write`；裁决的一次性审批授权仅用于其放行且下游监听器也返回 `allow` 的直接调用所触发的首次审批。手动切换到 `auto` 会打印非阻塞披露，说明审查模型、额外 token 开销与沙箱模式。最终轮次失败为已知错误码和 `HTTP_*` 状态附加终端下一步指引，并保持重试通知独立。

在原样 `dsh tui` 中依赖直接原生工具调用或逐调用 Auto 询问的终端用户与自动化脚本会受到影响。

## 迁移

1. 若新终端会话仍需直接调用原生工具，请在首轮前执行 `/preset standard`，或在 profile overlay 中将 `agent-preset-registry` 的 `config.default` 覆盖为 `standard`。
2. 若希望在 `tui` 中跳过只含安全调用的回复审查，请在 `auto-review` 行设置 `safeCalls: true`。若需显式温度，请将 `config.temperature` 设为 `[0, 2]` 内的有限数值。
3. 更新预期 `AUTO_REVIEW_DENIED` 会询问用户或预期全新 `dsh tui` 会话头仅为 `standard` 的脚本；检查 `snapshots/tui/` 中更新后的重放预期。
4. 启动全新 `dsh tui` 会话，确认 `/preset` 显示 `ptc` 生效、`/preset standard` 仍可选择，且 `/permission auto` 非阻塞地打印审查模型、token 开销与沙箱模式。
