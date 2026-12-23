# 2026-12-22: small deterministic fixes

**Ask.** PR 5 of #257's plan: nine small defects, each confirmed with a failing test before any
change, one commit per item, and nothing sent to the model changed for a current model and
language. Built in a worktree from `9ec6a5c`; no push and no billed call. This entry was written
at 20:51 AEDT, and brought up to date after the review of #504.

**Built**, in commit order. All nine were confirmed on the old code.

| Item | What was wrong | Now |
|---|---|---|
| `summary` not a string | threw after both review calls were paid for | shown as its JSON |
| #90 defect 5 | the whole frontmatter was re-serialised, and its values re-typed | only the translation block is rewritten |
| #90 defect 7 | `$1` or `$&` in a mapped heading read as a pattern | written as it is; `translate setup` had the same mistake |
| #171 | the parent path of a mapped subsection kept its role, so the lookup missed | `cleanHeadingText` at both call sites |
| #170 | a fence that names a language was not seen as an opener | seen; the shared walker stays with #170 |
| `\translate-resync` with a mistyped language | resynced, and billed, every language | refused, with a comment on the PR per language run |
| a note below `\translate-resync` | its first word was read as the language | only the first line is read |
| `\translate-resync fa zh-cn` | ran `fa` and dropped the rest | refused, like a mistyped language |
| size estimate | zh-cn 0.325 output tokens per character; a resync counted source plus target | zh-cn 0.49; a resync counts its source |
| `claude-fable-5-2` | not recognized or priced | adaptive at `medium`, like Fable 5.1 |
| inherited names | `constructor` passed as a language and as a localization rule | refused; the review prompt's language name and the CLI's categories use own properties too |

**The size estimate.** The 0.49 to 0.63 of #418 comes from section updates. 13 zh-cn sync run
logs of lecture-python.myst (2026-10-24 to 2026-12-15, `claude-sonnet-5`) hold 29 whole-document
translations: 0.436 to 0.530 output tokens per source character, median 0.484. The old estimate
was below all 29, and 0.49 with the 2,000 buffer is at or above all 29. The longest lectures
still pass: `two_computation` (121,286 characters, estimate 61,432), `lucas_prescott_search`
(115,629, 58,660, and it took 51,643). At 0.53 `two_computation` would be refused. #promote: the
other languages' factors are unmeasured on whole documents (0.45 for fa, 0.375 for fr and ml),
though no lecture of those editions comes near the limit.

**Requests unchanged.** A stubbed `fetch` recorded every request body from the build at `9ec6a5c`
and from this branch: every translator, reviewer and CLI call over 8 languages and 24 models
(3,072), and the update pipeline over 290 real lecture pairs (1,940). The two sets are identical,
and a policy changed on purpose shows as a difference. The same 290 pairs gave the same output,
but for `lp_intro.md`, whose frontmatter keeps its own indentation.

**After the review of #504** (written at 21:19 AEDT). The two rows on a note and on a second
language, the last four lookups by an inherited name, and the FAQ's examples, which had a `# ...`
note on the command's line and so would be refused when pasted. The first-line parse meets PLAN.md's
item on unsupported codes, so its box is ticked. Two changes to what the review gate counts were
reverted (`34430a2`, `a612481`): they had been taken for items of PR 5, they change verdicts
during the shadow window, and @mmcky has not ruled on them. They are kept on
`fix/review-gate-counts-every-finding`.

The one re-review of those fixes found no must-fix or should-fix, only nits: the refusal's reply now
shows where it cut a long line and never splits a character, a lone carriage return ends the
command's line too, and the FAQ says that nothing is translated on an open PR.

**Copilot's automatic review** (2026-12-23, at `663a9ff`) left one thread, on `::: text`. MyST
reads colons without a directive as a div and parses what is in it (`render_colon_fence` in
MyST-Parser), and the walk took it for code, so an exercise in one was not seen. `main` saw it,
and lost the one after the div instead. Both are seen now. No lecture in the source series uses
that form.

**Tests.** 3,440 across 92 suites (3,331 at `9ec6a5c`). The new guards were mutated, and a test caught
each mutation tried. The audit below found two that none caught.

**Not done.**
- A supported language with no edition for that source (`\translate-resync ja`) still leaves
  every run quiet: no run can tell that no other one will answer.
- On GitHub, only the refusal of a mistyped language has run (the live test of 2026-12-23, on
  the test lane).

## `main` merged in (2026-12-23)

Conflicts only in STATE.md and the bundle's map. The two gate changes reverted above are now #507.

Two corrections from the audit of v0.35.0's release PR (#506) came in with the merge. `README.md`,
`docs/index.md` and `docs/developer/architecture.md` still said v0.26.0; they now carry no version,
and the first two link to the latest release. `action.yml` said bibliography entries are "only ever
appended", which holds for what is copied and not for rebase's merge of `main` (#503); it now says
both.

**The merge audit** (a fresh Opus review, at `4d14d57`) found no fault in the code, and two should-fix:

- The changelog said an exercise _inside_ `::: note` was missed. `main` finds that one and misses the
  blocks after it; it misses one inside only for a bare `:::`.
- No test failed when `parsesTo` only checked that the text parses, without comparing it. A column-0
  comment in a `heading-map:` block then leaves the old entry under the key above. That has a test
  now, and so has the `structureDetails` field of the review, which had none either.

Left for later: an opener-like line that nothing closes hides the exercises after it, such as an
unclosed `::: note` between `{exercise-start}` and `{exercise-end}`. No lecture scanned has one.

**Tests.** 3,644 across 95 suites.
