import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { bodyNodeInput, bodySignedOut, createBodyHandler, loadBodyHandlerPolicy, mixBodyFallback, nextBodies, parseBodyFallback, parseBodyHandlerPolicy, tryReason } from './body-handler.js';
import { fallbackEnvelopes, loadHeteroBodyContract, parseHandoffReference, verifyHandoffManifest } from '../kit/hetero-body/contract.js';
import { defaultProductionInProcessHandlers } from './in-process-registry.js';
import { runGraph } from './runner.js';

test('production registry does not dispatch the shared hand-turn unit', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hand-registry-baseline-'));
  try {
    const registry = defaultProductionInProcessHandlers();
    expect(Object.hasOwn(registry, 'hand-turn')).toBe(false);
    writeFileSync(join(root, 'recipes.yaml'), '{}\n');
    const graph = join(root, 'graph.yaml');
    writeFileSync(graph, `graph_id: hand-registry-baseline
version: 1
entry_node: hand
terminal_nodes: [done, failed]
nodes:
  - { node_id: hand, kind: agent, recipe: 'handler:hand-turn', max_visits: 1 }
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }
edges:
  - { from: hand, on: outcome, map: { completed: done, invalid: failed } }
`);
    await expect(runGraph(graph, { input: { task: 'baseline' }, deps: { root } }))
      .rejects.toThrow('unknown in-process handler for hand: hand-turn');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('supervision refuses malformed or missing prior evidence before invoking the body', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'body-supervision-'));
  try {
    let calls = 0;
    const handler = createBodyHandler({ installed: () => true, doors: { native: async () => { calls++; return { ended: 'ok', text: 'PASS' }; } } });
    const ctx = { graphId: 'g', runId: 'r', nodeId: 'supervise', input: { ask: 'x', context: { workdir: dir } }, outputs: {} };
    const missing = await handler({ ...ctx, nodeInput: { body: 'elanous', verdict: true, supervision_from: ['$review.result'] } });
    expect(missing.error).toBe('Required supervision evidence is missing');
    const malformed = await handler({ ...ctx, nodeInput: { body: 'elanous', verdict: true, supervision_from: 'review' } });
    expect(malformed.error).toBe('supervision_from must be a list of output references');
    expect(calls).toBe(0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

const c = loadHeteroBodyContract();

function writeDoc(dir: string, path: string) {
  writeFileSync(join(dir, path), '# document');
  writeFileSync(join(dir, 'body.doc.artifact.json'), JSON.stringify({
    apiVersion: 'elanous/elan-artifact@1', id: 'body.doc', kind: 'doc', title: path, path,
    producedBy: { elan: 'test', template: 'body', role: 'writer' }, version: 1, facts: {},
  }));
}

test('the shipped body list has every door body and the inline line', () => {
  const p = loadBodyHandlerPolicy();
  for (const b of ['codex', 'claude', 'agy', 'elanous', 'claude-acp', 'child-harness']) expect(p.bodies[b]).toBeDefined();
  expect(Number.isSafeInteger(p.outputInlineMaxBytes)).toBe(true);
  expect(() => parseBodyHandlerPolicy('bodies: {}\ndrive: {}\n')).toThrow('output_inline_max_bytes');
});

test('the next bodies follow copilot fit for the kind, the pinned body first', () => {
  const p = parseBodyHandlerPolicy('bodies:\n  codex: { fit: { doc: 0.5 } }\n  claude: { fit: { doc: 0.9 } }\n  agy: { fit: { doc: 0.7 } }\n  ghost: { fit: { doc: 1 } }\ndrive: { part_timeout_ms: 1, output_inline_max_bytes: 1 }\n');
  expect(nextBodies(p, c, 'doc', 'codex')).toEqual(['codex', 'claude', 'agy']);
});

test('input refusals and an unknown body are named', async () => {
  expect(bodyNodeInput({ input: { ask: 'x', context: { workdir: '/nope' } } })).toEqual({ refused: 'body node: input.body is required' });
  const dir = mkdtempSync(join(tmpdir(), 'body-handler-'));
  try {
    const h = createBodyHandler({ doors: {}, installed: () => true });
    const r = await h({ graphId: 'g', runId: 'r', nodeId: 'n', input: { body: 'ghost', ask: 'x', context: { workdir: dir } }, outputs: {} });
    expect(r.outcome).toBe('failed');
    expect(r.error).toContain('ghost');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a body that answers ok hands its new files over with the receipt fields', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'body-handler-'));
  try {
    const h = createBodyHandler({ installed: () => true, doors: { mission: async (req) => { writeDoc(req.workdir, 'a.md'); return { ended: 'ok', text: 'done' }; } } });
    const r = await h({ graphId: 'g', runId: 'r', nodeId: 'n', input: { body: 'codex', ask: 'x', context: { workdir: dir } }, outputs: {} });
    expect(r.outcome).toBe('done');
    const res = r.result as Record<string, unknown>;
    for (const f of c.receiptFields) expect(res).toHaveProperty(f);
    expect(res.artifacts).toEqual(['a.md', 'body.doc.artifact.json']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a receiver uses the same-run publication and gets the verified bytes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'body-handler-'));
  try {
    const ctx = { graphId: 'g', runId: 'r', nodeId: 'maker', input: { body: 'codex', ask: 'x', context: { workdir: dir } }, outputs: {} };
    const publish = createBodyHandler({ installed: () => true, doors: { mission: async ({ workdir }) => {
      writeDoc(workdir, 'a.md');
      return { ended: 'ok', text: 'done' };
    } } });
    const made = await publish(ctx);
    expect(made.outcome).toBe('done');
    const receipt = made.result as { handoff: string; handoff_ref: unknown };
    const input = { ...ctx.input, handoff_in: receipt.handoff, handoff_ref: receipt.handoff_ref };
    let calls = 0;
    const receive = createBodyHandler({ installed: () => true, doors: { mission: async ({ handoffIn }) => {
      calls++;
      expect(handoffIn).not.toBe(receipt.handoff);
      writeFileSync(join(dirname(receipt.handoff), 'files', 'a.md'), 'changed');
      expect(readFileSync(join(dirname(handoffIn!), 'files', 'a.md'), 'utf8')).toBe('# document');
      return { ended: 'ok', text: 'read' };
    } } });
    const next = { ...ctx, nodeId: 'receiver', input, outputs: { maker: made } };
    expect((await receive({ ...next, runId: 'another-run' })).error).toContain('no publication record');
    // the body got the verified bytes; the source changed during its turn → the reader re-publishes the bytes it verified
    const got = await receive(next);
    expect(got.outcome).toBe('done');
    const passed = (got.result as { handoff: string }).handoff;
    expect(passed).not.toBe(receipt.handoff);
    expect(readFileSync(join(dirname(passed), 'files', 'a.md'), 'utf8')).toBe('# document');
    expect(calls).toBe(1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a signed-out body hands the node to the next body', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'body-handler-'));
  try {
    const h = createBodyHandler({ installed: () => true, doors: {
      acp: async () => ({ ended: 'error', text: 'Authentication required: Your Claude session has expired.', signedOut: true }),
      mission: async (req) => { writeDoc(req.workdir, `${req.body}.md`); return { ended: 'ok', text: 'ok' }; } } });
    const r = await h({ graphId: 'g', runId: 'r', nodeId: 'n', input: { body: 'claude-acp', ask: 'x', context: { workdir: dir } }, outputs: {} });
    expect(r.outcome).toBe('done');
    const tried = r.evidence?.tried as { body: string; ended: string; why?: string }[];
    expect(tried[0]!.ended).toBe('unavailable');
    // HETERO-BODY-TRIED-REASON: the receipt says why the try ended · an ok try carries no reason
    // HETERO-BODY-PROBE-WHY: the contract's class heads the reason
    expect(tried[0]!.why).toBe('not-logged-in: Authentication required: Your Claude session has expired.');
    expect(tried.at(-1)!.ended).toBe('ok');
    expect(tried.at(-1)!.why).toBeUndefined();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a try reason is the first non-empty line, at most 300 characters with the cut marked', () => {
  expect(tryReason('\n\n  Error: 401 Unauthorized  \nstack line')).toBe('Error: 401 Unauthorized');
  const cut = tryReason('x'.repeat(400));
  expect(cut.length).toBe(300);
  expect(cut.endsWith('…')).toBe(true);
  expect(tryReason('y'.repeat(300))).toBe('y'.repeat(300));
  expect(tryReason('')).toBe('(the door gave no text)');
});

test('a body whose command is not on PATH names the missing command in its try', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'body-handler-'));
  try {
    const h = createBodyHandler({ installed: (bin) => bin !== 'codex', fallbackWeights: () => null, doors: {
      mission: async (req) => { writeDoc(req.workdir, `${req.body}.md`); return { ended: 'ok', text: 'ok' }; },
      native: async (req) => { writeDoc(req.workdir, `${req.body}.md`); return { ended: 'ok', text: 'ok' }; } } });
    const r = await h({ graphId: 'g', runId: 'r', nodeId: 'n', input: { body: 'codex', ask: 'x', context: { workdir: dir } }, outputs: {} });
    expect(r.outcome).toBe('done');
    const tried = r.evidence?.tried as { body: string; ended: string; why?: string }[];
    expect(tried[0]).toEqual({ body: 'codex', ended: 'unavailable', why: 'not-installed: codex is not on PATH' });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a target service auth error in the work is not the body signing out — the node fails, no fallback success', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'body-handler-'));
  try {
    let fellBack = false;
    const h = createBodyHandler({ installed: () => true, doors: {
      acp: async () => ({ ended: 'error', text: 'GitHub API: 401 Unauthorized — Authentication required' }),
      mission: async () => { fellBack = true; return { ended: 'ok', text: 'ok' }; } } });
    const r = await h({ graphId: 'g', runId: 'r', nodeId: 'n', input: { body: 'claude-acp', ask: 'x', context: { workdir: dir } }, outputs: {} });
    expect(r.outcome).toBe('failed');
    expect(fellBack).toBe(false);
    // the door's own signal: no work turn ran → sign-in · a turn ran → the task's text
    expect(bodySignedOut({ ended: 'error', text: '401 Unauthorized', workTurns: 0 })).toBe(true);
    expect(bodySignedOut({ ended: 'error', text: 'Authentication required', workTurns: 2 })).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('review fixes: output-folder files are handed over · an empty maker fails · the body process gets the handoff env', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'body-handler-'));
  try {
    const seen: Record<string, string>[] = [];
    const ok = createBodyHandler({ installed: () => true, doors: { mission: async (req) => {
      seen.push({ ...req.env });
      mkdirSync(req.artifactsDir, { recursive: true });
      writeDoc(req.workdir, 'artifacts/out.md');
      return { ended: 'ok', text: 'done' };
    } } });
    const made = await ok({ graphId: 'g', runId: 'r', nodeId: 'maker', input: { body: 'codex', ask: 'x', context: { workdir: dir } }, outputs: {} });
    expect(made.outcome).toBe('done');
    expect((made.result as { artifacts: string[] }).artifacts.some((f) => f.endsWith('out.md'))).toBe(true);
    expect((made.result as { handoff: string | null }).handoff).not.toBeNull();
    expect(seen[0]![c.handoff.envOut]).toBe(join(dir, 'artifacts'));
    const empty = createBodyHandler({ installed: () => true, doors: { mission: async () => ({ ended: 'ok', text: 'nothing' }) } });
    const e = await empty({ graphId: 'g', runId: 'r2', nodeId: 'maker2', input: { body: 'codex', ask: 'x', context: { workdir: mkdtempSync(join(dir, 'w-')) } }, outputs: {} });
    expect(e.outcome).toBe('failed');
    expect(JSON.stringify(e.evidence)).toContain('empty result');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a rework revisit of the same node publishes a new handoff (the earlier one stays)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'body-handler-'));
  try {
    let n = 0;
    const h = createBodyHandler({ installed: () => true, doors: { mission: async ({ workdir }) => {
      n++; writeDoc(workdir, 'a.md'); writeFileSync(join(workdir, 'a.md'), `# v${n}`); return { ended: 'ok', text: 'ok' };
    } } });
    const ctx = { graphId: 'g', runId: 'r', nodeId: 'maker', input: { body: 'codex', ask: 'x', context: { workdir: dir } }, outputs: {} };
    const first = await h(ctx); const second = await h(ctx);
    expect([first.outcome, second.outcome]).toEqual(['done', 'done']);
    expect((first.result as { handoff: string }).handoff).not.toBe((second.result as { handoff: string }).handoff);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// HETERO-BODY-PROBE-WHY (대표 12-06 13:2x · msb1 live H-2): the four start-failure classes name the try and hand the node on;
// the next body comes from mix.yaml body_fallback (codex first) × the payer's pace, then fit.
test('probe reasons: each start-failure class heads the try and hands the node on · a plain failure fails the node', async () => {
  const c = loadHeteroBodyContract();
  const cases: [string, string][] = [
    ['not-logged-in', 'Error: agent exited with code 1: Your Claude session has expired. Sign in again to continue (claude auth login).'],
    ['not-logged-in', 'Error: agent exited with code 1: agy acp auth: Authentication required'],
    ['not-installed', 'spawn claude-agent-acp ENOENT'],
    ['not-installed', 'spawn claude-agent-acp EACCES'],
    ['handshake-mismatch', 'ACP initialize: Method not found (-32601)'],
    ['env-missing', 'CLAUDE_CONFIG_DIR is not set'],
  ];
  for (const [cls, text] of cases) {
    expect(bodySignedOut({ ended: 'error', text, workTurns: 0 }, c)).toBe(true);
    expect(bodySignedOut({ ended: 'error', text, workTurns: 2 }, c)).toBe(false);
    const dir = mkdtempSync(join(tmpdir(), 'body-probe-'));
    try {
      const h = createBodyHandler({ installed: () => true, fallbackWeights: () => null, doors: {
        acp: async () => ({ ended: 'error', text, signedOut: bodySignedOut({ ended: 'error', text, workTurns: 0 }, c) }),
        mission: async (req) => { writeDoc(req.workdir, `${req.body}.md`); return { ended: 'ok', text: 'ok' }; } } });
      const r = await h({ graphId: 'g', runId: 'r', nodeId: 'n', input: { body: 'claude-acp', ask: 'x', context: { workdir: dir } }, outputs: {} });
      const tried = r.evidence?.tried as { body: string; ended: string; why?: string }[];
      expect([r.outcome, tried[0]!.ended, tried[0]!.why?.split(':')[0]]).toEqual(['done', 'unavailable', cls]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  expect(tryReason('Error: rate limit reached (429)', c)).toBe('rate-limit: Error: rate limit reached (429)');
  expect(tryReason('the brief has no title', c)).toBe('the brief has no title');
  expect(bodySignedOut({ ended: 'error', text: 'PR 42900 failed to build', workTurns: 0 }, c)).toBe(false);
});

test('fallback order: mix.yaml body_fallback weights × payer pace first, then fit · codex first after a signed-out claude', () => {
  const policy = loadBodyHandlerPolicy();
  const c = loadHeteroBodyContract();
  const base = mixBodyFallback({});
  expect(base).not.toBeNull();
  // the shipped row: codex leads (대표 12-06 13:2x «codex 구독을 먼저») — the whole order, written out (weights, then doc fit)
  expect(nextBodies(policy, c, 'doc', 'claude', base)).toEqual(['claude', 'codex', 'claude-acp', 'agy', 'elanous', 'child-harness', 'grok', 'subagent']);
  // codex window at its cap (factor 0) → codex drops behind the weighted bodies; claude-acp shares claude's payer
  const capped = parseBodyFallback({ body_fallback: { weights: { codex: 50, 'claude-acp': 20, claude: 15, agy: 15 }, payers: { codex: 'openai-codex', 'claude-acp': 'claude', claude: 'claude', agy: 'agy' } } }, { 'openai-codex': 0 });
  const order = nextBodies(policy, c, 'doc', 'claude', capped);
  // grok · subagent (HETERO-BODY-DOOR-GROK-SUBAGENT) have no body_fallback weight row → after every listed body
  expect(order).toEqual(['claude', 'claude-acp', 'agy', 'elanous', 'child-harness', 'codex', 'grok', 'subagent']);
  // no row = the fit order (unchanged behaviour)
  expect(parseBodyFallback({ version: 1 }, {})).toBeNull();
  expect(nextBodies(policy, c, 'doc', 'codex', null)[1]).toBe('claude');
});

// HETERO-BODY-PROBE-WHY (#42986 review): the REAL mission door (copilot live runMission → `eln mission run|status`) with the
// failure synthesized at the CLI boundary — a stand-in `eln` whose claude / agy mission dies at its own sign-in (the 12-06 msb1
// ledger lines) and whose codex mission writes the file. The receipt's class and the next body come from the real path.
test('real mission door: a claude / agy body signed out at start → not-logged-in in tried[].why → codex finishes the node', async () => {
  const root = mkdtempSync(join(tmpdir(), 'body-real-door-'));
  const saved = { argv1: process.argv[1], state: process.env.ELANOUS_STATE_DIR };
  try {
    const fake = join(root, 'fake-eln.mjs');
    writeFileSync(fake, `import { writeFileSync } from 'node:fs';
const a = process.argv.slice(2).filter((x) => !x.startsWith('--test='));
const fail = { claude: 'Error: agent exited with code 1: Your Claude session has expired. Sign in again to continue (claude auth login).',
  agy: 'Error: agent exited with code 1: agy acp auth: Authentication required' };
if (a[0] === 'mission' && a[1] === 'run') {
  const agent = a[a.indexOf('--agent') + 1];
  if (!fail[agent]) {
    writeFileSync('brief.md', '# brief\\n');
    writeFileSync('team.brief.artifact.json', JSON.stringify({ apiVersion: 'elanous/elan-artifact@1', id: 'team.brief', kind: 'doc', title: 'b', path: 'brief.md', producedBy: { elan: 't', template: 't', role: 't' }, version: 1, facts: {} }));
  }
  console.log(JSON.stringify({ id: agent, missionId: agent, status: 'running', artifacts: [] }));
} else if (a[0] === 'mission' && a[1] === 'status') {
  const id = a[2];
  console.log(JSON.stringify(fail[id] ? { id, missionId: id, status: 'failed', workerState: { state: 'failed' }, error: fail[id] }
    : { id, missionId: id, status: 'done', workerState: { state: 'done' }, result: 'wrote brief.md' }));
} else process.exit(9);
`);
    process.argv[1] = fake;
    process.env.ELANOUS_STATE_DIR = join(root, 'state');
    for (const body of ['claude', 'agy']) {
      const work = join(root, `work-${body}`); mkdirSync(work, { recursive: true });
      const h = createBodyHandler({ installed: () => true, fallbackWeights: () => ({ codex: 1 }) });
      const r = await h({ graphId: 'g', runId: `r-${body}`, nodeId: 'n', input: { body, ask: 'Write brief.md', context: { workdir: work } }, outputs: {} });
      const tried = r.evidence?.tried as { body: string; ended: string; why?: string }[];
      expect(tried.map((t) => [t.body, t.ended])).toEqual([[body, 'unavailable'], ['codex', 'ok']]);
      expect(tried[0]!.why?.startsWith('not-logged-in: Error: agent exited with code 1')).toBe(true);
      expect([r.outcome, (r.result as { body: string }).body]).toEqual(['done', 'codex']);
    }
  } finally {
    process.argv[1] = saved.argv1!;
    if (saved.state === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = saved.state;
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);

// HETERO-ENVELOPE-FALLBACK (12-06 HQ agy launch-6795f5c3): the maker took «Write only that file» literally — brief.md, no envelope —
// and the handoff was refused. The output contract outranks the goal's wording: the harness writes the envelope, marked envelope_by.
test('a maker that wrote its deliverable but no envelope gets one from the harness · the handoff is ready', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'body-envelope-'));
  try {
    const h = createBodyHandler({ installed: () => true, fallbackWeights: () => null, doors: {
      mission: async (req) => { writeFileSync(join(req.workdir, 'brief.md'), '# brief\n'); return { ended: 'ok', text: 'Wrote brief.md' }; } } });
    const r = await h({ graphId: 'g', runId: 'r', nodeId: 'make', input: { body: 'agy', ask: 'Write brief.md. Write only that file.', context: { workdir: dir } }, outputs: {} });
    expect(r.outcome).toBe('done');
    expect(r.evidence?.envelopes_by_handler).toEqual(['handoff.brief.artifact.json']);
    const env = JSON.parse(readFileSync(join(dir, 'handoff.brief.artifact.json'), 'utf8'));
    expect([env.id, env.kind, env.path, env.facts.envelope_by, env.producedBy.template]).toEqual(['handoff.brief', 'doc', 'brief.md', 'handler:body', 'agy']);
    const ref = parseHandoffReference((r.result as Record<string, unknown>).handoff_ref)!;
    const v = verifyHandoffManifest(loadHeteroBodyContract(), ref.artifactsDir, ref.manifestPath, ref.manifestSha256);
    expect(v.ok && v.outcome).toBe('ready');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a maker that wrote its own envelope keeps it · no harness envelope', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'body-envelope-own-'));
  try {
    const h = createBodyHandler({ installed: () => true, doors: { mission: async (req) => { writeDoc(req.workdir, 'a.md'); return { ended: 'ok', text: 'ok' }; } } });
    const r = await h({ graphId: 'g', runId: 'r', nodeId: 'make', input: { body: 'codex', ask: 'x', context: { workdir: dir } }, outputs: {} });
    expect([r.outcome, r.evidence?.envelopes_by_handler]).toEqual(['done', undefined]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('fallback envelopes: kind by extension · unique lowercase ids · never over an existing file', () => {
  const c = loadHeteroBodyContract();
  const out = fallbackEnvelopes(c, ['Brief.MD', 'data/Table 1.csv', 'x/brief.md', '9lives.bin', 'old.artifact.json'], { body: 'agy', node: 'make' },
    (name) => name === 'handoff.table-1.artifact.json');
  expect(out.map((e) => [e.file, e.envelope.kind, e.envelope.path])).toEqual([
    ['handoff.brief.artifact.json', 'doc', 'Brief.MD'],
    ['handoff.table-1-2.artifact.json', 'sheet', 'data/Table 1.csv'],
    ['handoff.brief-2.artifact.json', 'doc', 'x/brief.md'],
    ['handoff.lives.artifact.json', 'package', '9lives.bin'],
  ]);
});

test('a maker that received a handoff and made a new deliverable without an envelope gets one too', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'body-envelope-chain-'));
  try {
    const ctx = { graphId: 'g', runId: 'r', nodeId: 'maker', input: { body: 'codex', ask: 'x', context: { workdir: dir } }, outputs: {} };
    const made = await createBodyHandler({ installed: () => true, doors: { mission: async ({ workdir }) => { writeDoc(workdir, 'a.md'); return { ended: 'ok', text: 'done' }; } } })(ctx);
    const receipt = made.result as { handoff: string; handoff_ref: unknown };
    // the editor works in its own folder (the maker's folder keeps the maker's envelope) and receives the maker's handoff
    const edit = join(dir, 'edit'); mkdirSync(edit);
    const next = { ...ctx, nodeId: 'editor', input: { body: 'agy', ask: 'x', context: { workdir: edit }, handoff_in: receipt.handoff, handoff_ref: receipt.handoff_ref }, outputs: { maker: made } };
    const r = await createBodyHandler({ installed: () => true, fallbackWeights: () => null, doors: { mission: async ({ workdir }) => {
      writeFileSync(join(workdir, 'summary.md'), '# summary\n'); return { ended: 'ok', text: 'wrote summary.md only' }; } } })(next);
    expect(r.outcome).toBe('done');
    expect(r.evidence?.envelopes_by_handler).toEqual(['handoff.summary.artifact.json']);
    const ref = parseHandoffReference((r.result as Record<string, unknown>).handoff_ref)!;
    const v = verifyHandoffManifest(loadHeteroBodyContract(), ref.artifactsDir, ref.manifestPath, ref.manifestSha256);
    expect(v.ok && v.outcome).toBe('ready');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// 내부 문서: two makers in ONE folder — the earlier maker's envelope (its target not in this handoff) stays out
// of the second maker's handoff instead of refusing it («envelope … is missing its target file»).
test('a second maker in the same folder hands over its own files · the earlier envelope is not part of its handoff', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'body-shared-folder-'));
  try {
    const ctx = { graphId: 'g', runId: 'r', nodeId: 'maker', input: { body: 'codex', ask: 'x', context: { workdir: dir } }, outputs: {} };
    const made = await createBodyHandler({ installed: () => true, doors: { mission: async ({ workdir }) => { writeDoc(workdir, 'a.md'); return { ended: 'ok', text: 'done' }; } } })(ctx);
    const receipt = made.result as { handoff: string; handoff_ref: unknown };
    const next = { ...ctx, nodeId: 'editor', input: { ...ctx.input, body: 'agy', handoff_in: receipt.handoff, handoff_ref: receipt.handoff_ref }, outputs: { maker: made } };
    const r = await createBodyHandler({ installed: () => true, fallbackWeights: () => null, doors: { mission: async ({ workdir }) => {
      writeFileSync(join(workdir, 'summary.md'), '# summary\n'); return { ended: 'ok', text: 'wrote summary.md only' }; } } })(next);
    expect([r.outcome, r.evidence?.refusals]).toEqual(['done', undefined]);
    const ref = parseHandoffReference((r.result as Record<string, unknown>).handoff_ref)!;
    const v = verifyHandoffManifest(loadHeteroBodyContract(), ref.artifactsDir, ref.manifestPath, ref.manifestSha256);
    expect(v.ok && v.outcome).toBe('ready');
    expect(v.ok && v.manifest.envelopes).toEqual(['handoff.summary']);
    // the maker's own re-visit: its envelope (unchanged) rides along because its target changed this turn
    const again = await createBodyHandler({ installed: () => true, doors: { mission: async ({ workdir }) => {
      writeFileSync(join(workdir, 'a.md'), '# document v2'); return { ended: 'ok', text: 'edited a.md' }; } } })({ ...ctx, nodeId: 'maker-2' });
    expect(again.outcome).toBe('done');
    const ref2 = parseHandoffReference((again.result as Record<string, unknown>).handoff_ref)!;
    const v2 = verifyHandoffManifest(loadHeteroBodyContract(), ref2.artifactsDir, ref2.manifestPath, ref2.manifestSha256);
    expect(v2.ok && v2.manifest.envelopes).toEqual(['body.doc']);
    // a symlinked envelope in the folder is never followed by the covered-target scan (review r1 must)
    const { symlinkSync } = await import('node:fs');
    symlinkSync('/dev/zero', join(dir, 'evil.artifact.json'));
    const third = await createBodyHandler({ installed: () => true, doors: { mission: async ({ workdir }) => {
      writeFileSync(join(workdir, 'b.md'), '# b'); return { ended: 'ok', text: 'wrote b.md' }; } } })({ ...ctx, nodeId: 'maker-3' });
    expect(third.outcome === 'done' || third.outcome === 'failed').toBe(true); // finished — never hung on /dev/zero
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a timed-out body rotates to the next body unless the parent signal is aborted', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'body-timeout-'));
  try {
    const h = createBodyHandler({ installed: () => true, fallbackWeights: () => ({ codex: 1 }), doors: {
      native: async () => ({ ended: 'timeout', text: 'native timed out' }),
      mission: async (req) => { writeDoc(req.workdir, `${req.body}.md`); return { ended: 'ok', text: 'ok' }; },
    } });
    const rotated = await h({ graphId: 'g', runId: 'r1', nodeId: 'n', input: { body: 'elanous', ask: 'x', context: { workdir: dir } }, outputs: {} });
    expect(rotated.outcome).toBe('done');
    expect((rotated.evidence?.tried as { body: string; ended: string }[]).map(t => [t.body, t.ended])).toEqual([['elanous', 'timeout'], ['codex', 'ok']]);

    const ac = new AbortController();
    ac.abort('cancelled');
    const aborted = await h({ graphId: 'g', runId: 'r2', nodeId: 'n', input: { body: 'elanous', ask: 'x', context: { workdir: dir } }, signal: ac.signal, outputs: {} });
    expect(aborted.outcome).toBe('failed');
    expect((aborted.evidence?.tried as { body: string; ended: string }[]).map(t => [t.body, t.ended])).toEqual([['elanous', 'timeout']]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
