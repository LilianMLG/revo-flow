# revo-flow

A Claude Code mod that turns one request into a plan, splits it between sub-agents, shows each agent's progress, and checks the result itself before calling it done.

![A revo-flow flow with mobile proof: plan, agents, verification gate, the verifier running the app on a phone, reading the screen and tapping, verdict](docs/demo-preuve-mobile.gif)

*A full v3.1 flow with mobile proof on a demo app, replayed with the panel's own drawings: plan, agents, gate, the verifier running the app on a phone, reading the total, tapping "Validate", verdict. The web proof in Chrome: [docs/demo-preuve-web.gif](docs/demo-preuve-web.gif).*

Full documentation is in French: [README.fr.md](README.fr.md).

## Installation

**Claude Code 2.1.349 or later is recommended** (`claude update`). revo-flow also loads on earlier versions (tried on 2.1.345 to 2.1.347), but they have bugs that get in a flow's way: before 2.1.349, a sub-agent can lose a very long starting prompt and cannot stop the background agents it started; before 2.1.348, a slow commit whose hook fails can erase Claude's next edits. On an older version, a toast says so once per session when a flow starts, and `/revo-flow doctor` shows it (v3.18).

Nothing to download: Claude Code fetches the repository from GitHub. Two ways, pick one.

**From a Claude Code session in a terminal:**

```
/plugin install revo-flow --marketplace LilianMLG/revo-flow
```

Answer `y` to add the marketplace, then Enter for the **user** scope. The mod is active right away.

**From any terminal, without opening Claude:**

```
claude plugin marketplace add LilianMLG/revo-flow
claude plugin install revo-flow@revo-flow
```

The mod then loads in every new session, in the terminal and in the desktop app.

**Auto-update (recommended):** in Claude Code, `/plugin` > **Marketplaces** > **revo-flow** > **Enable auto-update**. Claude Code then fetches the latest published version at the start of each session. Third-party marketplaces have auto-update off by default, so this is a one-time setting. A new version is only detected when `version` changes in `.claude-plugin/plugin.json`.

**Manual update:**

```
claude plugin marketplace update revo-flow
claude plugin update revo-flow@revo-flow
```

## Your first flow

```
/revo-flow <your request>
```

1. **Analysis.** The orchestrator reads your request and the project specs. The panel shows "waiting for the execution plan".
2. **Plan.** It decides how many sub-agents are needed (1 to 6), which model (Haiku 5.5, Sonnet 5.6 or Opus 5.6 since v3.20) and effort each one gets, and each agent's task list.
3. **Validation.** The plan is shown in full (agents, roles, why each model, numbered tasks) and waits for **Launch** or **Cancel**, in the dialog or with the panel buttons. The same plan is written to `~/.claude/revo-flow/plans/<title>.md`. No agent starts before you accept.
4. **Execution.** Each agent gets its own progress bar with "n/total" and its current task. The plan can order agents (`apres`: agents to wait for, the verifier last) and declare the files each one will change; a change outside that scope raises a toast and a "Périmètre" section in the report. An agent that depends on another one's work waits, and is resumed when that one finishes.
5. **Verification gate.** When all agents are done, revo-flow runs the project's own lint, type check and related tests itself, with commands rather than a model. It compares against a baseline taken during planning, so only **new** errors count. If the gate is green, the flow ends "verified". If it is red, the orchestrator receives the new errors and must fix them: up to 3 attempts, then you decide (finish unverified, one more attempt, or see the detail). A gate that breaks (a command timing out) no longer ends silently: it asks you to rerun it (twice at most), finish unverified or see the detail. A criterion judged `ko` by the verifier also refuses the conclusion and goes back to the orchestrator (same 3 attempts, then "Finish anyway" or "One more attempt").
6. **End.** A notification gives duration, cost and number of files, and the flow is added to the history (`/revo-flow historique`). A markdown report is written to `~/.claude/revo-flow/rapports/<title>.md`, opening with a plain-language summary (changed, verified, not verified); it links the web or mobile proof screenshots when there are any. From v3.10 it shows, for each sub-agent, the model and effort it actually used, with a warning line when they differ from the plan, and a "## Garde-fous" section when a guard flagged or refused a call.

