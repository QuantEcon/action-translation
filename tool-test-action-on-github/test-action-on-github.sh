#!/bin/bash
#
# Test Action on GitHub
# 
# This script resets and sets up the test-translation-sync repositories for 
# comprehensive end-to-end testing of the translation action.
#
# Usage: ./tool-test-action-on-github/test-action-on-github.sh [--dry-run] [--action-ref <tag|branch>]
#            [--languages <code,...>] [--scenarios <prefix,...>] [--sync-scope <all|existing>]
#
# Options:
#   --dry-run       Show what would be done without making any changes
#   --action-ref    Tag or branch of action-translation that EVERY workflow this
#                   harness writes will run. Defaults to `main`. Raw commit SHAs
#                   are not accepted: `git ls-remote` cannot verify one, and
#                   pinning to a ref this script cannot confirm exists is how
#                   the harness ended up silently testing v0.16.1 for eight
#                   releases.
#
#                   `--action-ref v0` renders the floating tag into every
#                   workflow, which is the post-release smoke that exercises tag
#                   resolution (QuantEcon/action-translation#109) without
#                   embedding two versions in one run (#202).
#   --sync-scope    `all` (the default) or `existing`. `existing` replays the
#                   scenarios on a partial edition (#344): every PR this run
#                   creates carries the `test-sync-scope-existing` label, which
#                   the sync workflow turns into `sync-scope: existing`, and the
#                   state file every reset lays down for lecture.md (and none for
#                   lecture-minimal.md) decides what is in scope. The ref must
#                   declare the input. A smoke test, not the release gate; the
#                   expected results are in README.md, "Scope runs".
#
# Every target reset, in either scope, lays down .translate/state/lecture.md.yml
# with an editor sign-off block after the engine's fields (#290). Every
# translation PR must carry that block as written; check-state-keys.mjs checks
# it after the run (release step 4a).
#
# Prerequisites:
# - GitHub CLI (gh) must be installed and authenticated, with the `workflow`
#   scope — this script pushes .github/workflows/ to four repos.
# - The source repo and one target repo per entry in LANGUAGES must exist.
# - ANTHROPIC_API_KEY and QUANTECON_SERVICES_PAT secrets configured.
#
# What this script does:
# 1. Clones/updates the source repo and every target repo
# 2. Force pushes base state to main (clean slate), rendering ALL workflows —
#    one sync workflow per language in the source repo, plus review and rebase
#    in each target — every one pinned to the same ref
# 3. Closes all open PRs on the source and every target repo
# 4. Creates fresh test PRs covering the scenario matrix (see `scenarios` below)
# 5. Adds 'test-translation' label to each PR (under --sync-scope existing, after
#    the 'test-sync-scope-existing' label it is created with)
# 6. Prints summary of created PRs
#

set -e  # Exit on error

# Parse arguments
DRY_RUN=false
ACTION_REF=""
ONLY_LANGUAGES=""
ONLY_SCENARIOS=""
SYNC_SCOPE="all"
while [[ $# -gt 0 ]]; do
    case "$1" in
        --dry-run)
            DRY_RUN=true
            shift
            ;;
        --action-ref)
            ACTION_REF="$2"
            if [ -z "$ACTION_REF" ]; then
                echo "--action-ref requires a value (a tag or branch)" >&2
                exit 1
            fi
            shift 2
            ;;
        --languages)
            ONLY_LANGUAGES="$2"
            if [ -z "$ONLY_LANGUAGES" ]; then
                echo "--languages requires a comma-separated list of codes" >&2
                exit 1
            fi
            shift 2
            ;;
        --scenarios)
            ONLY_SCENARIOS="$2"
            if [ -z "$ONLY_SCENARIOS" ]; then
                echo "--scenarios requires a comma-separated list of prefixes" >&2
                exit 1
            fi
            shift 2
            ;;
        --sync-scope)
            SYNC_SCOPE="$2"
            case "$SYNC_SCOPE" in
                all|existing) ;;
                *)
                    echo "--sync-scope must be 'all' or 'existing' (got '$SYNC_SCOPE')" >&2
                    exit 1
                    ;;
            esac
            shift 2
            ;;
        *)
            echo "Unknown option: $1" >&2
            echo "Usage: $0 [--dry-run] [--action-ref <tag|branch>]" >&2
            echo "                 [--languages <code,...>] [--scenarios <prefix,...>]" >&2
            echo "                 [--sync-scope <all|existing>]" >&2
            exit 1
            ;;
    esac
done

# Configuration
OWNER="QuantEcon"
SOURCE_REPO="test-translation-sync"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
DATA_DIR="$SCRIPT_DIR/test-action-on-github-data"
EXAMPLES_DIR="$(cd "$SCRIPT_DIR/../examples" && pwd)"
WORK_DIR="$(pwd)"   # repos are cloned here; every step cd's from it absolutely
TEST_FILE_MINIMAL="lecture-minimal.md"
TEST_FILE_LECTURE="lecture.md"
# The label that runs a PR under `sync-scope: existing` (#344). The sync
# workflow template and the evaluator (evaluate/src/scope-expectations.ts) spell
# it the same way; workflow-templates.test.ts holds the three together.
SCOPE_LABEL="test-sync-scope-existing"

# Every language the harness drives, as `code|Display name`. Everything else is
# derived, so adding a language is one line here plus its three base fixtures:
#   target repo    = $SOURCE_REPO.<code>
#   sync workflow  = .github/workflows/sync-translations-<code>.yml
#   fixtures       = base-{minimal,lecture}-<code>.md, base-toc-<code>.yml
#
# This replaced three near-duplicate per-repo blocks that had already drifted
# three ways: `.github/` was deleted in the fa reset but not zh-cn's (which
# destroyed fa's review and rebase workflows on every run), `.translate/` was
# deleted in the targets but not the source, and ml was absent entirely while
# its hand-made workflow fired and failed on every PR of every run.
LANGUAGES=(
  "zh-cn|Chinese"
  "fa|Farsi"
  "ml|Malayalam"
)

lang_code() { echo "${1%%|*}"; }
lang_name() { echo "${1##*|}"; }

# --languages narrows the run to a subset. This exists so a change can be
# smoke-tested for ONE language at ~1/Nth the spend before committing to the
# full matrix — a full run is ~78 sync plus ~78 billed review runs.
#
# It genuinely narrows: the source reset re-renders .github/ from LANGUAGES, so
# a scoped run leaves the source repo carrying ONLY the scoped languages' sync
# workflows. That is what keeps the cost down (an unscoped workflow would still
# fire on every labelled PR), but it means the estate is left partial until an
# unscoped run restores it. Say so loudly rather than let it be discovered.
SCOPED_LANGUAGES=false
if [ -n "$ONLY_LANGUAGES" ]; then
    SCOPED_LANGUAGES=true
    _filtered=()
    IFS=',' read -ra _want <<< "$ONLY_LANGUAGES"
    for _w in "${_want[@]}"; do
        _w="$(echo "$_w" | tr -d '[:space:]')"
        _hit=false
        for L in "${LANGUAGES[@]}"; do
            if [ "$(lang_code "$L")" = "$_w" ]; then _filtered+=("$L"); _hit=true; fi
        done
        if [ "$_hit" = false ]; then
            echo "Unknown language '$_w'. Configured: $(for L in "${LANGUAGES[@]}"; do printf '%s ' "$(lang_code "$L")"; done)" >&2
            exit 1
        fi
    done
    LANGUAGES=("${_filtered[@]}")
