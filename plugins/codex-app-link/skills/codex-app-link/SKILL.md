---
name: codex-app-link
description: Create Codex threads and message desktop, CLI, or Tern Codex chats, then wait for and read their replies. Use when the user asks to message, direct, steer, start, check on, or hand work to a Codex thread or agent (often given as a thread ID like 01a10323-9edd-...), or to run Codex as a sub-agent.
---

# Codex App Link

`scripts/codex-thread.mjs` sends messages through the Codex desktop app, the shared CLI daemon, or the Tern window plugin. The thread can be in the background. Replies come from Codex's session files. By default, output is compact text:
- one line of `key=value` scalars;
- then the agent's reply (`lastAgentMessage`) as raw, unescaped text.

Add `--json` only when you need every field. Do not pipe JSON through `jq` into your context. Errors are one-line JSON on stderr, with exit code 1.

Set `CT` to the script inside this skill's base directory, **fresh in every session**:

```bash
CT=<skill-base-dir>/scripts/codex-thread.mjs
node $CT version        # confirms the version and path you are actually running
```

Never reuse a `.../codex-app-link/<version>/...` path remembered from an earlier session or a summary. Plugin updates install side by side, so an old path keeps running the old version and misses its fixes and scripts.

## Connecting the desktop app

On ChatGPT.app 26.1209.22210, start the app with `node "$CT" launch` each time you launch it. If the app is already running normally, finish active work and quit it first. Never quit a user's running app automatically. The command reports `connected=true` after the bundled server answers. It leaves an already connected app running.

All local operators with access to the same Codex home and its Unix sockets can now use the commands below. Each must run this updated script. `status` shows `via=desktop` for a loaded thread. Check the returned turn ID to verify steering. `--steer` on this connection fails if no turn is running. Use `--start-if-ended` only if a new turn is acceptable.

If `status` shows `via=codex-queue`, the current GUI was launched without the adapter. Only idle sends to loaded threads work through this fallback. `mode=pending` means the CLI accepted the message but delivery is unconfirmed. Check the thread before retrying. To restore full control, quit when safe and use `launch`. Older apps that still expose `ipc.sock` can continue to run as before.

**Terminal sessions.** A thread open in a terminal `codex` session is held by the shared local app-server daemon
(`~/.codex/app-server-control/app-server-control.sock`), not the app, so the app can never take it over. `send`
detects this (`status` shows `loadedInDaemon=true`) and talks to the daemon instead: `--steer` injects into the
daemon's active turn, with that turn id as a precondition, and a plain send starts a turn when the thread is idle.
Either way the message lands in the instance shown in the terminal.

### Tern Codex chats

For Tern’s built-in Codex ACP chat, run `tern plugin install "$(dirname "$CT")/../tern"` once. The window plugin uses a private, per-user Unix socket. It requires Tern and Node.js on PATH. It installs no Codex hooks. Keep using the normal commands with the chat’s `CODEX_HOME`. Check for `via=tern` and `loadedInTern=true` on `status`.

App Link matches the Codex thread writer to the Tern pane. A send requires a clear composer. Handle drafts, attachments, prompts, access changes and slash commands in Tern. Steering and interruption check the current turn before dispatch and verify the actual turn ID afterward. Tern selects the turn at dispatch time. If delivery is uncertain, read the chat before taking further action. A queued Tern message remains bound to Tern. If its pane was closed or the composer blocked delivery, reopen the chat, clear the obstruction and use `queue <thread>` to restart delivery.

Requires macOS, ChatGPT.app installed in /Applications and Node.js 22.5 or later with `node:sqlite`.

Multiple instances can run together. Set `CODEX_HOME` on every command to select the thread index, server and follow-up queue. At launch, set `CODEX_ELECTRON_USER_DATA_PATH` to the secondary instance’s existing app data directory. Leave it unset for the default profile. App Link sends deep links to the matching process. macOS may ask for Automation permission.

