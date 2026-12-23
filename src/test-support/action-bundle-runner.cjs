/**
 * Runs the built action bundle against a fake GitHub API and a fake model
 * host, for src/__tests__/action-sync-scope.test.ts and
 * src/__tests__/action-rebase.test.ts.
 *
 *   node action-bundle-runner.cjs <scenario.json> <log.json>
 *
 * The test builds this process's environment from scratch: the INPUT_* and
 * GITHUB_* variables the action reads, ANTHROPIC_BASE_URL, and two paths.
 * UNDICI_PATH is undici's entry module and BUNDLE_PATH the bundle to run.
 * GITHUB_API_URL and ANTHROPIC_BASE_URL name the two hosts this file fakes.
 *
 * The scenario says what the source PR changed and what each repository holds:
 *
 *   prFiles        the source PR's files, as `pulls.listFiles` lists them
 *   source         { "<path>@<ref>": content | { status } }; a status fails
 *                  the read with it
 *   sourceTrees    optional { "<ref>": [paths] | { paths, truncated } |
 *                  { status } }: the source's recursive tree at a ref, as
 *                  `git.getTree` lists it (#449). A ref not listed answers
 *                  with every path `source` holds at that ref
 *   target         { "<path>": content | { status } | [answers, in turn] }; a
 *                  "<path>@<ref>" key answers reads at that ref, ahead of the
 *                  plain "<path>" key, which answers at every ref
 *   editionStatus  optional status for the read of the target repository
 *   issues         optional: the source repository's open issues, as
 *                  `issues.listForRepo` lists them ([{ number, title }])
 *   commentStatus  optional status that every new comment is refused with
 *   compare        optional { "<base>...<head>": status | { status: code } }:
 *                  the source's commit comparisons. A string is the
 *                  comparison's `status` (`ahead`, `behind`, ...); an object
 *                  fails the request with that HTTP status
 *   openPulls      also read by sync mode, which lists the edition's open PRs
 *                  when a lecture's translation is behind (#420)
 *   modelReplies   optional [text]: the model host answers each request, in
 *                  turn, with one streamed message whose only text is the next
 *                  of these, ending in `end_turn`. Once they run out, or with
 *                  none, it refuses every request with a 400. The user text of
 *                  each request goes to the log's `modelPrompts`
 *
 * Rebase mode runs in the edition, so GITHUB_REPOSITORY names the edition and
 * RUNNER_SOURCE_REPO the source repository. Its scenario adds:
 *
 *   mergedPrFiles  the merged edition PR's files, as `pulls.listFiles` lists them
 *   openPulls      the edition's open PRs, as `pulls.list` lists them; a PR
 *                  without `head.repo` is served with the edition as its head
 *                  repository, a branch in the edition itself, and one without
 *                  `base` as targeting `main`
 *   pullStates     optional { "<number>": answer | [answers, in turn] } a PR
 *                  reads back as: a state, or { state, ref } for one whose head
 *                  branch was renamed. "open", on its own branch, when not listed
 *   treeUnchanged  optional: a new tree comes back as its base tree
 *   gitFailures    optional { trees | commits | refs: status } that call answers
 *   pullFiles      optional { "<number>": [paths] | { status } }: the files an
 *                  open PR changes, as `pulls.listFiles` lists them; a PR not
 *                  listed changes none
 *   commits        optional { "<sha>": { "<path>": content } | { status } |
 *                  { truncated: { "<path>": content } } }: the edition's whole tree
 *                  at a commit, whose blobs are then served too (#368), or the part
 *                  of one that GitHub lists when it cuts it. { content, mode, type }
 *                  in place of a content is a file that is not a plain one.
 *                  Directories are listed as well, as GitHub lists them
 *   mergeBase      optional: the SHA where the edition's `main` and a PR's
 *                  branch parted, as a comparison of the two reports it
 *
 * A path the scenario does not list answers 404. In an array of answers, the
 * last one answers every later read. An update to an issue the source
 * repository does not hold answers 404 too.
 *
 * How requests are caught. The bundle's Octokit sends every request through
 * its own copy of undici, which uses undici's global dispatcher: with no proxy
 * variable set, that is the MockAgent installed below. The Anthropic SDK uses
 * Node's global `fetch` instead, which is the undici built into Node, a
 * different version that need not use that MockAgent (Node 26's undici 8 reads
 * another slot), so `fetch` is replaced. A request either path sends to a host
 * this file does not fake is refused and recorded in the log's `unmocked`. A
 * request made with Node's `http`, `https` or `net` modules directly would
 * bypass both fakes; nothing on runSync's path makes one.
 *
 * The log is written when the process exits, a crash included. The test's
 * timeout kills the process with SIGKILL, which leaves no chance to write it,
 * so each GitHub request is also appended to `<log.json>.requests` as it comes
 * in.
 */
