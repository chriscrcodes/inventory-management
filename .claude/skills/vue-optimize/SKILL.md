---
name: vue-optimize
description: Analyze Vue 3 component structure and suggest performance and code-reuse optimizations, as a read-only ranked report. Use whenever the user asks to review, audit, profile, slim down, refactor, deduplicate or "find what to extract" in .vue files or client/src views and components, or asks why a Vue view feels slow, is too large, or repeats logic across views, even if they don't say "optimize". Not for writing new components or fixing a specific bug.
---

# Vue component optimization review

Produce a ranked, evidence-backed report on performance and reuse problems in Vue components. The skill is read-only: it reports and recommends, and it never edits files. Edits to `.vue` files belong to the `vue-expert` subagent (a CLAUDE.md rule), so end the report by offering that hand-off.

## Why this approach
Vue reviews tend to produce generic advice ("use computed", "split big components") that the author already knows. Findings are only useful when each one points at a real line, says what it costs, and proposes a concrete change. Measure first, then read the flagged code, then write findings.

## Workflow

1. **Pick the scope.** Use the files or directory the user named; default to `client/src/views` and `client/src/components`.
2. **Get the numbers.** Run the metrics script. It is cheap, deterministic, and tells you where to read:
   ```bash
   python3 .claude/skills/vue-optimize/scripts/component_stats.py client/src/views client/src/components
   ```
   It prints per-file size and section split, counts of refs/computed/watchers, `v-for` key problems, and function names defined in more than one file (the strongest reuse signal).
3. **Read the hot spots.** Open the largest files and every file the script flagged. Do not review files you have not read.
4. **Check against the catalog** in `references/checklist.md` (performance patterns, reuse patterns, and the repo-specific known duplications).
5. **Write the report** in the format below.

## Report format

```
# Vue optimization report: <scope>

## Summary
<2-3 sentences: biggest wins, overall health>

## Findings (highest impact first)
### 1. <short title>  [performance|reuse]  impact: high|medium|low  effort: S|M|L
- Where: `client/src/views/X.vue:123`, `Y.vue:88`
- Problem: <what the code does and why it costs something>
- Suggestion: <concrete change, e.g. "extract formatCurrency/getStatusClass into utils/format.js, used by 4 views">
- Risk: <what could break, or "none">

## Not worth changing
<things that look suspicious but are fine, so the reader does not chase them>

## Next step
Offer to hand the top findings to the vue-expert subagent.
```

Rank by (impact / effort). Group duplicates into one finding listing every location rather than one finding per file.

## Judgment rules
- Only report what you verified in the code. If you are inferring, say so.
- Skip micro-optimizations. A computed that runs on 9 rows is not a finding; a computed that rebuilds on every filter change over thousands of rows might be.
- Reuse findings need at least two real call sites. One use is not duplication.
- Respect the project's conventions (see CLAUDE.md): Options API with `setup()` in views, shared filter state in `useFilters`, strings through `t()`, no emojis in UI. Suggest extractions that fit those patterns rather than a new architecture.
- Mention a bug only if you stumble on one while reading, in a short "Also noticed" line; this is not a bug hunt.
