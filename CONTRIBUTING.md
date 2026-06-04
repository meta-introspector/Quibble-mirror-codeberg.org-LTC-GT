# Contributing to Quibble

Thank you for considering contributing to Quibble! This is a free/libre, end-to-end encrypted P2P communication platform project. We welcome all contributions so long as they comply with our [Code of Conduct](CODE_OF_CONDUCT.md).

**Please read this guide before opening issues or submitting pull requests.** It helps us all use each other's time as effectively as possible:

---

## Table of Contents

- [Code of Conduct](#code-of-conduct)
- [What We're Looking For](#what-were-looking-for)
- [What We're Not Looking For](#what-were-not-looking-for)
- [Ground Rules](#ground-rules)
- [Your First Contribution](#your-first-contribution)
- [Getting Started](#getting-started)
- [How to Report a Bug](#how-to-report-a-bug)
- [How to Suggest a Feature](#how-to-suggest-a-feature)
- [Pull Request Process](#pull-request-process)
- [Code Style & Conventions](#code-style--conventions)
- [Commit Messages](#commit-messages)
- [Testing](#testing)
- [Community](#community)

---

## Code of Conduct

This project follows a [Code of Conduct](CODE_OF_CONDUCT.md). By participating in Quibble as a project, you agree to abide by it. Violations can be reported to [gtltc@protonmail.com](mailto:gtltc@protonmail.com).

---

## What We're Looking For

*Quibble is pre-alpha.* The most valuable contributions right now are:

- **Security review** - the crypto model (identity, friend protocol, room encryption) benefits from scrutiny
- **Test coverage** - unit tests for `lib/` primitives and integration tests for server handlers
- **Documentation** - corrections, clarifications, examples
- **Bug fixes** - especially around P2P connectivity, writer-grant propagation, and WebRTC call signaling
- **Cross-platform fixes** - Linux/Windows/MacOS edge cases, especially in the desktop app
- **Accessibility and UI polish** - the client is TypeScript + Tailwind with no framework; improvements welcome

---

## What We're Not Looking For

- **New dependencies** unless clearly justified. The existing stack (Hyperswarm, Autobase, Corestore, libsodium) is already heavy. Adding more without strong reason will be declined.
- **Central-server features** - anything that routes messages or stores data through a server the user does not control is out of scope.
- **Framework rewrites** - the client is intentionally vanilla TypeScript. React/Vue/Svelte migrations will not be accepted.
- **Unasked-for refactors** - if you want to restructure a module, open an issue first to discuss it.
- **Support questions** as issues - if you need help running Quibble, open a Codeberg issues instead.

---

## Ground Rules

- **Do not break the trust model.** Quibble's value is that no central party can read messages or impersonate users. Changes that weaken the cryptographic guarantees or add plaintext data paths will be rejected.
- **Preserve cross-platform compatibility.** Every change must work on GNU/Linux, macOS, and Windows. Use `node:` prefix for built-in modules and avoid platform-specific shell idioms in scripts.
- **Write tests for non-trivial changes.** Bug fixes should come with a test that would have caught the bug. New features in `lib/` need unit tests.
- **One concern per PR.** A bug fix should not include a refactor. A new feature should not silently rewrite unrelated utilities. Keep scope tight.
- **Discuss major changes before coding.** Open an issue first for anything that touches the P2P protocol, identity model, room encryption, or Tauri integration. Getting alignment before writing code saves everyone time.
- **Respect the license.** Quibble is LGPL-3.0-or-later. All contributions must be GPL-compatible.

---

## Your First Contribution

New to the codebase? Good starting points:

- Issues tagged **`good first issue`** are scoped to require only a few lines of code and a test.
- Issues tagged **`help wanted`** are well-defined but need hands.
- The test suite (`pnpm test:lib`) is intentionally thin - adding coverage for existing `lib/` functions is a low-risk, high-value first contribution.

New to open source generally? These are friendly resources:
- [How to Contribute to an Open Source Project on GitHub](https://egghead.io/courses/how-to-contribute-to-an-open-source-project-on-github)
- [First Timers Only](https://www.firsttimersonly.com/)
- [Make a Pull Request](https://makeapullrequest.com/)

---

## Getting Started

### Prerequisites

- [Node.js](https://nodejs.org) >= 22
- [pnpm](https://pnpm.io) - `npm install -g pnpm`
- [Rust toolchain](https://rustup.rs) - (only needed for desktop app development)

**Linux (desktop app only):**
```bash
sudo apt install libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf
```

### Fork and set up

1. Fork the repository on Codeberg.
2. Clone your fork:
   ```bash
   git clone https://codeberg.org/LTC-GT/Quibble.git
   cd Quibble
   ```
3. Install dependencies and build:
   ```bash
   pnpm install
   pnpm run build:ts
   pnpm run build:css
   ```
4. Run the dev server:
   ```bash
   pnpm dev
   # Opens at http://localhost:3000
   ```
5. To test two peers locally:
   ```bash
   pnpm run dev:dual
   # client-a → http://127.0.0.1:3000
   # client-b → http://127.0.0.1:3001
   ```
   Use two separate browser profiles or normal + incognito.

### Small / obvious fixes

Typo corrections, comment clean-ups, formatting fixes, and documentation improvements do not need a prior issue. Submit the PR directly with a clear description.

---

## How to Report a Bug

> [!CAUTION]
> **Do not report security vulnerabilities as public issues.** See [SECURITY.md](SECURITY.md) and email [gtltc@protonmail.com](mailto:gtltc@protonmail.com) instead.

For non-security bugs, [open an issue on Codeberg](https://codeberg.org/LTC-GT/Quibble/issues) and include:

1. **Node.js version** (`node --version`)
2. **OS and architecture** (e.g. Ubuntu 24.04 aarch64, macOS 14 arm64, Windows 11 x64)
3. **Steps to reproduce** - be specific. "It crashed" is not enough. We need a recipe that reliably triggers the bug
4. **Expected behaviour** - what you thought should happen when you followed the steps
5. **Actual behaviour** - paste error messages verbatim, including the full stack trace if one exists
6. **Relevant env vars** - e.g. `QUIBBLE_UI_STORAGE`, `QUIBBLE_ICE_SERVERS_JSON` ***(not used by default, but if set could cause issues)***
7. **Whether the bug is reproducible with `pnpm run dev:dual`** (two local clients) - helps isolate P2P/backend issues from UI/frontend issues

---

## How to Suggest a Feature

Quibble is always open to new features that align with our core design principles. Before you start coding, please check that your idea fits within these guidelines:

- **No central servers.** Everything flows peer-to-peer and end-to-end encrypted.
- **User-controlled identity.** Identity is a keypair derived from a seed phrase the user owns - and thus can back up and restore, or delete entierly.
- **Libre software.** Every dependency must be free software and GPL-compatible. **ZERO** proprietary SDKs or services will be accepted.

If a feature aligns with these principles, [open an issue on Codeberg](https://codeberg.org/LTC-GT/Quibble/issues) describing:

- The problem you are trying to solve
- How you envision it working
- Any impact on the P2P protocol, identity model, or crypto layer
- Whether it requires new dependencies

Features that require a signaling server, a CDN, proprietary SDKs, or centralised discovery will not be accepted.

> [!IMPORTANT]
> You're welcome to fork part of Quibble to build integrations with other services, such as a Discord or Slack bridge. Just note that third-party integrations are outside the scope of what we support - you'll be responsible for maintaining it as Quibble evolves, and keeping it GPL-compatible.

---

## Pull Request Process

1. **Open an issue first** for anything beyond a small fix (say a `README.md` typo or fix). This avoids wasted effort if the direction is wrong, and will let maintainers provide feedback and guidance before you start coding.
2. **Branch from `main`:**
   ```bash
   git checkout -b fix/short-description
   ```
3. **Make your changes.** Run `pnpm run build:ts` frequently - TypeScript errors are CI failures.
4. **Run tests before pushing:**
   ```bash
   pnpm test
   ```
5. **Keep commits focused.** Each commit should be a single logical change.
6. **Open the PR** against `main` with:
   - A clear title (see [Commit Messages](#commit-messages) conventions)
   - A description explaining *why*, not just *what*
   - A note on how to test the change manually
7. **CI must pass.** The Woodpecker CI pipeline runs `pnpm test` and the desktop build test. Do not merge with a red CI.
8. **Address review feedback.** If a maintainer requests changes, push new commits - do not force-push over the PR branch while review is in progress.
9. **Squash or keep commits** at the maintainer's discretion before merge.

PRs that sit without response from the author for more than 30 days may be closed. They can always be re-opened.

> [!CAUTION]
> Do not tag an LLM as a co-author, ever. Your commit will be denied and subsequently deleted by our team. If you want to use an LLM to help write code, that's fine - but the commit must be authored by a human who takes responsibility for the content. For more information, see our [AI Policy](AI_POLICY.md).

---

## Code Style & Conventions

- **TypeScript strict mode** is on. No `any` without a comment explaining why. `any` is not something you should be using in TypeScript to begin with, so only keep it around for very specific edge cases where the type system can't express something - and even then, add a comment explaining why.
- **No new comments** explaining *what* code does - good names do that. Add a comment only when the *why* is non-obvious: a hidden constraint, a libsodium gotcha, a Hyperswarm edge case. We don't want to see comments like `// create a new Map` or `// check if the key exists` - the code should be clear enough on its own.
- **No unnecessary abstractions.** Three similar lines are better than a premature helper. Only abstract when there are at least three real callers.
- **No error swallowing** in new code without logging or re-throwing. The pattern `catch {}` is acceptable only in cleanup paths where the error is genuinely unrecoverable and unactionable.
- **Security-sensitive code** (`lib/identity.ts`, `lib/friend-protocol.ts`, `lib/room.ts` crypto paths) must be reviewed carefully. **Never, EVER log key material. And never transmit secret keys, those belong to the user.**
- **Plaintext system messages** (`add-writer`, `room-admin-set`, `room-owner-set`) must stay plaintext - they are read by the Autobase `apply` handler without the room encryption key. Do not encrypt them.
- **File layout:** server handlers live in `server/<domain>/handler.ts`. Pure P2P primitives live in `lib/`. Do not put server concerns in `lib/`.

---

## Commit Messages

Use [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/):

```
<type>(<scope>): <subject>

[optional body - explain the why, not the what]
```

**Types:** `feat`, `fix`, `docs`, `test`, `refactor`, `chore`, `perf`, `security`

**Scopes (examples):** `identity`, `room`, `friend-protocol`, `server`, `calls`, `file-transfer`, `desktop`, `ci`

**Rules:**
- Subject line ≤ 72 characters, lowercase, no trailing period
- Body only when the *why* isn't obvious from the diff
- Reference Codeberg issues (when possible) with things like `Fixes #123` or `Closes #123` in the body

**Examples of good commit messages:**

```
fix(room): prevent duplicate writer grants across reconnects

When a peer disconnects and reconnects rapidly the writer-sync channel
can fire twice before the grant cache is populated, causing addWriter()
to be called twice for the same key. Cache now checked before dispatch.

Fixes #42
```

```
feat(calls): relay ICE candidates via Autobase call-signal messages
```

```
docs(developer): add mermaid architecture diagrams
```

**Examples of bad commit messages:**

```
fixed a bug
```
- Too vague, no scope, no explanation of the fix

```
I made a thing and got it working in the codebase, so here is the commit message for that thing
```
- Too long, no structure, no scope, no explanation of the why

```
Your app sucks so I rewrote the whole thing in React and added a bunch of new dependencies so it can be used in my favorite framework, Electron
```
- This is not a commit message, it's a rant. 
- Also, both React and Electron are not allowed in Quibble.

---

## Testing

```bash
# All tests
pnpm test

# Library unit tests only (identity + messages)
pnpm test:lib

# Server typecheck test
pnpm test:server

# Desktop build smoke test (requires Rust toolchain)
pnpm test:desktop
```

**When to add tests:**

- Every bug fix - write a test that would have caught the bug before fixing it
- Every new function in `lib/` - unit test covering happy path and at least one error case
- New WebSocket message types - at minimum a typecheck test in `test/server/`

**Testing P2P behaviour** requires two nodes. Use `pnpm run dev:dual` and exercise the feature manually. Document the manual test steps in your PR description.

---

## Community

- **Issues & PRs:** [codeberg.org/gtltc/Quibble](https://codeberg.org/gtltc/Quibble)
- **Security reports:** [gtltc@protonmail.com](mailto:gtltc@protonmail.com) - private, responded to within 48 hours
- **Code of Conduct:** [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)

This is a small project maintained in spare time. Response times for issues and PRs may vary. Patience is appreciated.