/* eslint-env node, es2020 */
/* eslint-disable @typescript-eslint/no-var-requires */
'use strict';

const crypto = require('crypto');
const fs = require('fs');

const [scenarioPath, logPath] = process.argv.slice(2);
const { UNDICI_PATH, BUNDLE_PATH, GITHUB_API_URL, ANTHROPIC_BASE_URL, GITHUB_EVENT_PATH } =
  process.env;
const SOURCE = process.env.RUNNER_SOURCE_REPO || process.env.GITHUB_REPOSITORY;
const TARGET = process.env['INPUT_TARGET-REPO'];
if (
  !scenarioPath ||
  !logPath ||
  !UNDICI_PATH ||
  !BUNDLE_PATH ||
  !GITHUB_API_URL ||
  !ANTHROPIC_BASE_URL ||
  !GITHUB_EVENT_PATH ||
  !SOURCE ||
  !TARGET
) {
  console.error(
    'usage: node action-bundle-runner.cjs <scenario.json> <log.json>, with UNDICI_PATH, ' +
      'BUNDLE_PATH, GITHUB_API_URL, ANTHROPIC_BASE_URL, GITHUB_EVENT_PATH, ' +
      'GITHUB_REPOSITORY and INPUT_TARGET-REPO set'
  );
  process.exit(2);
}

const scenario = JSON.parse(fs.readFileSync(scenarioPath, 'utf8'));
const event = JSON.parse(fs.readFileSync(GITHUB_EVENT_PATH, 'utf8'));
const PR_NUMBER = (event.pull_request ?? event.issue).number;
/** Each GitHub request, one line apiece, appended as it comes in. */
const REQUEST_TRAIL_PATH = `${logPath}.requests`;

const log = {
  /** Every GitHub request, in order: `METHOD /path`, plus `?ref=` when one was given. */
  requests: [],
  /** Files written, in order. */
  writes: [],
  /** Files deleted, in order. */
  deletes: [],
  pulls: [],
  issues: [],
  comments: [],
  /** Updates to source issues, in order: the issue's number, then each field sent. */
  issueUpdates: [],
  /** Git Data API writes to the edition, in order: each request's body. */
  trees: [],
  commits: [],
  /** Ref moves in the edition: the ref (`heads/<branch>`), the SHA and `force`. */
  refUpdates: [],
  /** Updates to edition PRs: the PR's number, then each field sent. */
  pullUpdates: [],
  /** Requests to the model host. */
  modelRequests: 0,
  /** The user text each request to the model host sent, in order. */
  modelPrompts: [],
  /** Requests nothing here fakes, to GitHub or to any other host. Each one fails. */
  unmocked: [],
  /** Whether the MockAgent still held undici's global dispatcher slot at exit. */
  mockKept: false,
  /** An uncaught error, if the bundle crashed. */
  crash: null,
  exitCode: null,
};

// Node's own undici claims undici's global dispatcher slot when it first
// loads, which the first use of `Response`, `fetch` and the like triggers.
// Load it now, so the MockAgent installed next keeps the slot for the rest of
// the run; `mockKept` in the log checks that it did.
new Response('');

const { MockAgent, setGlobalDispatcher } = require(UNDICI_PATH);
const DISPATCHER_SLOT = Symbol.for('undici.globalDispatcher.1');
const GITHUB_ORIGIN = new URL(GITHUB_API_URL).origin;
const agent = new MockAgent();
agent.disableNetConnect();
// A request to any other host matches no interceptor here, so the MockAgent
// refuses it unseen. Record it on its way in, where every request passes.
const dispatch = agent.dispatch.bind(agent);
agent.dispatch = (options, handler) => {
  const origin = new URL(String(options.origin)).origin;
  if (origin !== GITHUB_ORIGIN) log.unmocked.push(`${options.method} ${origin}${options.path}`);
  return dispatch(options, handler);
};
setGlobalDispatcher(agent);

