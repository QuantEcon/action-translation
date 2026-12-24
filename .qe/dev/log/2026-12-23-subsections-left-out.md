# 2026-12-23 — a reply that leaves a section's subsections out no longer loses text

**Trigger**: the merge audit of #504 found that a new subsection's text could vanish in a sync.
Reported on #90 and written the same day, both on Matt's yes.

- **Cause**: when a reply to a modified section does not have the source's subsections,
  `processSectionBased` took them from the edition's old translation, paired by position, and never
  looked at whether their English had changed. Tried on the built code, all six kinds of edit came
  out wrong: added first, added last, replaced, rewritten, moved, and one deleted ahead of others.
- **Why nothing caught it**: the check before a write compares directives and labels, not headings.
  The review's check compares heading levels, which are right in every one of these.
- **Fix**: `recoverSection` in `src/file-processor.ts`. Nothing of such a reply is used. For the
  section's own text and each subsection under it, unchanged English keeps the edition's
  translation, and anything else is translated on its own. Pairing goes by the heading map and the
  ids, and by position only for what is left, when both sides hold the same number. The repair first
  suggested on #90, pairing by the map alone, would still have lost a replaced or rewritten one.
- **A reply for one piece** must start with a heading, or the file fails. It gets the source's
  heading level, whatever the reply or the edition used.
- **Review** (#511, one independent Opus review, then one re-review of its fixes): two should-fix,
  both fixed. The section's own text was still taken from the reply, so a reply holding only the
  changed subsection replaced it, as on `main`. Siblings that share a heading were paired through
  their one key in the map, which holds the last one's translation; position settles those now. The
  re-review found one more, also on `main`: an old subsection was recognised by its id alone, and ids
  drop symbols, so with `$\beta > 1$` and `$\beta < 1$` a heading could end up over the other's
  text. The same text comes first now, then the same heading, then the id, and a heading that changed
  in the English is taken from the new translation. No reviewer has read that last change.
- **Tests**: 37 of them fail on the old code, and each of 28 deliberate breaks of the fix fails at
  least one. Eight tests that pinned the old pairing were rewritten, and three that tested their own
  copy of the deleted function were removed. On 3,243 random edits with a complete reply the output
  is `main`'s byte for byte, and on 2,745 with subsections left out every piece is as expected; both
  again where all headings differ in their symbols only.
- **Not tested live**: a reply like this cannot be produced on demand.

## Left

- How often replies leave subsections out is unknown. The run log now has a line for it ("does not
  have the subsections of the source"), so the editions' logs can be counted after the release.
- A reply with the right number of subsections is still taken as it is, even if one of them is the
  wrong one. Nothing deterministic tells them apart.
- When the English has no subsections and the reply adds some, their text is dropped, as before.
- An editor's own subsection under one that the English deleted goes with it, and is not named in the
  PR.
- A renamed subsection, or one moved under another heading, is translated again on this path, so hand
  edits in it can be lost. A renamed `##` section has always worked like that.
- Position can still pair an edition that is behind with the wrong text, when an earlier PR that
  replaced a subsection is not merged. The same looseness pairs a renamed heading rightly in
  lecture-intro.zh-cn's `supply_demand_multiple_goods.md`, so it stays, as for `##` sections.
