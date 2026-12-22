# 2026-12-22: small deterministic fixes

**Ask.** PR 5 of #257's plan: eleven small defects, each confirmed with a failing test before any
change, one commit per item, and nothing sent to the model changed for a current model and
language. Built in a worktree from `9ec6a5c`; no push and no billed call. This entry was written
at 20:51 AEDT.

**Built**, in commit order. All eleven were confirmed on the old code.

| Item | What was wrong | Now |
|---|---|---|
| `syntaxErrors` not an array | read as no errors, so the review could record `auto-merge` | fails closed to `editor`, with its own reason |
| more than 20 findings | cut at 20 by severity before the gate counted them | the gate counts all; the limit applies to what is published |
| `summary` not a string | threw after both review calls were paid for | shown as its JSON |
| #90 defect 5 | the whole frontmatter was re-serialised, and its values re-typed | only the translation block is rewritten |
| #90 defect 7 | `$1` or `$&` in a mapped heading read as a pattern | written as it is; `translate setup` had the same mistake |
| #171 | the parent path of a mapped subsection kept its role, so the lookup missed | `cleanHeadingText` at both call sites |
| #170 | a fence that names a language was not seen as an opener | seen; the shared walker stays with #170 |
| `\translate-resync` with a mistyped language | resynced, and billed, every language | refused, with a comment on the PR per language run |
| size estimate | zh-cn 0.325 output tokens per character; a resync counted source plus target | zh-cn 0.49; a resync counts its source |
| `claude-fable-5-2` | not recognized or priced | adaptive at `medium`, like Fable 5.1 |
| inherited names | `constructor` passed as a language and as a localization rule | refused |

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

**Tests.** 3,419 across 92 suites (3,331 at `9ec6a5c`). Every new guard was mutated, and a test
caught each mutation.

**Not done.**
- Which 20 findings are published is still decided by severity alone, so a gating minor can be
  counted without being listed; the comment then gives the number left out.
- A supported language with no edition for that source (`\translate-resync ja`) still leaves
  every run quiet: no run can tell that no other one will answer.
- Nothing here has run on GitHub.
