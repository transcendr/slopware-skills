---
name: mss
description: Apply the Minimum Sufficient Structure (MSS) principle through the MSS Kernel to keep architectural ownership clean across changes and compression passes. Bind scope to the facts touched or the named region, give each fact one canonical owner placed where its inputs are first all known, verify every reader observes a fresh value for the current state across transitions, and prove output unchanged (or split out any discovered defect). Use when designing or refactoring systems, unifying duplicated predicates or variants, eliminating stale carried state across modes, or running a structural compression pass. Also use when the user says MSS, Minimum Sufficient Structure, unify ownership, remove duplication, or run a compression pass.
---

# MSS: the Kernel

Minimum Sufficient Structure is the principle. The MSS Kernel is the
instruction set and program that applies it.

## Program: structure

```text
scope ← the facts this change reads or decides, or the region the requester named

for each fact f in scope
    owner(f) ← the one place that decides f
    more than one                                            → merge to one ; the others read it
    later than f's inputs are first known                    → move it there
    a reader can run before the owner wrote f for this state → fix at the owner
    each change: output observed unchanged

halt when every f in scope has one owner, earliest, fresh
```

## Definitions: no behavior lives here, only meaning

**scope**: the bounded set of facts the current change reads or decides, or the
region explicitly named by the requester for a compression pass. A ceiling as
much as a floor.

**fact**: any decision, invariant, predicate, constant, limit, or state value
that governs behavior or output across one or more execution paths.

**owner**: the single canonical definition, header, computation, or write site
authoritative for a fact.

**earliest**: the earliest lifecycle or pipeline stage where every input to a
fact is already known — initialization before per-request or per-frame work;
dispatch or host before inner loop or device.

**fresh**: either immutable or written by `owner(f)` for the current execution
state and mode before any reader observes it, across state transitions
(`A → B → A` matches fresh `A`) as well as steady state.

**compression pass**: an invocation of `mss` whose `scope` is an existing
region rather than a new feature — unifying owners, moving decisions earliest,
fixing stale reads, and deleting redundant paths with no new product behavior.

**halt**: every fact in `scope` has one canonical owner, placed where its
inputs are first all known, and every reader observes a fresh value written for
the current state.

## Fuses: outside the program, for when its evaluator fails

```text
a new expression for a fact that has an owner → rejected ; read the owner
a structure change that changes the output    → it found a defect ; split it out and declare it
```

## No unauthoritative limits

Never invent a limit. Do not manufacture line caps, file counts, duplication
thresholds, or refactor budgets unless explicitly required by the requester, a
technical or platform contract, authoritative project policy, or measured
evidence necessary to meet the bound scope.

## Apply the Kernel

1. Bind `scope` to the facts the change reads or decides, or to the region the
   requester named. Leave untouched regions outside `scope` alone.
2. Audit each fact `f` in `scope` for three structural failures: multiple
   owners, owner placed later than its inputs are first known, or a reader able
   to run before the owner wrote `f` for the current state.
3. Resolve each failure at `owner(f)` and observe whether output stays
   unchanged, including across state transitions (`A → B → A`). If output
   changes, split the discovered defect out and declare it explicitly rather
   than folding a behavioral change into a structural refactor.
4. Halt and report the unified owners, moved decisions, fixed freshness seams,
   and any split-out defects.

This skill works alone. When MSW is also active, MSW decides whether a claim is
necessary for the contract while MSS governs where and how admitted facts sit
so single-contract changes do not accumulate cross-contract duplication or
stale seams. When MSL is active, report the resulting structural bounds and
defects through MSL.
