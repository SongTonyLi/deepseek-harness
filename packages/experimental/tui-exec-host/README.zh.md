---
description: "为终端会话选择执行主机和目录。"
kind: "package-bundle"
---

# @deepseek-ai/dsh-tui-exec-host

[English](README.md) | 中文

## 概述

使用 `/host` 选择会话支持的工具调用运行的位置。此实验性 bundle 发现具体 SSH 别名，默认由人选择主机。会话的本地工作目录不会改变。

## 目录

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

## Use this package

将 `@deepseek-ai/dsh-tui-exec-host` 添加到 TUI profile 的 `package.json` 中的 `dsh.profile.bundles`，然后启动该 profile。这是显式启用；随附的 TUI profile 不包含它。此 bundle 发现 `~/.ssh/config` 中的具体别名；连接和主机密钥要求见 [SSH provider](../exec-host-ssh/README.zh.md)。

输入 `/host` 查看当前选择和已注册的句柄。输入 `/host ssh-dev /absolute/directory`，使用列表中的句柄和该机器上现有的绝对目录；目录内部允许空格。命令建立连接时会显示简短的进度，不输出提供方日志，并且只在主机确认目录后才会改变选择。输入 `/host local` 返回本机；如果配置了不同的本地别名，请改用 `/host` 列出的别名。选择按会话保存，并在恢复和 fork 后保留。

选择会把所选机器设为会话唯一允许的主机，因此模型不会获得 `list_host` 或 `change_host`。只有输入命令的人选择主机。受支持的工具使用所选主机；其他依赖机器的工具会在那里失败。路由、沙箱和会话限制见[执行主机策略](../exec-host-policy/README.zh.md)。

## Understand the implementation

此 bundle 加载执行主机注册表、SSH 发现、执行主机策略和共享的人类命令。策略服务不联系任何主机，因此命令自行打开主机连接并检查目录，再通过该服务记录只含一台机器的允许主机列表和选择。

## Model Experience

### Human host selection

#### What the model sees

`/host` 命令本身及其结果不是模型消息。成功选择会记录 `workspace-root/change`；选择主机会改变执行目标和[执行主机策略](../exec-host-policy/README.zh.md#model-experience)所述的工作目录上下文。

#### Token effect

命令不添加模型可见的工具 schema。所选主机可能改变工作目录上下文。

#### KV Cache effect

更改所选主机或目录可能改变工作目录上下文，并使后续缓存上下文失效。

## Known Limitations and Deferred Work

- 选择操作开始后无法取消。在该操作结束前，同一会话会拒绝另一个选择。如果命令被中断或结果未知，重试前运行 `/host`；选择仍可能稍后提交。
- 使用过 worktree 的会话不能切换主机；请改为启动新会话。
- 此命令不支持包含空白字符的主机句柄，也不支持开头或结尾有空白字符的目录。
- SSH provider 的连接设置和远程工具限制适用。命令报告通用连接失败，不显示远程诊断信息。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
