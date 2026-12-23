# action-translation

A GitHub Action and CLI tool for managing translations of MyST Markdown documents using Claude AI.

[Full Documentation](docs/) | [Latest release](https://github.com/QuantEcon/action-translation/releases/latest)

## What it does

**GitHub Action** — Runs in your CI pipeline with three modes:
- **Sync mode**: When a PR is merged into the default branch of the English source repo, automatically translates changed sections and opens a PR in the target language repo. It syncs the source's lecture set: the documents `docs-folder`'s `_toc.yml` lists, and the `.md` files they include. A source without a readable `_toc.yml` fails each sync run ([Which files sync](docs/user/action-reference.md#which-files-sync)).
- **Review mode**: When a translation PR is opened, posts an AI quality review with scores and suggestions.
- **Rebase mode**: When a translation PR merges in the target repo, automatically rebases its open siblings, reusing cached translations for unchanged sections.

**CLI tool (`translate`)** — Eight commands for translation management:
- `status` — Fast structural diagnostic (no LLM)
- `backward` — Discover improvements in translations worth backporting to the source
- `review` — Interactive walk-through of backward suggestions, creates GitHub Issues
- `forward` — Recover from drift via whole-file RESYNC
- `init` — Bulk-translate an entire project from scratch
- `setup` — Scaffold a new target translation repository
- `doctor` — Health check for target translation repos
- `headingmap` — Generate heading-maps from source/target comparison (no LLM)

## Quick start

### GitHub Action

```yaml
# .github/workflows/sync-translations.yml (in SOURCE repo)
name: Sync Translations
on:
  pull_request:
    types: [closed]
    branches: [main]
    paths: ['lectures/**/*.md', 'lectures/_toc.yml']
  issue_comment:
    types: [created]

jobs:
  sync:
    # The issue_comment path needs a comment on a PR, the command, and a
    # trusted author — see the resync note below.
    if: >
      (github.event_name == 'pull_request' && github.event.pull_request.merged == true) ||
      (github.event_name == 'issue_comment' &&
       github.event.issue.pull_request &&
       startsWith(github.event.comment.body, '\translate-resync') &&
       contains(fromJSON('["OWNER", "MEMBER", "COLLABORATOR"]'), github.event.comment.author_association))
    runs-on: ubuntu-latest
    permissions:
      contents: read
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 2
      - uses: quantecon/action-translation@v0
        with:
          mode: sync
          target-repo: 'quantecon/lecture-python.zh-cn'
          target-language: 'zh-cn'
          docs-folder: 'lectures/'
          anthropic-api-key: ${{ secrets.ANTHROPIC_API_KEY }}
          github-token: ${{ secrets.TRANSLATION_PAT }}
```

The `issue_comment` trigger enables the `\translate-resync` command — comment it on any merged PR to re-trigger sync (always needed for a PR merged from a fork, whose own sync runs get no secrets). A resync rebuilds from the PR's merge-time snapshot, so use it only while no file the PR changed has changed on the source since it merged; to recover a failed lecture otherwise, follow the failure issue's advice, usually `translate forward -f <file>`. To retrigger only one language, add the code: `\translate-resync fa` or `\translate-resync zh-cn`. The run costs Anthropic credits and uses the target-repo PAT, so the `if:` admits only repo owners, org members and collaborators; comments from anyone else are ignored at the workflow level and never start a job.

`branches: [main]` limits the merge trigger to PRs whose base is `main`. Without it, `types: [closed]` fires for a PR merged into *any* branch, and a merge into a long-lived work branch would open translation PRs for content the published edition does not carry. The action also checks the base branch against the repository's default branch, so a `\translate-resync` on such a PR is a no-op.

### CLI

```bash
npx translate status -s ~/repos/lecture-python-intro -t ~/repos/lecture-intro.zh-cn
npx translate backward -s SOURCE -t TARGET -o reports/
npx translate review reports/my-report --dry-run
npx translate forward -s SOURCE -t TARGET -f intro.md
npx translate init -s SOURCE -t TARGET --target-language zh-cn --dry-run
```

`status`, `backward` and `forward` take the language from the edition's `.translate/config.yml`. For an edition without one, add `-l <code>`.

See the [Quickstart guide](docs/user/quickstart.md) for full setup instructions.

## Documentation

| Section | Description |
|---------|-------------|
| [Quickstart](docs/user/quickstart.md) | Get running in 3 steps |
| [Action Reference](docs/user/action-reference.md) | All inputs, outputs, workflow examples |
| [CLI Reference](docs/user/cli-reference.md) | All commands, options, examples |
| [Glossary](docs/user/glossary.md) | Built-in and custom glossaries |
| [Heading Maps](docs/user/heading-maps.md) | Cross-language section matching |
| [Language Config](docs/user/language-config.md) | Language-specific rules |
| [FAQ](docs/user/faq.md) | Common questions and troubleshooting |
| [Architecture](docs/developer/architecture.md) | Design, modules, data flow |
| [Testing](docs/developer/testing.md) | Test structure and how to write tests |
| [Roadmap](docs/developer/roadmap.md) | Future features under consideration |

## Development

```bash
npm install          # Install dependencies
npm test             # Run the full test suite
npm run build        # Compile TypeScript + bundle the action (dist-action/)
```

## License

MIT

## Acknowledgements

- [@HumphreyYang](https://github.com/HumphreyYang)
- [@nisha617](https://github.com/nisha617)
