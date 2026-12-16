---
name: hillclimb
description: Apply the Hill-Climb Kernel to run honest, oracle-gated iterative optimization along a named direction (performance, visual quality, feel, or architecture). Measure an unchanging baseline and empirical noise from repeated unchanged runs, declare exact or bounded class before each atomic candidate, keep only candidates that gain beyond noise without regressing any case, revert whole on failure, and halt cleanly on requester stop, clock boundary, or exhausted candidates. Use when the user asks to hill-climb, optimize iteratively, run a multi-cycle improvement loop, or climb a visual or performance gradient.
---

# Hill-Climb: the Kernel

Hill-climbing is directional ascent against a real-environment oracle. This
kernel is the instruction set and program that keeps an iterative climb honest.

## Program: climb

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

## Definitions: no behavior lives here, only meaning

**objective**: the direction to improve together with the unit and target
environment in which improvement is judged.

**oracle**: the measurement or observation that reads the objective in the real
target environment across every case in scope.

**baseline**: the unchanging measurement of the starting state
(`oracle(unchanged)`), against which cumulative gain or loss is judged.

**noise**: the empirical spread observed by repeating `oracle(unchanged)` with
nothing modified on the target environment.

**reference**: the canonical output that every `exact` candidate must
reproduce.

**class**: declared before modifying anything: `exact` (output equals
`reference` on every case) or `bounded` (a declared, scoped difference judged
on real outputs before acceptance).

**gate**: the criterion the named judge uses for a `bounded` difference, naming
the cases it is judged on and the property its number stands for.

**candidate**: one atomic, reversible change applied cleanly to the state after
the last kept candidate; a preparatory change and the change it prepares are
one candidate.

**halt**: requester stop, an authorized clock boundary, or exhaustion of
untried candidates.

## Fuses: outside the program, for when its evaluator fails

```text
class changed after measuring                                  → revert
a gain stated in a unit the objective does not name            → not a gain
oracle(unchanged) ≠ oracle(unchanged) under an exact reference → stop ; that is the first defect
a bounded gate met while the property it names is absent       → the gate was wrong ; revert the change
```

## No unauthoritative limits

Never invent a limit. Do not manufacture fixed noise tolerances, gain
thresholds, stop cutoffs, or cycle counts; derive `noise` empirically from
repeated unchanged runs, and take stopping limits only from the requester,
authoritative policy, or an authorized clock.

## Apply the Kernel

1. Bind `objective`, verify `oracle`, and capture `baseline`, `noise`
   (recording how many unchanged repeats produced it), and initial `reference`
   before changing any deliverable code. If repeated unchanged runs disagree
   under an `exact` reference, stop and resolve that determinism defect first.
2. Before each candidate, declare `class ∈ {exact, bounded}`; for `bounded`,
   name the judge, affected scope, and `gate`.
3. Apply the candidate atomically to the state after the last kept candidate,
   measure every case the oracle holds, and keep only when every keep condition
   holds; otherwise revert whole and record what the attempt revealed.
4. When a `bounded` candidate is accepted, retake `reference` once and leave
   `baseline` unchanged. Every subsequent `exact` check uses the updated
   `reference`.
5. Halt on requester stop, authorized clock boundary, or no remaining untried
   candidate. Report cumulative progress from `baseline` to the state after the
   last kept candidate, the repeat count behind `noise`, which `reference` each
   figure used, kept vs reverted candidates, and untried frontier.

This skill works alone. When MSW is active, inside a candidate MSW governs what
work it needs and how it is proved. When MSS is active, apply MSS whenever a
candidate restructures ownership or when running a structural compression
climb. When Timebox is active, Timebox supplies the clock; a candidate not
measured by the hard stop is reverted. When MSL is active, report the outcome
through MSL.
