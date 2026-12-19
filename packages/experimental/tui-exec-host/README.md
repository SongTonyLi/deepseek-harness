---
description: "Choose the execution host and directory for a terminal Session."
kind: "package-bundle"
---

# @deepseek-ai/dsh-tui-exec-host

English | [中文](README.zh.md)

## Summary

Choose where a Session's supported tool calls run using `/host`. This experimental bundle discovers concrete SSH aliases and keeps host selection under human control by default. The Session's local working directory does not move.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

## Use this package

Add `@deepseek-ai/dsh-tui-exec-host` to `dsh.profile.bundles` in the TUI profile's `package.json`, then launch the profile. This is an explicit opt-in; the shipped TUI profile does not include it. The bundle discovers concrete aliases in `~/.ssh/config`; the [SSH provider](../exec-host-ssh/README.md) describes connection and host-key requirements.

Enter `/host` to see the current selection and registered handles. Enter `/host ssh-dev /absolute/directory` to use a listed handle and an existing absolute directory on that machine; spaces inside the directory are accepted. The command shows brief progress updates when it opens a connection, without printing provider logs, and changes the selection only after the host confirms the directory. Enter `/host local` to return to this machine; if the local alias is configured differently, use the alias listed by `/host` instead. Selection is per Session and persists across resume and fork.

A selection makes the chosen machine the Session's only allowed host, so the model is not offered `list_host` or `change_host`. Only the person issuing the command selects the host. Supported tools use the selected host; other machine-dependent tools fail there. See [execution host policy](../exec-host-policy/README.md) for routing, sandbox, and Session limitations.

## Understand the implementation

The bundle mounts the execution-host registry, SSH discovery, the execution-host policy, and a shared human command. The command opens the host's connection and checks the directory itself, because the policy service contacts no host, then records the one-machine allowed hosts and the selection through that service.

## Model Experience

### Human host selection

#### What the model sees

The `/host` command itself and its result are not model messages. A successful selection records `workspace-root/change`; host selection changes the execution target and the working-directory context described by [execution host policy](../exec-host-policy/README.md#model-experience).

#### Token effect

The command adds no model-facing tool schema. The selected host may change the working-directory context.

#### KV Cache effect

Changing the selected host or directory can change the working-directory context and invalidate subsequent cached context.

## Known Limitations and Deferred Work

- The selection operation cannot be cancelled once it starts. Another selection in the same Session is refused until it settles. If the command is interrupted or its outcome is uncertain, run `/host` before retrying; the selection may still commit later.
- A Session that has used a worktree cannot switch hosts; start a new Session instead.
- Host handles cannot contain whitespace, and directories with leading or trailing whitespace cannot be selected by this command.
- The SSH provider's connection setup and remote tool restrictions apply. The command reports a general connection failure rather than exposing remote diagnostics.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