**Budget (v3.6).** At plan validation revo-flow estimates the flow's cost from your history (or defaults) and sets a ceiling, by default twice the estimate with a 2 € floor. A toast at 80 %, then a question at 100 %: Stop, +50 %, or Let it finish. The cost is a client-side estimate, not the bill. See the `budget` option.

**Runtime proof, chosen per project.** For a flow with acceptance criteria, the verifier can ask to see the app running. revo-flow picks the proof that fits the project: a Flutter, Expo or React Native app gets the mobile proof (waiting up to 15 min for the first build); a project with a dev server gets the web proof.

**Web proof (optional, v3.0).** For a flow with acceptance criteria, the verifier can ask to see the app running. After you confirm ("Start `npm run dev` for <project> (port 3000)?"; if the port is already taken, it offers the running server and kills nothing), it browses that one origin with the Claude in Chrome extension and reports the URL visited, what it saw, console errors, 4xx/5xx responses and a screenshot. It catches blank pages, hydration errors and failing API calls that lint, types and unit tests never see. Servers started by revo-flow are always stopped at the end. No test account is ever stored: set `REVO_WEB_LOGIN` for your dev server if the app needs a login. Nuxt, Next, Vite, Astro and Angular are recognized.

**Mobile proof (optional, v3.1).** On a Flutter, Expo or React Native project, the verifier asks for the app on a device. revo-flow picks the device (a plugged-in phone over adb or Xcode first, then a running Android emulator or iOS simulator, then one to start, with its window open so you can watch), asks you ("Launch the Flutter app of <project> on SM A515F (plugged-in phone)?"), launches the app (`flutter run -d`, `expo run:android --device`, `react-native run-android --deviceId`) and tells the verifier when it is on screen. The verifier then observes it live with the `mobile` tool: screenshot (written as `capture-n.png`, read back with Read), view tree with the center of each element (Android), app log (Flutter exceptions, render overflows, logcat errors), tap, swipe, type, back key. Every action shows in the panel while it happens, even when the verifier runs in the background. The app, and the emulator if revo-flow started it, are stopped at the end; a phone or an already running emulator is never touched. On iOS only screenshots (simulator) and the log are available.

**Architecture review (mandatory, v3.2).** Every verified flow ends with an architecture review: the verifier also judges an `ARCHI` step, even when the plan has no criteria. It compares the whole branch (or PR) with the point where it leaves the default branch, and checks that each new or changed file sits where the project keeps its peers, follows the project's naming and layering, and redefines nothing that already exists (types, functions, components). revo-flow gives it the project's architecture documents and computed hints (a file placed away from its peers, a file name already taken, a definition that already exists elsewhere). Once the gate is green, the flow cannot conclude without an `ARCHI` verdict; a `ko` must be fixed and reviewed again (3 attempts, then you decide). Turn it off with the `architecture` option. Small requests skip it (light mode, `leger` option): a plan with a single agent (verifier aside) that declares 1 or 2 files and has no criteria only needs the gate.

A red flow means the gate still finds new lint, type or test errors, or a function changed by the flow with a CRAP score above 30. It never means the agents' own claims were doubted: "I ran the tests and they pass" does not count, only what revo-flow ran. Errors that were already there before the flow are shown separately and do not block.

