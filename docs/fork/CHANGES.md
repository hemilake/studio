# Patches carried by this fork

One entry per customization, newest first. Keep the file list accurate: it is the conflict checklist for upstream merges.

## Editing the first message of a Claude chat keeps the answer in the chat

- **Since:** 2026-12-26.
- **Branch:** `feat/mobile-app`. Fork-only. An older bug, also in the browser.
- **Why:** editing the first message starts a Claude session with nothing to resume. The server took its new session id for that of another chat, so the answer went to a loose session in the list and the edited chat stayed without one.
- **What:** a run that starts over says so (`startsOver`), and the chat takes the id of the session it gets.
- **Files:** `server/modules/websocket/services/{chat-run-registry,chat-websocket}.service.ts`, `server/modules/providers/list/claude/claude-runtime.provider.js`, `server/modules/websocket/tests/{chat-edit-send,chat-run-registry}.test.ts`.
- **Verified:** unit tests for both sides, and end to end on an isolated Studio: first message edited, answer in the same chat, no loose session.

## An API for the iPhone app

- **Since:** 2026-12-26.
- **Branch:** `feat/mobile-app`. Fork-only.
- **Why:** the owner wants to follow their chats from an iPhone with a native app, sign a lost phone out, and hear when a reply is ready. The browser's API assumes a browser: it sends whole transcripts (single tool results of 60 KB), needs an open socket to send, and has one kind of session.
- **What:** a `mobile` module under `/api/mobile`: pairing with a one-time code, a token per device that can be revoked, light chats and transcripts limited to the Chat workspace, sending over REST with retries that never send twice, permission answers, search and Apple push notifications. Settings gains an iPhone tab with the QR and the paired devices. See `docs/fork/mobile.md`.
- **Files:** `server/modules/mobile/`, `server/modules/database/repositories/mobile-devices.db.ts`, `src/modules/settings/{qrCode.ts,tabs/MobileSettingsTab.tsx,tests/mobileSettingsTab.test.tsx}`, `docs/fork/mobile.md`. Patches: `server/index.ts` (mount, start, stop), `server/modules/auth/auth.middleware.ts` (device tokens), `server/modules/database/{index.ts,schema.ts,migrations.ts,repositories/sessions.db.ts}` (table, `getConversationsPage`), `server/modules/websocket/{index.ts,services/chat-run-registry.service.ts}` (`observe`), `server/modules/websocket/services/{device-sockets,websocket-server}.service.ts` (a phone signed out loses its sockets), `server/modules/providers/{index.ts,services/session-conversations-search.service.ts}` (`projectPath`), `server/modules/scheduled-messages/index.ts` (export), `src/modules/settings/{Settings.tsx,SettingsSidebar.tsx,hooks/useSettingsController.ts}`, `src/shared/{api,types}.ts`, `src/modules/i18n/locales/{en,es}/settings.json`.
- **Verified:** module tests and one over the real router and database. End to end on an isolated Studio: pairing, a new chat, a Bash turn, a permission and a question answered over REST, with live and stored message ids matching. The QR encoder was decoded with an independent reader for every length from 1 to 213 bytes. Not verified: delivery through Apple, which needs a key.

## Private chats: a button that keeps a chat out of Hemilake

- **Since:** 2026-12-22.
- **Branch:** `main`. Fork-only.
- **Why:** the owner wants some conversations that Hemilake neither records nor reads later from their transcripts.
- **What:** a button at the top right of a new chat, with Claude and Codex. See `docs/fork/private-chats.md`.
- **Files:** `server/modules/providers/list/claude/{claude-private-profile.service.ts,claude-runtime.provider.js,claude-session-synchronizer.provider.ts}`, `server/modules/providers/list/codex/{codex-private-mode.ts,codex-runtime.provider.ts}`, `server/modules/providers/{index.ts,provider.routes.ts}`, `server/modules/providers/services/{provider-capabilities,provider-models,sessions,sessions-watcher}.service.ts`, `server/modules/database/{schema.ts,migrations.ts,repositories/sessions.db.ts}`, `server/modules/websocket/services/{chat-websocket,session-upsert-broadcast}.service.ts`, `server/modules/projects/services/projects-with-sessions-fetch.service.ts`, `src/modules/chat/{PrivateModeButton.tsx,ChatInterface.tsx}`, `src/modules/chat/hooks/{useChatComposerState,useChatProviderState}.ts`, `src/modules/project-workspace/{WorkspaceHeader.tsx,WorkspaceMain.tsx,hooks/useProjectsState.ts}`, `src/shared/{api,types}.ts`, `server/shared/types.ts`, `src/modules/i18n/locales/{en,es}/chat.json`.

## Standalone installer: updating no longer fails with "Bootstrap failed: 5"

- **Since:** 2026-11-26.
- **Branch:** `main`. Fork-only.
- **Why:** running `install-standalone.sh` again to update a Studio already running on a Mac failed with `Bootstrap failed: 5: Input/output error`: `launchctl bootout` returns before the LaunchAgent is gone, and the `bootstrap` right after it hits the one still unloading. A first install never saw it.
- **What:** after `bootout` the installer waits (up to 20 s) until `launchctl print` no longer finds the service, and retries `bootstrap` up to five times, stopping the service again between tries.
- **Files:** `scripts/fork/install-standalone.sh`, `docs/fork/CHANGES.md`.
- **Verified:** on macOS (the M2) with a `launchctl` stand-in whose service lingers two `print`s and whose first `bootstrap` fails with error 5: the installer waited, retried and Studio answered.

## Connect your Hemilake clears servers that hide the plugin's

- **Since:** 2026-11-26.
- **Branch:** `main`. Fork-only.
- **Why:** Claude Code drops a plugin's MCP server when a server configured by hand has the same URL. An owner with a `hemilake-cloud` user server for their lake got "No MCP server named \"plugin:hemilake:hemilake\". Configured servers: hemilake-cloud" at sign-in, and the plugin's hooks could never reach the lake.
- **What:** connecting removes every user-scope or local-scope (per project) MCP server whose URL is on the lake's origin, whatever its name, and lists it in `replaced`; servers for other addresses stay. Status reports them as `lake.duplicates`, and the panel's Sign in connects again first when there are any. `runClaude` takes a `cwd` for local-scope removals and drops an empty `CLAUDE_CONFIG_DIR`, with which Claude Code writes its configuration into the working directory.
- **Files:** `server/modules/hemilake-setup/hemilake-setup.service.ts`, `server/modules/hemilake-setup/tests/hemilake-setup.service.test.ts`, `src/modules/hemilake-setup/{HemilakeLakePanel.tsx,useHemilakeSetup.ts}`, `src/modules/i18n/locales/{en,es}/auth.json`, `docs/fork/CHANGES.md`.
- **Verified:** server tests (14), client tests. End to end on a clean HOME with a `hemilake-cloud` user server for `pablo3.cloud.hemilake.app`: before, `claude mcp login plugin:hemilake:hemilake` failed with that message; after Connect, `hemilake-cloud` was gone, `plugin:hemilake:hemilake` listed, and its OAuth sign-in started.

## Onboarding agent cards say their state in plain words

- **Since:** 2026-11-25.
- **Branch:** `main`. Fork-only.
- **Why:** the cards showed each CLI's own message in English ("Claude CLI is not authenticated. Run claude /login or configure ANTHROPIC_API_KEY."), which tells someone with no technical background nothing, in any language.
- **What:** a card says "Not installed on this computer", "Not connected", or who is signed in, from the catalogue; the CLI's message moves to the tooltip. The client keeps the server's `installed` flag in `ProviderAuthStatus`.
- **Files:** `src/modules/onboarding/AgentConnectionCard.tsx`, `src/modules/provider-auth/hooks/useProviderAuthStatus.ts`, `src/shared/types.ts`, `src/modules/i18n/locales/{en,es}/auth.json`, `docs/fork/CHANGES.md`.

## First run in the owner's language, and the sign-in and onboarding in Spanish

- **Since:** 2026-11-25.
- **Branch:** `main`. Fork-only for now.
- **Why:** a standalone Studio's first screens (account, git, agents) are what someone with no technical background meets first, and they were in English for everyone: Studio started in English until a language was picked in Settings, and the Spanish catalogue had no onboarding, registration hints or auth errors, so even a Spanish Studio showed those in English.
- **What:** `getSavedLanguage` falls back to the first of the browser's languages Studio has (`es-ES` -> `es`) before English; a language picked in Settings still wins. `es/auth.json` gains `onboarding`, `errors`, the registration description, placeholders, hint and errors, and the password show/hide labels.
- **Files:** `src/modules/i18n/config.ts`, `src/modules/i18n/locales/es/auth.json`, `docs/fork/CHANGES.md`.

## Standalone setup: Connect your Hemilake installs the Hemilake plugin

- **Since:** 2026-11-25.
- **Branch:** `main`. Fork-only, on top of the standalone first-run setup below.
- **Why:** connecting the lake as a plain MCP server gave a standalone Studio the lake's tools and nothing else: no recall before each prompt, no session memory, no skills (writing, visualize, documents, the channel skills).
- **What:** `POST /api/hemilake-setup/lake` now downloads the Hemilake plugin's directory build (`https://hemilake.com/stable/hemilake-plugin.zip`, checked against the `.sha256` next to it; `CLOUDCLI_HEMILAKE_PLUGIN_URL` overrides it), unpacks it into the local marketplace `~/.cloudcli/hemilake-marketplace` (`hemilake-studio`) with its `.mcp.json` pointed at the owner's lake, and installs `hemilake@hemilake-studio` into Claude Code (`claude plugin marketplace add|update`, `claude plugin install`). The plugin loads in place, so connecting again replaces the folder and updates it. Its server is `plugin:hemilake:hemilake`, which the plugin's `mcp_tool` hooks and skills name; the sign-in is `claude mcp login plugin:hemilake:hemilake`. Any other enabled `hemilake@*` plugin (`hemi client`'s, whose bridge points at a lake on this computer) is disabled, because two plugins named `hemilake` do not load together and Claude Code prefers the other; the panel says which. A plain `hemilake` server that 1.37.3-hemilake.13 added for the same lake is removed. Status reports `plugin: false` for such a lake, and the panel asks to connect again.
- **Files:** `server/modules/hemilake-setup/hemilake-setup.service.ts`, `server/modules/hemilake-setup/tests/hemilake-setup.service.test.ts`, `src/modules/hemilake-setup/{useHemilakeSetup.ts,HemilakeLakePanel.tsx,tests/hemilakeSetupPanels.test.tsx}`, `src/modules/i18n/locales/{en,es}/auth.json`, `docs/fork/hemilake-bundle.md`, `docs/fork/CHANGES.md`.
- **Verified:** server tests (12) and client tests (4). End to end on a clean `HOME`: Connect for `pablo3.cloud.hemilake.app` left the marketplace with the plugin's skills and hooks and `.mcp.json` on that lake, `claude plugin list` showed `hemilake@hemilake-studio` read from it, `claude mcp list` showed `plugin:hemilake:hemilake` needing authentication, and the terminal opened its OAuth authorization. Through the Agent SDK (Studio's path) the plugin's skills load, its hooks fire, and its server reports `needs-auth` until signed in. Not verified: a full passkey sign-in and recall on a real prompt.

## Standalone first-run setup: Claude Code, its model connection and the owner's Hemilake

