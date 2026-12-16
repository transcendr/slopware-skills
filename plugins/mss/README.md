# MSS Kernel: Minimum Sufficient Structure

> **One owner per fact. Earliest stage. Fresh across every transition.**

Minimum Sufficient Structure is the principle. The MSS Kernel is the compact
instruction set and program that keeps architectural ownership clean across
changes and compression passes.

It is the structural sibling of [MSW](../msw/README.md) and
[MSL](../msl/README.md). MSW decides what work is necessary for a single
contract; MSS decides where and how admitted facts sit so sequential changes do
not accumulate duplicated predicates, late decisions, or stale carried state.

[Read the canonical skill](skills/mss/SKILL.md) ·
[View all Slopware Skills](../../README.md)

## The kernel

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

Every fact in scope is tested against three structural failures: multiple
owners, an owner placed later than its inputs are first known, or a reader that
can run before the owner wrote a value for the current state (including across
`A → B → A` transitions). If a structural merge or move changes output, it
uncovered a defect that is split out and declared explicitly.

## Use MSS

Invoke the skill on a feature, refactor, or compression pass:

```text
Use $mss to audit and unify ownership in <scope>:
<task>
```

## In the Slopware Dev Stack

MSS is the structural integrity kernel. Pair it with [MSW](../msw/README.md) to
keep scope minimal, with [Hill-Climb](../hillclimb/README.md) during
architecture or performance climbs, with [Triad](../triad/README.md) to supply
concrete invariants for independent critique, and with [MSL](../msl/README.md)
to report the resulting bounds.

Every layer works alone and remains independently installable. Free forever.

## Install

### Codex

```bash
codex plugin marketplace add transcendr/slopware-skills
codex plugin add mss@slopware-skills
```

### Claude Code

```bash
claude plugin marketplace add transcendr/slopware-skills
claude plugin install mss@slopware-skills
```

### skills.sh

```bash
npx skills add transcendr/slopware-skills --skill mss -g
```

### Generic `~/.agents/skills`

```bash
git clone https://github.com/transcendr/slopware-skills.git
mkdir -p ~/.agents/skills
cp -R slopware-skills/plugins/mss/skills/mss ~/.agents/skills/mss
```

## License

[CC BY 4.0](../../LICENSE): use, adapt, redistribute, and commercialize this
skill however you want; keep credit to
[Slopware Engineer](https://x.com/aienginerd) / `@aienginerd`.

Free forever ♡
