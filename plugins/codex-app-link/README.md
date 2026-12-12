# Codex App Link

> **Claude orchestrates. Codex threads do the work.**

Codex App Link lets Claude Code create Codex threads and work with open
desktop, terminal, and Tern chats. Claude can send a message, steer a
running turn, queue a follow-up, interrupt work, wait and read the reply.
The thread stays in the client where you opened it.

[Read the canonical skill](skills/codex-app-link/SKILL.md) ·
[View all Slopware Skills](../../README.md)

## How it feels to use

Give Claude a thread ID, or ask it to start one:

```text
Send this handoff to Codex thread 01a10323-9edd-... and tell me when it's done.
```

```text
Start a Codex thread in ~/code/my-app to fix the failing auth tests, then
review what it changes.
```

Claude sends the message through the app, runs one background wait, and acts
when the thread finishes. It then reads the reply and judges the work itself.

## Waiting that does not hang

The wait follows the thread, not a single turn. Codex often chains turns:
compaction, auto-continue, and context maintenance by other plugins. A turn can
also end without a normal completion event. Waiting on one turn ID can then
hang forever.

`wait` returns one of three results instead:

| Result | Exit code | Meaning |
| --- | --- | --- |
| `done` | 0 | The thread has been idle for the whole settle window (default 45s). |
| `stalled` | 3 | The thread claims to be active, but its session file has not been written for the stall window (default 45 min). |
| `timeout` | 4 | The overall timeout (default 3h) was reached. The current state is printed. |

A long silence is normal while a high-effort model reasons or a long command
runs. The skill tells Claude to check for that before treating a turn as dead.

## Token-cheap output

Output is compact text by default: one line of `key=value` fields, then the
agent's reply as raw text. `--json` prints every field when a program needs
them.

## Commands

| Command | Purpose |
| --- | --- |
| `launch` | Start the desktop app with local App Link control |
| `list` | Recent threads: id, last update, title |
| `status <id>` | Idle or active, current turn, last reply, whether the app has it loaded |
| `new --cwd DIR --text "..."` | Create a thread with the Codex CLI, run its first turn, then load it in the app |
| `send <id> --text "..."` | Start a turn in an idle thread |
| `send <id> --text "..." --steer` | Add a message to the turn that is running now |
| `wait <id> [--until-question] [--expect REGEX]` | Block until the thread is done, stalled or timed out, asks a formal question (`--until-question`), or stops without its result (`--expect`, which returns `paused`) |
| `questions <id> [--all]` | Formal questions the thread asked, unanswered by default, with their options |
| `result <id>` | The latest RESULT block, parsed into `key=value` fields |
| `watch --tracked --expect '^RESULT ' --cursor FILE` | One resumable event stream for every tracked thread: questions, results, pauses, stalls, compactions |
| `track add <id> --name N` / `track list` | The project's thread registry, so every command takes names |
| `version` | Which version and script path you are running |
| `read <id> [--last N]` | Final replies of the last N turns |
| `open <id>` | Make the app load a thread without sending anything |
| `access <id> full` | Match the current composer. Update the active turn's reviewer and set Full access for future turns. |
| `interrupt <id>` | Stop the active turn by ID |
| `fork <id>` | Branch the conversation with its history |
| `send <id> --text "..." --queue` | Start when idle or queue a new turn behind running work |

`scripts/codex-progress.py <id> [silence-seconds]` streams a running thread's progress notes, formal questions, approval waits, turn end and long silences. Run it under a background monitor alongside `wait` during live testing or other step-by-step process work.

## Built-in orchestrator knowledge

The skill carries reference material for managing a project, so you do not
have to re-explain the job each time you onboard a new Claude session:

- **[Strategy](skills/codex-app-link/references/strategic.md):** roles,
  likely thread configurations, onboarding questions, and how Claude can infer
  the state of the work from thread discovery. A coordinator thread on a
  stronger model plus one or more work threads is the recommended setup, never
  a requirement.
- **[Operations](skills/codex-app-link/references/operational.md):** the
  dispatch, review, wait, verify and merge loop, authority rules, and lessons
  from real orchestration.
- **[Companions](skills/codex-app-link/references/companions.md):** when a
  project uses [MSW](../msw/README.md), [MSL](../msl/README.md) and
  [Timebox](../timebox/README.md), Claude enforces them by default: MSW on every
  handoff and review, MSL in its own writing, and an AWT/CGP pair on every
  Codex dispatch (never on its own orchestration). When they are absent, it
  offers them once.

## Requirements