const json = (statusCode, data) => ({
  statusCode,
  data: JSON.stringify(data),
  responseOptions: { headers: { 'content-type': 'application/json; charset=utf-8' } },
});
const notFound = () => json(404, { message: 'Not Found' });
const base64 = (text) => Buffer.from(text, 'utf8').toString('base64');
const file = (path, content, sha) =>
  json(200, { type: 'file', path, encoding: 'base64', content: base64(content), sha });

function readContents(repo, path, ref) {
  if (repo === SOURCE) {
    const content = scenario.source[`${path}@${ref}`];
    if (content === undefined) return notFound();
    if (typeof content === 'object') {
      return json(content.status, { message: `HTTP ${content.status}` });
    }
    return file(path, content, `s-${path}`);
  }
  if (repo === TARGET) {
    const atRef = ref ? scenario.target[`${path}@${ref}`] : undefined;
    let answer = atRef !== undefined ? atRef : scenario.target[path];
    if (Array.isArray(answer)) answer = answer.length > 1 ? answer.shift() : answer[0];
    if (answer === undefined) return notFound();
    if (typeof answer === 'object') {
      return json(answer.status, { message: `HTTP ${answer.status}` });
    }
    return file(path, answer, `t-${path}`);
  }
  return notFound();
}

/** The source's tree at `ref`: `sourceTrees` when it lists the ref, else what `source` holds there. */
function readSourceTree(ref) {
  const answer = (scenario.sourceTrees ?? {})[ref];
  if (answer !== undefined && !Array.isArray(answer) && answer.status) {
    return json(answer.status, { message: `HTTP ${answer.status}` });
  }
  const paths =
    answer === undefined
      ? Object.keys(scenario.source)
          .filter((key) => key.endsWith(`@${ref}`))
          .map((key) => key.slice(0, -`@${ref}`.length))
      : Array.isArray(answer)
        ? answer
        : answer.paths;
  const tree = paths.map((p) => ({ path: p, mode: '100644', type: 'blob', sha: `s-${p}` }));
  return json(200, { sha: ref, tree, truncated: Boolean(answer && answer.truncated) });
}

/** How many times each edition PR has been read. */
const pullReads = new Map();

/** The edition's blobs, by SHA, for the files of `scenario.commits`. */
const blobs = new Map();
function readEditionTree(sha) {
  const answer = (scenario.commits ?? {})[sha];
  if (answer === undefined) return notFound();
  if (typeof answer.status === 'number') return json(answer.status, { message: 'tree unread' });
  const sha1 = (text) => crypto.createHash('sha1').update(text).digest('hex');
  const directories = new Map();
  const tree = Object.entries(answer.truncated ?? answer).map(([path, file]) => {
    const { content, mode, type } = typeof file === 'string' ? { content: file } : file;
    const blob = sha1(content);
    blobs.set(blob, content);
    // A directory's SHA changes with anything under it.
    for (let end = path.lastIndexOf('/'); end > 0; end = path.lastIndexOf('/', end - 1)) {
      const directory = path.slice(0, end);
      directories.set(directory, sha1(`${directories.get(directory)}${path}${mode}${blob}`));
    }
    return { path, mode: mode ?? '100644', type: type ?? 'blob', sha: blob };
  });
  for (const [path, sha] of directories) tree.push({ path, mode: '040000', type: 'tree', sha });
  return json(200, { sha, tree, truncated: answer.truncated !== undefined });
}

