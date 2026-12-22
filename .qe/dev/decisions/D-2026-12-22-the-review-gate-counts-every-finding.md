# The review gate counts every finding; the cap bounds only what is published

**Context**: A review publishes at most 20 findings, worst first, because GitHub refuses a comment
above 65,536 characters. The same cut ran before `computeRecommendation` counted anything, in
`normalizeFindings` and again when the reviewer assembled its list. A gating `minor` finding that
sorted after 20 other minors was therefore never counted, and the verdict could read `auto-merge`
over a mistranslation the reviewer had reported. #477 closed the one case known then by giving a
model-asserted check a reason of its own
(`D-2026-11-26-a-model-reported-diff-failure-gates-by-a-reason`), and left the reviewer's own
findings exposed. Item of the work plan in #257.

**Decision**:

- **The gate gets the whole list.** `normalizeFindings` cuts nothing, and `computeRecommendation`
  is given every finding. A new gating finding needs no reason of its own to survive the cap.
- **The cap applies only to what is published**, the block's `findings[]` and the comment's
  Suggestions, through `sortAndCapFindings`. Its size and its order are unchanged.
- **The reasons of #477 and #284 stay.** They name what failed when the finding is not published.

**Consequences**:

- A count in `recommendationReasons` can be higher than the number of findings in the block. The
  comment says how many it leaves out.
- Which 20 are published is still decided by severity alone, so a gating `minor` can be counted
  and not shown.
- Up to v0.34.1, a verdict that reads `auto-merge` with exactly 20 findings may have dropped a
  gating one. Calibration should treat it as unproven.
- No prompt or request changes.

**Refs**: #257, #477, #487, #284, `D-2026-11-26-a-model-reported-diff-failure-gates-by-a-reason`.