- macOS, with the Codex desktop app (ChatGPT.app) running.
- Node.js 22.5 or later. The script reads Codex's thread index through
  `node:sqlite`.
- Claude Code. This package is intentionally absent from the Codex
  marketplace, because its job is to let Claude drive Codex.

## Connecting the app

Start the current desktop app from the installed skill directory with

```bash
node scripts/codex-thread.mjs launch
```

If ChatGPT.app is already open normally, finish running work and quit first.
Use this command each time you start the app. It verifies the connection and
leaves an already connected instance alone. Once it reports `connected=true`,
other local operators can use the updated script with the same `CODEX_HOME`.
A loaded thread reports `via=desktop`.

The launcher selects the bundled app server for this launch only. The GUI
and App Link share it over a local Unix socket. The included adapter translates
the GUI's standard input and output and exits with the server. It opens no
network port and changes no app files or system-wide settings. The launch
override is specific to the desktop build and was tested with ChatGPT.app
26.1209.22210 and CLI 0.177.1.

A normal launch on that build leaves only the native queue fallback for idle
sends to open threads (`via=codex-queue`). If you see `mode=pending`, check
the thread before retrying. Older desktop builds can still use their private
IPC socket. Native CLI sessions use the shared terminal daemon.

### Tern Codex chats

Tern runs Codex through the Agent Client Protocol (ACP). Install the bundled
Tern window plugin once per Mac. Set `CT` to the installed skill’s
`scripts/codex-thread.mjs` and use the thread ID of an open chat.

```bash
tern plugin install "$(dirname "$CT")/../tern"
node "$CT" status "$THREAD_ID"
```

Look for `via=tern` and `loadedInTern=true`. No Codex hooks or restart are
needed. Each operator uses App Link 0.2.20 or later under the same macOS
account and selects the chat’s `CODEX_HOME`. Tested with Tern 0.9.41 and
codex-acp 2.1.1. A native CLI running in a Tern shell keeps using the daemon.

The plugin matches the thread’s writer to the foreground ACP process and
submits a single composer event without focusing the pane. It refuses to
overwrite a draft, send through an approval prompt, or run a slash command
as message text. Use Tern for permission changes. Tern chooses the current
turn when it handles an event. App Link checks the turn before sending and
verifies the resulting ID in Codex’s transcript. A mismatch or missing
receipt needs inspection before retrying. Queued Tern work stays in Tern.

### Running two instances

Each instance needs its own Codex home and GUI data directory. Existing shell
launchers can keep their directory setup and replace their final `open` call
with the matching command below. Set `CT` to the absolute path of this
skill's `scripts/codex-thread.mjs`.

```bash
# Default launcher
unset CODEX_ELECTRON_USER_DATA_PATH
export CODEX_HOME="$HOME/.codex"
exec node "$CT" launch
```

```bash
# Second launcher, using its existing directories
export CODEX_HOME="$CODEX_HOME_DIR"
export CODEX_ELECTRON_USER_DATA_PATH="$ELECTRON_USER_DATA_DIR"
exec node "$CT" launch
```

Either instance can start first. Operators select the instance with
`CODEX_HOME` on every command, including `new`, `watch` and `queue`.
The thread index, connection and follow-up queue are local to that home.
Loading a thread can switch the visible conversation in that instance.
Pass `--no-open` to prevent this on send, new or access.

## Install

### Claude Code

```bash
claude plugin marketplace add transcendr/slopware-skills
claude plugin install codex-app-link@slopware-skills
```

### skills.sh

```bash
npx skills add https://github.com/transcendr/slopware-skills/tree/main/plugins/codex-app-link/skills/codex-app-link -g -a claude-code
```

### Generic `~/.claude/skills`

```bash
git clone https://github.com/transcendr/slopware-skills.git
mkdir -p ~/.claude/skills
cp -R slopware-skills/plugins/codex-app-link/skills/codex-app-link ~/.claude/skills/codex-app-link
```

## Works with the Slopware Dev Stack

Codex App Link works alone. When the project uses the companions, Claude
enforces them throughout: [MSW](../msw/README.md) keeps each handoff and review
to the necessary work, [Timebox](../timebox/README.md) gives every Codex
dispatch an AWT/CGP clock, and [MSL](../msl/README.md) shapes what Claude
writes. See the [companion contract](skills/codex-app-link/references/companions.md).

## License

[CC BY 4.0](../../LICENSE): use, adapt, redistribute, and commercialize this
skill however you want; keep credit to
[Slopware Engineer](https://x.com/aienginerd) / `@aienginerd`.

Free forever ♡