| Command | Purpose |
|---|---|
| `node $CT launch` | Start the desktop with App Link control or verify the existing connection |
| `node $CT list [--limit N] [--cwd DIR]` | Recent threads (id, title, cwd, updated) |
| `node $CT status <id>` | `status` (idle/active), current `turnId`, `runningFor`, `queued`, `lastAgentMessage`, `loadedInApp`, `loadedInDaemon` |
| `node $CT new --cwd DIR --text "..." [--timeout SEC] [-- <codex exec args>]` | Create a thread with the CLI, run its first turn, then load it in the app. Returns `threadId` and `finalMessage` |
| `node $CT send <id> --text "..." [--wait] [--timeout SEC]` | Start a turn in an idle thread through the app. `--wait` blocks until it finishes and returns `lastAgentMessage` |
| `node $CT send <id> --text "..." --queue` | New follow-up work: starts a turn if the thread is idle; otherwise queues it and delivers it as a new turn when the running turn ends, one per turn |
| `node $CT send <id> --text "..." --steer` | Input for the running turn's own work only: answer its question or correct it |
| `node $CT queue <id> [rm QUEUE_ID \| clear]` | List, remove or clear queued follow-ups (`$CODEX_HOME/codex-app-link-queue/`) |
| `node $CT wait <id> [--timeout SEC] [--settle SEC] [--stall SEC] [--until-question] [--expect REGEX]` | Block until the **thread** is done (see "Waiting for results"). Prints `result`: `done`, `stalled`, `timeout`, `question` or `paused` (exit 0, 3, 4, 5 or 6), plus `lastAgentMessage` |
| `node $CT read <id> [--last N]` | Final replies of the last N turns |
| `node $CT result <id> [--marker RESULT] [--turns N]` | The latest `RESULT` block in recent replies (in or out of a code fence), parsed into `key=value` lines. Exit 6 if there is none |
| `node $CT watch (<id>... \| --tracked) [--expect REGEX] [--cursor FILE]` | One event line per `STARTED`, `QUESTION`, `APPROVAL`, `COMPACTED`, `MAINTENANCE` (if configured), `RESULT`, `PAUSED`, `DONE`, `STALLED`, `MISSING`, `FOUND` or `UNPARSED` (a complete session line that failed to parse: an event may be lost, so read the thread), across several threads (see "Managing several threads") |
| `node $CT track add <id> --name N [--role R]` / `track rm N` / `track list` | The project's thread registry at `<git root>/.codex-app-link.json`. Every command then accepts the name in place of the ID |
| `node $CT version` | The plugin version, script path and registry path |
| `node $CT questions <id> [--all] [--since ISO]` | Formal questions the thread asked (`request_user_input*`), unanswered by default, with options and the answer. Exit 5 if any are pending |
| `node $CT open <id>` | Make the app load a thread without sending anything |
| `node $CT access <id> full [--no-open]` | Apply the composer's Full access setting to this thread when authorized. The current app updates the running turn's approval reviewer and applies the permission profile from the next turn. |
| `node $CT interrupt <id>` | Request cancellation of the current turn by ID. Verify `lastTurnStatus=aborted` with `status`. |
| `node $CT fork <id>` | Create a separate thread with the source history. The source keeps running. |

Long messages: `--file path` or `--stdin` instead of `--text`.

## Waiting for results: the only supported method

Run exactly this as a background command, and act when it exits:

```bash
node $CT wait <id> --timeout 10800        # run_in_background; one command, no loops
```

- **It waits for the thread, not a turn.** It returns when the thread has been continuously idle for `--settle` seconds (default 45). Codex often chains turns: compaction, auto-continue, or context maintenance by other plugins. A turn can also end without a normal completion event. The settle window absorbs chained turns, and nothing is pinned to a turn ID.
- **It cannot hang silently:**
  - `result: "stalled"` (exit 3): the thread claims to be active, but its session file has not been written for `--stall` seconds (default 2700, 45 min). **Verify before acting:** a silence of 15+ minutes is normal while a high-effort model reasons, or while a long command runs, because neither writes to the session file until it finishes. Check the last session-file write and running processes. If it is still writing or a process is running, restart `wait`. Treat the turn as dead only if it stays silent past the threshold with nothing running.
  - `result: "timeout"` (exit 4): the overall `--timeout` (default 3h) was reached. The current state is printed.
- **On exit, read `result` and `lastAgentMessage` from its output, then judge the work yourself.** Do not require a particular reply format.
- **Questions don't end a wait unless you ask.** Codex asks formal questions with `request_user_input_async`. It is accepted at once and the turn keeps running, so a plain `wait` never returns for it, and the worker proceeds on its own default. Use `wait --until-question` (`result: "question"`, exit 5), or run `codex-progress.py`, which prints `QUESTION` lines. Then answer with `send <id> --steer`. Run `questions <id>` before closing out any handoff.

Never do any of these (each has caused missed completions):

- wait on a specific turn ID (`wait --turn X`, or `send --wait` followed by its turn);
- loop on a regex for an expected report string (e.g. `RESULT slice=`);
- write hand-rolled shell loops around `wait` or `status`.