const CONTENTS = /^\/repos\/([^/]+\/[^/]+)\/contents\/(.+)$/;
const GIT_TREE = /^\/repos\/([^/]+\/[^/]+)\/git\/trees\/(.+)$/;
const ISSUE = /^\/repos\/([^/]+\/[^/]+)\/issues\/(\d+)$/;
const ISSUE_LABELS = /^\/repos\/[^/]+\/[^/]+\/issues\/\d+\/labels$/;
const ISSUE_COMMENTS = /^\/repos\/([^/]+\/[^/]+)\/issues\/(\d+)\/comments$/;
const PULL = /^\/repos\/([^/]+\/[^/]+)\/pulls\/(\d+)$/;
const PULL_FILES = /^\/repos\/([^/]+\/[^/]+)\/pulls\/(\d+)\/files$/;
const GIT_BLOB = /^\/repos\/([^/]+\/[^/]+)\/git\/blobs\/(.+)$/;
const GIT_COMMIT = /^\/repos\/([^/]+\/[^/]+)\/git\/commits\/([^/]+)$/;
const GIT_REF = /^\/repos\/([^/]+\/[^/]+)\/git\/refs\/(.+)$/;
const COMPARE = /^\/repos\/([^/]+\/[^/]+)\/compare\/(.+)$/;
const GIT_FAILURES = scenario.gitFailures ?? {};
/** The source repository's open issues. */
const OPEN_ISSUES = scenario.issues ?? [];

