# 2026-12-22: zh-cn parentheses and role spacing

**Ask.** project-translation plans a sweep of the Chinese edition's parentheses and its spacing
around inline roles. It relayed Matt's approval of matching engine rules, given in its session
("Now, scoped, + rule" and "Both sides, + rewording"), with wording an Opus reviewer had drafted
there. Matt confirmed the relayed approval in this repository's session ("Yes, open it now
(Recommended)").

**Built.**
- `LANGUAGE_CONFIGS['zh-cn']`:
  - rule 2 now asks for a space on both sides of an inline role or link, and none next to
    full-width punctuation;
  - a new rule 3 asks for full-width parentheses in prose, keeping ASCII for notation,
    enumerators, citation years, code, math and syntax.

  The wording is the reviewer's, with `{any}` and `{term}` kept in rule 2's list and its
  counter-example kept.
- `docs/user/language-config.md` now lists all three zh-cn rules. It had listed only the first.
- The record `D-2026-12-22-zh-cn-parentheses-and-role-spacing` and the fragment
  `zh-cn-parentheses-rule.md`.

**Tests.** 3,304 across 92 suites (3,303 at `aa76afc`). The zh-cn config test pins the new
wording and the rule count, so it fails on the old rules.

**Not done.**
- No model call has seen the new rules.
- The release's harness gate and §4b rate-check are the first draws. Read their zh-cn output
  for full-width parentheses around notation (AR（1）), the risk the record names.
