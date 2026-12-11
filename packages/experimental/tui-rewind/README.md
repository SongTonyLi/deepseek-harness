---
description: "Retract a sent message from an idle terminal Session and open its rewind child in another terminal."
kind: "package-bundle"
---

# @deepseek-ai/dsh-tui-rewind

English | [中文](README.zh.md)

## Summary

Use `/rewind <message-id>` to continue a terminal conversation from before one sent message in a new Session. The command runs only while its receiving Agent is idle, reports the child Session id and archive outcome, and prints the command for opening the child in another terminal. This experimental bundle is opt-in and adds no model tool.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Install the bundle into an initialized TUI profile:

```sh
dsh plugin --profile tui add @deepseek-ai/dsh-tui-rewind
```

The patch mounts `WorkspaceRegistry`, the existing rewind Host service, and the shared human command. The shipped TUI profile does not include the bundle. Remove it with `dsh plugin --profile tui remove @deepseek-ai/dsh-tui-rewind`; stored rewind children and archived sources remain.

For a temporary source-checkout opt-in without changing the profile, use `pnpm dsh --profile tui --patch packages/experimental/tui-rewind/cordis.patch.yml`.

Enter `/rewind <message-id>` in the Session that owns the message. The command refuses a running receiving Agent rather than archiving its active work. On success it calls `ctx.rewind.rewind({ sessionId, retractedUserMessageId })`, prints the returned child Session id, reports whether the source archive committed, and prints:

```text
Open a new terminal in the same Harness home and run: dsh --profile tui --resume <child-session-id>
```

When using the temporary overlay, open the child with `pnpm dsh --profile tui --patch packages/experimental/tui-rewind/cordis.patch.yml --resume <child-session-id>` instead.

The command does not switch the current terminal to the child. Quit the old terminal before resuming the child elsewhere. The existing `/sessions` picker lists the unarchived rewind child and excludes the archived source. The source keeps the retracted message and later events in the archive.

Fork and Workspace-attachment failures leave the source unarchived. Attachment failure occurs after the child is published, so the error names that child and its resume command. Archive failure also returns the child, but warns that the source remains visible. First-Turn and other service refusals retain their Remote error code and diagnostic.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The [patch](cordis.patch.yml) inserts `workspace`, `rewind`, and `tui-rewind`. [`src/index.ts`](src/index.ts) registers `/rewind` through the shared command registry, checks the receiving Agent's `idle` status, and invokes the real rewind service from [`client-ui-rewind`](../client-ui-rewind/README.md). That service owns prefix selection, inherited queue cancellation, child publication, Workspace attachment, and archival. The adapter drains entered commands before unloading the registration and never adds a model-facing tool.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Experimental packages](../README.md) — publication and isolation policy.
- [Web rewind](../client-ui-rewind/README.md) — fork semantics and the shared rewind service.
- [Workspace](../../workspace/workspace/README.md) — durable archive behavior.
- [TUI application](../../bundle/tui-app/README.md) — Session resume and picker behavior.

-----

<a id="model-experience"></a>
## Model Experience

### Human rewind command

#### What the model sees

The slash command and its result are not model messages. The adapter registers only through [`ctx.commands.register()`](src/index.ts), not the model tool registry; the rewind service's existing fork and inbox records own any Session effects.

#### Token effect

The command adds no model-facing tool schema or prompt section.

#### KV Cache effect

The adapter does not modify model requests; the forked history determines the child's later cache use.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Workspace file changes stay on disk** — rewinding the Session log does not revert filesystem edits or external side effects made during retracted Turns.
- **Manual terminal handoff** — no TUI extension switches the current view or exits the source Session; open the child with the printed resume command or `/sessions`.
- **Idle admission is a point-in-time check** — background jobs and external side effects are not a global transaction; inspect other activity before rewinding.
- **Published-child failures need recovery** — a Workspace-attachment failure can leave an unattached child, and an archive failure leaves both Sessions visible. Follow the reported child id and archive warning rather than assuming rollback.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The host integration command is `pnpm exec vitest run packages/experimental/tui-rewind/tests/loader-composition.spec.ts`. TUI archive presentation remains in the shared `/sessions` implementation; no direct TUI registration is required by this adapter.

</details>
