---
description: "Credential recognition and display masking for user text, shared by the terminal and the browser: a linear scanner over published credential formats and the masked text it draws."
kind: "package-library"
---

# @deepseek-ai/dsh-util-credential-mask

English | [中文](README.zh.md)

## Summary

Callers can recognize credentials in user text by their published formats and draw them masked without importing a UI plugin. The masked text keeps line breaks and each provider prefix, and the input is never changed, so copy, export, and model requests keep the original text.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

### Mask text for display

`createCredentialMasker()` returns a `CredentialMasker` whose `mask(text)` returns the display form of `text`: a provider key keeps its first eight characters and replaces the rest with `MASK`, the password of an address that carries credentials is masked entirely, and a private key block keeps its first and last lines. The owner creates one masker and passes it to the code that draws text; each masker owns its scanner and keeps the last text it drew until it draws another.

```ts
import { createCredentialMasker } from '@deepseek-ai/dsh-util-credential-mask'

const masker = createCredentialMasker()
const sample = `sk-${'0123456789abcdef'.repeat(2)}`
// The first eight characters of the key stay readable; the rest mask.
const shown = masker.mask(`use ${sample} for the call`)
```

### Scan for credentials

To locate credential ranges without masking them, use `CredentialScanner` from [`dsh-util-text-secrets`](../text-secrets/README.md).

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`CredentialMasks` formats each range according to the kind reported by the scanner. Web and TUI use the same masking rules but keep separate scan state.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | `createCredentialMasker()`, `CredentialMasker`, and the package exports |
| [`src/credential-masks.ts`](src/credential-masks.ts) | Display forms of credential ranges, built from shared mark strings |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Utility package map](../README.md) — adjacent stateless helpers.
- [Client secret rule](../../client/ui-secret-mask/README.md) — the browser `secret` user-text rule that uses these masks.
- [Credential matching performance](../../../.agents/notes/archived/testing/2026-10-11-user-text-credential-matching.md) — the linear matcher and its time and allocation gates.

-----

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Recognition is format-based** — free-form passwords and `name=value` assignments without a published format stay plain.
- **The memo keeps one text** — a masker or scanner retains the last text it queried until a query for another text.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
