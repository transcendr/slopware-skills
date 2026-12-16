---
name: triad
description: Apply the Triad Protocol when the requester assigns three separated authorities — Director (framing, oracle, schedule, acceptance), Critic (pre-work frame sharpening and post-work candidate audit against the frame; edits nothing; no schedule or process recommendations), and Executor (implementation and proof inside locked disjoint lanes).
---

# Triad: Separated-Authority Protocol

Triad is a multi-perspective coordination protocol. It prevents maker blind
spots and role collapse by keeping framing, critique, and execution under three
distinct authorities.

Activate only when the requester assigns the three authorities. Never spawn a
triad unsolicited.

## Program: triad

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

## Definitions: no behavior lives here, only meaning

**authorities**: three separated powers held by distinct parties so no party
grades its own output or absorbs another's power. The unit is authority, not
headcount: multiple executors may run disjoint lanes in parallel while critic
and director powers remain separate from the maker.

**director**: owns the problem frame, lane boundaries, ground-truth oracle,
schedule and stopping decisions, tie-breaking between other parties, and final
integration or revert.

**critic**: sharpens the frame before execution and audits candidates against
the frame. Produces no deliverable edits and offers no recommendation on
schedule, stopping, or process.

**executor**: builds and proves candidates strictly inside its assigned lane
boundary, changing nothing it was not given to decide (verbatim authored text,
untouched interfaces, other lanes).

**frame**: the bound goal, disjoint lane boundaries, invariants, and
ground-truth oracle sharpened before execution begins.

**verdict**: a critic's pass, conditional, or reject judgment stating both what
was examined and what was not examined (files unread, outputs unviewed, checks
unrun).

**gate**: the acceptance decision combining `verdict` with real `oracle`
evidence: integrate and commit atomically, return scoped fixes, or revert
whole.

## Fuses: outside the program, for when its evaluator fails

```text
an output outside its role                                                       → void
a verdict that does not list what was not examined                               → not a verdict
critic's verdict and the oracle disagree                                         → the oracle wins
a critic's gate is a claim                                                       → the critic withdraws it in the open when it fails
a party that authored a deliverable holds neither the gate nor a tie-break on it → escalate to requester ∨ report open
```

## No unauthoritative limits

Never invent a limit. Do not manufacture consensus round caps, worker counts,
or stopping times; take schedule and concurrency bounds only from the
requester, authoritative policy, an authorized clock, or measured resource
evidence.

## Apply the Protocol

1. Confirm the requester has assigned `director`, `critic`, and `executor`
   authorities and that each party knows its boundaries.
2. Have the director propose `frame` (goal, disjoint lanes, invariants, and
   oracle), sharpen it with critic and executor input, and lock it before
   execution. Report any framing objection the director declines in one line.
3. Dispatch disjoint lanes to executors. Require each candidate to carry proof
   strictly within its delegated boundary.
4. Submit candidates to the critic for a `verdict`, then run the real `oracle`
   at `gate`. If the director authored a deliverable, the requester holds the
   gate and any tie-break over a verdict on it.
5. Halt on acceptance or stop and report outcomes, verdicts, declined framing
   objections, and open disputes.

This skill works alone. When MSW is active, MSW governs claim admission inside
each lane. When MSS is active, MSS supplies structural invariants audited by
the critic. When `hillclimb` is active, Triad supplies the separated
authorities running the climb loop. When Timebox is active, the director owns
the single clock and the critic neither alters nor recommends on it. When MSL
is active, report through MSL.
