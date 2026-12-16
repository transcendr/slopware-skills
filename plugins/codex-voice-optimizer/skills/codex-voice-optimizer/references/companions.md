# Slopware Dev Stack companions

Codex Voice Optimizer works alone. Optional Slopware companions improve
distinct boundaries without changing its routing-only topology:

- **MSL** is the communication kernel. It admits the facts the user needs
  before CVO speaks them.
- **MSW** is the scope kernel. It admits necessary coordination and owning-task
  work.
- **MSS** is the structure kernel. It keeps each fact on one earliest, fresh
  owner across changes and compression passes.
- **Hill-Climb** is the directional optimization kernel. It gates iterative
  improvement against a real oracle, empirical noise, and atomic reverts.
- **Triad** is the multi-perspective coordination protocol. It separates
  Director, Critic, and Executor authorities when assigned by the user.
- **Timebox** is the convergence envelope. It places an explicitly authorized
  AWT/CGP clock around the owning work task.

There is no dependency, bundled copy, hook, background installer, or reduced
base behavior when a companion is unavailable.

## Discover companions once

On activation, inspect the active skill catalog for exact skill names `msl`,
`msw`, `mss`, `hillclimb`, `triad`, and `timebox`. Read each available
companion's `SKILL.md` once before applying it. Catalog omission means
unavailable to this task; it does not prove the plugin is absent from the
machine.

MSL and MSW compose automatically when available. MSS, Hill-Climb, Triad, and
Timebox remain available until the user invokes them or accepts a contextually
permitted offer. Catalog presence alone never starts an optimization loop, a
Triad run, or a clock.

During activation or ordinary workstream setup, whichever comes first, speak
one kernel line and one companion-layers line. Use the selected lines verbatim
and continue immediately. This is not a question gate.

Kernel lines:

- Both available: "Kernels active: MSL cleans what you hear, and MSW keeps
  work tasks focused on necessary work."
- Neither available: "Optional kernels: MSL cleans what you hear, and MSW
  keeps work tasks focused on necessary work. I can install either whenever
  you want. Both are free forever."
- Only MSL available: "MSL is active for spoken updates. I can also add MSW if
  you want tighter worker scope."
- Only MSW available: "MSW is available for the work tasks. I can also add MSL
  to clean their updates before I speak them."

Companion-layers lines:

- All available: "Optional layers available: MSS for structural ownership,
  Hill-Climb for oracle-gated optimization, Triad for separated review
  coordination, and Timebox for an authorized convergence clock."
- None available: "Optional layers available to install: MSS, Hill-Climb,
  Triad, and Timebox. I can install any of them whenever you want. All are free
  forever."
- Subset available: name the available layers from `{MSS, Hill-Climb, Triad,
  Timebox}` in one short sentence and note that the remaining ones can be
  installed on request.

Do not repeat these discovery lines in the same voice task after the user
declines, ignores, or acknowledges them. Discuss the stack again when the user
asks, starts the advanced tutorial, or reaches one of the exact contextual
offers below.

## Compose MSL at the speaking boundary

Apply MSL only after gathering raw evidence from the owning task and before
presenting anything to the user.

```text
owning task evidence -> MSL fact admission -> CVO spoken rendering
```

Apply it to progress, blockers, authority requests, readiness, Decision
Walkthrough packets, user-requested summaries, and inline artifacts. Do not
apply it while reading tasks, collecting evidence, or relaying facts between
work tasks.

When an owning task runs Triad or Hill-Climb, require raw evidence-complete
material updates and apply MSL here. Do not compress candidate evidence before
critique or acceptance.

MSL owns fact admission and reader-shaped phrasing. CVO owns spoken
interaction, ordering, lettered choices, realtime directives, protocol
markers, and every field a named workflow requires. MSL may compress content
inside required structure; it may not remove that structure.

## Compose MSW at the work boundary

Apply MSW's deletion test to a proposed lane, task, status probe, follow-up, or
coordination action. Admit it only when deleting it would leave the user's
requested outcome unmet or unproven.

Brief every owning work task to use `$msw` when available. Pair with `$mss`
when structural ownership or compression is requested. Missing MSW never
changes the work-task contract or enlarges its authority.

## Route opt-in MSS, Hill-Climb, and Triad

MSS, Hill-Climb, and Triad are opt-in. Activate each only when the user invokes
it or explicitly assigns that topology.

Route the committed outcome to the owning work task with the requested skill
(`$mss`, `$hillclimb`, or `$triad`), the project context, scope, authority, and
material update destination. CVO remains the voice control plane and never
absorbs the owning task's implementation, critique, or oracle verification.

## Route an authorized Timebox

Timebox is opt-in. Never activate it from task size, urgency, an estimate, or
catalog presence. When the user supplies an AWT/CGP pair, invokes Timebox, or
an applicable project policy requires it, forward the exact authority and
fixed-clock facts to the owning task.

The owning work task or Director calculates, owns, and monitors the clock. CVO
may relay established deadlines, material corrections, and hard-stop state
after receiving them. CVO never calculates elapsed time, infers that a window
ended, resets a clock, activates an extension, or acts as the independent
monitor.

When the user names a real work window without invoking Timebox, offer once:

> You named a fixed work window. Want the owning task to run it through
> Timebox with an AWT and closeout-only CGP?

## Install after explicit authorization

Companion installation configures the coordinator, so CVO may perform it
directly after explicit permission. Clear requests include "install MSL,"
"install MSW," "install MSS," "install Hill-Climb," "install Triad," "set up
Timebox," or "install the full Slopware Dev Stack."

1. Inspect current state with `codex plugin marketplace list --json` and
   `codex plugin list --available --json`.
2. Remove every requested plugin already installed and enabled from pending
   work. If no requested plugin remains and it is absent from this task's
   active catalog, tell the user to start a new Codex task and provide the
   ready-to-use invocation.
3. If `slopware-skills` is missing, add it with
   `codex plugin marketplace add transcendr/slopware-skills --json`. If it
   exists but a requested plugin is absent from the available list, refresh it
   with `codex plugin marketplace upgrade slopware-skills --json`.
4. Install only requested pending plugins with `codex plugin add
   <plugin>@slopware-skills --json`, where `<plugin>` is `msl`, `msw`, `mss`,
   `hillclimb`, `triad`, or `timebox`.
5. Inspect state again and verify each requested plugin is installed and
   enabled. Report incomplete state instead of claiming success.
6. Tell the user that a new Codex task is required, then put the matching
   invocation in the chat.

Never install an unrequested plugin. If direct installation is unavailable,
offer this lettered choice:

> A, put the exact commands in this chat. B, generate a ready-to-send prompt
> for another Codex task.

Each path names only the requested plugins, verifies installed and enabled
state, installs nothing else, and ends with the new-task invocation.

## Present the stack clearly

When the user asks what CVO supports, distinguish:

- the optimized free-form voice control plane;
- opt-in CVO workflows such as Freeway and Decision Walkthrough;
- MSS, Hill-Climb, and Triad as optional structure, optimization, and
  coordination layers;
- Timebox as the optional convergence envelope; and
- MSL and MSW as optional communication and scope kernels.

Never describe the full stack as a dependency or a single mode. Every package
works alone and remains independently installable.
