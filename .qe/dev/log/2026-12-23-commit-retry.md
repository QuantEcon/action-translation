# 2026-12-23 — a rebase's commit is retried when GitHub does not see its tree yet

**Trigger**: the second v0.35.0 rebase on QuantEcon/lecture-python.zh-cn
([run 51235831184](https://github.com/QuantEcon/lecture-python.zh-cn/actions/runs/51235831184)).
One PR stopped with "Tree SHA does not exist": create-tree had returned a tree, and create-commit,
called with it straight after, said there was none. The branch was left as it was. Written at Matt's
request.

- **Cause, inferred**: a short delay before GitHub sees its own new tree. The log shows the two calls
  and the answer, and nothing else in the run explains it, but it cannot prove the delay.
- **Fix**: `buildCommit` in `src/git-commit.ts` tries the commit again on that answer, on the policy
  it already has for a 5xx: three attempts, after 2 s and 8 s. Only the commit does, since the answer
  means nothing on another call, and any other 422 still stops at once.
- **GitHub's answer checked**: a create-commit request for a tree that does not exist, on
  QuantEcon/test-translation-sync, returned 422 with that message. It created nothing.
- **Tests**: one added, 3,459 in 94 suites; four deliberate breaks of the fix each fail a test. The
  delay itself cannot be produced on demand, so there is no live test of a retry that then succeeds.

## Left

- The ref update that follows is still not retried, by design (#280). If GitHub does not see a new
  commit yet, that call would fail in the same way, with the branch as it was. Not seen so far.
