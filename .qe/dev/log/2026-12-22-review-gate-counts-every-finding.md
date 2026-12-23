# 2026-12-22: what the review gate counts

**Ask.** Keep two changes to the review's gate on a branch of their own, for @mmcky's ruling. They
were first built in #504 (`34430a2` and `a612481`), as if they were part of PR 5 of #257's plan.
They are not. #257 holds the changes its PRs 8 and 10 make to what review gates on, while the
shadow window is open, for a ruling, and none has been given for these two. This entry was written at 21:12 AEDT.

**Built**, from `9ec6a5c`, one commit each:

| Change | Before | Now |
|---|---|---|
| a `syntaxErrors` reply that is not an array | read as no errors, so the review could record `auto-merge` | routes to `editor`, with its own reason |
| more than 20 findings | cut at 20 by severity before the gate counted them | the gate counts all; the limit applies to what is published |

Both only add reasons, so a verdict can move from `auto-merge` to `editor` and never back. The
record `D-2026-12-22-the-review-gate-counts-every-finding` is marked proposed. It reverses the
last consequence of `D-2026-11-26-a-model-reported-diff-failure-gates-by-a-reason`, which has a
note at its top.

**Checked.** 3,341 tests across 92 suites (3,331 at `9ec6a5c`). Five mutations of the new guards,
each caught. 5,012 recorded request bodies are the same as at `9ec6a5c`, so the reviewer's prompt
does not change.

**2026-12-23.** @mmcky approved opening the PR and one Fable review of it; the merge is a separate
go, after v0.35.0. `main` at `9c1c830` is merged in, and the docs and the record now name v0.35.0
as the last version that counted after the cap.

The Fable review at `af2f065` (#507): ready with nits. Fixed: the docs and the record say that a
malformed `syntaxErrors` reply left no trace in older verdicts, a test pins that the block sorts
before it cuts, and a comment names the gating categories' constant. Left for a separate change, and
not new here: the comment lists syntax errors, strengths and diff issues without a limit, so on a
model with the 32,768-token cap about 300 long syntax errors could pass GitHub's comment size.

**Open.** Which 20 findings are published is still decided by severity alone, so a gating `minor`
can be counted without being listed; the comment then gives the number left out.

**Merged with `main` again (2026-12-23, at `2b49614`).** Conflicts in `STATE.md`, the bundle's map
and `review-verdict.test.ts`, where #504 had added a test at the same place: both are kept.
3,708 tests across 96 suites.

**What it would have changed on the editions.** The seven editions held 153 review verdicts on
2026-12-23, updated between 2026-07-23 and that day; each review comment shows its latest one. 32
read `auto-merge`, and none of those had more than 5 findings. Three had 20, all `editor` already
(lecture-intro.zh-cn PRs 278, 283 and 313). So counting past 20 would have changed none of them. A
malformed `syntaxErrors` reply leaves no trace in a posted verdict, so that half cannot be counted.
