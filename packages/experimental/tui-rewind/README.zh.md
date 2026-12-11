---
description: "从空闲终端会话撤回一条已发送消息，并在另一个终端中打开其回溯子会话。"
kind: "package-bundle"
---

# @deepseek-ai/dsh-tui-rewind

[English](README.md) | 中文

## 概述

使用 `/rewind <message-id>`，从一条已发送消息之前的位置继续终端对话，并创建新会话。命令仅在接收 Agent 空闲时运行，报告子会话 ID 和归档结果，并打印在另一个终端中打开子会话的命令。此实验性 bundle 需要显式启用，不添加模型工具。

## 目录

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

将 bundle 安装到已初始化的 TUI profile：

```sh
dsh plugin --profile tui add @deepseek-ai/dsh-tui-rewind
```

补丁挂载 `WorkspaceRegistry`、现有的回溯 Host 服务和共享的人类命令。随附的 TUI profile 不包含此 bundle。使用 `dsh plugin --profile tui remove @deepseek-ai/dsh-tui-rewind` 删除它；已存储的回溯子会话和已归档源会话会保留。

对于不更改 profile 的临时源码检出启用，使用 `pnpm dsh --profile tui --patch packages/experimental/tui-rewind/cordis.patch.yml`。

在消息所属的会话中输入 `/rewind <message-id>`。命令会拒绝正在运行的接收 Agent，而不是归档其活动工作。成功时，它调用 `ctx.rewind.rewind({ sessionId, retractedUserMessageId })`，打印返回的子会话 ID，报告源会话归档是否已提交，并打印：

```text
Open a new terminal in the same Harness home and run: dsh --profile tui --resume <child-session-id>
```

使用临时覆盖层时，改用 `pnpm dsh --profile tui --patch packages/experimental/tui-rewind/cordis.patch.yml --resume <child-session-id>` 打开子会话。

命令不会将当前终端切换到子会话。在另一个终端中恢复子会话之前，先退出旧终端。现有的 `/sessions` 选择器列出未归档的回溯子会话，并排除已归档的源会话。源会话在归档中保留被撤回的消息及其后续事件。

fork 和 Workspace 附件失败会使源会话保持未归档。附件失败发生在子会话发布后，因此错误会指出该子会话及其恢复命令。归档失败也会返回子会话，但会警告源会话仍然可见。第一轮和其他服务拒绝保留其 Remote 错误代码和诊断信息。

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>实现细节 — 点击展开</summary>

[补丁](cordis.patch.yml)插入 `workspace`、`rewind` 和 `tui-rewind`。[`src/index.ts`](src/index.ts) 通过共享命令注册表注册 `/rewind`，检查接收 Agent 的 `idle` 状态，并调用 [`client-ui-rewind`](../client-ui-rewind/README.zh.md) 中的真实回溯服务。该服务负责前缀选择、继承队列取消、子会话发布、Workspace 附件和归档。适配器在卸载注册前等待已进入的命令结束，并且从不添加模型工具。

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [实验性软件包](../README.zh.md) — 发布和隔离策略。
- [Web 回溯](../client-ui-rewind/README.zh.md) — fork 语义和共享回溯服务。
- [Workspace](../../workspace/workspace/README.zh.md) — 持久化归档行为。
- [TUI 应用程序](../../bundle/tui-app/README.zh.md) — 会话恢复和选择器行为。

-----

<a id="model-experience"></a>
## Model Experience

### Human rewind command

#### What the model sees

斜杠命令及其结果不是模型消息。适配器仅通过 [`ctx.commands.register()`](src/index.ts) 注册，不使用模型工具注册表；回溯服务现有的 fork 和收件箱记录负责所有会话效果。

#### Token effect

命令不添加模型工具 schema 或提示词部分。

#### KV Cache effect

适配器不修改模型请求；fork 的历史决定子会话后续的缓存使用。

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Workspace 文件更改保留在磁盘上** — 回溯会话日志不会撤回撤回轮次中进行的文件编辑或外部副作用。
- **手动终端切换** — 没有 TUI 扩展切换当前视图或退出源会话；使用打印的恢复命令或 `/sessions` 打开子会话。
- **空闲检查只反映检查时刻** — 后台任务和外部副作用不是全局事务；回溯前检查其他活动。
- **子会话发布后的失败需要恢复** — Workspace 附件失败可能留下未附加的子会话，归档失败会使两个会话都保持可见。按照报告的子会话 ID 和归档警告处理，不要假设已回滚。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

Host 集成测试命令为 `pnpm exec vitest run packages/experimental/tui-rewind/tests/loader-composition.spec.ts`。TUI 归档显示仍由共享 `/sessions` 实现负责；此适配器不需要直接注册 TUI。

</details>