fi

# Colors for output
GREEN='\033[0;32m'
BLUE='\033[0;34m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
CYAN='\033[0;36m'
NC='\033[0m' # No Color

#
# Resolve the action version under test.
#
# ONE ref reaches every workflow. This used to be two independent halves — sync
# workflows at an explicit ref, target-repo workflows permanently on `@v0` — so
# a single run tested two versions at once and reported it as one. Worse, the
# split was not even honest: the hand-made ml sync workflow was ALSO on `@v0`,
# invisible to the banner, failing on every PR of every run.
#
# Every template now carries the ref on its `uses:` line, so `--action-ref`
# reaches all of them. The floating-tag check that #109 wanted is preserved by
# making `--action-ref v0` a first-class mode rather than by leaving some
# workflow permanently floating: run the release gate pinned, move the tag, then
# re-run with `--action-ref v0`. Nothing is repointed and no check is deleted —
# the check moves to after the tag move, which is the only point where its
# answer means anything (#202).
#
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
ACTION_REPO_URL="https://github.com/$OWNER/action-translation.git"

# Resolve a remote ref to the commit it ultimately points at, and echo nothing if
# it does not exist. An annotated tag resolves to a *tag object*, with the commit
# on the peeled `^{}` ref — prefer that, or v0.23.0 and v0 compare unequal while
# naming the same commit.
resolve_remote_commit() {
    git ls-remote "$ACTION_REPO_URL" \
        "refs/tags/$1^{}" "refs/tags/$1" "refs/heads/$1" 2>/dev/null \
        | awk '{ if (substr($2, length($2) - 2) == "^{}") peeled = $1
                 else if (!first) first = $1 }
               END { print (peeled ? peeled : first) }'
}

# ── Repo helpers ────────────────────────────────────────────────────────────
# Every one runs its body in a subshell with an absolute cd, so no step depends
# on the working directory another step happened to leave behind.

clone_or_refresh() {   # $1 = repo name
    cd "$WORK_DIR"
    if [ -d "$1" ]; then
        ( cd "$1" && git fetch origin -q && git checkout -q main && git reset -q --hard origin/main )
    else
        git clone -q "https://github.com/$OWNER/$1.git"
    fi
}

# Every repo this harness writes to is `test-translation-sync[.<lang>]`, so the
# remote name is a cheap, total safety rail: refuse to force-push anywhere else.
#
# This is defence in depth over the cwd fix, and it catches the whole class
# rather than the one instance. The subshell refactor briefly left Steps 3-4
# running git in the CALLER'S checkout, where `git push -f` would have pushed
# 26 test branches to QuantEcon/action-translation itself. A cwd bug, a bad
# clone, or a hand-edited SOURCE_REPO all fail here instead of on GitHub.
assert_test_remote() {   # (cwd = a clone)
    local url
    url="$(git remote get-url origin 2>/dev/null || echo '')"
    case "$url" in
        *"/$SOURCE_REPO".git|*"/$SOURCE_REPO"|*"/$SOURCE_REPO".*.git|*"/$SOURCE_REPO".*)
            return 0 ;;
    esac
    echo -e "${RED}✗ refusing to force-push: origin is '$url'${NC}" >&2
    echo -e "${RED}  Expected a $SOURCE_REPO[.<lang>] remote. Wrong directory?${NC}" >&2
    exit 1
}

commit_and_push() {    # $1 = commit message   (cwd = a clone)
    assert_test_remote
    git add -A
    if ! git diff --cached --quiet; then
        git commit -q -m "$1"
    fi
    # A swallowed commit failure must not masquerade as a clean no-op reset:
    # the old code ran `git commit || echo "No changes to commit"` and pushed
    # regardless, so a genuine failure looked identical to nothing-to-do.
    if [ -n "$(git status --porcelain)" ]; then
        echo -e "${RED}✗ reset left uncommitted changes in $(pwd)${NC}" >&2
        exit 1
    fi
    git push -f -q origin main
}

render_sync_workflow() {   # $1 = code, $2 = display name   (cwd = source clone)
    sed -e "s|__ACTION_REF__|$ACTION_REF|g" \
        -e "s|__LANG_NAME__|$2|g" \
        -e "s|__LANG__|$1|g" \
        "$DATA_DIR/sync-workflow-template.yml" \
        > ".github/workflows/sync-translations-$1.yml"
}

# Target-repo workflows are rendered from examples/ — the canonical templates
# users receive (#161) — rather than from harness copies, so the harness cannot
# drift from what it is supposed to be testing. Only the ref, the source repo
# and the docs folder differ.
render_target_workflows() {   # (cwd = target clone)
    mkdir -p .github/workflows

    sed -e "s|QuantEcon/action-translation@v0|QuantEcon/action-translation@$ACTION_REF|g" \
        -e "s|QuantEcon/lecture-python-intro|$OWNER/$SOURCE_REPO|g" \
        -e "s|docs-folder: 'lectures'|docs-folder: '.'|g" \
        "$EXAMPLES_DIR/review-translations.yml" \
        > ".github/workflows/review-translations.yml"

    # Besides the source repository, which the template names by example as
    # the review template does, two divergences from the canonical rebase
    # template, both deliberate:
    #
    #  * docs-folder — the template carries none, so a substitution would no-op
    #    and the workflow would take action.yml's `lectures/` default while the
    #    harness repos keep lectures at the root. Rebase would filter on a
    #    prefix no test file has and rebase nothing, reporting success. Insert
    #    it. (%c/39 sidesteps nesting a single quote inside the awk program.)
    #
    #  * github-token — the template ships GITHUB_TOKEN with a caveat that
    #    commits pushed with it do not trigger workflows. The live harness and
    #    all five production editions run the PAT instead, on the strength of an
    #    A/B recorded in the workflow itself (2026-07-21: zero runs under
    #    GITHUB_TOKEN, review triggered under the PAT — #125). Re-rendering
    #    without this would silently revert that, and the reset now deletes
    #    .github/ so the old file is gone. Review stays on GITHUB_TOKEN, which
    #    is correct for it — it posts a review rather than pushing commits.
    sed -e "s|QuantEcon/action-translation@v0|QuantEcon/action-translation@$ACTION_REF|g" \
        -e "s|QuantEcon/lecture-python-intro|$OWNER/$SOURCE_REPO|g" \
        -e "s|secrets.GITHUB_TOKEN|secrets.QUANTECON_SERVICES_PAT|g" \
        "$EXAMPLES_DIR/rebase-translations.yml" \
      | awk '{ print }
             /^[[:space:]]*mode:[[:space:]]*rebase[[:space:]]*$/ {
                 match($0, /^[[:space:]]*/)
                 printf "%sdocs-folder: %c.%c\n", substr($0, 1, RLENGTH), 39, 39
             }' \
        > ".github/workflows/rebase-translations.yml"

    assert_rendered_target_workflows
}

