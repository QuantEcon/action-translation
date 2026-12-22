### Added

- **`claude-sonnet-5-6` and `claude-opus-5-6` can be selected with `claude-model` (action) or `--model` (CLI).** Each is recognized, priced, and sent request settings it accepts. Sonnet 5.6 rejects both ways of turning thinking off (`disabled` and `between_tools`), so it runs adaptive thinking at effort `low`. That is the level Anthropic gives for code that ran with thinking off. It gets the output limits of a model that always thinks, and its thinking is billed as output. Opus 5.6 gets Opus 5.5's settings, adaptive thinking at effort `medium`. It needs an organization with 30-day data retention, unless the organization is eligible to use it under zero data retention. The default stays `claude-sonnet-5`. Sonnet 5.6 is the candidate for the next default, to be measured against the golden set first (#416).

### Fixed

- **Sonnet 5.5's prompt-cache reads are priced at $0.10 per million tokens, not $0.20.** Anthropic lowered the price on 2026-10-07. Reported costs for `claude-sonnet-5-5` overstated its cache reads by the difference.
