# Triad Protocol

> **Three separated authorities. No self-grading. Oracle wins.**

The Triad Protocol coordinates multi-perspective work by separating framing and
schedule (**Director**), independent pre-work and post-work critique
(**Critic**), and implementation inside disjoint lanes (**Executor**). It
activates only when the requester assigns the three authorities.

[Read the canonical skill](skills/triad/SKILL.md) ·
[View all Slopware Skills](../../README.md)

## The protocol

```text
authorities ← three distinct parties:
    director ← frame, oracle, schedule, acceptance
    critic   ← frame sharpening ∧ candidate audit ; edits nothing ; no schedule ∨ process authority
    executor ← execution ∧ proof inside locked frame ; changes nothing it was not given to decide

frame ← director.frame(goal, boundaries, oracle)
frame ← sharpen(frame, critic, executor)

for each disjoint lane in frame
    cand    ← executor.execute(lane)
    verdict ← critic.audit(cand, frame)
    director.gate(cand, verdict, oracle)

halt on director.accept ∨ director.stop ; report
```

Each verdict lists both what was examined and what was not examined. Any output
outside its role — including schedule or stopping recommendations
from a critic — is void. When a critic's verdict and the real oracle disagree,
the oracle wins. No party holds the gate or a tie-break on a deliverable it
authored itself.

## Use Triad

```text
Use $triad with <director>, <critic>, and <executor> to complete:
<goal>
```

## In the Slopware Dev Stack

Triad sits beside [Timebox](../timebox/README.md) as an opt-in coordination
protocol. Compose it with [MSW](../msw/README.md) for lane-level necessity,
[MSS](../mss/README.md) for structural invariants audited by the critic,
[Hill-Climb](../hillclimb/README.md) for iterative ascent, and
[MSL](../msl/README.md) for final reporting.

Every layer works alone and remains independently installable. Free forever.

## Install

### Codex

```bash
codex plugin marketplace add transcendr/slopware-skills
codex plugin add triad@slopware-skills
```

### Claude Code

```bash
claude plugin marketplace add transcendr/slopware-skills
claude plugin install triad@slopware-skills
```

### skills.sh

```bash
npx skills add transcendr/slopware-skills --skill triad -g
```

### Generic `~/.agents/skills`

```bash
git clone https://github.com/transcendr/slopware-skills.git
mkdir -p ~/.agents/skills
cp -R slopware-skills/plugins/triad/skills/triad ~/.agents/skills/triad
```

## License

[CC BY 4.0](../../LICENSE): use, adapt, redistribute, and commercialize this
skill however you want; keep credit to
[Slopware Engineer](https://x.com/aienginerd) / `@aienginerd`.

Free forever ♡
