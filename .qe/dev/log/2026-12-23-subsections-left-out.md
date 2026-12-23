# 2026-12-23 — a reply that leaves a section's subsections out no longer loses text

**Trigger**: the merge audit of #504 found that a new subsection's text could vanish in a sync.
Reported on #90 and written the same day, both on Matt's yes.

- **Cause**: when a reply to a modified section does not have the source's subsections,
  `processSectionBased` took them from the edition's old translation, paired by position, and never
  looked at whether their English had changed. Tried on the built code, all six kinds of edit came
  out wrong: added first, added last, replaced, rewritten, moved, and one deleted ahead of others.
- **Why nothing caught it**: the check before a write compares directives and labels, not headings.
  The review's check compares heading levels, which are right in every one of these.
- **Fix**: `recoverSubsections` in `src/file-processor.ts`. Unchanged English keeps the edition's
  translation; anything else is translated on its own. Pairing goes by the heading map and the ids,
  and by position only for what is left, when both sides hold the same number. The repair first
  suggested on #90, pairing by the map alone, would still have lost a replaced or rewritten one.
- **A reply for one subsection** must start with a heading, or the file fails. A new subsection gets
  the source's heading level, whatever the reply used.
- **Tests**: 25 of them fail on the old code, and each of 14 deliberate breaks of the fix fails at
  least one. Eight tests that pinned the old pairing were rewritten, and three that tested their own
  copy of the deleted function were removed.
- **Not tested live**: a reply like this cannot be produced on demand.

## Left

- How often replies leave subsections out is unknown. The run log now has a line for it ("does not
  have the subsections of the source"), so the editions' logs can be counted after the release.
- A reply with the right number of subsections is still taken as it is, even if one of them is the
  wrong one. Nothing deterministic tells them apart.
- When the English has no subsections and the reply adds some, their text is dropped, as before.
