# Hill-Climb Kernel

> **Real oracle. Empirical noise. Atomic keep or whole revert.**

The Hill-Climb Kernel is the compact instruction set and program for open-ended
directional optimization — performance, visual quality, feel, or architecture —
where "done" is a frontier rather than a binary fixed point.

[Read the canonical skill](skills/hillclimb/SKILL.md) ·
[View all Slopware Skills](../../README.md)

## The kernel

```text
objective ← what to improve + the oracle that measures it in the real environment
baseline  ← oracle(unchanged)
noise     ← the spread of oracle(unchanged), repeated
reference ← the output every exact change must reproduce

while the requester has not stopped ∧ ∃ untried candidate
      declare class ∈ {exact, bounded} before the change
      apply ; measure every case the oracle holds
      keep iff  some case gains > noise ∧ no case loses > noise
                ∧ exact: output = reference
                ∧ bounded: the named judge accepts the named difference
      else revert whole

halt ; report kept, reverted, untried
```

The baseline never moves, the noise floor is measured empirically from
repeated unchanged runs rather than invented, and parity class (`exact` or
`bounded`) is declared before editing. Any candidate that regresses a case,
changes class after measuring, or claims a gain in a proxy unit is reverted
whole.

## Use Hill-Climb

```text
Use $hillclimb to improve <objective> using <oracle>:
<scope>
```

## In the Slopware Dev Stack

Hill-Climb governs open-ended gradient ascent, complementing
[MSW](../msw/README.md) (which governs closed-contract necessity inside each
candidate). Pair it with [MSS](../mss/README.md) for structural compression
climbs, [Triad](../triad/README.md) for separated framing, critique, and
execution, [Timebox](../timebox/README.md) for a fixed clock, and
[MSL](../msl/README.md) for concise reporting.

Every layer works alone and remains independently installable. Free forever.

## Install

### Codex

```bash
codex plugin marketplace add transcendr/slopware-skills
codex plugin add hillclimb@slopware-skills
```

### Claude Code

```bash
claude plugin marketplace add transcendr/slopware-skills
claude plugin install hillclimb@slopware-skills
```

### skills.sh

```bash
npx skills add transcendr/slopware-skills --skill hillclimb -g
```

### Generic `~/.agents/skills`

```bash
git clone https://github.com/transcendr/slopware-skills.git
mkdir -p ~/.agents/skills
cp -R slopware-skills/plugins/hillclimb/skills/hillclimb ~/.agents/skills/hillclimb
```

## License

[CC BY 4.0](../../LICENSE): use, adapt, redistribute, and commercialize this
skill however you want; keep credit to
[Slopware Engineer](https://x.com/aienginerd) / `@aienginerd`.

Free forever ♡
