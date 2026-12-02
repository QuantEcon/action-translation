# Each PR gets one independent review, chosen by what it changes

**Context**: D-2026-11-26-no-merge-waits-on-a-copilot-review took Copilot out of this
repository's merge path: Copilot was not requested by default, and the PR organiser, the merge
coordinator for PRs from qe-mini1's sessions, reviewed each PR before asking Matt for his yes.
The organiser session here also ran a Fable adversarial review of every PR (Matt, 2026-11-15),
so most PRs were reviewed twice. On 2026-12-01 Matt set one review policy for every PR from
qe-mini1's sessions, "independent reviews but not duplicates" (QuantEcon/coordinator#5,
QuantEcon/infrastructure#184). Of the 2026-11-26 record he said: "action-translation should be
reviewed, that comment is stale".

**Decision**:

- **Each PR gets one independent review** before it is reported ready to the merge session,
  run by the session that wrote it. Independent means the reviewer hasn't seen the author's
  reasoning: Copilot, a fresh subagent or a person. The author's own read doesn't count.
- **The reviewer is set by the highest tier the diff reaches.** As set on 2026-12-01:
  - Records (notes, logs, decision records, docs, a CHANGELOG, code comments): Copilot.
  - Code (anything that runs or changes behaviour): a fresh Opus subagent, or Copilot plus the
    author's own read for a change of 20 code lines or fewer.
  - High-stakes (a release or version bump, a breaking change to the action's interface, a
    workflow touching secrets, tokens or `permissions:`, a merge that publishes a live site):
    a fresh Fable subagent.
  - Content (what a lecture says or runs, and its translations): a person.
- **A fix commit gets a delta review**, not a full one; at most two full reviews, and a third
  needs Matt's yes.
- **Copilot is never requested on an edition repository** the action writes to.
- **Review comments are answered as before**: a real bug is fixed, and each thread gets a reply.
- **The rules live in QuantEcon/coordinator's `pr-review` skill** (`skills/pr-review/SKILL.md`),
  which is tuned there on Matt's yes. Where it and this summary differ, the skill governs.

**Consequences**:

- `AGENTS.md`'s *Addressing PR Review Comments* points here instead of saying Copilot is not
  requested.
- A ready message carries one review line covering the head it sends, and the merge session
  checks the merge gate without reviewing the PR again.
- The 2026-11-15 rule of a Fable review on every PR ends; Fable reviews High-stakes PRs.
- This supersedes D-2026-11-26-no-merge-waits-on-a-copilot-review.

**Refs**: QuantEcon/coordinator#5, QuantEcon/infrastructure#184,
D-2026-11-26-no-merge-waits-on-a-copilot-review.
