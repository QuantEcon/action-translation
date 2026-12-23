# The CLI never guesses which edition a run is for

**Context**: `translate status`, `backward` and `forward` defaulted `-l` to `zh-cn`, from the
time when zh-cn was the only edition. Nothing read `target-language` in the edition's
`.translate/config.yml`, so a forgotten flag ran the French edition as Chinese (F11 of #175).
`backward --resume` had the same gap: it took the newest checkpoint under the output folder,
which said neither which source nor which language it was for, and a bulk run's folder name
had no language, so one edition's run deleted another's from the same day.

**Decision**:

- **The flag, else the config, else an error.** `resolveTargetLanguage`
  (`src/cli/shared-flags.ts`) has no default language: a wrong guess writes one language's
  text and state into another's edition, and a missing one costs a re-run with `-l`.
- **A flag that differs from the config wins, with a warning.** The flag is what the person
  typed for this run, and `status --write-state -l` is how a wrong config is corrected.
  Refusing would need a second flag to get past it.
- **Any code is accepted.** The CLI has never checked the code (the Action does), so that a
  language can be tried before it has rules or a glossary, as the language guide documents.
- **A run's folder is `backward-<UTC date>-<language>`, with `-2`, `-3` for later runs that
  day, and is never deleted by another run.** Reports are the output of billed calls.
- **`--resume` matches the source's folder name and the language, both in the checkpoint**,
  and takes the run started last by its `startedAt`, not by folder name (`-10` sorts before
  `-2`).
- **A checkpoint that names neither is refused, not guessed at.** One from v0.34.1 or older
  cannot say whose it is, and its folder name cannot either. The message gives the two ways on:
  run without `--resume`, or add `"source"` and `"language"` to the checkpoint by hand.

**Consequences**:

- An edition without `.translate/config.yml` needs `-l` on these three commands. That includes
  a zh-cn one that used to work without it.
- A script that builds the report folder's name needs the language in it. `review` takes a
  folder by path, so it reads the old names and the new.
- An interrupted run from an older version is started again, or its checkpoint edited.

**Not decided here**:

- `docs-folder`, which these commands still take from `-d` (default `lectures`) and
  `--write-state` writes over the config's. #175 holds it.
- Whether `status --write-state` should refuse a `-l` that differs from the config unless
  `--force` is given, as #175's discussion suggests. Today it warns, then rewrites the config.