`--turn` is still accepted, but it only lets an earlier finish count; it never blocks on that turn.

## Watching progress live (process work)

`wait` reports only that a thread finished. For **process work**, meaning live QA tests, computer-use or UI driving, deploys and ops steps, also stream the thread's progress, so that a blocked approval prompt, a missing plugin runtime or a stalled step surfaces within minutes:

```bash
python3 <skill-base-dir>/scripts/codex-progress.py <id> 240   # run under a background monitor
```

It prints one line per new assistant note (`NOTE`), formal question (`QUESTION`, with its options), approval-request event (`APPROVAL_WAIT`) and turn end (`TURN_END`). After 240 seconds without a session write it prints a `SILENT` line; check it before acting, because a silent model may just be reasoning. Run it **alongside** `wait`, not instead of it. Ask the Codex worker to post a short progress note after every step. For **implementation work** (coding a scoped handoff, running tests, opening a PR), `wait` alone is enough. Stop the monitor when the turn ends.

## Managing several threads: track, watch, result

When you run more than one worker, or anything long, use the manager kit rather than separate waits:

1. **Name the threads once per project:** `node $CT track add <id> --name sol-b --role "worker: render"`. The
   registry is a small JSON file at the git root, so every later manager of the project inherits the roster.
   Commit it.
2. **Run one watch for all of them,** as a background monitor, and re-arm it when the monitor expires:

   ```bash
   node $CT watch --tracked --expect '^RESULT ' --cursor .codex-app-link.cursor.json
   ```

   `--cursor` saves offsets and turn state after every poll, so a re-armed watch resumes exactly where the last
   one stopped and loses nothing in between. Keep the cursor file out of git.
3. **Act on each event:**

   | Event | What to do |
   |---|---|
   | `QUESTION` | Answer now with `send <name> --steer`. The worker keeps going on its default otherwise |
   | `PAUSED` | The thread went idle without its result: a compaction pause, a "waiting for controller resume" stop, or a crash. Read its last reply, then resume it with `send` |
   | `RESULT` | Reported as soon as a reply containing a matching line is written, including mid-turn (one event per matching line, so chained work reports each result). Run `node $CT result <name>`, then verify the work yourself. Anchor `--expect` to the result line itself (for example `'^\s*RESULT (handoff\|research)='`), so replies that merely mention it don't match |
   | `STALLED` | Check before acting: long reasoning and long commands write nothing |
   | `COMPACTED`, `STARTED`, `MAINTENANCE` | Context. `MAINTENANCE` appears only if you configured a maintenance controller's patterns (below) |
| `APPROVAL` | It may need you in the app |

   **Context-maintenance controllers (optional).** Some setups run a controller, such as Jevpact, that asks a
   worker to pause before compaction and sends a resume afterwards. Its wording is configurable, so the kit matches
   nothing by default. To see those steps as `MAINTENANCE` events, and to stop them counting as answers to
   questions, add the patterns your controller actually sends to the registry:

   ```json
   "automation": { "pause": "prepare to compact", "resume": "continue the existing unfinished assignment" }
   ```

   (or pass `--pause-pattern` / `--resume-pattern`). Copy the patterns from a real message in your own rollouts,
   not from these examples. Whether or not a controller is present, a worker that goes idle without its RESULT
   shows up as `PAUSED`. A controller may skip its resume when it judges the work done, and can be wrong.

   Ask every worker to end with a RESULT block (`RESULT key=value …`) and to treat only that block as the end of
   its task. `--expect` is what tells a finished worker from one that stopped short.

## Managing a project through Codex threads

When the user onboards you as the manager of work that Codex threads carry out, read these once before acting:

- [references/strategic.md](references/strategic.md): roles, likely thread configurations (including the recommended coordinator-plus-work-threads setup), onboarding questions, and how to read the state of a project from its threads.
- [references/operational.md](references/operational.md): the dispatch, review, wait, verify and merge loop, authority rules, and lessons from real orchestration.
- [references/companions.md](references/companions.md): how to use MSW, MSL and Timebox when the project has them, and how to offer them when it does not.

For a single message to a thread, the commands above are enough.

## Orchestration pattern

1. `new` to create a worker thread, or take an existing thread ID from the user.
2. `send`, then start `node $CT wait <id>` as **one background command** and do other work until it exits (see "Waiting for results"). Use `send --wait` only for short foreground turns; it uses the same thread-level wait.
3. Give Codex file paths to read, not pasted content. Ask it to end its turn with a clear result line you can parse.
4. Report the thread ID to the user so they can open it in the app.