# Post-conditions on the END STATE, not on the substitutions having been
# attempted. `assert_no_placeholders` is vacuous here — examples/*.yml carry no
# placeholder tokens — so a sed or awk whose anchor stops matching would leave a
# silently wrong workflow. Every anchor below has already drifted at least once
# somewhere in this repo's history.
assert_rendered_target_workflows() {   # (cwd = target clone)
    local wf err
    for wf in review rebase; do
        err=""
        f=".github/workflows/$wf-translations.yml"
        grep -q "QuantEcon/action-translation@$ACTION_REF" "$f" || err="$err ref-not-substituted"
        # Check the `source-repo:` VALUE, not the whole file: the template's
        # header comment mentions `lecture-python-intro.zh-cn` without the
        # `QuantEcon/` prefix to illustrate suffix detection, so the sed
        # correctly leaves it and a blanket grep false-positives on it.
        # `[[:space:]]`, not `\s`: the latter is a GNU/PCRE extension rather than
        # POSIX ERE. Both greps on this machine happen to support it, which is
        # exactly why it would rot silently somewhere that does not.
        grep -qE "^[[:space:]]*source-repo:.*lecture-python-intro" "$f" && err="$err source-repo-not-substituted"
        # Both name the source: review reads its English, and rebase refuses a PR
        # whose metadata names another (#495).
        grep -q "source-repo: '$OWNER/$SOURCE_REPO'" "$f" || err="$err missing-source-repo"
        grep -q "docs-folder: '\.'" "$f" || err="$err missing-root-docs-folder"
        if [ "$wf" = rebase ]; then
            grep -q 'QUANTECON_SERVICES_PAT' "$f" || err="$err rebase-token-not-pat"
        fi
        if [ -n "$err" ]; then
            echo -e "${RED}✗ rendered $f is wrong:$err${NC}" >&2
            exit 1
        fi
    done
}

# Fails the run rather than letting a placeholder reach GitHub, where it would
# surface as an unresolvable action 26 PRs deep.
assert_no_placeholders() {   # (cwd = a clone)
    local leftover
    leftover="$(grep -rl '__ACTION_REF__\|__LANG__\|__LANG_NAME__\|__SOURCE_REPO__' .github/workflows 2>/dev/null || true)"
    if [ -n "$leftover" ]; then
        echo -e "${RED}✗ placeholder survived substitution in: $leftover${NC}" >&2
        exit 1
    fi
}

# Default to `main`, not the package.json version. The version bump happens IN
# the release commit, so between releases package.json holds the LAST RELEASED
# version — a package.json default therefore tested the previous release rather
# than the code under development, and refused to run at all during a release
# PR (the tag does not exist yet). Release gating is now an explicit
# `--action-ref vX.Y.Z` step in the release checklist. The banner prints the
# resolved SHA either way, so a `main` run is still attributable after the fact;
# the old objection to `main` was that it was SILENT, and it no longer is.
if [ -z "$ACTION_REF" ]; then
    ACTION_REF="main"
    ACTION_REF_SOURCE="default"
else
    ACTION_REF_SOURCE="--action-ref"
fi

# Fail closed: a ref that does not exist on the remote would make every workflow
# run fail at checkout, 26 PRs deep, for a reason nothing here would explain.
ACTION_REF_SHA="$(resolve_remote_commit "$ACTION_REF")"
if [ -z "$ACTION_REF_SHA" ]; then
    echo -e "${RED}✗ Action ref '$ACTION_REF' (from $ACTION_REF_SOURCE) does not exist on $OWNER/action-translation.${NC}" >&2
    echo "" >&2
    echo "  If you are testing an unreleased version, push the tag first, or pass" >&2
    echo "  an existing ref explicitly:" >&2
    echo "" >&2
    echo "    $0 --action-ref main" >&2
    echo "" >&2
    exit 1
fi

# What @v0 currently points at. Every workflow this run writes uses ACTION_REF,
# so this is reported for contrast, not because any workflow reads it.
V0_SHA="$(resolve_remote_commit v0)"
# Annotated tags list their tag-object SHA, with the commit on a peeled `^{}`
# line, so strip that suffix before comparing or v0 never matches a release tag.
V0_DESC="$(git ls-remote --tags "$ACTION_REPO_URL" 2>/dev/null \
    | awk -v sha="$V0_SHA" '
        { ref = $2
          if (substr(ref, length(ref) - 2) == "^{}") ref = substr(ref, 1, length(ref) - 3)
          if ($1 == sha && ref ~ /^refs\/tags\/v[0-9]+\.[0-9]+\.[0-9]+$/) {
              sub("refs/tags/", "", ref); print ref
          } }' \
    | head -1)"

# Census, not a summary. Every workflow the harness writes is listed by name,
# so "the harness tests version X" is falsifiable at run time instead of being
# asserted in a comment. The predecessor of this block reported two aggregate
# lines — "sync workflows" and "review workflow" — and both were wrong: one of
# the sync workflows (ml) floated on @v0 and was invisible here, and the fa
# target had no review workflow at all because the reset deleted it.
echo -e "${BLUE}========================================${NC}"
echo -e "${BLUE}Action version under test${NC}"
echo -e "${BLUE}========================================${NC}"
echo -e "  ref  ${GREEN}${ACTION_REF}${NC} (${ACTION_REF_SHA:0:7}, from ${ACTION_REF_SOURCE})"
if [ -n "$(git ls-remote "$ACTION_REPO_URL" "refs/heads/$ACTION_REF" 2>/dev/null)" ]; then
    echo -e "       ${YELLOW}branch ref — runs whatever dist-action/ that branch has committed${NC}"
fi
if [ "$SYNC_SCOPE" = existing ]; then
    echo -e "  sync-scope  ${YELLOW}existing${NC} (from --sync-scope)"
else
    echo -e "  sync-scope  ${GREEN}all${NC} (the default)"
fi
echo ""
echo -e "  Workflows this run writes and pins:"
for L in "${LANGUAGES[@]}"; do
    c="$(lang_code "$L")"
    printf "    %-30s %-28s ${GREEN}@%s${NC}\n" "$SOURCE_REPO" "sync-translations-${c}.yml" "$ACTION_REF"
done
for L in "${LANGUAGES[@]}"; do
    c="$(lang_code "$L")"
    printf "    %-30s %-28s ${GREEN}@%s${NC}\n" "${SOURCE_REPO}.${c}" "review + rebase" "$ACTION_REF"
done
echo ""
if [ "$SCOPED_LANGUAGES" = true ]; then
    echo -e "  ${YELLOW}⚠ SCOPED RUN — only: ${ONLY_LANGUAGES}${NC}"
    echo -e "  ${YELLOW}  The source reset re-renders .github/ from this list, so the other${NC}"
    echo -e "  ${YELLOW}  languages' sync workflows are DELETED until an unscoped run restores${NC}"
    echo -e "  ${YELLOW}  them. This is a smoke test, not a release gate.${NC}"
    echo ""
