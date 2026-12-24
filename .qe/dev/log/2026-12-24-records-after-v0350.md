# 2026-12-24 — the records catch up with seven merges

**Trigger**: #511 merged, the seventh engine change since v0.35.0, and some notes still said that
merged work was waiting. Records only; nothing that runs has changed.

- **The review gate's record is in effect.** `D-2026-12-22-the-review-gate-counts-every-finding`
  was filed as proposed, to take effect with #507's merge, which came on 2026-12-23 (`dedc21c`). It
  has a note at its top now, and so does the record it partly supersedes.
- **The benchmark repository's name.** QuantEcon/test-action-translation became
  QuantEcon/benchmark-action-translation on 2026-12-23. `STATE.md` uses the new name and
  `D-2026-10-20-model-upgrades-measured-against-goldens` has a note. Older logs and records keep the
  old name, which redirects.
- **`STATE.md`** names the merge commit of each change that waits for the next release, and says that
  `model-eval` is built.

## Left

- Three defects found while #504 was checked for its merge, all in the code already and none in an
  issue yet: a file with Windows line endings can get a second frontmatter block; `target-language:
  zh-CN` misses what is keyed on `zh-cn`; and `\translate-resync en` is accepted and does nothing.
- Before the next release: whether §4b's rate check may run before the tag, as it did for v0.35.0.