function answerGitHub(request) {
  const url = new URL(request.path, GITHUB_API_URL);
  const path = decodeURIComponent(url.pathname);
  const method = request.method.toUpperCase();
  const ref = url.searchParams.get('ref');
  // A tree read names its ref in the path, and asks for the whole tree.
  const recursive = url.searchParams.get('recursive');
  const line =
    `${method} ${path}${ref ? `?ref=${ref}` : ''}` +
    `${recursive ? `?recursive=${recursive}` : ''}`;
  log.requests.push(line);
  fs.appendFileSync(REQUEST_TRAIL_PATH, `${line}\n`);
  const body = request.body ? JSON.parse(String(request.body)) : {};
  const contents = path.match(CONTENTS);
  const issue = path.match(ISSUE);
  const comments = path.match(ISSUE_COMMENTS);
  const pull = path.match(PULL);
  const gitCommit = path.match(GIT_COMMIT);
  const gitRef = path.match(GIT_REF);

  if (method === 'GET' && contents) return readContents(contents[1], contents[2], ref);
  const gitTree = path.match(GIT_TREE);
  if (method === 'GET' && gitTree && gitTree[1] === SOURCE) return readSourceTree(gitTree[2]);
  if (method === 'GET' && path === `/repos/${SOURCE}/pulls/${PR_NUMBER}/files`) {
    return json(200, scenario.prFiles);
  }
  if (method === 'GET' && path === `/repos/${SOURCE}/pulls/${PR_NUMBER}`) {
    return json(200, { number: PR_NUMBER, title: 'Source change', labels: [], merged: true });
  }
  const compare = path.match(COMPARE);
  if (method === 'GET' && compare && compare[1] === SOURCE) {
    const answer = (scenario.compare ?? {})[compare[2]];
    if (answer === undefined) return notFound();
    if (typeof answer === 'object')
      return json(answer.status, { message: `HTTP ${answer.status}` });
    return json(200, { status: answer, files: [], commits: [] });
  }
  if (method === 'GET' && path === `/repos/${TARGET}`) {
    return scenario.editionStatus
      ? json(scenario.editionStatus, { message: 'Not Found' })
      : json(200, { full_name: TARGET, default_branch: 'main' });
  }
  if (method === 'GET' && path === `/repos/${TARGET}/git/ref/heads/main`) {
    return json(200, { ref: 'refs/heads/main', object: { sha: 'base000' } });
  }
  // Rebase mode: the edition's PRs, and the Git Data API.
  const mergedPrFilesPath = `/repos/${TARGET}/pulls/${PR_NUMBER}/files`;
  if (method === 'GET' && scenario.mergedPrFiles && path === mergedPrFilesPath) {
    return json(200, scenario.mergedPrFiles);
  }
  const pullFiles = path.match(PULL_FILES);
  if (method === 'GET' && pullFiles && pullFiles[1] === TARGET) {
    const answer = scenario.pullFiles?.[pullFiles[2]] ?? [];
    return Array.isArray(answer)
      ? json(
          200,
          answer.map((filename) => ({ filename, status: 'modified' }))
        )
      : json(answer.status, { message: 'files unread' });
  }
  const headOf = (scenario.openPulls ?? []).find(
    (open) => path === `/repos/${TARGET}/git/ref/heads/${open.head.ref}`
  );
  if (method === 'GET' && headOf) {
    return json(200, { ref: `refs/heads/${headOf.head.ref}`, object: { sha: headOf.head.sha } });
  }
  if (method === 'GET' && compare && compare[1] === TARGET && scenario.mergeBase) {
    return json(200, { merge_base_commit: { sha: scenario.mergeBase }, files: [], commits: [] });
  }
  if (method === 'GET' && gitTree && gitTree[1] === TARGET) return readEditionTree(gitTree[2]);
  const blob = path.match(GIT_BLOB);
  if (method === 'GET' && blob && blob[1] === TARGET && blobs.has(blob[2])) {
    const content = Buffer.from(blobs.get(blob[2])).toString('base64');
    return json(200, { sha: blob[2], encoding: 'base64', content });
  }
  if (method === 'GET' && path === `/repos/${TARGET}/pulls`) {
    // GitHub names every PR's head repository; a fixture that leaves it out is
    // a PR from a branch in the edition itself. `head.repo` set (to a fork, or
    // to null for a deleted one) is served as given.
    return json(
      200,
      (scenario.openPulls ?? []).map((pull) => ({
        ...pull,
        head: { repo: { full_name: TARGET }, ...pull.head },
        base: { ref: 'main', ...pull.base },
      }))
    );
  }
  if (method === 'GET' && pull && pull[1] === TARGET) {
    const number = Number(pull[2]);
    const answers = [scenario.pullStates?.[number] ?? 'open'].flat();
    const reads = pullReads.get(number) ?? 0;
    pullReads.set(number, reads + 1);
    const answer = answers[Math.min(reads, answers.length - 1)];
    const { state, ref } = typeof answer === 'string' ? { state: answer } : answer;
    const listed = (scenario.openPulls ?? []).find((open) => open.number === number);
    return json(200, { number, state, head: { ref: ref ?? listed?.head.ref } });
  }
  if (method === 'PATCH' && pull && pull[1] === TARGET) {
    const number = Number(pull[2]);
    log.pullUpdates.push({ number, ...body });
    return json(200, { number, ...body });
  }
  if (method === 'GET' && gitCommit && gitCommit[1] === TARGET) {
    return json(200, { sha: gitCommit[2], tree: { sha: `tree-of-${gitCommit[2]}` } });
  }
  if (method === 'POST' && path === `/repos/${TARGET}/git/trees`) {
    log.trees.push(body);
    if (GIT_FAILURES.trees) return json(GIT_FAILURES.trees, { message: 'tree refused' });
    return json(201, { sha: scenario.treeUnchanged ? body.base_tree : 'tree-rebased' });
  }
  if (method === 'POST' && path === `/repos/${TARGET}/git/commits`) {
    log.commits.push(body);
    if (GIT_FAILURES.commits) return json(GIT_FAILURES.commits, { message: 'commit refused' });
    return json(201, { sha: 'commit-rebased', tree: { sha: body.tree } });
  }
  if (method === 'PATCH' && gitRef && gitRef[1] === TARGET) {
    log.refUpdates.push({ ref: gitRef[2], sha: body.sha, force: body.force });
    if (GIT_FAILURES.refs) return json(GIT_FAILURES.refs, { message: 'ref refused' });
    return json(200, { ref: `refs/${gitRef[2]}`, object: { sha: body.sha } });
  }
  if (method === 'POST' && path === `/repos/${TARGET}/git/refs`) {
    return json(201, { ref: body.ref, object: { sha: body.sha } });
  }
  if (method === 'PUT' && contents) {
    log.writes.push({
      path: contents[2],
      branch: body.branch,
      sha: body.sha ?? null,
      content: Buffer.from(body.content, 'base64').toString('utf8'),
    });
    return json(200, { content: { path: contents[2], sha: 'written' } });
  }
  if (method === 'DELETE' && contents) {
    log.deletes.push({ path: contents[2], branch: body.branch, sha: body.sha ?? null });
    return json(200, { commit: { sha: 'deleted' } });
  }
  if (method === 'POST' && path === `/repos/${TARGET}/pulls`) {
    log.pulls.push({ title: body.title, head: body.head, base: body.base, body: body.body });
    return json(201, { number: 99, html_url: `https://github.com/${TARGET}/pull/99` });
  }
  if (method === 'GET' && path === `/repos/${SOURCE}/issues`) return json(200, OPEN_ISSUES);
  if (method === 'PATCH' && issue && issue[1] === SOURCE) {
    const number = Number(issue[2]);
    log.issueUpdates.push({ number, ...body });
    const held = OPEN_ISSUES.find((open) => open.number === number);
    return held ? json(200, { ...held, ...body }) : notFound();
  }
  if (method === 'POST' && path === `/repos/${SOURCE}/issues`) {
    log.issues.push({ title: body.title, body: body.body });
    return json(201, { number: 5, html_url: `https://github.com/${SOURCE}/issues/5` });
  }
  if (method === 'POST' && ISSUE_LABELS.test(path)) return json(200, []);
  if (method === 'POST' && comments) {
    if (scenario.commentStatus) return json(scenario.commentStatus, { message: 'refused' });
    log.comments.push({ on: `${comments[1]}#${comments[2]}`, body: body.body });
    return json(201, { id: 1 });
  }
  log.unmocked.push(`${method} ${path}`);
  return json(500, { message: `not faked by action-bundle-runner: ${method} ${path}` });
}

