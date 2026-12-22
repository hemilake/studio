# Private chats

A button at the top right of a new chat keeps it out of the owner's Hemilake. It is chosen before the first message and fixed from then on: what the lake already holds cannot be made private, and what was said in private is not recorded later. The session row (`sessions.is_private`) decides on every turn, never the client.

"Private" is about Hemilake. The model provider still receives the conversation, and Studio still lists it and keeps its transcript on this machine.

## Claude

The turn runs with a Claude Code profile of its own (`CLAUDE_CONFIG_DIR`), `<Claude directory>/private` by default:

- No plugins, no MCP servers, no `HEMILAKE_*` variables, no hook that names Hemilake. The owner's other settings and hooks are copied to the profile on every turn.
- Skills, `CLAUDE.md` files, memory and project settings are not loaded. With the home as working directory, project settings are the owner's own `settings.json`, which enables the plugin.
- Transcript, history and memory are written in the profile, so tools that read `~/.claude/projects` do not see them. Studio's indexer and watcher read both.
- The sign-in is the owner's: `CLAUDE_SECURESTORAGE_CONFIG_DIR` keeps Claude Code on the main profile's credentials.

## Codex

The turn runs with `--config` overrides that turn off hooks, plugins, memories and every configured MCP server. Its transcript stays in `~/.codex/sessions`, because Codex has no setting to move only that.

## Limits

- Cursor, OpenCode and Antigravity do not offer the button, and the server refuses a private session for them.
- A private chat cannot be forked, and adversarial mode is off in it: the CLIs it calls have their own Hemilake hooks.

## Models that are always private

| Variable | Meaning |
|---|---|
| `CLOUDCLI_CLAUDE_PRIVATE_MODELS` | Comma-separated ids of custom Claude models whose chats are always private. |
| `CLOUDCLI_CLAUDE_PRIVATE_BASE_URL` | Anthropic-compatible server for them, instead of the usual one. Titles and subagents go there too. |
| `CLOUDCLI_CLAUDE_PRIVATE_CONFIG_DIR` | Another place for the private profile. |

All optional.
