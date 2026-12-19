# revo-flow outside Claude Code (Agent Plugins 1.1)

Since v3.19, the repository is also an [Agent Plugins 1.1](https://agent-plugins.org/specification) plugin: `plugin.json` and `hooks.json` at its root. Hosts that read that format (Codex, Antigravity CLI 1.6.1 and later, GitHub Copilot, Kiro, Grok Build…) load one portable hook. Claude Code ignores both files and keeps loading the mod from `.claude-plugin/` and `hooks/hooks.json`.

## What the portable hook does

`SessionStart` runs `node ${PLUGIN_ROOT}/portable/session-start.mjs`. The script looks at the session's folder and, when it recognises the project, adds one short note to the agent's first request: the project's own lint, type and test commands, to run before calling work done.

| Project | Commands |
|---|---|
| `package.json` | its `lint`, `typecheck`, `type-check`, `check` and `test` scripts, with npm, pnpm, yarn or bun (read from the lock file) |
| `pubspec.yaml` | `flutter analyze`, `flutter test` |
| `Cargo.toml` | `cargo clippy`, `cargo test` |
| `go.mod` | `go vet ./...`, `go test ./...` |
| `deno.json` | `deno lint`, `deno check .`, `deno test` |

Unknown project, unreadable input or any error: the script writes nothing and exits with 0, so the session starts as if the hook were not there. It needs Node on the `PATH`. It reads only the session's folder, writes nothing and makes no network request.

The flow itself (plan, sub-agents, verification gate, pull request) and the guards stay in Claude Code: the guards need `PreToolUse`, which Antigravity runs fail-open on an execution error, so they are not ported yet.

## Agent Plugins 1.1 hooks compared with Claude Code hooks

| | Agent Plugins 1.1 | Claude Code |
|---|---|---|
| Hook file | `hooks.json` at the plugin root, `$schema` 1.1.0 | `hooks/hooks.json`, or `hooks` in `.claude-plugin/plugin.json` |
| Manifest | `plugin.json` at the root, closed field list | `.claude-plugin/plugin.json` |
| Events | `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `Stop` | those, and many more |
| Handler | `command` (one executable, bare name or `./path`, never a shell string) and `args` | `type: "command"` with a shell string, plus `matcher`, `timeout` |
| Tool filter | none: the handler filters itself | `matcher` |
| Variables | `PLUGIN_ROOT`, `PLUGIN_DATA`, expanded in `args` only | `CLAUDE_PLUGIN_ROOT`, `CLAUDE_PLUGIN_DATA` |
| Result | exit 0 and one JSON object: `additional_context`, or `decision` (`allow`, `deny`, `continue`) with `reason` | exit 2 blocks; JSON with `hookSpecificOutput.additionalContext`, `decision` |
| Failure | non-zero exit or bad output: no result, never blocking | exit 2 blocks, other codes are warnings |
| `SessionStart` | once, before the first request of a new root session; not for sub-agents or resumed sessions | also on resume, clear and compact |