## Rules

- Do not message a thread you did not create unless the user named it and asked you to. The user may be working in it.
- `send` refuses (`thread-busy`) while a turn is running. **New follow-up work goes through `--queue`**, never `--steer`: steering new work keeps a turn alive for hours, re-reads its whole context on every request and burns usage. Use `--steer` freely, but only for input to the running turn's own work: answering its question or correcting it.
- Commands print `rule: ...` lines with the protocol that applies to what you do next (new turn, steer, queued, active, questions, done, stalled, created). Read them; don't filter them out.
- Never run a CLI process on a thread (`codex resume`, `codex exec resume`) while the app owns it. Only one Codex process may hold a thread.
- New threads inherit `~/.codex/config.toml` defaults (model, sandbox, approvals). Pass `codex exec` flags after `--` to change them, for example `-- --skip-git-repo-check` outside a git repo, or `-- -s workspace-write`.
- Clean up test threads by archiving them in the app. `codex archive <id>` returned "failed to archive session", with no further detail, for threads the app had loaded (2026-10-06; cause unconfirmed).

## How it works

- `launch` sets the CLI path for this app launch only. `desktop-cli` runs the bundled app server on a private Unix socket under `$CODEX_HOME/codex-app-link`. `desktop-stdio.mjs` carries the GUI's normal JSON messages over that socket. The adapter exits with the app. A normal launch restores the stock connection.
- App Link asks the server for its loaded threads. It uses `turn/start`, `turn/steer` with the active turn ID, `turn/interrupt`, `thread/fork` and the same settings calls the composer makes. Terminal threads stay on the terminal daemon. Older builds use their original private IPC protocol.
- `send`, `open`, `access` and `new` can load a thread by opening its deep link. This can switch the displayed thread and deliver queued messages. Use `--no-open` on send, access or new to prevent loading.
- App Link reads the local thread index and rollout files. Paginated forks inherit history up to the recorded branch point. The bundled CLI runs the first turn of `new` before the GUI loads it. `CODEX_BIN` overrides the CLI for creation and the queue fallback.

## Troubleshooting

| Error | Meaning / fix |
|---|---|
| `desktop-not-connected`, `restart-required`, `steer-unavailable` | Quit the app when safe and use `node "$CT" launch`. Verify `connected=true`. |
| `not-loaded-in-app` | Deep link did not load the thread within 30s, and the shared daemon doesn't hold it either. Open the thread in the app manually and retry |
| `daemon-thread` | `access` on a terminal session: set its access in that terminal |
| `tern-not-connected`, `tern-pane-gone` | Check `tern plugin list` and the open Codex chat. Use the same macOS account and Codex home. |
| `tern-draft-present`, `tern-composer-busy`, `tern-waiting-for-input` | Leave the draft intact. Let the user finish the pending input in Tern. |
| `tern-turn-mismatch`, `tern-delivery-unconfirmed`, `tern-timeout` | Inspect the live transcript. A message may already have arrived. Avoid automatic retries. |
| A thread's commands fail with `EPERM`, no network, or no Simulator after the app restarted | The app reloaded it under a restricted profile. Run `access <id> full`, then check the next turn: the rollout's `turn_context` shows `sandbox_policy` `danger-full-access` |
| `not-loaded-in-instance` | Check the selected Codex home and launch its matching app instance. |
| `thread-not-indexed` | Wrong ID, or the thread was created on another machine |
| `ENOENT` on `rollout-….jsonl` (before 0.2.18), or `zstd-unsupported` | Codex zstd-compresses idle rollouts to `.jsonl.zst` and restores them when the thread resumes. 0.2.18+ reads the compressed copy through a private cache in the temp directory; it needs Node with `zlib.zstdDecompressSync` (22.15+) |
| `thread-busy` | A turn is running. New work: `send --queue`. Answer or correction for this turn: `send --steer` |
| `thread-follower-start-turn-timeout`, or `not-loaded-in-app` on a thread that loads late | The turn often **did** start anyway. Run `status <id>` before retrying; resending would deliver the message twice |
| `request-version-mismatch` / `no-handler-for-request` | The legacy IPC protocol changed. Use `launch` on the current desktop. |
| `new` returns `exitCode: 1` and no `finalMessage` | The first turn failed. Read the rollout's `task_complete` event; often an unsupported model or a CLI version mismatch |