- **Since:** 2026-11-25.
- **Branch:** `main`. Fork-only. Off inside the console (`CLOUDCLI_EMBED_ONLY=1` on the server, embed mode in the client): there hemi owns Claude Code's configuration (`hemi studio credentials`) and the lake connection.
- **Why:** Studio can now be installed on its own, from the release archive, on a computer with no hemi (an owner whose lake is in Hemilake Cloud). Such a Studio had no Claude Code (the archive carries none), no way to use an Anthropic API key or a LiteLLM gateway short of editing Claude Code's settings by hand, and no way to reach the owner's lake.
- **What:**
  - `server/modules/hemilake-setup/` serves `/api/hemilake-setup`: `GET /status` (Claude Code installed, how it connects, the lake's MCP address and its sign-in state from `claude mcp get hemilake`), `POST /claude-connection` (account, API key or gateway; the key and the gateway go into the `env` of Claude Code's user `settings.json`, mode 600, after one models listing that refuses a wrong key before it is saved) and `POST /lake` (an address becomes the lake's MCP address, checked against its `/.well-known/oauth-protected-resource`, then `claude mcp add --transport http --scope user hemilake`). The lake's OAuth sign-in is `claude mcp login hemilake`, run in Studio's terminal: Claude Code keeps the token, Studio never sees it.
  - The onboarding's agents step gets `ClaudeConnectionPanel` (install Claude Code with Anthropic's installer when it is missing; Claude account, API key or LiteLLM / gateway), and a third step, "Connect your Hemilake", gets `HemilakeLakePanel`. Settings › Agents › Claude shows both again.
  - `ProviderLoginModal` takes a `title` for custom commands.
  - `claude-auth.provider.ts`: Claude Code counts as installed only when `claude --version` runs (`spawn.sync` reports a missing binary in `error` instead of throwing, so every machine read as having it), and on macOS a login kept in the Keychain (`Claude Code-credentials`, only its presence is checked) counts as signed in.
  - `scripts/fork/install-standalone.sh`: one-line install and update from the latest release (sha256 checked), as a LaunchAgent on macOS or a systemd user unit on Linux, on 127.0.0.1:8197; `--uninstall` keeps `~/.cloudcli`. See `docs/fork/hemilake-bundle.md`.
- **Files:** `server/modules/hemilake-setup/` (new: `index.ts`, `hemilake-setup.{routes,service}.ts`, `tests/`), `server/index.ts`, `server/modules/providers/list/claude/claude-auth.provider.ts`, `src/modules/hemilake-setup/` (new: `index.ts`, `useHemilakeSetup.ts`, `ClaudeConnectionPanel.tsx`, `HemilakeLakePanel.tsx`, `tests/`), `src/modules/onboarding/{Onboarding,AgentConnectionsStep,OnboardingStepProgress}.tsx`, `src/modules/provider-auth/ProviderLoginModal.tsx`, `src/modules/settings/tabs/agents-settings/sections/content/AccountContent.tsx`, `src/shared/api.ts`, `src/modules/i18n/locales/{en,es}/auth.json`, `scripts/fork/install-standalone.sh` (new), `docs/fork/hemilake-bundle.md`, `docs/fork/CHANGES.md`.
- **Verified:** typecheck, lint (no new errors), vitest (529 pass, 4 new), the server suite (9 new pass; the failures are the 6 already on `main` plus the intermittent agent routes file). End to end on a clean `HOME` with no `claude` on `PATH`: the onboarding installed Claude Code, refused a wrong gateway key (401), saved LiteLLM's address and key and a `claude -p` through it answered, refused `example.org` as a lake, added `pablo3.cloud.hemilake.app` and opened its OAuth authorization in the terminal. The installer ran on Linux (unpack only) and on macOS 15.7 (archive, plist that `plutil -lint` accepts, Studio answering).

## Auto-archive projects of automated runs

- **Since:** 2026-11-13.
- **Branch:** `feat/auto-archive-project-paths`. Could go upstream: it is opt-in and changes nothing while the variable is unset.
- **Why:** on think every issue of the agent pipeline runs `claude -p` in a worktree of its own, so each one became a new active project. The sidebar reached 1,163 projects and Studio walked all of them at every load. Archiving them by hand did not last: indexing a session from disk calls `createProjectPath`, which reactivates an archived project, so the next run of an agent brought its project back.
- **What:**
  - `CLOUDCLI_AUTO_ARCHIVE_PROJECT_PATHS` holds comma- or newline-separated globs (`~` is the home directory, `*` stays inside a segment, `**` crosses segments, a trailing `/**` also matches the directory). The matcher is `server/shared/project-auto-archive.ts`.
  - `sessionsDb.createSession` (sessions indexed from disk) registers a matching path with `projectsDb.ensureAutoArchivedProjectPath`: a new row is created archived and an existing row is left alone. So agent activity never reopens the project, and a project the user reopened from the UI stays open. Other archived projects still come back with new activity, as upstream does. Chats started from the UI (`createAppSession`, forks) are unchanged.
  - `session_upserted` is no longer sent for a session whose project is archived, so the live sidebar matches the project list, which already leaves archived projects out.
- **Files:** `server/shared/project-auto-archive.ts` (new), `server/shared/tests/project-auto-archive.test.ts` (new), `server/modules/database/repositories/{projects.db.ts,sessions.db.ts}`, `server/modules/database/tests/projects-auto-archive.integration.test.ts` (new), `server/modules/websocket/services/session-upsert-broadcast.service.ts`, `server/modules/websocket/tests/session-upsert-broadcast.test.ts`, `.oxlintrc.json`, `docs/fork/CHANGES.md`.
- **Verified:** typecheck, lint (no errors), the new tests (4 matcher, 5 database, 1 broadcast) and the server suite: 588 of 594 pass. The 5 failures are the same as on `main` (the Antigravity path test and four `resolveClaudeCodeExecutablePath` tests that read this shell's environment).

## Codex's files under CODEX_HOME

- **Since:** 2026-10-27.
- **Branch:** `feat/codex-home`. Could go upstream: it is a plain bug for anyone who sets `CODEX_HOME`.
- **Why:** hemi now runs Studio's Codex with a `CODEX_HOME` of its own (`$HEMI_HOME/studio/codex`), as it runs Claude Code with its own `CLAUDE_CONFIG_DIR`, and puts the Hemilake plugin there (ADR-047's amendment of 2026-10-27 in the Hemilake repository). Codex itself honours the variable, but Studio read Codex's files from `~/.codex` directly: with the home elsewhere it would list no Codex conversations, report Codex as signed out and edit the wrong config.toml.
- **What:**
  - `getCodexHomeDirectory()` in `server/shared/utils.ts`: `CODEX_HOME` when set, else `~/.codex`, the same rule as `defaultCodexHome()` of the accounts registry.
  - Every reader goes through it: the sessions watcher and synchronizer (`sessions/`, `session_index.jsonl`), token usage, skills (`skills/`, `skills/.system`), the user-scoped MCP servers and the active model (`config.toml`), and the sign-in check (`auth.json`).
  - Project-level `.codex/` folders inside workspaces are unchanged. With `CODEX_HOME` unset nothing changes.
  - An extra Codex account gets the hook trust the default home has. Its `hooks.json` and `config.toml` are links to the default home's, but Codex keys trust by the path of the file that declares a hook, so a hook trusted in the default home did not run on another account. `codexAppServer.mirrorHookTrust()` lists the hooks in the default home and, in the same `codex app-server` exchange, writes each user hook's key under every account's path to match it (`accountTrustEdits()`): the hash Codex reports when the default home trusts the hook, `enabled = false` when it is turned off there, and no entry when it is not trusted, so a hook the owner revokes stops on every account. Project, managed and system hooks are left alone. The accounts service runs it when an account is created, at a new sign-in, and before a turn on that account when the default home's `hooks.json` or `config.toml` changed since the last success; one at a time per account, and a turn waits for it at most 5 s. A failure is logged and retried at the next turn.