agent
  .get(new URL(GITHUB_API_URL).origin)
  .intercept({ path: () => true, method: () => true })
  .reply(answerGitHub)
  .persist();

/** The user text of a Messages API request body. */
function userText(rawBody) {
  let body;
  try {
    body = JSON.parse(String(rawBody));
  } catch {
    return '';
  }
  return (body.messages ?? [])
    .filter((message) => message.role === 'user')
    .flatMap((message) =>
      typeof message.content === 'string'
        ? [message.content]
        : message.content.filter((block) => block.type === 'text').map((block) => block.text)
    )
    .join('');
}

/** One streamed message whose only text is `text`, as the Messages API sends it. */
function streamedReply(text, model) {
  const usage = {
    input_tokens: 120,
    output_tokens: 1,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
  };
  const events = [
    {
      type: 'message_start',
      message: {
        id: `msg_fake_${log.modelRequests}`,
        type: 'message',
        role: 'assistant',
        model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        stop_details: null,
        usage,
      },
    },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
    { type: 'content_block_stop', index: 0 },
    {
      type: 'message_delta',
      delta: { stop_reason: 'end_turn', stop_sequence: null, stop_details: null },
      usage: { output_tokens: 40 },
    },
    { type: 'message_stop' },
  ];
  return new Response(
    events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''),
    { status: 200, headers: { 'content-type': 'text/event-stream' } }
  );
}

// The model host answers from `modelReplies` while they last, and otherwise
// refuses every request with a 400, which the translator does not retry, so
// a model call fails fast. Every request is counted in `modelRequests`.
const modelOrigin = new URL(ANTHROPIC_BASE_URL).origin;
const MODEL_REPLIES = [...(scenario.modelReplies ?? [])];
globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (url.origin === modelOrigin) {
    log.modelRequests += 1;
    log.modelPrompts.push(userText(init?.body));
    if (MODEL_REPLIES.length > 0) {
      let model = '';
      try {
        model = JSON.parse(String(init?.body)).model ?? '';
      } catch {
        // An unparseable body still gets the reply; the model name is cosmetic.
      }
      return streamedReply(MODEL_REPLIES.shift(), model);
    }
    return new Response(
      JSON.stringify({
        type: 'error',
        error: { type: 'invalid_request_error', message: 'no model is faked here' },
      }),
      { status: 400, headers: { 'content-type': 'application/json' } }
    );
  }
  log.unmocked.push(`fetch ${url.href}`);
  throw new TypeError(`fetch failed: ${url.origin} is not faked by action-bundle-runner`);
};

function writeLog(exitCode) {
  log.exitCode = exitCode;
  log.mockKept = globalThis[DISPATCHER_SLOT] === agent;
  fs.writeFileSync(logPath, JSON.stringify(log, null, 2));
}

process.on('uncaughtExceptionMonitor', (error, origin) => {
  log.crash = `${origin}: ${error instanceof Error ? error.stack : String(error)}`;
});
process.on('beforeExit', () => writeLog(process.exitCode ?? 0));
process.on('exit', (code) => writeLog(code));

require(BUNDLE_PATH);