**Report from git, low effort for side tasks (v3.11).** The report's "Fichiers modifiés" list and the flow note's come from `git status` compared with the starting state the gate recorded: files marked by a tool that git sees changed, grouped by agent; files git sees changed without a tool (command or formatter, deletions and renames noted) in an "outside tools" group; files back to their starting content are dropped and counted. Commits made during the flow count (merges and pulled commits don't); a marked file git doesn't track (ignored) stays listed; a project in a sub-folder of the repository is compared with its own paths. Without git or a root, the tools' list is kept with the note "liste des outils : git indisponible"; without a gate, or after a reload of the mod during the flow, with "liste des outils : départ inconnu". Side tasks run at `low` effort: the cache rerank (Haiku) and, by the orchestrator's instruction, the Explore scout and pure file-search or summary agents.

**Gate without the Stop hook (v3.10).** Another plugin can skip revo-flow's `classic.Stop` hook (cc-plugin-sec-default does). The gate would then not hold the end of the orchestrator's turn, so revo-flow judges it itself at the end of the turn (fallback): green, the flow ends; red, the orchestrator is resumed with the error report. The skip is counted in the store and shown once per session by a toast; `/revo-flow doctor` has a `Porte de fin` line.

Without `/revo-flow`, the mod does nothing, except the merge guard.

**Papercuts and stuck agents (v3.7).** Idea from Uber Engineering's 24 November 2026 article on evaluating agent skills. A sub-agent hit by a broken command, script or doc reports it with the `mcp__revo-flow__papercut` tool instead of retrying; reports are stored per project (merged when repeated, 50 at most) and the most seen ones are recalled, with their workaround, to later flows. After 3 failed tool calls in a row an agent is flagged as stuck (toast, panel, hint in the tool result). Sub-agents' final answers are capped at 15 lines. `/revo-flow papercuts` lists them, `/revo-flow papercuts clear` erases them.

**Session review, evals and taste (v3.13).** Ideas from Greg Isenberg's article on agents: reread the last sessions, keep a change only if the score goes up, and let refusals fill a taste file. Every flow report now ends with an invisible one-line block (`<!-- revo-flow:bilan {…} -->`: revo-flow version, gate, blind gate, criteria counts, architecture, cheating, proofs, agents, cost). `/revo-flow bilan [n]` rereads the last n reports of the current project (30 by default; older reports are parsed from their sections and grouped as "avant 3.13"): one line per flow, `solide` (green gate that saw files, every criterion ok, architecture compliant, no cheating), `fragile` (green gate, nothing more) or `rouge`, with what went wrong; the 5 most frequent failures; and a score per revo-flow version (% solid, % criteria proven, % unverifiable or without verdict, cheating per flow), the latest compared to the previous one: `garde` when % solid goes up without % proven going down, `à revoir` when one goes down, `trop peu de flows` under 5 flows. When you refuse or have a result redone ("no", "redo", rejected PR or mockup), the orchestrator calls the `mcp__revo-flow__gout` tool with what was refused and why, in one sentence, plus a rule ("toujours …" / "jamais …") when one is clear; secrets are masked. Entries are merged by reason, kept per project or globally (50 each), and the 15 most seen go into the orchestrator's context at the next `/revo-flow`, to be passed on to the agents that produce something visible. `/revo-flow gout` lists them, `/revo-flow gout clear` erases them after confirmation.

**A verifier that sees, an honest gate (v3.14).** The verifier's Bash stays read-only but no longer stops at the exact confirmed commands: a targeted variant passes (same program and subcommand, the confirmed words before `{fichiers}`, then repo paths or harmless options), for lint, type and test commands only. Options that write or cheat are refused (`--fix`, `--write`, `-u`, `--update-goldens`, `--watch`, `-o`/`--output`, `--coverage…`, `--reporter-outfile`…), and guard options of the confirmed command (`--noEmit`, `--run`, `--output=none`, `--check`) must be kept. New readers: `rg`, `find` (no `-exec` or `-delete`), `jq`, `diff`, `cmp`, `stat`, `file`, `sort`, `uniq`, `cut`, `tr`, `plutil -lint`/`-p`, `git rev-parse`, `git branch`, `git worktree list`, and read-only `gh` (`pr view|list|diff|checks`, `issue view|list`, `run view|list`, `gh api` in GET). Chains, redirections and substitutions are still refused, and the refusal now lists the flow's confirmed commands and what `{fichiers}` means. The gate is honest: when no command concerned a file of the flow, it says "non vérifié : porte aveugle" (without blocking the end of the flow) instead of "vérifié ✓"; the PR is still offered, and its question and description say so. A flow with no modified file says "rien à vérifier" and offers no PR, since there is nothing to push. A cheat found in the diff (`.skip`, removed assertion, `as any`, `@ts-ignore`…) keeps the gate red: the orchestrator gets the lines and fixes them, or submits each one to you through the `exception` action.

**Mobile launch and neighbouring worktree (v3.15).** The mobile proof launches the app the way the project does: the `dart` configurations of `.vscode/launch.json` (comments allowed), otherwise the product flavors of `android/app/build.gradle(.kts)` with `--dart-define-from-file=env/<flavor>.json` when that file exists, otherwise a bare `flutter run`. On iOS, `--flavor` is only passed when the matching Xcode scheme exists. The configuration and device you pick are kept per project: the next flows offer them in one tap (`Lancer (staging sur SM A515F)`, `Changer`, `Pas cette fois`), and `/revo-flow doctor` shows the retained command. A build that fails fast ("no .apk", unknown flavor, Gradle error, missing env file) is reported at once with the configuration tried. When a criterion or the verifier's task asks for mobile proof, the launch question comes as soon as the other agents are done, and the verifier waits for that launch. When every write of the flow outside the root lands in a single other worktree of the same repository (`../router_app-1021`), the gate runs its commands and computes its files and diff there, the report and the `revo-flow:bilan` block name it with its files, and the guards no longer flag those writes as outside the repo; with two worktrees, nothing changes. Since v3.16.1 the verifier works there too: its task gives the worktree and the exact command, `cd "<worktree>" && flutter analyze` (and `git -C "<worktree>" diff`), and its filter accepts that single chain, a `cd` to exactly the worktree the gate adopted (or the root) followed by a command it may already run from there; another `cd`, `&&`, `;`, `|` or folder is still refused. Before, it ran from the session root, on main's code, and its criteria ended "non vérifiable" while the commands passed. Its architecture review also reads the branch in the worktree. Since v3.16.2 the verifier may also run Deno through the official image when the project does so for lack of a local Deno (Supabase Edge Functions): `docker run --rm -v "$PWD:/repo:ro" -w /repo denoland/deno:<version> deno test|check|lint|fmt --check …`, with no confirmed command needed, provided the image is `denoland/deno`, `--rm` is given, every `-v` mount is a repo path mounted read-only (`:ro`), docker options stay within `-v`, `-w`, `-e`, `--env-file` (from the repo), `-i`, `-t`, `--init`, `--network none|bridge|default`, `--platform`, `--pull missing|never`, `--entrypoint deno`, and no deno option writes or widens permissions (`-A`, `--allow-all`, `--allow-write`, `--allow-run`, `--fix`, `--watch`, `--coverage`…). Write `deno` after the image: the image's entry script does not know `check`.

**Shorter test runs (v3.16).** Measured over 7 days of flows in a Flutter app (409 test files): the gate only runs related tests, but sub-agents ran whole folders and full suites themselves, despite the instruction, sometimes several at once (one suite took an hour). The instruction becomes a refusal, plus a lock. During a flow whose gate is active, an implementing sub-agent's test command (`flutter test`, `dart test`, `fvm flutter test`, `npm test`, `npm run test…`, `yarn test`, `pnpm test`, `npx vitest`, `vitest`, `npx jest`, `jest`, `bun test`) is refused when it names no test file, or targets a folder, a glob or a name filter; the test files it writes or edits, named (`flutter test test/x_test.dart`, with `--plain-name` or `-t`), pass. `cd … &&`, `FULL_TESTS=1 …`, `sh -c` and `cmd /c` are followed. The orchestrator, the verifier, an Explore agent, a session outside a flow and a gate set to `off` are never refused, and the agents' instructions say the same. A machine lock allows one test command at a time, across all sessions, orchestrator, sub-agents, outside flows and the gate included (the gate takes it around its tests, not lint or types). It is a file, `~/.claude/revo-flow/tmp/tests.lock`, naming its holder (actor, project, short command) and since when, refreshed every 20 s; an abandoned lock (no heartbeat for 90 s, announced duration exceeded, or holder of this session gone) is taken over. A command waits at most 10 minutes (`VERROU_ATTENTE_MAX_MS`), then is refused with who holds the lock and since when; the gate runs anyway past that and notes it. After writing the lock, the taker waits a random 100 to 400 ms and reads it back: of two simultaneous takes only the last write keeps the lock, the other goes back to waiting. A command the verifier may not run is refused by its filter before waiting for the lock. If the pause process (`sleep`) fails, waiting falls back on the mod's clock within the hook's budget, then the command is refused at once with the reason. A background test command (`run_in_background`) keeps the lock for its `timeout` (10 minutes by default) plus one minute: the engine does not tell a hook when a background task ends.

**Deno at the gate (v3.17).** The gate now detects Deno in the CI, native (`deno test`) or through the official image (`docker run --rm -v "$PWD:/repo" -w /repo denoland/deno:2.9.6 test …`, even split over lines ending in `\`). It also reads the GitHub workflows, which it did not see before: `.github/workflows` is hidden, so absent from the graph, and the gate and the doctor now list it on disk. It proposes `deno test` (tests), `deno check` (type check), `deno lint` and `deno fmt --check` (format) for the whole project, run only when the flow touches a file in their folders: a Dart-only flow does not run Deno, a flow touching `supabase/functions/` runs it once. Through Docker the repo is mounted read-only (`<root>:/repo:ro`, `--rm`, `NO_COLOR=1`), and a trap reminds that Docker must be running. Options that write (`--fix`, `--watch`, `--coverage`, `--allow-write`, `--allow-run`) are dropped, and `-A` becomes the read rights (`--allow-read`, `--allow-env`, `--allow-net`, `--allow-sys`, `--allow-import`). A red test gives its file and name, with the `error:` line as detail. `deno check` gives `TS2322` and its message, lint its rule, and `fmt --check` each file to reformat. Container paths (`/repo/…`, `file:///repo/…`) are mapped back to the repo. revo-flow records the version of its detection: workflows that newly show up among the manifests do not reopen the whole question, a project confirmed before v3.17 is detected again once, and the question only comes back if Deno commands appear ("Nouveau depuis ta dernière confirmation : …"). A command you had removed does not come back. The verifier sees these commands with `"$PWD"`, which its filter accepts, and a confirmed container command opens no variant.

**Attached images (v3.18).** A screenshot or mockup pasted with your request used to reach the orchestrator only; sub-agents got its description. They now get the path of each image in their prompt and open the ones that matter to their task, the verifier included. An image sent in a message during a flow is kept for the agents still to be launched, and the orchestrator gets its path to pass on to an agent already at work. Copies go to the session's own folder (`~/.claude/projects/<project>/<session>/tool-results/`), where Claude Code already keeps its own, never to the repository, the report or the vault; the last 10 images of a flow are kept. The `attachments` field of `UserPromptSubmit` (Claude Code 2.1.348) is not used: tried on 2.1.349, it is absent when the image comes with a command, so with `/revo-flow`, and a managed plugin can skip that hook. revo-flow reads the path Claude Code writes in the transcript for the request, and the image bytes (`prompt.submit`) for later messages. Attached PDFs are not passed on.

**Code Mode (v3.6.1).** revo-flow runs under Claude Code's experimental Code Mode (`CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1`), where the model's only tool is `REPL`. Tried on Claude Code 2.1.332: the merge guard refuses a push to `main` and `gh pr merge` made from a script, a tool removed from an agent does not exist in its script, and a full flow runs. Not tried: a flow with the gate, frozen tests and the verifier. `/revo-flow doctor` shows whether Code Mode is on. v3.10: a managed plugin (cc-plugin-sec-default) once skipped revo-flow's `classic.Stop` hook: the gate ran in the background (green) without holding the turn. The end-of-turn fallback now judges it; a red gate under Code Mode is not tried yet.

**Delivery (v3.4 GitHub, v3.5 GitLab).** At the end of a verified flow, on a GitHub repository with `gh` logged in or a GitLab one with `glab` logged in (self-hosted included), revo-flow offers to open the PR (the MR on GitLab) (Draft, Ready for review, or Not now; on a branch that already has an open PR, Push to the PR). With your consent it runs the commands itself: a `revo/<title>` branch when you are on the default branch, a commit of the flow's files only, in the style of your recent commits, a named push, and `gh pr create` or `glab mr create` with the flow report as the description. A self-hosted GitLab is recognized once `glab auth login --hostname <host>` is done, or from a `.gitlab-ci.yml`. It never merges: type `/ship` for the review and the watch, merging stays with you.

**Merge guard (v3.3).** In every session, in a flow or not, revo-flow refuses any Claude command that would merge a PR or MR (`gh pr merge`, `glab mr merge`, the GitHub and GitLab merge APIs), arm auto-merge (`--auto`, `merge_when_pipeline_succeeds`, GitLab push options), or push to the default branch (`main`, `master`, `origin/HEAD`, `--all`, `--branches`, `--mirror`, direct writes through the API). A push must name its branch: `git push` or `git push origin HEAD` is refused, `git push -u origin <branch>` passes. Fixing, pushing a work branch, opening or updating a PR or MR still pass; merging stays with you. It also covers the commands Claude types while `/ship` or `/steward` watches a PR. It is a second barrier, not the guarantee: protect the branch on the server (approval required, merge restricted to maintainers).

**Flow guards (v3.10).** During a flow, the orchestrator and each sub-agent go through three guards on their tool calls: **secrets** (reading `.env`, keys, `~/.claude/*.json`, through `Read` or a command), **destructive** commands (`git push --force`, `git reset --hard`, `git clean -fdx`, `rm -r` outside the repo, `DROP TABLE`, `curl … | sh`) and **writes outside the repo** (`Edit`, `Write`, `NotebookEdit`; the session's scratchpads, `~/.claude/revo-flow` and `~/.claude/plans` pass). Option `garde`: `avertir` (default) shows a toast and lets the call pass, `refuser` refuses it with its reason, `off` disables. Outside a flow nothing is guarded. Each trigger goes to the journal (`garde: { avertis, refus }`) and to a "## Garde-fous" section of the report. Not covered: detecting a prompt injection, an unknown variable in `rm -rf $DIR`, a `cd` that changes what a following `rm` targets, a heredoc given to `bash`. It is a best-effort reading of the command: a detoured command can pass.

## Obsidian vault (v3.9, optional)

The cache knows the **code**; the vault holds what the code does not say: the **people** and the **decisions** (why a choice was made, what was ruled out, conventions, traps already paid for). revo-flow can read your Obsidian vault when a flow starts and leave a note when it ends. Full details in [README.fr.md](README.fr.md#coffre-obsidian-v39).

**Opt-in.** The `coffre` option is empty by default. Without a vault, revo-flow behaves exactly as in 3.8.0: same `/revo-flow` context, same agent prompts, same tools, nothing read or written, no toast.

- **Read.** An orchestrator brief of at most 800 tokens, after the cache brief (conventions notes, then the 6 best notes for the request); an excerpt of at most 300 tokens at the end of each sub-agent's prompt (3 notes at most, those its mission cites); the `mcp__revo-flow__coffre` tool: `chercher` (keywords, 10 notes at most), `lire` (a note, in parts of 2,000 tokens), `noter` (orchestrator only).
- **Written.** One note per flow, after the gate, in `<vault>/<coffreDossier>/YYYY-MM-DD <title>.md`. "Constaté par revo-flow" (gate, criteria, duration, cost, notes served, report path, files, papercuts: measured) is kept apart from "Déclaré par l'orchestrateur, non vérifié" (what the orchestrator declared with `noter`). The file name is unique (never overwrites), a "Flows revo-flow" hub lists the notes, and without `noter` a safety-net note with the measured part only is written. Nothing for a stopped flow or a read-only vault.
- **Privacy.** revo-flow sends nothing off the machine, but what it injects goes to the model like any file read. Never read: `.obsidian`, `.trash`, `.git`, `node_modules`, Obsidian's templates folder, `coffreExclus` folders, notes tagged `prive` or with `revo-flow: non` in their frontmatter. Secrets (keys, tokens, JWTs, passwords, URLs with credentials, e-mail addresses) are masked on read and on write.
- **Missing or unreadable vault.** One toast per session, the flow goes on without it.
- **Enable it.** `/config`, `coffre`: the vault path (`~/Obsidian/Cerveau`); several vaults separated by `;`, `~` accepted.

The flow report gets a "## Coffre" section (notes served, tokens injected, a link to the flow note, or why it was not written: safety net, read-only, unreadable vault, stopped flow, failed write; absent without a vault), the journal keeps `coffre: { servies, injecte, ecrite }`, and `/revo-flow doctor` a `Coffre` entry (one line per vault, then exclusions and write folder or read-only). Under Code Mode the vault goes through the same channels as the cache and the papercuts (command context, end of the agents' prompts, MCP tool). Tried on Claude Code 2.1.332: the brief arrives in the command context, and `chercher` and `lire` answer from a script (`tools['mcp__revo-flow__coffre'](…)`); the flow note is written to `Cerveau/revo-flow/Flows/`, with the "Flows revo-flow" hub.

## `/revo-flow doctor`

Run it first on a new project. It is read-only: it shows what revo-flow detected and what it will do there, without running or changing anything.

- the stack it recognized;
- the verification commands it would use (lint, type check, related tests), and where each comes from;
- the baseline of existing errors;
- the project cache (file graph, feature sheets);
- the installed agents it can offer to the orchestrator;
- the `Web` line: dev server command and port for the web proof, where they come from, which browser tools are available, and whether `REVO_WEB_LOGIN` is set; on a mobile app, a `Mobile` line instead: framework, platforms and the devices seen (plugged-in phone, emulator, simulator);
- the `Coffre` entry (v3.9): disabled without a vault; otherwise one line per vault (`Cerveau : 412 notes`, "not indexed yet" until the index is loaded, or "unreadable (reason)"), then `exclusions · write folder` (`écriture dans Cerveau/revo-flow/Flows`) or read-only; the vault is never read for it;
- the `Porte de fin` line (v3.10): when another managed plugin skipped revo-flow's `classic.Stop` hook, how many times and when for the last one, and whether the fallback is active;
- the `Claude Code` line (v3.18): the session's version, and what upgrading fixes when it is older than 2.1.349;
- known pitfalls for this project.

## Commands

| Command | Effect |
| --- | --- |
| `/revo-flow <request>` | start a flow |
| `/revo-flow statut` | where each agent stands |
| `/revo-flow panneau` | show or hide the side panel |
| `/revo-flow historique [n]` | the last n flows: date, duration, cost, agents, failures |
| `/revo-flow stop` | stop the running agents and the orchestrator's turn, after confirmation |
| `/revo-flow doctor` | what revo-flow found on the project (read-only) |
| `/revo-flow papercuts [clear]` | friction reports filed by agents on this project (v3.7) |
| `/revo-flow bilan [n]` | the last n flows of this project (30 by default): solid, fragile or red, recurring failures, score per revo-flow version (v3.13) |
| `/revo-flow gout [clear]` | your taste, learned from your refusals, global and for this project (v3.13) |
| `/revo-flow steward` | writes `.claude/skills/steward/SKILL.md`, the PR house rules read by `/ship` and `/steward` follow-up (Mac, Linux) and by PR Steward in the cloud: papercuts seen at least twice, confirmed check commands to run before pushing, flaky tests, traps; only the generated block between markers is rewritten, your own rules are kept; written after confirmation, never committed |
| `/revo-flow version` | the mod version |
| `/revo-flow cache` | the project's file graph and feature sheets |
| `/revo-flow cache build` / `clear` / `<keyword>` | rebuild, delete, or search the cache |

An interrupted flow (Claude Code restarted) can be resumed or abandoned at the next start.

## Options

Set in `/config`.

| Option | Default | Effect |
| --- | --- | --- |
| `validerPlan` | yes | ask for Launch or Cancel before agents start |
| `conflits` | `avertir` | file already changed by another running agent: `avertir` shows a toast, `refuser` blocks the edit |
| `notifier` | yes | system notification when a flow ends or an agent fails |
| `verif` | `bloquer` | `bloquer` refuses the end of a flow while new errors remain, `observer` checks and shows without blocking, `off` does not check |
| `budget` | `auto` | cost ceiling per flow (v3.6): `auto` is 2 × the plan's estimate (2 € at least), a number is a ceiling in euros, `off` or `0` disables it; alert at 80 %, question at 100 % (Stop, +50 %, Let it finish) |
| `papercuts` | yes | `papercut` tool for sub-agents, known papercuts recalled to later flows, stuck-agent alert after 3 failed tool calls in a row; `non` turns it off (the 15-line final answer cap stays) |
| `crap` | yes | CRAP score in the gate: a function changed by the flow above 30 is a new error |
| `cache` | yes | inject the project cache brief and feature excerpts, and offer the `cache` tool |
| `web` | `extension` | web proof by the verifier: `extension` starts the dev server (after confirmation) and browses with Claude in Chrome, `devtools` also declares the Chrome DevTools MCP as a fallback, `off` disables it |
| `mobile` | `appareil` | mobile proof by the verifier (v3.1): `appareil` picks the device (plugged-in phone, else an emulator or simulator started with its window), launches the app after confirmation and observes it live with the `mobile` tool, `mcp` also declares the mobile-mcp server, `off` disables it |
| `livraison` | yes | delivery (v3.4 GitHub, v3.5 GitLab): at the end of a verified flow, offer to open the PR or MR (draft or ready); revo-flow branches, commits the flow's files, pushes the named branch and runs `gh pr create` or `glab mr create` with the report; never merges; `no` offers nothing |
| `gardeMerge` | yes | merge guard (v3.3): refuse any Claude command that merges a PR or MR, arms auto-merge or pushes to the default branch, in a flow or not; `no` turns it off |
| `garde` | `avertir` | flow guards (v3.10): secrets read, destructive commands, writes outside the repo, during a flow; `avertir` warns and lets it pass, `refuser` blocks with the reason, `off` disables |
| `architecture` | on | mandatory architecture review by the verifier at the end of each verified flow (v3.2): files in the right place, project conventions, nothing redefined; the gate waits for its verdict; off makes the verifier optional again |
| `leger` | on | light mode for small requests: a plan with a single agent (verifier aside) that declares 1 or 2 files and has no acceptance criteria runs the gate only, without the architecture review or a verifier; the plan dialog and the report say so; off keeps the architecture review on every verified flow |
| `agents` | yes | offer your installed agents (project, personal, enabled plugins) to the orchestrator |
| `coffre` | empty | Obsidian vault(s) revo-flow may read (v3.9): paths separated by `;`, `~/` accepted. Empty: integration off, as in 3.8.0 |
| `coffreEcriture` | yes | revo-flow may write to the vault (one note per flow, the `noter` action); `no`: read-only. No effect without a vault |
| `coffreDossier` | `revo-flow/Flows` | folder for flow notes, relative to the first vault; an absolute path or one leaving the vault falls back to the default |
| `coffreExclus` | empty | vault folders (or notes) never read, relative to the vault, separated by `;`; `.obsidian`, `.trash`, `.git` and `node_modules` are always excluded |

## What revo-flow runs and sends

revo-flow makes no network request of its own and collects no usage data. Everything it keeps stays on your machine, in `~/.claude/revo-flow/` and in Claude Code's plugin store. The commands below are the only things it starts, each for a reason you can see:

- **Your project's checks** (lint, type check, related tests, coverage for the CRAP score): the commands it finds in your CI and `package.json`, or the ones you confirm. `/revo-flow doctor` lists them.
- **git, and `gh` or `glab`**: only at the end of a verified flow, after you choose to open the pull request (branch, commit of the flow's files, named push, PR). They talk to your Git host with your own credentials. revo-flow never merges.
- **Web proof**: your dev server (`npm run dev`…), started only after you agree, stopped at the end of the flow. With the `web` option set to `devtools`, the verifier also gets the Chrome DevTools MCP server (`npx chrome-devtools-mcp@1.14.0`, downloaded from npm).
- **Mobile proof**: `adb`, the Android emulator, `xcrun simctl` and your app's run command (`flutter run`, Expo, React Native), only after you agree; the app, and an emulator it started, are stopped at the end. With the `mobile` option set to `mcp`, the verifier also gets `npx @mobilenext/mobile-mcp@1.0.21`.
- **Obsidian vault** (optional, off by default): read at the start of a flow, one note written at the end, only in the folders you set.
- **Claude**: the cache's tie-breaker and the sub-agents go through Claude Code's own model connection, like any other request of your session.

The hosts these parts can reach are declared under `network.hosts` in `.claude-plugin/plugin.json`.

## Other agents (Agent Plugins 1.1)

The repository is also an [Agent Plugins 1.1](https://agent-plugins.org/specification) plugin (`plugin.json` and `hooks.json` at its root), for Codex, Antigravity, GitHub Copilot, Kiro and other compatible hosts. There, one portable `SessionStart` hook reminds the agent of the project's lint, type and test commands before it calls work done. The full flow stays in Claude Code. Details and the differences with Claude Code hooks: [docs/agent-plugins.md](docs/agent-plugins.md).

## More

- [README.fr.md](README.fr.md): complete documentation (in French).
- [docs/](docs/): design notes and R&D for the cache, the verified flow and v3.

## License

[MIT](LICENSE)
