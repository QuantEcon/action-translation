> **In effect since 2026-12-23**: #507 merged that day as `dedc21c`, on @mmcky's yes, which is the
> ruling this record waited for. "Proposed" below is how it stood before the merge. #507's
> squash message still says that no ruling has been given, which was out of date when it merged. The
> editions get the change with the release after v0.35.0.

# The review gate counts every finding; the cap bounds only what is published

**Status**: proposed. It changes what the gate counts while the shadow window is open, so it needs
@mmcky's ruling. They approved opening its PR and one review of it on 2026-12-23, and merging it is
a separate go: that merge is the ruling, and the record takes effect with it.

**Context**: A review publishes at most 20 findings, worst first, because GitHub refuses a comment
above 65,536 characters. The same cut ran before `computeRecommendation` counted anything, in
`normalizeFindings` and again when the reviewer assembled its list. A gating `minor` finding that
sorted after 20 other minors was therefore never counted, and the verdict could read `auto-merge`
over a mistranslation the reviewer had reported. #477 closed the one case known then by giving a
model-asserted check a reason of its own
(`D-2026-11-26-a-model-reported-diff-failure-gates-by-a-reason`), and left the reviewer's own
findings exposed. A second gap is of the same kind: a `syntaxErrors` reply that was not an array,
such as `"Unclosed code fence"`, was read as no errors. Neither is an item of the work plan in
#257, which holds the changes its PRs 8 and 10 make to what review gates on, during the same
window, for a ruling.

**Decision** (proposed):

- **The gate gets the whole list.** `normalizeFindings` cuts nothing, and `computeRecommendation`
  is given every finding. A new gating finding needs no reason of its own to survive the cap.
- **The cap applies only to what is published**, the block's `findings[]` and the comment's
  Suggestions, through `sortAndCapFindings`. Its size and its order are unchanged.
- **The reasons of #477 and #284 stay.** They name what failed when the finding is not published.
- **A `syntaxErrors` reply that is not an array fails closed**, with the reason `syntaxErrors
  payload missing or malformed (fail-closed)`, as a malformed `findings` reply already does.

**Consequences**:

- Some shadow verdicts move from `auto-merge` to `editor`. None moves the other way: both changes
  only add reasons. `auto-merge-mode` accepts only `off` and `shadow`, so no merge depends on it.
- This reverses the last consequence of
  `D-2026-11-26-a-model-reported-diff-failure-gates-by-a-reason`, that a new gating `minor`
  finding should gate by a reason too.
- A count in `recommendationReasons` can be higher than the number of findings in the block. The
  comment says how many it leaves out.
- Which 20 are published is still decided by severity alone, so a gating `minor` can be counted
  and not shown.
- Up to v0.35.0, a verdict that reads `auto-merge` with exactly 20 findings may have dropped a
  gating one. Calibration should treat it as unproven. A malformed `syntaxErrors` reply from those
  versions left no trace in the block, so no such sign exists for it.
- No prompt or request changes.

**Refs**: #477, #487, #284, `D-2026-11-26-a-model-reported-diff-failure-gates-by-a-reason`, and
#257 for the ruling it needs.