fi
if [ "$SYNC_SCOPE" = existing ]; then
    echo -e "  ${YELLOW}⚠ SYNC-SCOPE RUN — sync-scope: existing (#344)${NC}"
    echo -e "  ${YELLOW}  Every PR this run creates carries the $SCOPE_LABEL label,${NC}"
    echo -e "  ${YELLOW}  which the sync workflows turn into sync-scope: existing. As in every${NC}"
    echo -e "  ${YELLOW}  run, each target has .translate/state/$TEST_FILE_LECTURE.yml and none${NC}"
    echo -e "  ${YELLOW}  for $TEST_FILE_MINIMAL. This is a SMOKE TEST, not the release gate:${NC}"
    echo -e "  ${YELLOW}  the gate's lanes stay on the default, sync-scope: all.${NC}"
    echo ""
fi
TOTAL_WORKFLOWS=$(( ${#LANGUAGES[@]} * 3 ))
if [ "$SCOPED_LANGUAGES" = true ] || [ -n "$ONLY_SCENARIOS" ] || [ "$SYNC_SCOPE" = existing ]; then
    echo -e "  ${YELLOW}${TOTAL_WORKFLOWS}/${TOTAL_WORKFLOWS} scoped workflows on one ref — this is a SMOKE TEST, not a gate.${NC}"
else
    echo -e "  ${GREEN}${TOTAL_WORKFLOWS}/${TOTAL_WORKFLOWS} workflows on one ref${NC} — a full run tests exactly one version."
fi
if [ "$ACTION_REF" = "v0" ]; then
    echo -e "  ${CYAN}Floating-tag mode: every workflow reads @v0 → ${V0_DESC:-${V0_SHA:0:7}}.${NC}"
    echo -e "  ${CYAN}This is the post-release smoke that exercises tag resolution (#109).${NC}"
else
    echo -e "  ${CYAN}@v0 currently resolves to ${V0_DESC:-${V0_SHA:0:7}} and is NOT exercised by this run.${NC}"
    echo -e "  ${CYAN}After moving the tag, re-run with --action-ref v0 to check it (#109/#202).${NC}"
fi
echo ""

if [ "$DRY_RUN" = true ]; then
    echo -e "${CYAN}========================================${NC}"
    echo -e "${CYAN}DRY RUN MODE - No changes will be made${NC}"
    echo -e "${CYAN}========================================${NC}"
    echo ""
fi

echo -e "${BLUE}========================================${NC}"
echo -e "${BLUE}Test Action on GitHub - Reset & Setup${NC}"
echo -e "${BLUE}========================================${NC}"
echo ""

# Check prerequisites
if ! command -v gh &> /dev/null; then
    echo -e "${RED}Error: GitHub CLI (gh) is not installed.${NC}"
    echo "Install it from: https://cli.github.com/"
    exit 1
fi

if ! gh auth status &> /dev/null; then
    echo -e "${RED}Error: GitHub CLI is not authenticated.${NC}"
    echo "Run: gh auth login"
    exit 1
fi

# Check every repo the run will touch. The predecessor of this block checked
# the same three repos twice — once fatally, then again dry-run-tolerantly —
# so the second block's REPOS_EXIST logic was unreachable dead code.
REPOS_EXIST=true
missing=()
for repo in "$SOURCE_REPO" $(for L in "${LANGUAGES[@]}"; do echo "$SOURCE_REPO.$(lang_code "$L")"; done); do
    if ! gh repo view "$OWNER/$repo" &> /dev/null; then
        missing+=("$OWNER/$repo")
    fi
done

if [ ${#missing[@]} -gt 0 ]; then
    if [ "$DRY_RUN" = false ]; then
        echo -e "${RED}Error: these repositories do not exist:${NC}"
        printf '  %s\n' "${missing[@]}"
        echo "Create them first, or remove the language from LANGUAGES."
        exit 1
    fi
    REPOS_EXIST=false
    echo -e "${YELLOW}Note: these repositories do not exist yet:${NC}"
    printf '  %s\n' "${missing[@]}"
fi

# Pushing .github/workflows/ needs the `workflow` OAuth scope. Without it the
# run dies mid-push after already force-pushing content, leaving repos in a
# half-reset state — so check before touching anything.
if [ "$DRY_RUN" = false ] && ! gh auth status 2>&1 | grep -q "'workflow'"; then
    echo -e "${RED}Error: the gh token lacks the 'workflow' scope.${NC}"
    echo "This script writes .github/workflows/ to $(( ${#LANGUAGES[@]} + 1 )) repos."
    echo "Run: gh auth refresh -h github.com -s workflow"
    exit 1
fi

# A scope run needs a ref whose action.yml declares the input. An older one
# (before v0.30.0, #346) logs "Unexpected input(s) 'sync-scope'" and syncs every
# lecture, so the run would report a scope it never exercised.
if [ "$SYNC_SCOPE" = existing ] && ! gh api -H "Accept: application/vnd.github.raw+json" \
        "repos/$OWNER/action-translation/contents/action.yml?ref=$ACTION_REF_SHA" 2>/dev/null \
        | grep -q '^  sync-scope:'; then
    echo -e "${RED}Error: --sync-scope existing, but action.yml at $ACTION_REF (${ACTION_REF_SHA:0:7}) declares${NC}"
    echo -e "${RED}no sync-scope input, or could not be read.${NC}"
    echo "Its workflows would ignore the input and sync every lecture. Use a ref that has it."
    exit 1
fi

echo -e "${GREEN}✓${NC} Prerequisites check passed"
echo ""

if [ "$DRY_RUN" = true ] && [ "$REPOS_EXIST" = false ]; then
    echo -e "${CYAN}[DRY RUN] This shows what would happen if repos existed.${NC}"
fi

#
# STEP 1: Reset the source repository and render every sync workflow
#
echo -e "${BLUE}Step 1: Preparing source repository...${NC}"

if [ "$DRY_RUN" = true ]; then
    echo -e "${CYAN}[DRY RUN] Would reset $OWNER/$SOURCE_REPO to base state:${NC}"
    echo -e "${CYAN}  - lecture-minimal.md, lecture.md, _toc.yml, references.bib${NC}"
    for L in "${LANGUAGES[@]}"; do
        echo -e "${CYAN}  - .github/workflows/sync-translations-$(lang_code "$L").yml @ $ACTION_REF${NC}"
    done
    echo -e "${CYAN}[DRY RUN] Would force push to main${NC}"
else
    (
        set -e
        clone_or_refresh "$SOURCE_REPO"
        cd "$WORK_DIR/$SOURCE_REPO"

        # `.github/` is deleted and re-rendered, never left in place: an orphan
        # workflow from a previous run would keep firing against a version this
        # run knows nothing about. That is what the hand-made ml sync workflow
        # was doing — failing on every PR of every run, unreported.
        rm -rf ./*.md ./*.yml ./*.bib lectures/ .github/
        cp "$DATA_DIR/base-minimal.md" "$TEST_FILE_MINIMAL"
        cp "$DATA_DIR/base-lecture.md" "$TEST_FILE_LECTURE"
        cp "$DATA_DIR/base-toc.yml" "_toc.yml"
        # Source bibliography (#117 / scenario 27): carries ArrowDebreu1954,
        # the key the backfill must copy across. It must land in THIS reset
        # commit on the test repo's default branch: fetchBibliographies reads
        # the source bib with no ref, i.e. from the default branch — a
        # scenario branch adding the bib would be invisible to the action.
        cp "$DATA_DIR/base-references.bib" "references.bib"

        mkdir -p .github/workflows
        for L in "${LANGUAGES[@]}"; do
            render_sync_workflow "$(lang_code "$L")" "$(lang_name "$L")"
        done
        assert_no_placeholders

        commit_and_push "Reset: base state for testing [$ACTION_REF]"
    )
    echo -e "${GREEN}✓${NC} Source repo reset; ${#LANGUAGES[@]} sync workflow(s) rendered @ $ACTION_REF"
fi

#
# STEP 2: Reset every target repository
#
echo -e "${BLUE}Step 2: Preparing target repositories...${NC}"

# Every target gets one state file, for lecture.md, as production editions all
# carry state files (#290). It is written as `init` writes it: block style, with
# synced-at quoted as js-yaml dumps it (unquoted, it loads as a date and
# readFileState rejects the file). source-sha is the source commit that last
# touched lecture.md, which is what `init` records, read from the clone Step 1
# just reset, so the sync premise check finds each scenario's old English there
# and holds. Under --sync-scope existing the file's existence decides scope; a
# valid one keeps `translate status` truthful too.
if [ "$DRY_RUN" = false ]; then
    STATE_SOURCE_SHA="$(git -C "$WORK_DIR/$SOURCE_REPO" log -1 --format=%H -- "$TEST_FILE_LECTURE")"
    STATE_SYNCED_AT="$(date -u +%Y-%m-%d)"
    STATE_SECTION_COUNT="$(grep -c '^## ' "$DATA_DIR/base-lecture.md" || true)"
    if [ -z "$STATE_SOURCE_SHA" ] || [ "${STATE_SECTION_COUNT:-0}" -lt 1 ]; then
        echo -e "${RED}✗ cannot derive the $TEST_FILE_LECTURE state file (source-sha '$STATE_SOURCE_SHA', section-count '$STATE_SECTION_COUNT')${NC}" >&2
        exit 1
    fi
fi

for L in "${LANGUAGES[@]}"; do
    code="$(lang_code "$L")"
    name="$(lang_name "$L")"
    repo="$SOURCE_REPO.$code"

    if [ "$DRY_RUN" = true ]; then
        echo -e "${CYAN}[DRY RUN] Would reset $OWNER/$repo ($name):${NC}"
        echo -e "${CYAN}  - base-minimal-$code.md, base-lecture-$code.md, base-toc-$code.yml, _config.yml, references.bib${NC}"
        echo -e "${CYAN}  - .github/workflows/{review,rebase}-translations.yml @ $ACTION_REF${NC}"
        echo -e "${CYAN}  - .translate/state/$TEST_FILE_LECTURE.yml with an editor sign-off block (none for $TEST_FILE_MINIMAL)${NC}"
        continue
    fi

    (
        set -e
        clone_or_refresh "$repo"
        cd "$WORK_DIR/$repo"

        # Deleting `.github/` is only safe because render_target_workflows puts
        # it back on the next line. The fa block used to do the delete WITHOUT
        # the render, which silently destroyed that target's review and rebase
        # workflows on every run — fa had none at all until this change.
        rm -rf ./*.md ./*.yml ./*.bib lectures/ .translate/ .github/
        cp "$DATA_DIR/base-minimal-$code.md" "$TEST_FILE_MINIMAL"
        cp "$DATA_DIR/base-lecture-$code.md" "$TEST_FILE_LECTURE"
        cp "$DATA_DIR/base-toc-$code.yml" "_toc.yml"
        # Bibliography backfill wiring (#117 / scenario 27): the TARGET's
        # _config.yml naming bibtex_bibfiles is what turns the guard on, and a
        # configured-but-missing bib fails the run closed — so both files ship
        # together. The target bib deliberately lacks ArrowDebreu1954 (the
        # backfill candidate); language-independent, so one fixture serves all.
        cp "$DATA_DIR/base-config.yml" "_config.yml"
        cp "$DATA_DIR/base-references-target.bib" "references.bib"

        # Production editions all carry `.translate/config.yml` with an
        # `editors:` block (project-translation#24), so the harness does too —
        # block style with `primary:` first. That shape is not for the
        # engine's own readConfig (js-yaml, style- and order-agnostic): it is
        # what the status-translations collector's line-based parser requires,
        # which returns None on the flow form and would take the first
        # `- handle` of a leading `secondary:` list as primary. It is also the
        # shape writeConfig's unknown-key merge (#246) must preserve across
        # bootstrap rewrites. The handle is deliberately mmcky rather
        # than an edition's real editor: verdict-driven routing (#103) will
        # read this block, and a harness run must never assign or ping a real
        # editor from a test repo (nor could it — they are not collaborators
        # here). tool-version is left absent until a CLI write stamps it;
        # readConfig does not require it, and a hardcoded pin would go stale.
        mkdir -p .translate
        cat > .translate/config.yml <<EOF
source-language: en
target-language: $code
docs-folder: .
editors:
  primary: mmcky
  secondary: []
EOF

        # lecture.md's state file, in every run. lecture-minimal.md gets none on
        # purpose: under sync-scope: existing (#344) it plays the English copy
        # on a partial edition's main (the Malayalam edition's intro.md),
        # present as a .md and absent as state, so it must stay out of scope;
        # under all, it covers a state file sync writes afresh. model is the
        # action's default (src/models.ts); tool-version is left absent, as in
        # config.yml above.
        #
        # The `reviewed:` block is an editor sign-off, a key the engine does not
        # own (#290): every writer must carry it as written, after its own
        # fields (D-2026-11-25-state-files-keep-keys-the-engine-does-not-own),
        # and check-state-keys.mjs checks every translation PR for it. Its
        # values are literals, the same in every run, and chosen to break a
        # careless rewrite: a nested map with a comment above it, a float-like
        # 1234e56 and a leading-zero 0123456 (both SHAs as text), an unquoted
        # date, a quoted string, and a nested key named like an engine field.
        mkdir -p .translate/state
        cat > ".translate/state/$TEST_FILE_LECTURE.yml" <<EOF
source-sha: $STATE_SOURCE_SHA
synced-at: "$STATE_SYNCED_AT"
model: claude-sonnet-5
mode: NEW
section-count: $STATE_SECTION_COUNT

# Editor sign-off (harness fixture, #290): every state write must carry this block as written.
reviewed:
  by: mmcky
  role: editor
  date: 2026-11-20
  target-sha: 1234e56
  source-sha: 0123456
  via: "sign-off workflow"
EOF

        render_target_workflows
        assert_no_placeholders

        commit_and_push "Reset: base state for testing ($name) [$ACTION_REF]"
    )
    echo -e "${GREEN}✓${NC} $name target reset; review + rebase rendered @ $ACTION_REF"
    echo -e "  .translate/state/$TEST_FILE_LECTURE.yml laid down, with its sign-off block (#290)"
done

echo ""

#
# STEP 3: Close all open PRs
#
echo -e "${BLUE}Step 3: Closing all open PRs...${NC}"

# Steps 3 and 4 run `git` against the SOURCE CLONE from the main shell — branch
# cleanup, and one branch + commit + force-push per scenario. Steps 1-2 do their
# work in subshells, so unlike the code this replaced (which left the shell
# inside the clone via a trailing `cd ..; cd "$SOURCE_REPO"`) the cwd is still
# wherever the script was launched from. Without this cd that is the CALLER'S
# repo: `git branch -D` would delete their local branches and the scenario loop
# would commit fixtures over their working tree and force-push 26 branches to
# whatever `origin` points at. Enter the clone explicitly, and fail loudly if it
# is not there rather than operating on whatever directory happens to be.
if [ "$DRY_RUN" = false ]; then
    if [ ! -d "$WORK_DIR/$SOURCE_REPO/.git" ]; then
        echo -e "${RED}✗ $WORK_DIR/$SOURCE_REPO is not a git clone — refusing to run git here${NC}" >&2
        exit 1
    fi
    cd "$WORK_DIR/$SOURCE_REPO"
fi

# Close PRs on source repo.
# Every `gh pr list` here carries --limit 200: the default is 30, and a lane that
# has had diagnosis work between two gates (a re-run, a local-bundle validation)
# can hold more open PRs than that. On 2026-09-21 the .ml lane had 31, the oldest
# was never listed, and it survived the reset to be read as a missing verdict
# (#321). The check after the close loops makes any survivor, whatever its
# cause, stop the run before a fixture PR is created.
if [ "$DRY_RUN" = true ]; then
    OPEN_PRS=$(gh pr list --repo "$OWNER/$SOURCE_REPO" --state open --limit 200 --json number --jq '.[].number' 2>/dev/null || echo "")
    if [ -z "$OPEN_PRS" ]; then
        echo -e "${CYAN}[DRY RUN] No open PRs to close on source repo${NC}"
    else
        echo -e "${CYAN}[DRY RUN] Would close the following PRs on source repo:${NC}"
        for pr_number in $OPEN_PRS; do
            echo -e "${CYAN}  - PR #${pr_number}${NC}"
        done
    fi
else
    # Get list of open PRs
    OPEN_PRS=$(gh pr list --repo "$OWNER/$SOURCE_REPO" --state open --limit 200 --json number --jq '.[].number')

    if [ -z "$OPEN_PRS" ]; then
        echo "No open PRs to close on source repo"
    else
        for pr_number in $OPEN_PRS; do
            gh pr close "$pr_number" --repo "$OWNER/$SOURCE_REPO" --comment "Closing for test reset"
            echo -e "${GREEN}✓${NC} Closed PR #${pr_number}"
        done
    fi

    # Clean up local branches
    git checkout main
    git branch | grep -v "main" | xargs -r git branch -D 2>/dev/null || true
fi

# Close PRs on every target repo
for L in "${LANGUAGES[@]}"; do
    code="$(lang_code "$L")"
    name="$(lang_name "$L")"
    repo="$OWNER/$SOURCE_REPO.$code"

    TARGET_PRS=$(gh pr list --repo "$repo" --state open --limit 200 --json number --jq '.[].number' 2>/dev/null || echo "")
    if [ -z "$TARGET_PRS" ]; then
        echo "No open PRs to close on $name target repo"
        continue
    fi
    for pr_number in $TARGET_PRS; do
        if [ "$DRY_RUN" = true ]; then
            echo -e "${CYAN}[DRY RUN] Would close PR #${pr_number} on $name target${NC}"
        else
            gh pr close "$pr_number" --repo "$repo" --comment "Closing for test reset"
            echo -e "${GREEN}✓${NC} Closed PR #${pr_number} on $name target"
        fi
    done
done

# Verify the reset actually emptied every repo. A survivor here — a PR beyond the
# list page, a listing that failed and read as empty, a close that did not take —
# would be counted as one of this run's PRs and read as a missing verdict, so it
# is a hard stop, not a warning.
if [ "$DRY_RUN" != true ]; then
    REPOS_TO_CHECK=("$OWNER/$SOURCE_REPO")
    for L in "${LANGUAGES[@]}"; do
        REPOS_TO_CHECK+=("$OWNER/$SOURCE_REPO.$(lang_code "$L")")
    done
    RESET_LEFTOVERS=""
    for repo in "${REPOS_TO_CHECK[@]}"; do
        # A listing that fails is a failure too — but say which repo and why, rather than
        # letting `set -e` stop the run silently on the assignment.
        if ! REMAINING=$(gh pr list --repo "$repo" --state open --limit 200 --json number --jq '.[].number' 2>&1); then
            echo -e "${RED}✗ Could not list open PRs on ${repo}: ${REMAINING}${NC}"
            echo -e "${RED}  The reset cannot be verified — fix the listing and run the script again.${NC}"
            exit 1
        fi
        if [ -n "$REMAINING" ]; then
            RESET_LEFTOVERS="${RESET_LEFTOVERS}  ${repo}: #$(echo "$REMAINING" | tr '\n' ' ' | sed 's/ $//; s/ / #/g')\n"
        fi
    done
    if [ -n "$RESET_LEFTOVERS" ]; then
        echo -e "${RED}✗ Reset left open PRs behind — stopping before any fixture PR is created:${NC}"
        echo -e "$RESET_LEFTOVERS"
        echo -e "${RED}  Close them (or find out why gh could not) and run the script again.${NC}"
        exit 1
    fi
    echo -e "${GREEN}✓${NC} All ${#REPOS_TO_CHECK[@]} repos have no open PRs"
fi

echo ""

#
# STEP 4: Create test PRs
#
echo -e "${BLUE}Step 4: Creating test PRs...${NC}"

# Ensure the test-translation label exists
if [ "$DRY_RUN" = false ]; then
    if ! gh label list --repo "$OWNER/$SOURCE_REPO" | grep -q "test-translation"; then
        echo "Creating test-translation label..."
        gh label create "test-translation" --repo "$OWNER/$SOURCE_REPO" \
            --description "Trigger translation action in TEST mode" \
            --color "0E8A16" || echo "Label may already exist"
    fi
    if [ "$SYNC_SCOPE" = existing ] && ! gh label list --repo "$OWNER/$SOURCE_REPO" | grep -q "$SCOPE_LABEL"; then
        echo "Creating $SCOPE_LABEL label..."
        gh label create "$SCOPE_LABEL" --repo "$OWNER/$SOURCE_REPO" \
            --description "Harness: run the sync with sync-scope: existing (#344)" \
            --color "5319E7" || echo "Label may already exist"
    fi
fi

echo ""

# Array of test scenarios
# Format: "file-prefix:description:target-file"
# target-file: "minimal" = lecture-minimal.md, "lecture" = lecture.md
declare -a scenarios=(
    "01-intro-change-minimal:Intro text updated:minimal"
    "02-title-change-minimal:Title changed:minimal"
    "03-section-content-minimal:Section content updated:minimal"
    "04-section-reorder-minimal:Sections reordered and content changed:minimal"
    "05-add-section-minimal:New section added:minimal"
    "06-delete-section-minimal:Section removed:minimal"
    "07-subsection-change-minimal:Subsection content updated:minimal"
    "08-multi-element-minimal:Multiple elements changed:minimal"
    "09-real-world-lecture:Real-world lecture update:lecture"
    "10-add-subsubsection-lecture:Sub-subsection added (####):lecture"
    "11-change-subsubsection-lecture:Sub-subsection content changed:lecture"
    "12-change-code-cell-lecture:Code cell comments/titles changed:lecture"
    "13-change-display-math-lecture:Display math equations changed:lecture"
    "14-delete-subsection-lecture:Subsection deleted (Matrix Operations):lecture"
    "15-delete-subsubsection-lecture:Sub-subsection deleted (Closure Property):lecture"
    "16-pure-section-reorder-minimal:Pure section reorder (no content change):minimal"
    "17-new-document-toc:New document added (game-theory.md + TOC):toc"
    "18-delete-document-toc:Document deleted (lecture.md + TOC):toc"
    "19-multi-file:Multiple files changed (minimal + lecture):multi"
    "20-rename-document-toc:Document renamed (lecture.md → linear-algebra.md + TOC):rename"
    "21-preamble-only-minimal:Preamble only changed (frontmatter):minimal"
    "22-deep-nesting-lecture:Deep nesting (##### and ######):lecture"
    "23-special-chars-lecture:Special characters in headings:lecture"
    "24-empty-sections-minimal:Empty sections (heading only):minimal"
    "25-pre-title-content-lecture:Pre-title content (anchor + raw block):lecture"
    "26-heading-case-change-lecture:Heading case change (title-case → sentence-case):lecture"
    "27-add-citation-minimal:Citation introduced ({cite} role + .bib backfill, #117/#256.3):minimal"
    "28-add-exercise-lecture:Exercise family added ({exercise-start}/{hint}/{solution-start}; ml keeps them verbatim, D-2026-09-03):lecture"
)

# --scenarios narrows to specific test cases by file-prefix (e.g. 01, or
# 01-intro-change-minimal). Matching is prefix-based so the short number works.
if [ -n "$ONLY_SCENARIOS" ]; then
    _total=${#scenarios[@]}
    _first="${scenarios[0]%%-*}"
    _last="${scenarios[$(( _total - 1 ))]%%-*}"
    _keep=()
    IFS=',' read -ra _want <<< "$ONLY_SCENARIOS"
    for _w in "${_want[@]}"; do
        _w="$(echo "$_w" | tr -d '[:space:]')"
        _hit=false
        for sc in "${scenarios[@]}"; do
            case "${sc%%:*}" in "$_w"*) _keep+=("$sc"); _hit=true ;; esac
        done
        if [ "$_hit" = false ]; then
            echo "Unknown scenario '$_w'. Valid prefixes are ${_first}..${_last}." >&2
            exit 1
        fi
    done
    scenarios=("${_keep[@]}")
    echo -e "${YELLOW}Scoped run: ${#scenarios[@]} of ${_total} scenarios (${ONLY_SCENARIOS})${NC}"
    echo ""
fi

# Note: Tests 01-08 modify lecture-minimal.md, tests 09-15 modify lecture.md, test 16 tests pure reordering

# Create PRs for all test scenarios
for scenario in "${scenarios[@]}"; do
    IFS=':' read -r file_prefix description target_file <<< "$scenario"
    branch_name="test/${file_prefix}"
    
    # Extract test number from file_prefix (e.g., "01" from "01-intro-change-minimal")
    test_number=$(echo "$file_prefix" | grep -o '^[0-9]\+')
    
    # Determine which files to modify based on target_file type
    if [ "$target_file" = "minimal" ]; then
        TEST_FILE="$TEST_FILE_MINIMAL"
        pr_title="TEST: ${description} (${test_number} - minimal)"
    elif [ "$target_file" = "lecture" ]; then
        TEST_FILE="$TEST_FILE_LECTURE"
        pr_title="TEST: ${description} (${test_number} - lecture)"
    elif [ "$target_file" = "toc" ]; then
        pr_title="TEST: ${description} (${test_number} - toc)"
    elif [ "$target_file" = "multi" ]; then
        pr_title="TEST: ${description} (${test_number} - multi)"
    elif [ "$target_file" = "rename" ]; then
        pr_title="TEST: ${description} (${test_number} - rename)"
    fi
    
    if [ "$DRY_RUN" = true ]; then
        echo -e "${CYAN}[DRY RUN] Would create PR: ${pr_title}${NC}"
        echo -e "${CYAN}  Branch: ${branch_name}${NC}"
        echo -e "${CYAN}  Type: ${target_file}${NC}"
        if [ "$SYNC_SCOPE" = existing ]; then
            echo -e "${CYAN}  Labels: ${SCOPE_LABEL}, then test-translation${NC}"
        else
            echo -e "${CYAN}  Label: test-translation${NC}"
        fi
        echo ""
    else
        echo -e "${YELLOW}Creating PR: ${pr_title}${NC}"
        
        # Create branch
        git checkout -b "$branch_name" main
        
        # Handle different test types
        if [ "$target_file" = "toc" ]; then
            # TOC tests - update _toc.yml and potentially add/remove files
            cp "$DATA_DIR/${file_prefix}.yml" "_toc.yml"
            
            # Special handling for test 17 (new document)
            if [ "$file_prefix" = "17-new-document-toc" ]; then
                cp "$DATA_DIR/game-theory.md" "game-theory.md"
                git add "game-theory.md"
            fi
            
            # Special handling for test 18 (delete document)
            if [ "$file_prefix" = "18-delete-document-toc" ]; then
                git rm "$TEST_FILE_LECTURE"
            fi
            
            git add "_toc.yml"
        elif [ "$target_file" = "multi" ]; then
            # Multi-file test - update both files
            cp "$DATA_DIR/${file_prefix}-minimal.md" "$TEST_FILE_MINIMAL"
            cp "$DATA_DIR/${file_prefix}-lecture.md" "$TEST_FILE_LECTURE"
            git add "$TEST_FILE_MINIMAL" "$TEST_FILE_LECTURE"
        elif [ "$target_file" = "rename" ]; then
            # Rename test - rename lecture.md to linear-algebra.md and update TOC
            git mv "$TEST_FILE_LECTURE" "linear-algebra.md"
            cp "$DATA_DIR/${file_prefix}.yml" "_toc.yml"
            git add "_toc.yml"
        else
            # Standard single-file tests
            cp "$DATA_DIR/${file_prefix}.md" "$TEST_FILE"
            git add "$TEST_FILE"
        fi
        
        # Commit changes
        git commit -m "Test: ${description}"
        
        # Push branch (force push to overwrite if exists)
        assert_test_remote
        git push -f origin "$branch_name"
        
        # Under --sync-scope existing the scope label goes on at creation,
        # BEFORE test-translation below: the labeled event that fires the sync
        # carries the PR's labels as they stand then, and the workflow reads
        # the scope from it.
        scope_args=()
        scope_note=""
        if [ "$SYNC_SCOPE" = existing ]; then
            scope_args=(--label "$SCOPE_LABEL")
            scope_note="

**Sync scope**: this PR runs under \`sync-scope: existing\` (the \`${SCOPE_LABEL}\` label, #344)."
        fi

        # Create draft PR with label
        PR_URL=$(gh pr create \
            --title "${pr_title}" \
            --body "**Test Number**: ${test_number}
**Test Type**: ${target_file}
**Test Scenario**: ${description}

This is an automated test PR to validate the translation action.

**File Modified**: \`${TEST_FILE}\`

**Changes**: See file diff for details.

**Testing**: The \`test-translation\` label will trigger the action.${scope_note}" \
            --draft \
            --base main \
            --head "$branch_name" \
            "${scope_args[@]}")
        
        # Extract PR number from URL
        PR_NUMBER=$(echo "$PR_URL" | grep -o '[0-9]*$')
        
        # Add label
        gh pr edit "$PR_NUMBER" --add-label "test-translation"
        
        echo -e "${GREEN}✓${NC} Created PR #${PR_NUMBER}: ${PR_URL}"
        echo ""
        
        # Return to main
        git checkout main
    fi
done

#
# STEP 5: Summary
#
echo ""
echo -e "${BLUE}========================================${NC}"
if [ "$DRY_RUN" = true ]; then
    echo -e "${CYAN}DRY RUN Complete - No changes made${NC}"
else
    echo -e "${BLUE}Setup Complete!${NC}"
fi
echo -e "${BLUE}========================================${NC}"
echo ""

if [ "$DRY_RUN" = true ]; then
    echo -e "${CYAN}Summary of what would be done:${NC}"
    echo ""
    echo "1. Reset the source repo and ${#LANGUAGES[@]} target repo(s) to base state (with _toc.yml)"
    echo "2. Close all open PRs on the source repo and every target repo"
    echo "3. Create ${#scenarios[@]} new test PRs:"
    echo "   Basic Tests (01-08):"
    echo "     - 01: Intro text updated"
    echo "     - 02: Title changed"
    echo "     - 03: Section content updated"
    echo "     - 04: Sections reordered and content changed"
    echo "     - 05: New section added"
    echo "     - 06: Section removed"
    echo "     - 07: Subsection content updated"
    echo "     - 08: Multiple elements changed"
    echo "   Scientific Content Tests (09-16):"
    echo "     - 09: Real-world lecture with code & math"
    echo "     - 10: Sub-subsection added (####)"
    echo "     - 11: Sub-subsection content changed"
    echo "     - 12: Code cell comments/titles changed"
    echo "     - 13: Display math equations changed"
    echo "     - 14: Subsection deleted"
    echo "     - 15: Sub-subsection deleted"
    echo "     - 16: Pure section reorder (no content change)"
    echo "   Document Lifecycle Tests (17-20):"
    echo "     - 17: NEW document added (game-theory.md + TOC)"
    echo "     - 18: Document DELETED (lecture.md + TOC)"
    echo "     - 19: Multiple files changed (minimal + lecture)"
    echo "     - 20: Document RENAMED (lecture → linear-algebra + TOC)"
    echo "   Edge Cases (21-26), Shared Assets and Directives (27-28):"
    echo "     - 21: Preamble only changed (frontmatter)"
    echo "     - 22: Deep nesting (##### and ######)"
    echo "     - 23: Special characters in headings"
    echo "     - 24: Empty sections (heading only)"
    echo "     - 25: Pre-title content (anchor + raw block)"
    echo "     - 26: Heading case change (title-case -> sentence-case)"
    echo "     - 27: Citation introduced ({cite} role + .bib backfill)"
    echo "     - 28: Exercise family added (ml keeps exercise/hint/solution blocks verbatim)"
    if [ "$SYNC_SCOPE" = existing ]; then
        echo "4. Create each PR with the '$SCOPE_LABEL' label, then add 'test-translation'"
        echo "   (sync-scope: existing; as in every run, each target has .translate/state/$TEST_FILE_LECTURE.yml)"
    else
        echo "4. Add 'test-translation' label to each PR"
    fi
    echo ""
    echo -e "${YELLOW}To actually run these changes, execute without --dry-run:${NC}"
    echo "  ./tool-test-action-on-github/test-action-on-github.sh"
else
    echo -e "${GREEN}Created ${#scenarios[@]} test PRs in ${SOURCE_REPO}${NC}"
    echo -e "All ${TOTAL_WORKFLOWS} workflows ran ${GREEN}${ACTION_REF}${NC} (${ACTION_REF_SHA:0:7})."
    echo ""
    echo "Test Coverage (${#scenarios[@]} scenario(s) run):"
    _b=0; _s=0; _d=0; _e=0
    for sc in "${scenarios[@]}"; do
        n=$(echo "${sc%%:*}" | grep -o '^[0-9]\+' | sed 's/^0//')
        if   [ "$n" -le 8 ];  then _b=$((_b + 1))
        elif [ "$n" -le 16 ]; then _s=$((_s + 1))
        elif [ "$n" -le 20 ]; then _d=$((_d + 1))
        else                       _e=$((_e + 1))
        fi
    done
    [ "$_b" -gt 0 ] && echo "  - Basic structure changes ($_b)"
    [ "$_s" -gt 0 ] && echo "  - Scientific content, code cells and math ($_s)"
    [ "$_d" -gt 0 ] && echo "  - Document lifecycle, CRUD ($_d)"
    [ "$_e" -gt 0 ] && echo "  - Edge cases: preamble, nesting, special chars, empty ($_e)"
    true
    echo ""
    echo "Next steps:"
    if [ "$SYNC_SCOPE" = existing ]; then
        echo "1. Each PR has the '$SCOPE_LABEL' and 'test-translation' labels (sync-scope: existing)"
        echo "   Expected results: tool-test-action-on-github/README.md, \"Scope runs\""
    else
        echo "1. Each PR has the 'test-translation' label"
    fi
    echo "2. Every workflow is pinned to $ACTION_REF (${ACTION_REF_SHA:0:7})"
    echo "3. Check each target repo for translation PRs:"
    for L in "${LANGUAGES[@]}"; do
        echo "     gh pr list --repo $OWNER/$SOURCE_REPO.$(lang_code "$L")   # $(lang_name "$L")"
    done
    _codes=""
    for L in "${LANGUAGES[@]}"; do _codes="${_codes:+$_codes,}$(lang_code "$L")"; done
    echo "4. When the sync runs have finished, and before the next reset, check that"
    echo "   every translation PR kept the state file's sign-off block (#290; no model calls):"
    if [ "$SCOPED_LANGUAGES" = false ] && [ -z "$ONLY_SCENARIOS" ] && [ "$SYNC_SCOPE" = all ]; then
        # A full run: hold every lane to all 28 translation PRs (release step 4a).
        echo "     node tool-test-action-on-github/check-state-keys.mjs --expect-full"
    else
        echo "     node tool-test-action-on-github/check-state-keys.mjs --languages $_codes"
    fi
    echo ""
    echo "View source PRs:"
    echo "  gh pr list --repo $OWNER/$SOURCE_REPO"
    echo ""
    if [ "$ACTION_REF" != "v0" ]; then
        echo "After moving the v0 tag, verify floating-tag resolution (#109):"
        echo "  $0 --action-ref v0"
        echo ""
    fi
    echo "To reset and run again, just execute this script again!"
fi