- **Files:** `server/shared/utils.ts`, `server/shared/tests/codex-home.test.ts` (new), `server/modules/providers/list/codex/codex-app-server.client.ts`, `server/modules/providers/list/codex/accounts/codex-accounts.service.ts`, `server/modules/providers/tests/codex-accounts-trust.test.ts` (new), `server/modules/providers/tests/codex-home-process.test.ts` (new), `server/modules/providers/list/codex/{codex-auth,codex-mcp,codex-models,codex-session-synchronizer,codex-skills}.provider.ts`, `server/modules/providers/services/{sessions-watcher,provider-token-usage}.service.ts`, `server/modules/providers/tests/mcp.test.ts`, `docs/fork/hemilake-bundle.md`.
- **Verified:** typecheck, lint, the Codex tests (33) and the trust tests (5, one against the `codex app-server` this package depends on: the account starts `untrusted`, is `trusted` after the mirror and `untrusted` again once the default home revokes it), a process-level test with `CODEX_HOME` set before the modules load (sign-in, active model, skills), and the server suite, whose failures are the same as on `main` (six tests that read this shell's `CLAUDE_CLI_PATH` and agent paths, and the agent routes file).

## Several Codex accounts, picked by usage

- **Since:** 2026-10-26.
- **Branch:** `feat/codex-multi-account`. Fork-only: upstream has no notion of a second Codex login.
- **Why:** Pablo wanted to add more than one Codex subscription and have Studio spread work across them by how much each has left.
- **What:**
  - Each extra account is its own `CODEX_HOME` under `~/.cloudcli/codex-accounts/<id>/` (or `$CLOUDCLI_CODEX_ACCOUNTS_DIR`). It holds its own `auth.json`, `cache`, `models_cache.json`, logs and control socket; everything else is a symlink into `~/.codex`, so sessions, config, skills, hooks and thread databases stay shared and a session started on one account resumes on another. Checked with codex-cli 0.153.4: a thread started in `~/.codex` resumes from such a home, and SQLite follows the symlinked databases without a stray WAL. Links are re-synced before each turn, so files a Codex upgrade adds get linked too.
  - `accounts.json` in that directory is the registry: accounts in priority order, `mode` (`backup` or `round_robin`), `primaryAccountId`, `minHeadroomPercent`, optional `planWeights`, and `roundRobinCursor`. The default `~/.codex` is always account `default`. The Codex Usage plugin (hemilake/studio-plugin-codex-usage) reads the same file, so its shape is a contract.
  - Usage comes from `codex app-server` (`account/read` and `account/rateLimits/read`) run with the account's `CODEX_HOME`. Reads are cached; before a turn, entries older than 2 minutes are re-read, waiting at most 4 s.
  - The selector (`codex-accounts.selector.ts`, pure) keeps a session on its account while it has room. Otherwise backup mode tries the primary and then the list in order, and round robin takes the next account after the cursor. "Room" is the free percent of the tightest window times a plan weight relative to Plus (Pro 6, Go 0.5, Free 0.25, unknown 1), compared with `minHeadroomPercent` times an effort factor (high 2, xhigh 3). With nobody qualifying, the account with the most weighted room runs the turn so the user sees Codex's own message.
  - The session → account mapping is the new `codex_session_accounts` table.
  - A turn that fails on a usage limit before doing any work is re-run on the next account (resuming the same thread) and the client gets a status line saying so. The failed account counts as empty until a read at least a minute later shows room. The re-run can leave the user message twice in the Codex transcript.
  - With only the default account nothing changes: no usage reads, and Codex runs with the server's own environment.
  - Settings > Agents > Codex > Account gets a "Codex accounts" card: add (opens the login shell with `CODEX_HOME` set, device auth first and browser login as fallback), sign in again, rename, reorder, enable/disable, remove, make primary, mode, minimum room, and per-window usage bars.
- **Files:** `server/modules/providers/list/codex/accounts/` (new: `codex-accounts.types.ts`, `.registry.ts`, `.selector.ts`, `.usage.ts`, `.service.ts`), `server/modules/providers/list/codex/codex-app-server.client.ts`, `server/modules/providers/list/codex/codex-runtime.provider.ts`, `server/modules/providers/provider.routes.ts`, `server/modules/database/{schema.ts,migrations.ts,index.ts}`, `server/modules/database/repositories/codex-session-accounts.db.ts` (new), `server/modules/providers/tests/codex-accounts-{selector,registry,usage,runtime}.test.ts` (new), `server/modules/providers/tests/codex-runtime.test.ts`, `src/modules/settings/tabs/agents-settings/sections/content/{CodexAccountsSection.tsx (new),AccountContent.tsx}`, `src/modules/i18n/locales/{en,es}/settings.json`, `docs/fork/CHANGES.md`.

## Reload through the proxy login when it expires

- **Since:** 2026-10-20.
- **Branch:** `main`. Could go upstream: nothing in it is specific to Cloudflare beyond the redirect.
- **Why:** `cloudcli.almansa.dev` sits behind Cloudflare Access. When its cookie expires, Access answers every request with a redirect to its login page. After the first load the app only makes fetches and websocket upgrades, which cannot follow that redirect, so Studio looked broken until Pablo reloaded by hand.
- **What:** `checkEdgeSession` (in `src/shared/edgeSession.ts`) asks `/health` with `redirect: 'manual'`. Studio answers that route without a token, so an opaque redirect can only come from the proxy, and then the page reloads and the browser signs in again (Access redirects to Google on its own). It runs when a fetch fails with a TypeError, when the chat websocket closes, when the tab comes back to the foreground and when the network returns. Concurrent checks share one probe, checks are at least 15 s apart, the page reloads at most once a minute (sessionStorage) and never inside a frame, where the login page cannot render. Without a proxy the probe gets a 200 and nothing happens. Chat drafts survive the reload through their localStorage mirror.
- **Files:** `src/shared/edgeSession.ts` (new), `src/shared/tests/edgeSession.test.ts` (new), `src/shared/api.ts`, `src/shared/context/WebSocketContext.tsx`, `src/main.tsx`, `.oxlintrc.json`, `docs/fork/CHANGES.md`.

## Gemini 4 Argon replaces Gemini 4 EAP as an adversary

- **Since:** 2026-10-13, on top of the entry below.
- **Branch:** `main` only.
- **Why:** Google withdrew the EAP model (`gemini-early-exp`) on 2026-10-12 and Gemini 4 Argon went GA on Vertex. This machine's LiteLLM gateway serves it as `gemini-4-argon`.
- **What:** the `gemini4` adversary runs `claude -p --model 'gemini-4-argon[1m]'` with the same flags, and the menu shows "Gemini 4 Argon". The id stays `gemini4` so the saved `adversaries` preference keeps working.
- **Files:** `server/shared/adversarial-review.ts`, `server/shared/tests/adversarial-review.test.ts`, `src/modules/chat/utils/adversarialMode.ts`, `docs/fork/CHANGES.md`.

## Gemini 4 EAP as an adversary, and adversarial mode for one message

- **Since:** 2026-10-09, on top of the adversarial mode entry below.
- **Branch:** `main` only, like adversarial mode. The command assumes this machine's LiteLLM gateway serves `gemini-early-exp` to the key Studio runs with.
- **Why:** Pablo wanted Gemini 4 EAP as a third opinion, run through Claude Code. He also found the mode staying on after a send: the next message ran the review again unless he remembered to turn it off.
- **What:**
  - New adversary `gemini4` ("Gemini 4 EAP"): `claude -p --model 'gemini-early-exp[1m]' --effort high` with `--bare` (no hooks, CLAUDE.md or memory), `--restricted --tools Read Bash`, no MCP servers, `--no-session-persistence` (the run does not appear as a chat) and `--permission-mode dontAsk`. In dontAsk, Claude Code runs only the commands it classifies as read-only (`ls`, `rg`, `grep`, `git log`, `cat`, `sed -n`, `find`, pipes of them) and denies the rest. `--restricted` is there because dontAsk still honours `allow` rules in the settings files: a project whose `.claude/settings.local.json` allowed `Bash(touch:*)` let the reviewer create a file; restricted mode ignores user, project and local settings. Gemini 4 EAP found that gap reviewing this change. The brief goes in on stdin and the answer comes out on stdout into `<dir>/gemini4.md`. One review of this diff at high effort took 6.5 minutes.
  - The toggle turns itself off once a turn that carried adversaries is sent or queued (`onAdversariesSent` from `useChatComposerState` to `useAdversarialMode.disable`). A queued turn keeps the adversaries it was queued with; flushing it later does not touch the toggle, in case the user turned it on again for the next message. Editing a queued turn that carried adversaries puts it back in the composer with the mode on (`onAdversariesRestored`); deleting it leaves the mode off.
- **Files:** `server/shared/adversarial-review.ts`, `server/shared/tests/adversarial-review.test.ts`, `src/modules/chat/utils/adversarialMode.ts`, `src/modules/chat/hooks/useAdversarialMode.ts`, `src/modules/chat/hooks/useChatComposerState.ts`, `src/modules/chat/ChatInterface.tsx`, `src/modules/chat/tests/composerAdversarialOneShot.test.tsx` (new), `docs/fork/CHANGES.md`.

## Inline math with single dollars

- **Since:** 2026-10-09, on top of upstream v1.37.3.
- **Branch:** `fix/inline-math`. Could go upstream.
- **Why:** upstream keeps remark-math's `singleDollarTextMath` off so that prices ("$5 and $10") stay text, but models write inline math as `$…$`, and it showed as raw TeX. `\(…\)` and `\[…\]` were detected as math and never rendered either.
- **What:** `promoteInlineMath` (in `chatFormatting.ts`) rewrites, before parsing, `$…$` into `$$…$$` when it follows Pandoc's rule (no space just inside either dollar, no digit right after the closing one) and reads as TeX (a command, `^`, `_`, braces, or a single letter); `\(…\)` and one-line `\[…\]` into `$$…$$`, and `\[`/`\]` on lines of their own into `$$`. Fenced and indented code and code spans are untouched. `MATH_DELIMITER` now only looks for `$$`.
- **Files:** `src/modules/chat/utils/chatFormatting.ts`, `src/modules/chat/transcript/Markdown.tsx`, `src/modules/chat/tests/chatFormatting.test.ts`, `docs/fork/CHANGES.md`.

## Images in the conversation

- **Since:** 2026-10-09, on top of upstream v1.37.3 and the inline visuals below.
- **Branch:** `feat/image-cards`. The card could go upstream; the prompt paragraph is Hemilake's.
- **Why:** the Hemilake plugin's `images` skill makes pictures with Google's image models and saves them in the project. Studio already showed workspace images as a small thumbnail; owners asked for them to read like the visuals, with a way to ask for a change.
- **What:** documented in `docs/fork/images.md`. A workspace image in Markdown is a card with its alt text as the title and a hover toolbar (Ask to change with the file's path, Download, Copy path, Full screen); web and data images keep the plain thumbnail. Studio's appended system prompt gains a paragraph on images and the `images` skill.
- **Files:** `src/modules/chat/transcript/MarkdownImage.tsx`, `src/modules/i18n/locales/{en,es}/chat.json`, `server/shared/studio-visuals-prompt.ts`, `docs/fork/images.md`, `docs/fork/CHANGES.md`.

## No username or password inside the console

- **Since:** 2026-10-09, on top of upstream v1.37.3 and the embed mode below.
- **Branch:** `feat/embed-no-password`. Hemilake only.
- **Why:** inside the Hemilake console a fresh Studio asked to create a username and password (`needsSetup` was checked before embed mode), and a failed console sign-in fell back to the password form. The console already signs its owner in. A security review of the change (Gemini 4 EAP, checked by hand) also found Studio's CORS open to any origin.
- **What:** documented in `docs/fork/embed.md` (Sign-in, Git identity, Security notes).
  - The exchange creates the `owner` account whenever there is none and the exchange is configured, not only in console-only mode; `EMBED_NO_USER` is gone. `jti` longer than 128 characters is refused.
  - Framed without a user, `ProtectedRoute` goes to `EmbeddedSignIn` before `needsSetup`. A failure shows the code and Try again, never a form; only a Studio without the console's sign-in (no secret) and not console-only falls back to its own forms.
  - Optional `name`/`email` claims seed the account's git identity before the exchange answers (`user.service` `seedGitIdentity`): what the account or the machine's git holds wins, git is written only for a missing value, values with control characters or a leading `-` are ignored. Framed, the onboarding starts at the agents when the identity is complete.
  - CORS answers only the origins in `CLOUDCLI_EMBED_ORIGINS` (`createCorsOriginCheck`). Session JWTs are verified with `algorithms: ['HS256']`. `git config` writes put `--` before the key, so a value starting with `-` is never read as an option.
- **Files:** `server/index.ts`, `server/modules/auth/auth.middleware.ts`, `server/modules/embed/{embed.module,embed.routes,embed.service,index}.ts`, `server/modules/embed/tests/{embed.service,embed.routes}.test.ts`, `server/modules/user/{index,user.module,user.service}.ts`, `server/modules/user/tests/user.service.test.ts`, `src/modules/auth/{ProtectedRoute,EmbeddedSignIn,ConsoleOnlySignIn}.tsx`, `src/modules/onboarding/Onboarding.tsx`, `src/modules/i18n/locales/{en,es}/auth.json`, `docs/fork/embed.md`, `docs/fork/CHANGES.md`.

## Share a Studio session read-only, publicly

- **Since:** 2026-10-08, on top of upstream v1.37.3.
- **Branch:** `feat/session-share` / `feat/cloud-share`. Local mode could go upstream; cloud upload is Hemilake-specific.
- **Why:** the owner of a Studio instance wants to publish a link for one conversation that anyone can open without signing in, showing only the human's prompts and the assistant's text replies while keeping tool calls, file contents, thinking, and system reminders private, updating live while the turn runs, and allowing the owner to hide specific items or revoke the link. When Studio itself is not reachable from the internet, the owner can upload the filtered share to Hemilake's share server (`https://share.hemilake.com/s/<token>`) through the local Hemilake console.
- **What:** documented in `docs/fork/share.md`.
  - Database: `session_shares` table (`id`, `token` 32 random bytes base64url, `user_id`, `session_id`, `provider`, `title`, `hidden_ids`, `focus_id`, `mode` `'local'|'cloud'`, `cloud_id`, `cloud_url`, `cloud_expires_at`, `cloud_synced_at`, `cloud_error`, `created_at`, `updated_at`, `revoked_at`, `expires_at`), migrations `addSessionShareFocusIdColumn` and `addSessionShareCloudColumns` for existing installs, and repository `session-shares.db.ts`.
  - Server: module `server/modules/share`. Pure filter `share.filter.ts` builds candidate items from `sessionsService.fetchHistory`, keeping only human user prompts and assistant text blocks (joined per turn under the first block's `id`), stripping `<system-reminder>` and hook blocks, replacing images and file attachments with `[image]` and `[attachment]`, and dropping tool calls/results, thinking, slash commands, subagent internals, compaction rows, and hidden IDs. Owner routes (`GET /api/shares/config`, `POST /api/shares`, `GET /api/shares?sessionId=`, `PATCH /api/shares/:id`, `DELETE /api/shares/:id`, `GET /api/shares/:id/preview`) under `authenticateToken`; public route `GET /api/public/shares/:token` mounted before `validateApiKey` with constant-time token comparison, uniform `404` on unknown/revoked/expired/cloud tokens, `ETag` / `If-None-Match` (`304`), `Cache-Control: no-store`, `X-Robots-Tag: noindex, nofollow`, `Referrer-Policy: no-referrer`, and per-IP rate limiting (`120`/min → `429`, keyed on `CF-Connecting-IP` / `X-Forwarded-For` only when the peer is loopback).
  - Cloud sync (`server/modules/share/share.sync.ts`): when `CLOUDCLI_CONSOLE_URL` and `CLOUDCLI_EMBED_SECRET(_FILE)` are set, signs an HS256 JWT (`iss: "hemilake-studio"`, `aud: "hemilake-console"`, `exp <= 60s`, unique `jti`, `Authorization: Studio <jwt>`) and calls the console's `POST|PUT|DELETE /api/studio/shares[/:id]`. Syncs immediately on create and owner edits, loops every 5 s over active cloud shares (skipping work when `updated_at` and running state are unchanged, hashing payload and PUTting only on change, plus one final PUT when the run ends), and retries `DELETE` in the loop until confirmed.
  - Client: `PublicSharePage` at `/share/:token`, mounted in `src/App.tsx` outside `AuthProvider`, `ProtectedRoute`, `WebSocketProvider`, and plugins, polling every 3 s while visible and `running` and every 15 s otherwise with `If-None-Match`, preserving scroll position unless at the bottom, and rendering Markdown with workspace file links disabled and external links opening in a new tab (`rel="noopener noreferrer"`). `SessionShareDialog` next to `ChatExportMenu` in `ChatMessagesPane` offering **Local link** or **Upload to Hemilake** (disabled with reason when the console is not configured), a cloud expiry picker (`7 d / 30 d / 90 d / 365 d`), last sync time and error display, title editing, per-item visibility and focus controls, and two-step revoke confirmation.
  - Focus: the shared view opens at the top by default; the owner can mark one item as "Open here" (`focusId`, cleared with "From the beginning", `null` on the public payload when hidden or absent) or link directly with `#<item id>` (which wins over `focusId`) to scroll that item to the top with a fading highlight, while later polls stay put and a "Jump to latest" button (with a new-items dot) scrolls to the end.
- **Files:**
  - `server/modules/database/repositories/session-shares.db.ts`, `server/modules/share/{index,share.filter,share.service,share.sync,share.routes,share.module}.ts`, `server/modules/share/tests/{share.filter,share.service}.test.ts` (new)
  - `src/modules/share/{index,PublicSharePage,SessionShareDialog}.ts*`, `src/modules/share/tests/share.test.tsx`, `docs/fork/share.md` (new)
  - `server/modules/database/{schema,migrations,index}.ts`, `server/index.ts`
  - `src/App.tsx`, `src/main.tsx`, `src/index.css`, `src/shared/{api,utils}.ts`, `src/modules/chat/index.ts`, `src/modules/chat/transcript/{Markdown,ChatMessagesPane}.tsx`, `src/modules/i18n/locales/en/chat.json`, `docs/fork/CHANGES.md`

## Scrolling up a long session without jerks (pagination)

- **Since:** 2026-10-09, on top of upstream v1.37.3.
- **Branch:** `fix/pagination-scroll`. Upstream bugs; worth a PR upstream.
- **Why:** on a long session (300+ messages) every "load earlier" page jerked the transcript by 200-3,000 px while scrolling up (11-14 visible jumps per pass, measured with Playwright and smooth scrolling). Four causes, each confirmed by tracing which rows changed at each jump:
  1. The restore after a page ran in a layout effect keyed on `chatMessages.length`, but a page is shown by raising `visibleMessageCount` (the store already holds the messages). The restore skipped the commit that added the rows, the browser painted the jump, and the stale restore ran later and jumped back.
  2. The restore anchored on the message element; if its row unmounted to a placeholder while the page loaded, it fell back to stale heights (600-2,000 px). Only one anchor was kept, and the first row is often an activity segment that merges with the page's tool calls and is replaced.
  3. `.chat-message` had `content-visibility: auto` with `contain-intrinsic-size` 180/240/96 px (from upstream). Each message swapped that placeholder for its real height (28-36 px for a folded activity line) as it neared the viewport, right above what was being read.
  4. Turn footer ids included the item's position, so every page renamed all footers and React remounted them.
- **What:** `visibleMessageCount` in the restore effect's deps; up to four visible row wrappers (`[data-message-timestamp]`, never unmounted) captured as anchors, the first still in the DOM wins; no `content-visibility` on messages (LazyMessageRow already keeps only rows within 1,200 px mounted); footer ids from the turn's last timestamp plus a counter on collision. The early-mount band for prepended rows (`PREPENDED_MOUNTED_ROWS`) now finds them as "new rows before the first row already shown", since the old first key changes when segments merge.
- **Result:** 0 visible jumps per pass on the 300+ message session and on the visuals session, two or three passes each. The only remaining movement the probe reports is the "Showing N of M" banner, which sits above the inserted rows and moves up by design.
- **Tried and dropped:** holding the anchor for 700 ms after each page with a ResizeObserver: with the four fixes it never had to correct anything.
- **Files:** `src/modules/chat/hooks/useChatSessionState.ts`, `src/modules/chat/transcript/ChatMessagesPane.tsx`, `src/modules/chat/utils/turnSegments.ts`, `src/index.css`, `src/modules/chat/tests/activityTranscript.test.tsx`.
- **Verified:** typecheck, lint, client suite (494); probe scripts in `~/workspace/specs/studio-visuals/scroll` on think.

## Scrolling up past inline visuals without jerks

- **Since:** 2026-10-09, on top of upstream v1.37.3.
- **Branch:** `fix/visual-scroll`. The pagination part could go upstream.
- **Why:** scrolling up through a session with visuals jerked the content down by ~900-1,100 px. "Load earlier" prepended rows as 100 px placeholders that mounted a frame later; when they landed in view, their real height replaced the estimate on screen, and browser scroll anchoring cannot correct a change in the visible rows themselves. A row with a visual is 600-1,200 px, so it was the worst case. Measured with Playwright and smooth scrolling on a real session: 2-3 visible jumps of 920-1,107 px per pass before, none after (two passes each).
- **What:**
  - `ChatMessagesPane`: up to 20 rows prepended right above the previous first row (`PREPENDED_MOUNTED_ROWS`) mount with real content on their first commit, so the existing scroll restore works with real heights. "Load all" still prepends placeholders beyond that band.
  - Visuals: the frame's height is remembered per visual and window width in `localStorage` (`hemi-visual-heights`, 300 entries), so a frame mounts at its size instead of growing from 240 px after it draws; the frame measures its content's own height, so it can shrink too; the inline cap goes from 900 to 1,600 px (a taller frame scrolls inside and captures the wheel).
  - Tried and dropped: turning browser anchoring off and correcting every resize above the viewport with a ResizeObserver. It made things worse (13 jumps), since anchoring covers cases the rows' resizes do not.
- **Files:** `src/modules/chat/transcript/ChatMessagesPane.tsx`, `src/modules/chat/visuals/{VisualBlock.tsx,visualDocument.ts}`, `src/modules/chat/tests/visualBlock.test.tsx`, `docs/fork/visuals.md`.
- **Verified:** typecheck, lint, client suite (493); the Playwright jank probe in `~/workspace/specs/studio-visuals/scroll` on think (not in the repo).

## Inline visuals: ```visual blocks drawn with D3 in a sandboxed frame

- **Since:** 2026-10-08, on top of upstream v1.37.3.
- **Branch:** `feat/inline-visuals`. Fork identity (Hemilake theme tokens, the `visualize` skill's contract); the sandboxed renderer could go upstream on its own.
- **Why:** Studio should show charts, diagrams and small widgets in the conversation, like Visualize in Claude Desktop (Linear HEM-860/HEM-861). Design, Gemini 4 EAP's review and a library bake-off (D3 beat Chart.js, Observable Plot and Vega-Lite) in the epic.
- **What:** contract and threat model in `docs/fork/visuals.md`.
  - ```` ```visual ```` blocks render in an iframe with `sandbox="allow-scripts"` and a `srcdoc` the host builds: a no-network CSP, the theme as CSS variables (aliases, a validated `--chart-1..8` palette per theme and mode), IBM Plex as data: fonts, D3 7.9.0 inlined when the code uses it, and a bootstrap for height, `sendPrompt`, links and SVG/PNG export. ```` ```html ```` blocks get a Preview button.
  - Toolbar: Ask to change, Show code, Copy, Download (HTML/SVG/PNG), Save to workspace, Full screen. A visual still streaming shows a "Drawing…" card.
  - `sendPrompt` sends outside bypass mode and only fills the composer in bypass (`fillComposer` in `useChatComposerState`).
  - Studio's CSP header gains `frame-src 'self' blob:`, so a frame cannot navigate itself to another site.
  - Claude Code's system prompt gets a constant `append` (`server/shared/studio-visuals-prompt.ts`) saying the UI draws visuals.
- **Files:** `src/modules/chat/visuals/**`, `src/modules/chat/tests/{visualDocument,visualBlock}.test.ts*`, `server/shared/studio-visuals-prompt.ts`, `docs/fork/visuals.md` (new); `src/modules/chat/transcript/{Markdown,StreamingMarkdown}.tsx`, `src/modules/chat/ChatInterface.tsx`, `src/modules/chat/hooks/useChatComposerState.ts`, `src/shared/context/ThemeContext.tsx`, `src/modules/i18n/locales/{en,es}/chat.json`, `server/modules/embed/embed.routes.ts`, `server/modules/providers/list/claude/claude-runtime.provider.js`, `.oxlintrc.json`, `NOTICE`.
- **Verified:** typecheck, lint, the client suite, build. On a throwaway server with a real Claude Code turn: a D3 dashboard (KPI cards, indexed/absolute toggle, forecast shading) in Hemilake light and dark, at phone width and in Orange; an interactive explainer whose sliders redraw and whose button sent its follow-up through `sendPrompt`; SVG, PNG and HTML downloads. A hostile widget on Studio's origin could not read storage, cookies or the parent, fetch, load an outside image, open a window or navigate (details in `docs/fork/visuals.md`).
- **Not done:** the `visualize` skill (HEM-862, plugin); seeding it into `~/.agents/skills` for Codex, Cursor and OpenCode waits for it. The PNG export draws text in a system font (the frame's data: fonts do not reach the rasterised SVG). Strings in English and Spanish only.

## Activity in the chat: tool calls folded into lines

- **Since:** 2026-10-08, on top of upstream v1.37.3.
- **Branch:** `feat/studio-activity`. Fork identity (Hemilake's naming and lake symbol); the segment model could go upstream on its own.
- **Why:** a turn with 12 tool calls and 3 sentences took about 1,700 px: every call was two rows (the call, then "Output"), Hemilake's tools carried "(plugin_hemilake_hemilake)", every Bash call was a full-width card, every sentence had its own copy bar, and a floating "Thinking… 2m 3s" tab covered the last lines. Design: Claude Design hand-off "Hemilake Studio Activity" (8 Oct).
- **What:**
  - `utils/turnSegments.ts`: the transcript as text blocks, activity segments (the run of tool calls between two sentences) and turn footers. Call and result are one row (the result is already merged by tool id); identical consecutive calls (same tool, same verb) fold into one row with ×N, never across a failure. Calls without a result are live while the turn runs and "interrupted" after it. `AskUserQuestion`, `ExitPlanMode` and subagents keep their own cards and split segments.
  - `utils/activityNaming.ts`: the one naming table for the chat and the export. Verb, argument, a short result per tool family ("8 facts · 2 people", "23 messages", "67 lines", "exit 1"), icon, and the phrase of the folded line ("Ran 3 commands, recalled from your lake, read Slack"). Bash uses its `description`. Unknown MCP tools are humanised; `formatToolDisplayName` drops the server part too.
  - `transcript/ActivitySegment.tsx`: the folded line (icons, words, steps and time, chevron), rows, and the opened row (full input as `key: value`, output preview, lake facts with a copper dot and "valid since", "via Hemilake" for channel tools, the diff or checklist renderer for edits and todos). A segment with a failed step opens itself. The live line: exactly one while a turn runs, inside the trailing segment or alone after a sentence, with a spinner or the lake symbol's ping, a sweep over the verb and the elapsed seconds; between steps it says "Thinking" (or the provider's status) and "Writing" while prose streams. The segment's summary waits until the segment ends ("2 done so far").
  - Composer: `ComposerStatusPill` ("Working · 2m 03s", phones show the time) next to the token count replaces the floating `ActivityIndicator`; Stop stays the submit button. The pane's bottom padding for the tab is gone.
  - Copy · MD · read aloud on hover or focus of an assistant block, over its bottom-right corner, taking no height (in the flow on touch screens). The time moved to the turn's header; a finished turn ends with "12 steps · 2m 03s".
  - Motion classes `hemi-activity-{sweep,ping,spin,rise}` in `src/index.css`, all off with `prefers-reduced-motion`.
  - Durations: the Claude history merge copies the result row's `timestamp` onto `toolResult` (server), and `useChatMessages` keeps it.
  - `LazyMessageRow` takes an `estimatedHeight` (32 px for a folded segment never measured).
  - Removed: `ToolGroupContainer`, `utils/toolGrouping.ts`, `ActivityIndicator`, `ToolGroupItem`.
- **Files:** `src/modules/chat/utils/{turnSegments,activityNaming}.ts`, `src/modules/chat/hooks/useNow.ts`, `src/modules/chat/transcript/{ActivitySegment,ActivityIcon,AssistantHeader}.tsx`, `src/modules/chat/composer/ComposerStatusPill.tsx`, `src/modules/chat/tests/activityTranscript.test.tsx` (new); `src/modules/chat/transcript/{ChatMessagesPane,MessageComponent,LazyMessageRow}.tsx`, `src/modules/chat/composer/ChatComposer.tsx`, `src/modules/chat/ChatInterface.tsx`, `src/modules/chat/export/TranscriptExportDocument.tsx`, `src/modules/chat/hooks/useChatMessages.ts`, `src/modules/chat/tools/configs/toolConfigs.ts`, `src/shared/types.ts`, `src/index.css`, `src/modules/chat/tests/{diffStatsBadgeRender,useChatMessages}.test.ts*`, `server/modules/providers/list/claude/claude-sessions.provider.ts`, `server/shared/types.ts`.
- **Verified:** typecheck, the client suite (476), the provider suites (the Antigravity auth test fails on `main` too), and the 8 Oct session "Masiva prepago Mario Bodega" on a throwaway server (copy of the database, no plugins) at 1440×900: no "Output" row and no `plugin_hemilake` anywhere; the first three segments and three sentences after the question take ~350 px; the opened Recalled row lists the lake's facts. Live states (lake ping, Bash spinner, between steps, dark, reduced motion) checked on a local harness page.
- **Not done:** the turn footer has no token count (the client only knows the session's context size, not a turn's usage); the naming table and the new strings are English only.

## Console-only sign-in (CLOUDCLI_EMBED_ONLY)

- **Since:** 2026-10-07, on top of upstream v1.37.3.
- **Branch:** `feat/embed-only`, merged into `main`. Fork identity, never for upstream.
- **Why:** hemi installs Studio and publishes it on the internet next to the console without asking the owner for anything. A fresh Studio lets its first visitor sign up, and that account gets a shell on the owner's machine. With the console as the only way in, publishing it is safe.
- **What:**
  - `isEmbedOnly()` in `server/shared/utils.ts` reads `CLOUDCLI_EMBED_ONLY`; the embed config carries it as `only`, and `GET /api/embed/config` returns it.
  - Auth: `register` and `login` refuse with `403 AUTH_CONSOLE_ONLY`; `GET /api/auth/status` returns `consoleOnly` and never `needsSetup` in that mode.
  - Embed exchange: with no account yet, a valid assertion creates the single account `owner`, with a bcrypt hash of 32 random bytes as its password. The read and the insert are synchronous, so two first exchanges cannot both create one.
  - Client: `ConsoleOnlySignIn` (no form) outside the console or when the console's sign-in fails; `ProtectedRoute` checks console-only before setup; `EmbeddedSignIn` falls back to it instead of the login form.
  - Studio logs a warning at start when the mode is on and the origins or the secret are missing (nobody can sign in).
- **Files:** `server/shared/utils.ts`, `server/modules/embed/{embed.config,embed.service,embed.module}.ts`, `server/modules/auth/{auth.service,auth.module}.ts`, their tests, `src/modules/auth/{ConsoleOnlySignIn,EmbeddedSignIn,ProtectedRoute}.tsx`, `src/modules/auth/context/AuthContext.tsx`, `src/modules/i18n/locales/{en,es}/auth.json`, `docs/fork/embed.md`, `docs/fork/hemilake-bundle.md`.

## Claude Code's files under CLAUDE_CONFIG_DIR

- **Since:** 2026-10-07, on top of upstream v1.37.3.
- **Branch:** `feat/claude-config-dir`, merged into `main`. Could go upstream: it is a plain bug for anyone who sets `CLAUDE_CONFIG_DIR`.
- **Why:** hemi runs Studio's own Claude Code with a `CLAUDE_CONFIG_DIR` of its own, so Studio's sessions never touch the owner's `~/.claude` (HEM-777, ADR-047). Studio passed its environment to every session already, but read Claude Code's files from `~/.claude` and `~/.claude.json` directly: with the directory elsewhere it listed no conversations, could not reload them and reported Claude as signed out.
- **What:**
  - `getClaudeConfigDirectory()` and `getClaudeGlobalConfigPath()` in `server/shared/utils.ts`: `CLAUDE_CONFIG_DIR` when set, else `~/.claude`; `.claude.json` inside `CLAUDE_CONFIG_DIR` when set, else in the home (checked against Claude Code: `claude mcp add --scope user` writes `$CLAUDE_CONFIG_DIR/.claude.json`).
  - Every reader goes through them: the sessions watcher, the session synchronizer (`projects/`, `history.jsonl`), token usage, skills, MCP settings (provider and runtime), user commands, TaskMaster's detection, the CLI's status line, and the Claude sign-in check (`settings.json`, `.credentials.json`).
  - The sign-in check counts an `apiKeyHelper` in `settings.json` as signed in ("API key helper"): that is how hemi gives Claude Code the owner's own API key without putting it in the environment.
  - Project-level `.claude/` folders inside workspaces and the agent API's `~/.claude/external-projects` are unchanged.
- **Files:** `server/shared/utils.ts`, `server/shared/tests/claude-config-dir.test.ts` (new), `server/modules/providers/list/claude/{claude-auth,claude-mcp,claude-session-synchronizer,claude-skills}.provider.ts`, `server/modules/providers/list/claude/claude-runtime.provider.js`, `server/modules/providers/services/{sessions-watcher,provider-token-usage}.service.ts`, `server/modules/commands/commands.routes.ts`, `server/modules/taskmaster/taskmaster.service.ts`, `server/modules/cli/cli.service.ts`, `server/modules/providers/tests/claude-auth.test.ts`, `docs/fork/hemilake-bundle.md`.
- **Verified:** typecheck, lint, the Claude auth and config tests (13), the server suite (the Antigravity auth test fails on `main` too), and a throwaway Studio on think with `CLAUDE_CONFIG_DIR` set and the key given only through an `apiKeyHelper` script: Claude shows as signed in, a real reply arrives, the transcript lands in `$CLAUDE_CONFIG_DIR/projects/`, the conversation shows in Recent and reloads from disk, no `~/.claude` or `~/.claude.json` appears in the home, and the server's environment holds no key.

## Hemilake bundle: Studio without a Node of your own

- **Since:** 2026-10-07, on top of upstream v1.37.3.
- **Branch:** `feat/hemilake-bundle`, merged into `main`. Fork identity, never for upstream.
- **Why:** Hemilake installs Studio on its owners' machines (HEM-754), and they should not need Node, npm or a compiler. Upstream's `server:bundle` builds for its Electron app; the Hemilake bundle carries the official Node instead and leaves the agent CLIs to the owner.
- **What:** documented in `docs/fork/hemilake-bundle.md`.
  - `scripts/fork/build-hemilake-bundle.mjs`: the server bundled by esbuild into one file (plus the browser-use MCP server, which Studio starts by path), the UI, only the runtime packages (natives, createRequire'd, the agent SDKs) installed for the pinned Node without optional dependencies, other platforms' prebuilds and native sources pruned, node-pty's spawn-helper made executable, the official Node checked against nodejs.org's sums, a launcher, `BUNDLE.json`, `SOURCE.txt`, `.tar.xz` + `.sha256`. It fails when the bundled server loads a package that is in neither the runtime list nor the optional list.
  - `scripts/fork/hemilake-node-version` (22.23.2) pins the Node for the build and the archive.
  - `.github/workflows/hemilake-bundle.yml`: darwin-arm64, linux-x64, linux-arm64; a smoke test with no Node on `PATH`; a `v*-hemilake.*` tag publishes a release with `SHA256SUMS`.
  - Codex: `CODEX_CLI_PATH` names an installed Codex for the SDK (`codexPathOverride`) and for `codex app-server` when the Codex package is absent (the archive leaves out its ~280 MB of binaries).
  - Embed mode: the open conversation's provider id is asked for again when its run ends, so the `session` message after a new conversation's first reply carries it.
  - `discord-release.yml` only runs in the upstream repository.
- **Files:** `scripts/fork/build-hemilake-bundle.mjs`, `scripts/fork/hemilake-node-version`, `.github/workflows/hemilake-bundle.yml`, `docs/fork/hemilake-bundle.md` (new); `.github/workflows/discord-release.yml`, `server/modules/providers/list/codex/{codex-runtime.provider,codex-app-server.client}.ts`, `src/modules/project-workspace/controllers/EmbedEffects.tsx`, `docs/fork/embed.md`, `README.md`.
- **Verified:** on think (linux-arm64), from the extracted archive with `PATH=/usr/bin:/bin`: the embed end-to-end run against a fake console (20 checks), register and login, a terminal over `/shell` (no system Node in the shell), and a real Claude Code conversation through the owner's `claude` (reply received; the `session` message after it carries the provider session id).
- **Not done:** an Intel Mac archive (no runner chosen yet); Windows. A Codex conversation through `CODEX_CLI_PATH` was not run (only typecheck and the Codex suites).

## Embed mode for the Hemilake console

- **Since:** 2026-10-07, on top of upstream v1.37.3.
- **Branch:** `feat/embed-mode`, merged into `main`. Fork identity, never for upstream.
- **Why:** the Hemilake console shows Studio as one of its sections (`?embed=full`) and as a quick panel over any page (`?embed=compact`), without either app importing the other's code. Studio is served from its own origin; the root-relative `/api`, `/ws`, `/shell` and `/sw.js` rule out a path prefix on the console's origin.
- **What:** the whole contract is in `docs/fork/embed.md`.
  - Server: module `server/modules/embed`. `CLOUDCLI_EMBED_ORIGINS` and `CLOUDCLI_EMBED_SECRET(_FILE)`, `frame-ancestors 'self' <origins>` on every response (there was no framing policy before), the public `GET /api/embed/config` and `POST /api/embed/exchange`, which trades a console-signed HS256 assertion (audience `hemilake-studio`, issuer one of the origins, at most 120 s, `jti` used once) for the first user's normal token. The auth barrel now exports `generateToken`.
  - Client: `src/shared/embedBridge.ts` detects the mode (framed only, kept in sessionStorage), checks every incoming message (parent window, allowed origin, field by field), posts only to the console's origin and passes ⌘J/Ctrl+J up. `src/modules/auth/EmbeddedSignIn.tsx` runs the exchange and falls back to the login form. `src/modules/project-workspace/controllers/EmbedEffects.tsx` reports route, session (with the provider's session id, which keys the lake's saga), counts, finished and blocked runs, and serves `navigate`, `new` (prefill only, never sends), `focus` and `recent.request`. The contract's types are the `EMBED CONTRACT` group in `src/shared/types.ts`.
  - Chrome: embedded, the sidebar header drops the brand mark and wordmark; compact drops the sidebar and its menu button. The settings link and the footer line naming CloudCLI UI stay (licence, Section 7). The theme is Hemilake's with the console's light or dark, and is never stored; Settings › Appearance explains it instead of offering pickers.
- **Files:**
  - `server/modules/embed/*` (new, with tests), `server/modules/auth/index.ts`, `server/index.ts`
  - `src/shared/embedBridge.ts`, `src/shared/tests/embedBridge.test.ts`, `src/modules/auth/EmbeddedSignIn.tsx`, `src/modules/project-workspace/controllers/EmbedEffects.tsx` (new)
  - `src/main.tsx`, `src/shared/api.ts`, `src/shared/types.ts`, `src/shared/context/ThemeContext.tsx`, `src/modules/auth/ProtectedRoute.tsx`, `src/modules/project-workspace/{ProjectWorkspaceShell,ProjectSidebarRegion,MobileMenuButton}.tsx`, `src/modules/sidebar/SidebarHeader.tsx`, `src/modules/settings/tabs/AppearanceSettingsTab.tsx`, `src/modules/i18n/locales/{en,es}/settings.json`
  - `.oxlintrc.json` (`src/shared/embedBridge.ts` listed as a shared file), `README.md`, `docs/fork/embed.md`
- **Verified:** typecheck, lint, vitest (71 files, 473 tests), the server suite (the 7 failures there predate this change and depend on the shell's environment or fail on `main` too), and an end-to-end run in headless Chromium: a throwaway instance (own HOME and database, loopback) framed by a fake console on another origin that signs assertions server-side. 20 checks: ready, exchange sign-in, route, session, counts, hidden brand, theme, prefill without send, abandoned prefill replaced and typed text kept, unknown project refused, recent, navigate filter, ⌘J, compact at 560 px without sidebar, and a non-configured origin refused by `frame-ancestors`. A real send produced `session.created` with the request id, `counts` 1→0 and `notify done`.
- **Not done:** `providerSessionId` was only seen null in the end-to-end run (no agent CLI in the throwaway instance); with a real Claude Code run it is filled once the CLI names its session. The console side lives in the Hemilake repository.

## README, NOTICE and licence notices for Hemilake Studio

- **Since:** 2026-10-07, on top of upstream v1.37.3.
- **Branch:** `main` only. Fork identity, never for upstream.
- **Why:** the repository moved to `hemilake/studio` and is public. Its README should describe Hemilake Studio, short, while keeping what CloudCLI UI's licence requires: the attribution "CloudCLI UI (https://github.com/siteboon/claudecodeui)" in a prominent place, a clear mark that this is a modified version, and no use of "CloudCLI" or "Siteboon" to promote it (LICENSE, Section 7).
- **What:** `README.md` rewritten: what Studio is, what it adds, how to run it from source, the environment variables, and a licence section with the attribution and AGPL's source-offer duty. The upstream translations in `docs/README.*.md` are deleted (they described CloudCLI UI). `NOTICE` keeps upstream's text and adds a Hemilake Studio block: modified version, changed since 2026-09-08, not endorsed by Siteboon, changes listed in this file. The About tab's licence line names CloudCLI UI as the original (en, es).
- **Files:** `README.md`, `NOTICE`, `docs/README.{de,ja,ko,ru,tr,zh-CN,zh-TW}.md` (deleted), `src/modules/i18n/locales/{en,es}/settings.json`
- **Screenshots:** `docs/screenshots/*.png`, taken from a throwaway instance (its own `HOME` and `DATABASE_PATH`) with a demo project, `pocket-ledger`, and a real two-turn Claude Code session. Retake them the same way rather than from a working instance: they are public.
- **Merge note:** upstream edits to the deleted translations will show up as modify/delete conflicts; keep them deleted.

## Themes (Hemilake, Orange, Classic blue)

- **Since:** 2026-10-07, on top of upstream v1.37.3.
- **Branch:** `feat/theme-system`, merged into `main`. Builds on the Hemilake theme entry below. Fork identity, never for upstream.
- **Why:** besides Hemilake, instances for Orange people should look like Orange (white, black, orange, Helvetica Neue, square corners, the Orange logo), and users who preferred the old blue look get it back. Classic blue keeps the Hemilake Studio name and mark: CloudCLI UI's licence (Section 7) forbids presenting a modified version under its name or logo.
- **What:**
  - A theme is a palette plus a brand. `src/shared/theme/registry.tsx` lists them (id, label, product name, footer name, mark, wordmark, favicon, browser colour, optional web font); `src/shared/theme/themes.css` holds the Orange and classic values for `:root[data-theme=…]` and `.dark[data-theme=…]`. Hemilake's values stay the defaults in `src/index.css`.
  - Fonts, grays and corner radii are CSS variables now: `--font-sans`, `--font-mono`, `--gray-50…950` (RGB channels, so `bg-gray-500/10` keeps working) and every `rounded-*` step scaled from `--radius`, so a radius of 0 squares the whole UI while `rounded-full` stays round. The terminal reads `--terminal-*` and follows theme switches; the code editor toolbar uses the tokens.
  - `ThemeProvider` resolves the theme (the user's `colorTheme` preference, else the instance default), sets `data-theme` on `<html>`, swaps favicon, apple-touch icon, theme colour and web font, and keeps the brand current for code outside React (`getBrandName()` in `constants.ts`) and for translations: every locale says `{{brand}}`, an i18next default variable.
  - `BrandMark`, `BrandWordmark` and `useBrandName()` render the active theme's brand; `size="large"` gives Orange its full logo on the auth screens. Orange's logos are its own files, used as delivered.
  - The server reads the instance default from `CLOUDCLI_THEME` (`hemilake`, `orange`, `classic`; anything else is Hemilake), exposes it at the public `GET /api/appearance` for the login screen, and serves `/manifest.json` named and iconed after it. The client caches it in localStorage for the first paint.
  - Settings › Appearance has a theme picker; "Use the instance default" clears the user's pick.
- **Files:**
  - `src/shared/theme/registry.tsx`, `src/shared/theme/themes.css`, `src/shared/ui/ThemedBrand.tsx`, `src/modules/settings/tabs/ThemePicker.tsx`, `server/shared/themes.ts`, `server/shared/tests/themes.test.ts` (new)
  - `public/themes/orange/*` (Orange's logo files plus generated PNGs), `scripts/fork/generate-brand-icons.mjs`
  - `src/shared/context/ThemeContext.tsx`, `src/shared/tests/themeContext.test.tsx`, `src/shared/ui/BrandMark.tsx` (Hemilake's mark renamed), `src/shared/ui/index.ts`, `src/shared/constants.ts`, `src/shared/utils.ts`, `src/shared/userSettings.ts` (`colorTheme`)
  - `tailwind.config.js`, `src/index.css`, `src/main.tsx`, `.oxlintrc.json`, `server/index.ts`
  - `src/modules/settings/tabs/AppearanceSettingsTab.tsx`, `src/modules/sidebar/{SidebarHeader,SidebarFooter}.tsx`, `src/modules/auth/{AuthLoadingScreen,AuthScreenLayout}.tsx`, `src/modules/settings/tabs/AboutTab.tsx`, `src/modules/mcp/McpServers.tsx`, `src/modules/chat/utils/pageTitleNotification.ts`, `src/modules/shell/hooks/useShellTerminal.ts`, `src/modules/code-editor/utils/editorStyles.ts`
  - `src/modules/i18n/config.ts`, `src/modules/i18n/locales/*/{sidebar,auth,common,settings}.json`
- **Verified:** typecheck, lint, vitest (70 files, 465 tests), the new server test, client build, and headless Chromium against Pablo's instance with the theme injected into the preferences response (nothing written): chat in all three themes, Orange light and dark at 1440 and 390 px, the Appearance picker, and the login screen with Orange as instance default.
- **Not done:** Orange asks for no capitals and no shadows; section headings in Settings stay uppercase and arbitrary `shadow-[…]` classes (the login card) keep their shadow. Helvetica Neue is not served: it falls back to Helvetica or Arial. The code editor's syntax theme and the ANSI colours of the terminal are the same in every theme.

## Composer toolbar on one line on phones

- **Since:** 2026-10-07, on top of upstream v1.37.3.
- **Branch:** `feat/compact-mobile-composer`, merged into `main`. Builds on the effort picker and adversarial mode entries below.
- **Why:** with the effort chip and the adversarial toggle, the composer toolbar wrapped to two lines on a phone.
- **What:** below the `sm` breakpoint only. The effort chip is gone; the model menu trigger names the level instead ("Opus · High", the model's parenthetical dropped) and the menu still lists every effort. The adversarial toggle is hidden and the model menu gets an "Adversaries" section: one row turns the mode on and off, the rows below pick the adversaries (at least one stays selected, the rule now shared as `toggleAdversaryInSelection`). While the mode is on, the trigger turns red and shows the swords and the level in place of the model name. The token pill shows only the count, the schedule button appears only once there is text to schedule, the footer padding drops to `px-2`, and the footer no longer wraps: the model trigger truncates when space runs out. Wide screens are unchanged.
- **Files:**
  - `src/modules/chat/composer/ChatComposer.tsx`, `ComposerModelMenu.tsx`, `ComposerEffortPicker.tsx`, `ComposerAdversarialToggle.tsx`, `ScheduleMessagePopover.tsx`, `TokenUsageSummary.tsx`
  - `src/modules/chat/utils/adversarialMode.ts` (`AdversarialModeControls`, `toggleAdversaryInSelection`)
  - `src/modules/chat/tests/composerEffortPicker.test.tsx` (chip test removed), `src/modules/chat/tests/composerModelMenuAdversarial.test.tsx` (new)
- **Verified:** vitest (chat suites), typecheck, lint, and headless Chromium at 360, 375, 390, 430 and 1440 px: one line at every phone width, with and without adversarial mode, with and without text typed.

## Hemilake theme (Hemilake Studio)

- **Since:** 2026-10-06, on top of upstream v1.37.3.
- **Branch:** `feat/hemilake-theme`, merged into `main`. Fork identity, never for upstream.
- **Why:** the UI takes the Hemilake identity and a new name, Hemilake Studio. The design hand-off (paper and ink, copper for state, IBM Plex) asked for a theme change only: same layout, components and behaviour.
- **What:**
  - Tokens: the shadcn variables in `src/index.css` take the Hemilake values for `:root` and `.dark`, plus five new ones (`--hemi-copper`, `--hemi-copper-text`, `--hemi-copper-tint`, `--hemi-ok`, `--hemi-ok-tint`) exposed as the Tailwind `hemi` colour group. Primary is ink (paper on dark), ring and state are copper, success is olive, errors are brick. Nav glass, blur and tab glow are off. Form controls and the touch hover overrides read the tokens instead of hard-coded blue. Tailwind's `gray` resolves to the warm `stone` scale.
  - Fonts: IBM Plex Sans for UI and chat prose (15px, line-height 1.65), IBM Plex Mono for code. Encode Sans, Merriweather and every `font-serif` are gone.
  - Brand: `BRAND_NAME` is "Hemilake Studio". `BrandMark` draws the Hemilake symbol (copper half disc, open arc in the text colour) and `BrandWordmark` renders "hemilake studio". The sidebar header, auth screens and About tab use them; the footer reads "hemilake studio · CloudCLI v<version>". Logo, favicon, PWA and Electron icons come from `scripts/fork/generate-brand-icons.mjs` (paper tile for logo and favicon, ink tile for app icons) and `electron/scripts/generate-macos-icon.js`.
  - Palette: palette classes across `src/` were remapped by role with `scripts/fork/remap-palette.py`: blue and other accents become ink actions, copper state or muted surfaces; green becomes `hemi-ok`; amber, yellow and orange become copper; red becomes `destructive`. File-type icon colours and third-party agent logos keep their own colours. Rerun the script after an upstream merge that brings new palette classes and review the diff.
  - Component rules: sidebar on `card` with the selected row on `background` at weight 500; segmented controls are `card` on `muted` with a hairline ring; running spinner, unread dot, activity badge, queued message box and the "Analyzing" dot are copper; tool rows have a stone left rail, a copper `$`, and mono repeat chips; the Agents connection card is a plain card ("Connection", "Signed in with an auth token", olive "Connected" chip); API keys show an olive "Active" chip and empty states sit in a dashed box with what happens without one. The Settings modal is white with a paper nav; the terminal surface is ink with a copper selection (ANSI colours unchanged).
- **Files:**
  - `src/index.css`, `tailwind.config.js`, `index.html`, `public/manifest.json`
  - `src/shared/constants.ts`, `src/shared/ui/BrandMark.tsx`, `src/shared/ui/index.ts`, `src/shared/tests/pageTitle.test.ts`
  - `src/modules/sidebar/{SidebarHeader,SidebarFooter,SidebarContent,SidebarRecentConversations,SidebarSessionItem,SidebarProjectItem}.tsx`, `src/modules/sidebar/tests/recentConversationRowActions.test.tsx`
  - `src/modules/auth/{AuthLoadingScreen,AuthScreenLayout}.tsx`, `src/modules/settings/{Settings,SettingsSidebar}.tsx`, `src/modules/settings/tabs/AboutTab.tsx`, `src/modules/settings/tabs/agents-settings/sections/{AgentSelectorSection,content/AccountContent}.tsx`, `src/modules/settings/tabs/api-settings/sections/{ApiKeysSection,GithubCredentialsSection}.tsx`
  - `src/modules/chat/composer/{QueuedMessageCard,ActivityIndicator}.tsx`, `src/modules/chat/tools/{BashCommandDisplay,CollapsibleDisplay}.tsx`, `src/modules/chat/tools/configs/toolConfigs.ts`, `src/modules/chat/transcript/{MessageComponent,ToolGroupContainer}.tsx`, `src/modules/shell/hooks/useShellTerminal.ts`
  - About 100 more files under `src/modules` touched only by the palette remap (class names, no logic)
  - `src/modules/i18n/locales/*/{sidebar,auth,common,settings}.json`
  - `public/logo*.{svg,png}`, `public/favicon.{svg,png}`, `public/icons/icon-*.{svg,png}`, `electron/assets/logo-*`
  - `scripts/fork/generate-brand-icons.mjs`, `scripts/fork/remap-palette.py` (new), `electron/scripts/generate-macos-icon.js`
- **Verified:** typecheck, lint (no new warnings), vitest (69 files, 462 tests, `themeContext` included), client build, and headless Chromium against the dev server proxied to Pablo's instance (writes blocked) at 1440 and 390 px, light and dark: chat, Settings › Agents and API & Tokens.
- **Not done:** most `shadow-sm` outside the touched components stays (the rule keeps shadows only on the Settings modal and menus). The code editor keeps its own `#1e1e1e` dark surface.

## Adversarial mode in the composer

- **Since:** 2026-10-06, on top of upstream v1.37.3.
- **Branch:** `main` only. The commands assume this machine's `agy` and `codex` CLIs and accounts.
- **Why:** Pablo often asks Opus for something and tells it to weigh what Antigravity (Gemini), Codex (GPT) or both say. Typing that every time is slow; a button makes it one click.
- **What:** a swords icon before the permission menu, shown only when Claude is the provider. One click turns adversarial mode on with the saved selection (Antigravity by default); the chevron next to it opens the list of adversaries, and at least one stays selected. The selection is the `adversaries` user preference; the on/off state lives in memory, so a reload starts with the mode off. While it is on, every turn sends `options.adversaries`. `dispatchRun` (shared by `chat.send`, `chat.edit-send` and queued dispatch) appends an `<adversarial_review>` block to Claude's prompt: write a self-contained brief in a scratch directory, run each adversary in the background read-only (`agy --mode plan`, `codex exec -s read-only`), wait for the `<id>.done` file each command writes with its exit code, check their claims, and end with an "Adversarial review" section. The `.done` markers are there because the first live test waited with `pgrep -f "agy -p"`, which matched its own wait loop and hung until the Bash timeout. The block sits before the `<files_input>` tag. Claude's history adapter strips it like the files tag and puts the list on the message, so the user bubble shows the typed text plus a chip with the adversaries. Models and commands live in `server/shared/adversarial-review.ts`; the ids must match `src/modules/chat/utils/adversarialMode.ts`.
- **Files:**
  - `server/shared/adversarial-review.ts`, `server/shared/tests/adversarial-review.test.ts` (new), `.oxlintrc.json` (registers it as a shared util)
  - `server/modules/websocket/services/chat-websocket.service.ts` (appends the block for Claude), `server/modules/providers/list/claude/claude-sessions.provider.ts` (strips it), `server/shared/types.ts` (`adversaries` on `NormalizedMessage`)
  - `src/modules/chat/composer/ComposerAdversarialToggle.tsx`, `src/modules/chat/hooks/useAdversarialMode.ts`, `src/modules/chat/utils/adversarialMode.ts`, `src/modules/chat/tests/composerAdversarialToggle.test.tsx` (new)
  - `src/modules/chat/ChatInterface.tsx`, `src/modules/chat/composer/ChatComposer.tsx`, `src/modules/chat/hooks/useChatComposerState.ts` (sends the option, echo carries the chip), `src/modules/chat/hooks/useChatSessionState.ts`, `src/modules/chat/hooks/useChatMessages.ts`, `src/modules/chat/transcript/MessageComponent.tsx` (chip)
  - `src/shared/types.ts`, `src/shared/userSettings.ts` (`adversaries` preference), `src/modules/i18n/locales/{en,es}/chat.json`
- **Verified:** node tests (new suite; the 4 `claude-cli-path` failures exist on the previous HEAD too), vitest (chat and shared suites), typecheck, lint, build, headless Chromium against the Beatriz instance at 1400 and 390 px (toggle on, Codex added from the menu, count badge), and a real `claude -p` turn (Opus, both adversaries, 102 s, $0.27) in a scratch project: it wrote the brief, ran both CLIs in parallel, waited on the markers and ended with the review section.
- **Known limit:** on think, Codex's `read-only` sandbox cannot run any command. Ubuntu's `kernel.apparmor_restrict_unprivileged_userns=1` stops bubblewrap from creating a user namespace (`bwrap: loopback: Failed RTM_NEWADDR`), so Codex answers without reading files and says so. Antigravity is unaffected. Fixing it needs an AppArmor profile that grants `userns` to `/usr/bin/bwrap`.

## Automatic runs in their own recents tab

- **Since:** 2026-10-06, on top of upstream v1.37.3.
- **Branch:** `main` only for now. The server half (`origin` on `/sessions/recent`, default `all`) could go upstream.
- **Why:** scheduled `claude -p` jobs on this machine (PR reviewer, per-issue agents, arch ticks, the unattended mail run) show up in the Conversations list as sessions in `repo`, `hemisphere` or `think`. On 2026-10-06 they were 1,019 of 1,384 rows and pushed the chats Pablo started out of view.
- **What:** `getRecentSessionsPage` takes an `origin`. A session counts as external when `session_id = provider_session_id`, which is how the disk synchronizer keys sessions it did not start; app chats and forks get their own `session_id` from the session gateway (or still have a NULL provider id). The route reads `?origin=all|app|external` and rejects anything else with a 400. In the sidebar the list header becomes two tabs, "Recent conversations" (`app`, the default) and "Automatic" (`external`); switching clears the rows and refetches page zero. The header stays visible in the loading, empty and error states so there is always a way back. A session started outside the app stays under Automatic even if it is later continued from the UI. The Projects and Running views are unchanged.
- **Files:**
  - `server/modules/database/repositories/sessions.db.ts` (`RecentSessionsOrigin`, origin clause), `server/modules/database/index.ts` (type export)
  - `server/modules/providers/services/sessions.service.ts`, `server/modules/providers/provider.routes.ts` (`origin` query parameter)
  - `src/shared/types.ts` (`RecentConversationsOrigin`), `src/shared/api.ts` (`origin` on `recentConversations`)
  - `src/modules/sidebar/hooks/useSidebarController.ts`, `src/modules/sidebar/Sidebar.tsx`, `src/modules/sidebar/SidebarContent.tsx`, `src/modules/sidebar/SidebarRecentConversations.tsx`
  - `src/modules/i18n/locales/en/sidebar.json`
  - `server/modules/database/tests/sessions.db.integration.test.ts`, `src/modules/sidebar/tests/recentConversationRowActions.test.tsx`
- **Verified:** node tests (sessions db and service), vitest (sidebar), typecheck, lint, build.

## One-click reasoning effort in the composer

- **Since:** 2026-09-27, on top of upstream v1.37.3.
- **Branch:** `main` only for now. Self-contained enough to propose upstream later.
- **Why:** changing the effort took two clicks through the model menu, and Pablo switches it often. The level should be visible and one click away.
- **What:** `ComposerEffortPicker` sits next to the model menu. On `sm` and wider it is a segmented control with every effort the current model accepts (Low, Med, High, XHigh, Max); on phones it is one chip that steps to the next level on each tap and wraps from Max to Low. `ultracode` stays in the model menu only, because it also turns on workflow orchestration. The model menu keeps its full Reasoning list, model default included, and stops appending "· effort" to its trigger when the picker already shows that level. Selection goes through the existing `onSelectEffort`, so the chat workspace override and session persistence behave as before.
- **Files:**
  - `src/modules/chat/composer/ComposerEffortPicker.tsx`, `src/modules/chat/utils/composerEffort.ts`, `src/modules/chat/tests/composerEffortPicker.test.tsx` (new)
  - `src/modules/chat/composer/ChatComposer.tsx` (renders the picker after the model menu)
  - `src/modules/chat/composer/ComposerModelMenu.tsx` (no effort suffix for picker levels)
- **Verified:** vitest (new suite and chatProviderModels), typecheck, lint, build, and headless Chromium against Pablo's instance at 1400 and 390 px wide: the fresh chat showed Opus (1M context) with High selected, one click on Max selected it, and a tap on the phone chip moved High to XHigh. No session was created.

## Brand the UI as Hemisphere

- **Since:** 2026-09-11, on top of upstream v1.37.3.
- **Branch:** `main` only. Fork identity, never for upstream.
- **Why:** this fork is becoming the UI of Hemisphere, Pablo's personal AI workspace, and will keep gaining features of its own. What the user sees should say so. The repository, the npm package, the `cloudcli` CLI, server log lines and the on-disk directories keep upstream's name so merges stay cheap and nothing on the machines has to move.
- **What:** the BRANDING section of `src/shared/constants.ts` holds the name and the repo links (`BRAND_NAME`, `UPSTREAM_NAME`, `UPSTREAM_REPO_URL`, `FORK_REPO_URL`); `BrandMark` is the new glyph (a circle with the upper half filled). The sidebar header, the auth screens, the About tab and the page title use them. The sidebar footer reads "Hemisphere · CloudCLI v1.37.3" and links upstream, which is the version reference for syncs. The About tab keeps the version badge, the tagline, the licence line and three links (this fork, upstream, plugin docs); upstream's star button, Discord link, hosted CTA and paid-feature cards are gone. The GitHub star badge under the sidebar logo is removed. User-facing strings that named CloudCLI are renamed in every locale (app title, login description and footer, loading text, MCP "managed by" hint); the login footer now says "Built on CloudCLI". Strings that describe upstream's own things (their plugin catalogue, "CloudCLI Pro", the voice proxy comments) are left alone. Logo, favicon and PWA icons are regenerated from one template by `scripts/fork/generate-brand-icons.mjs` (needs `sharp`, already a dependency).
- **Files:**
  - `src/shared/ui/BrandMark.tsx`, `scripts/fork/generate-brand-icons.mjs` (new), `src/shared/constants.ts` (brand constants)
  - `src/shared/ui/index.ts` (exports `BrandMark`), `src/shared/utils.ts` (default page title), `src/modules/chat/utils/pageTitleNotification.ts` (title fallback)
  - `src/modules/sidebar/SidebarHeader.tsx` (glyph, no `GitHubStarBadge`), `src/modules/sidebar/SidebarFooter.tsx` (version line)
  - `src/modules/auth/AuthLoadingScreen.tsx`, `src/modules/auth/AuthScreenLayout.tsx`
  - `src/modules/settings/tabs/AboutTab.tsx` (rewritten), `src/modules/mcp/McpServers.tsx` (hint default)
  - `index.html`, `public/manifest.json`, `public/logo.svg`, `public/logo-*.png`, `public/favicon.svg`, `public/favicon.png`, `public/icons/icon-*.{svg,png}`
  - `src/modules/i18n/locales/*/{sidebar,auth,common}.json` and `settings.json` where the MCP hint exists; `en`/`es` also get the new login footer and About tagline
  - `src/shared/tests/pageTitle.test.ts` (expects the new title)
- **Verified:** vitest (full client suite), typecheck, lint, build, and screenshots of the login screen, the sidebar and the About tab in the Beatriz instance; `<title>` and `manifest.json` served as Hemisphere.
- **Upstream merge notes:** `GitHubStarBadge.tsx` and `useGitHubStars.ts` are kept but unreferenced. Expect conflicts in `AboutTab.tsx` (rewritten) and in the locale files whenever upstream edits the same strings; re-run the icon script if upstream changes `public/` assets.

## "Chat" shortcut: one click to a fixed chat workspace

- **Since:** 2026-09-11, on top of upstream v1.37.3.
- **Branch:** `main` only for now. Could be proposed upstream later; it is self-contained enough.
- **Why:** Pablo uses the UI a lot as a plain chat, the way Claude Desktop separates Chat from Code. Upstream always makes you pick a project first. This adds a shortcut that lands in the same workspace every time, so a chat is one click (or one key chord) away.
- **What:** a "Chat" button under the sidebar header (desktop and mobile), an icon in the collapsed rail, an "Open chat" command in the palette and the `Ctrl/Cmd+Shift+O` shortcut. All of them run the same action: resolve the chat workspace path, make sure a project exists there (creating the folder and the project with display name "Chat" on first use, or looking it up again on a 409), refresh the list if it was new, and start a new session in it through the existing `handleNewSession`. The workspace path is the `chatWorkspacePath` user preference, editable in Settings > Appearance > Chat. When empty it defaults to `<workspace root>/chat`, where the root comes from the browse-filesystem endpoint (the server home unless `WORKSPACES_ROOT` is set), so each instance gets its own folder. The chat project stays visible in the project list like any other. New sessions in that workspace start with the chat model and effort: Opus at `medium` by default (`chatWorkspaceModel` and `chatWorkspaceEffort` preferences, same settings block; the local instances resolve `opus` to `claude-opus-5-5` through `ANTHROPIC_DEFAULT_OPUS_MODEL`). A manual pick of either in a fresh chat stays local to that chat instead of overwriting the per-provider defaults. Once the first turn is sent the server records both on the session, so nothing else changes. Until 2026-09-23 the default was Sonnet with the model's own effort.
- **Files:**
  - `src/modules/chat-workspace/` (new module: `chatWorkspace.ts` path resolution, project lookup/creation and the three preferences, `useOpenChat.ts` action hook and keyboard shortcut, `useChatWorkspaceModel.ts` composer default model and effort, `ChatShortcut.tsx` sidebar and rail buttons, `index.ts`, `tests/`)
  - `src/modules/chat/hooks/useChatProviderState.ts` (uses `selectedProject`; `currentProviderModel`, `currentProviderEffort`, the provider map and the model and effort setters honour the chat defaults while no session exists)
  - `src/modules/settings/tabs/ChatWorkspaceSettings.tsx` (new: the settings rows for folder, model and effort)
  - `src/modules/settings/tabs/AppearanceSettingsTab.tsx` (renders the row)
  - `src/modules/sidebar/Sidebar.tsx` (wires the hook, registers the palette op and the shortcut)
  - `src/modules/sidebar/SidebarContent.tsx`, `src/modules/sidebar/SidebarCollapsed.tsx` (render the buttons, three new props each)
  - `src/modules/command-palette/context/PaletteOpsContext.tsx` (new `openChat` op), `src/modules/command-palette/CommandPalette.tsx` (new action item)
  - `src/shared/userSettings.ts` (new `chatWorkspacePath`, `chatWorkspaceModel` and `chatWorkspaceEffort` preference keys)
  - `src/modules/i18n/locales/{en,es}/{sidebar,common,settings}.json` (new strings; other locales fall back to English)
- **Verified:** vitest (chat-workspace, sidebar and command-palette suites), typecheck, lint, build, and end to end in the Beatriz instance with Playwright: first click created `/home/pmoncadaisla/beatriz/chat` and the "Chat" project, opened a new session in it; second click reused the project (one DB row); the palette shows "Open chat". Model: the composer and the welcome card show Sonnet in a fresh chat, the first turn was answered by `claude-sonnet-5` and the session row was recorded with `model = sonnet`; other projects still show the per-provider default. Opus/medium change of 2026-09-23: vitest (chat-workspace and chatProviderModels suites), typecheck, lint, build; the Beatriz instance restarted on the new bundle and Pablo's instance serves it from `dist/` without a restart. Not exercised end to end in a browser.

## Hide the update banner and community links in the sidebar

- **Since:** 2026-09-11, on top of upstream v1.37.3.
- **Branch:** `main` only. Not proposed upstream: this is a preference of this fork, not a fix.
- **Why:** the "Update available" banner, "Report Issue" and "Join Community" entries take up space at the bottom of the sidebar and are noise here. The fork tracks upstream through git, not through the in-app updater, and issues go to upstream from the fork repo, not from the running UI.
- **What:** the JSX for those three items is removed from the expanded footer and the collapsed icon rail, on desktop and mobile. The settings button, the restart-required banner and the small version line at the bottom stay. Props such as `updateAvailable`, `releaseInfo` and `onShowVersionModal` are kept in both component types and are simply not destructured, so `Sidebar`, `SidebarContent` and `SidebarModals` are untouched. The version check hook still runs and the upgrade modal still exists; only its entry points in the sidebar are gone. The About tab in settings still shows update information.
- **Files:**
  - `src/modules/sidebar/SidebarFooter.tsx`
  - `src/modules/sidebar/SidebarCollapsed.tsx`
- **Verified:** typecheck, lint, build.

## Render workspace image paths in chat markdown

- **Since:** 2026-09-08, on top of upstream v1.37.3 (commit `5e73a49b`).
- **Branch:** `feat/chat-markdown-workspace-images`. Upstream PR: see the link in the git log of the branch, or `gh pr list --repo siteboon/claudecodeui --author pmoncadaisla`.
- **Why:** a reply containing `![cat](imagenes/cat.png)` rendered as a broken image. react-markdown emitted a bare `<img src>` that the browser resolved against the web origin, and the project files route needs the auth header anyway. This matters for the image generation skill in Beatriz's instance, whose whole output is a PNG in the project.
- **What:** an `img` override for chat markdown fetches workspace paths through `api.readFileBlob` (the authenticated file-tree route already used by attachments and the file viewer), shows the blob inline and opens it in the existing `ImageLightbox`. Web, data and blob URLs pass through; a missing file falls back to the alt text. `ChatInterface` provides the selected `projectId` through a small context so every `Markdown` call site in the transcript resolves paths against the right project.
- **Files:**
  - `src/modules/chat/transcript/MarkdownImage.tsx` (new)
  - `src/modules/chat/context/MarkdownWorkspaceContext.ts` (new)
  - `src/modules/chat/tests/markdownImage.test.tsx` (new)
  - `src/modules/chat/transcript/Markdown.tsx` (adds `img: MarkdownImage`)
  - `src/modules/chat/ChatInterface.tsx` (provider around `ChatMessagesPane`)
- **Verified:** vitest, typecheck, lint, and end to end in the Beatriz instance (image generated by the skill shown inline at 1024x1024).

## Open the sidebar without waiting for a disk scan

- **Since:** 2026-12-26.
- **Branch:** `fix/fast-startup`. Worth proposing upstream.
- **Why:** opening Studio waited for `/api/projects` to walk every transcript on disk (1.3 to 2 s with 16,304 files) and also downloaded the whole archive (6.8 MB with 12,000 archived sessions), which the E2E tunnel sends uncompressed.
- **What:** the first load reads the session index with the existing `skipSynchronization` parameter, and a full scan follows in the background 5 s later. If the index is empty, the full scan runs behind the loading screen as before. The archive is fetched when its tab opens, or at startup only when there are no active projects.
- **Files:**
  - `src/shared/api.ts`
  - `src/modules/project-workspace/hooks/useProjectsState.ts`
  - `src/modules/project-workspace/tests/projectsInitialFetch.test.tsx`
  - `src/modules/sidebar/hooks/useSidebarController.ts`
- **Verified:** vitest, typecheck, lint.

## Short answers for a turn that is read aloud

- **Since:** 2026-12-29.
- **Branch:** `feat/mobile-app`.
- **Why:** the iPhone app talks with a chat in the car (CarPlay). An answer with tables, code and links cannot be listened to.
- **What:** `options.spoken` adds a `<spoken_answer>` block to that message, for Claude only. The history, shares and the browser never show it. See `docs/fork/mobile.md`.
- **Files:**
  - `server/shared/spoken-answer.ts` (new)
  - `server/modules/mobile/mobile-chats.service.ts`
  - `server/modules/websocket/services/chat-websocket.service.ts`
  - `server/modules/providers/list/claude/claude-sessions.provider.ts`
  - `server/modules/share/share.filter.ts`
  - `src/modules/chat/visuals/VisualBlock.tsx`
- **Verified:** server tests, typecheck, lint, and a whole turn from the app in the simulator against a test Studio.
