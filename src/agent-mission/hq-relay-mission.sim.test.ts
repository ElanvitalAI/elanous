import { expect, test } from 'bun:test';
import { Command } from 'commander';
import { debug } from '../debug/log.js';
import { symlinkSync, mkdtempSync, readFileSync, mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMissionOutStore, registerMissionOutCommand, runMissionOutWorker } from './mission-out.js';
import { RelayAdmission } from '../llm/brain-relay/admission.js';
import { RELAY_OFF, liveRelayPolicy, type RelayPolicy } from '../llm/brain-relay/policy.js';
import { makeBrainRelayHandler, type RelayAuditRow } from '../llm/brain-relay/server.js';
import { makeMissionShipper } from '../llm/brain-relay/mission-shipping.js';
import { loadShipToHqPolicy } from '../worker/capsule-ship-to-hq.js';
import { classifyEnvelope } from '../kit/fleet-conductor/index.js';
import { loadFleetConductorPolicy } from '../kit/fleet-conductor/graph-nodes.js';
import { defaultShipQueueDir, loadHqRelayMissionPolicy, prepareHqRelayMission, relayFailoverOrder, relayMissionWorkerEnv, runRelayMissionShell, runShipmentSender } from './hq-relay-mission.js';

test('spot mission CLI accepts the HQ relay hand with no local agent CLI', async () => {
  const program = new Command();
  let output = '';
  registerMissionOutCommand(program, { write: text => { output += text; }, error: text => { output += text; } });
  const previous = process.exitCode;
  try {
    // the launch door (principles-lint core-edge-proof @launch) refuses a goal without a complete contract — the bare «edit» prompt
    // this test sent since the door landed failed on main too; the prompt now carries one (proofs = this file)
    const ref = 'src/agent-mission/hq-relay-mission.sim.test.ts';
    const proof = { kind: 'test', ref, command: `bun test ${ref}`, status: 'exists' };
    const contract = { contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
      core: [{ id: 'C1', claim: 'the relay hand resolves with no local agent CLI', security4: 'none', proof }],
      edges: [{ id: 'E1', case: 'no local agent CLI on the spot', expect: 'pinned', proof }],
      universe: [{ id: 'U1', universe: 'test', event: 'dry-run of eln mission run --agent acp-hq-relay', proof: { kind: 'synthetic', ref: `bun test ${ref}`, command: `bun test ${ref}`, status: 'exists' } }],
      proof_budget: { scenes_max: 1, seeds: 1 } };
    const prompt = `edit\n\n## CONTRACT\n\n\`\`\`yaml\n${JSON.stringify(contract, null, 1)}\n\`\`\`\n`;
    await program.parseAsync(['mission', 'run', '--agent', 'acp-hq-relay', '--prompt', prompt, '--out', 'result', '--dry-run', '--json'], { from: 'user' });
    expect(JSON.parse(output)).toMatchObject({ agent: 'acp-hq-relay', resolved: true });
  } finally {
    process.exitCode = previous ?? 0;
  }
});


function spot(prompt = '# Add a file') {
  const root = mkdtempSync(join(tmpdir(), 'hq-relay-mission-'));
  const cwd = join(root, 'work');
  mkdirSync(cwd);
  const git = (...args: string[]) => {
    const p = Bun.spawnSync(['git', ...args], { cwd, stderr: 'pipe' });
    if (!p.success) throw new Error(p.stderr.toString());
    return p.stdout.toString().trim();
  };
  git('init', '-q');
  git('-c', 'user.email=test@spot.invalid', '-c', 'user.name=Sim', 'commit', '-qm', 'base', '--allow-empty');
  // a mission's checkout is a worktree of a clone: it knows main (since #51199 the shipment tells own commits from main's by it)
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  const store = createMissionOutStore(root);
  const record = store.create({ agent: 'acp-hq-relay', cwd, prompt, outputPath: join(root, 'internal'), targetOutputPath: join(root, 'result') });
  const env = { PATH: '/usr/bin:/bin', HOME: root, ELANOUS_LLM_MODEL: 'hq:claude', OPENAI_API_KEY: 'must-not-inherit',
    CLAUDE_CODE_OAUTH_TOKEN: 'must-not-inherit', OPENROUTER_API_KEY: 'must-not-inherit', GH_TOKEN: 'must-not-inherit',
    ELANOUS_BRAIN_RELAY_TOKEN: 'relay-only', ELANOUS_MISSION_RELAY_HOST: 'fleet-alias', CUSTOM_PROVIDER_SECRET: 'must-not-inherit' };
  return { root, cwd, git, store, record, env, dispose: () => rmSync(root, { recursive: true, force: true }) };
}

test('a login-less spot edits and commits locally, then HQ receives the exact branch head', async () => {
  const s = spot('Read first: DIRECTOR\n\n# Exact goal heading: Preserve THIS\n\nDo the work.');
  const workerEnv = relayMissionWorkerEnv(s.env);
  expect(workerEnv).toEqual({ PATH: '/usr/bin:/bin', HOME: s.root, ELANOUS_LLM_MODEL: 'hq:claude', ELANOUS_BRAIN_RELAY_TOKEN: 'relay-only', ELANOUS_MISSION_RELAY_HOST: 'fleet-alias', ELANOUS_PAID_FALLBACK: '0' });
  // Model a spot without installed agent CLIs even when the test host has them.
  s.env.PATH = join(s.root, 'bin');
  mkdirSync(s.env.PATH);
  for (const tool of ['git', 'sh']) symlinkSync(Bun.which(tool)!, join(s.env.PATH, tool));
  let turns = 0;
  let closed = false;
  const command = [
    'for cli in codex claude agy gh; do if command -v "$cli"; then exit 1; fi; done',
    'test -z "${OPENAI_API_KEY}${CLAUDE_CODE_OAUTH_TOKEN}${OPENROUTER_API_KEY}${GH_TOKEN}${ELANOUS_BRAIN_RELAY_TOKEN}${CUSTOM_PROVIDER_SECRET}"',
    'printf "hello spot\n" > greeting.txt',
    'test -s greeting.txt',
    'git add greeting.txt && git -c user.email=t@spot.invalid -c user.name=Sim commit -qm edit',
  ].join(' && ');
  const fetchRelay = (async (input, init) => {
    if (String(input).endsWith('/mission-claim')) return Response.json({ ok: true });
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer relay-only');
    if (String(input).endsWith('/close')) {
      closed = true;
      return Response.json({ parkedEnded: 0 });
    }
    const request = JSON.parse(String(init?.body));
    if (String(input).endsWith('/ship-mission')) {
      expect(request.title).toBe('Exact goal heading: Preserve THIS');
      expect(request.host).toBe('fleet-alias');
      expect(request.expectedHead).toBe(s.git('rev-parse', request.branch));
      expect(s.git('show', `${request.branch}:greeting.txt`)).toBe('hello spot');
      expect(request.body).toBe('Edited and verified greeting.txt.');
      return Response.json({ head: request.expectedHead, url: 'https://github.example/owner/repo/pull/17' });
    }
    expect(request.backend).toBe('claude');
    expect(init?.body).not.toContain('must-not-inherit');
    turns++;
    if (turns === 2) expect(request.messages.at(-1).content[0]).toMatchObject({ type: 'tool_result', isError: false });
    const event = turns === 1 ? { type: 'tool_call', id: 'tool', name: 'RunShell', args: { command } } : { type: 'text', delta: 'Edited and verified greeting.txt.' };
    return new Response([JSON.stringify({ admitted: { ref: 'claude:sim' } }), JSON.stringify({ event }), JSON.stringify({ done: true })].join('\n'),
      { headers: { 'content-type': 'application/x-ndjson' } });
  }) as typeof fetch;
  try {
    await runMissionOutWorker(s.root, s.record.missionId, undefined, {
      relay: {
        env: s.env, slotsDir: join(s.root, 'slots'),
        relay: { url: () => 'http://hq.invalid', token: () => 'relay-only', fetch: fetchRelay },
      },
    });
    expect(turns).toBe(2);
    expect(closed).toBe(true);
    expect(s.store.read(s.record.missionId)).toMatchObject({ status: 'completed' });
    expect(s.store.replies(s.record.missionId).at(-1)).toMatchObject({ done: true });
    expect(readFileSync(s.record.targetOutputPath, 'utf8')).toContain('https://github.example/owner/repo/pull/17');
  } finally { s.dispose(); }
});

// RELAY-MISSION-BACKEND-FAILOVER (12-11 relay audit: agy 25/25 first turns answered with no tool call → «no tool ran on this host»)
function relayScript(s: ReturnType<typeof spot>, script: (backend: string, turn: number) => object, relayPolicy?: RelayPolicy, turns?: number) {
  const seen: string[] = [];
  const turnsBy: Record<string, number> = {};
  let shipped = false;
  let title = '';
  const fetchRelay = (async (input, init) => {
    if (String(input).endsWith('/mission-claim')) return Response.json({ ok: true });
    if (String(input).endsWith('/close')) return Response.json({ parkedEnded: 0 });
    const request = JSON.parse(String(init?.body));
    if (String(input).endsWith('/ship-mission')) {
      shipped = true;
      title = request.title;
      return Response.json({ head: request.expectedHead, url: 'https://github.example/owner/repo/pull/18' });
    }
    seen.push(request.backend);
    const turn = turnsBy[request.backend] = (turnsBy[request.backend] ?? 0) + 1;
    return new Response([JSON.stringify({ admitted: { ref: `${request.backend}:sim` } }), JSON.stringify({ event: script(request.backend, turn) }), JSON.stringify({ done: true })].join('\n'),
      { headers: { 'content-type': 'application/x-ndjson' } });
  }) as typeof fetch;
  const run = () => runMissionOutWorker(s.root, s.record.missionId, undefined, {
    relay: { env: s.env, slotsDir: join(s.root, 'slots'), ...(relayPolicy ? { relayPolicy } : {}), ...(turns ? { turns } : {}), relay: { url: () => 'http://hq.invalid', token: () => 'relay-only', fetch: fetchRelay } },
  });
  return { seen, run, shipped: () => shipped, title: () => title };
}
/** A brain that repeats itself, half a minute per answer, until it is stopped. */
async function endlessly(run: () => Promise<unknown>, seen: readonly string[]) {
  const clock = Date.now;
  Date.now = () => clock() + seen.length * 30_000;
  try { await run(); } finally { Date.now = clock; }
}
const editTool = { type: 'tool_call', id: 'tool', name: 'RunShell', args: { command: 'printf "hello spot\n" > greeting.txt && git add greeting.txt && git -c user.email=t@spot.invalid -c user.name=Sim commit -qm edit' } };

for (const prompt of ['Read first: DIRECTOR\n\nNo heading here', '#   ', '# None', '```\n# Example only\n```']) {
  test(`finished work without a goal heading is shipped under its commit subject: ${JSON.stringify(prompt)}`, async () => {
    const s = spot(prompt);
    const r = relayScript(s, (_backend, turn) => turn === 1 ? editTool : { type: 'text', delta: 'Edited and verified.' });
    try {
      await r.run();
      expect(r.shipped()).toBe(true);
      expect(r.title()).toBe('edit');
      expect(s.store.read(s.record.missionId)).toMatchObject({ status: 'completed' });
    } finally { s.dispose(); }
  });
}

test('a backend that ran no tool on this host hands the mission to the next relay backend, which ships it', async () => {
  const s = spot();
  // hq:claude pins claude first; claude answers turn 1 with text only (the 12-11 agy pattern) → the next enabled backend runs it
  const r = relayScript(s, (backend, turn) => backend === 'claude' ? { type: 'text', delta: 'I will start by reading the repo.' }
    : turn === 1 ? editTool : { type: 'text', delta: 'Edited and verified greeting.txt.' });
  try {
    await r.run();
    expect(r.seen[0]).toBe('claude');
    expect(r.seen.filter(b => b !== 'claude').length).toBe(2);
    expect(s.store.read(s.record.missionId)).toMatchObject({ status: 'completed' });
    expect(r.shipped()).toBe(true);
    expect(readFileSync(s.record.targetOutputPath, 'utf8')).toContain('https://github.example/owner/repo/pull/18');
  } finally { s.dispose(); }
});

// MISSION-DELIVERABLE-KIND: a relay mission that says it makes a document ends on its answer; a code mission is still asked to commit
test('a relay mission declared a document completes on its answer without a commit nudge or a shipment', async () => {
  for (const [deliverable, status] of [['document', 'completed'], ['code', 'failed']] as const) {
    const s = spot();
    const record = s.store.create({ agent: 'acp-hq-relay', prompt: 'Report what greeting.txt says.', deliverable, cwd: s.record.cwd,
      outputPath: `${s.record.outputPath}.kind`, targetOutputPath: `${s.record.targetOutputPath}.kind` });
    const r = relayScript({ ...s, record }, (_backend, turn) => turn === 1
      ? { type: 'tool_call', id: 'look', name: 'RunShell', args: { command: 'ls' } } : { type: 'text', delta: 'There is no greeting yet.' });
    try {
      await r.run();
      expect(s.store.read(record.missionId)).toMatchObject({ status });
      expect(r.shipped()).toBe(false);
      if (deliverable === 'document') {
        expect(r.seen).toHaveLength(2);
        expect(readFileSync(record.targetOutputPath, 'utf8')).toBe('There is no greeting yet.');
      } else expect(s.store.read(record.missionId)?.error).toContain('no-commit-after-');
    } finally { s.dispose(); }
  }
});

// RELAY-WORK-IS-ITS-OWN-COMMITS: main moved between the start of the worktree and the body's first command (12-23, 5 missions)
test('commits that main made are not this mission\'s work: a progress report is nudged, and only an own commit is shipped', async () => {
  const id = '-c user.email=t@spot.invalid -c user.name=Sim';
  const start = `git ${id} commit -q --allow-empty -m "main moved" && git update-ref refs/remotes/origin/main HEAD && git checkout -q -B OP/goal refs/remotes/origin/main`;
  for (const commits of [false, true]) {
    const s = spot();
    const r = relayScript(s, (_backend, turn) => turn === 1 ? { type: 'tool_call', id: 'start', name: 'RunShell', args: { command: start } }
      : turn === 3 && commits ? editTool : { type: 'text', delta: 'I will read the code next.' });
    try {
      await r.run();
      const end = s.store.read(s.record.missionId);
      expect(end?.status).toBe(commits ? 'completed' : 'failed');
      expect(r.shipped()).toBe(commits);
      if (!commits) expect(end?.error).toContain('no-commit-after-');
      if (!commits) expect(end?.error).toContain('I will read the code next.');
    } finally { s.dispose(); }
  }
});

test('a body that went on from parked work and started again from main is shipped · any other body that left its start is refused by name', async () => {
  for (const parked of [true, false]) {
    const s = spot(), id = ['-c', 'user.email=t@spot.invalid', '-c', 'user.name=Sim'];
    s.git('checkout', '-q', '-b', 'moved');
    s.git(...id, 'commit', '-q', '--allow-empty', '-m', 'main moved');
    s.git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    s.git('checkout', '-q', '-b', parked ? 'park/CELL/0123456789ab' : 'fleet/cell', 'HEAD~1');
    s.git(...id, 'commit', '-q', '--allow-empty', '-m', 'checkpoint CELL');
    const r = relayScript(s, (_backend, turn) => turn === 1 ? { type: 'tool_call', id: 'start', name: 'RunShell', args: { command: 'git checkout -q -B fleet/again refs/remotes/origin/main' } }
      : turn === 2 ? editTool : { type: 'text', delta: 'Done.' });
    try {
      await r.run();
      const end = s.store.read(s.record.missionId);
      expect([end?.status, r.shipped()]).toEqual(parked ? ['completed', true] : ['failed', false]);
      if (!parked) expect(end?.error).toContain('the work is not on top of');
    } finally { s.dispose(); }
  }
});

test('a stalled shell mission gets one same-session recovery but is never reported successful without work', async () => {
  const s = spot();
  const r = relayScript(s, (_backend, turn) => turn === 1
    ? { type: 'tool_call', id: 'read', name: 'RunShell', args: { command: 'git status --short' } }
    : { type: 'text', delta: 'Work remains unfinished.' });
  try {
    await r.run();
    expect(r.seen).toEqual(['claude', 'claude', 'claude', 'claude', 'claude']);
    expect(r.shipped()).toBe(false);
    expect(s.store.read(s.record.missionId)).toMatchObject({ status: 'failed', error: expect.stringContaining('no-commit-after-2-nudges') });
  } finally { s.dispose(); }
});

test('a backend that already ran a tool here is never restarted under another brain', async () => {
  const s = spot();
  // claude edits the checkout then stops answering with tools and repeats itself — the work is its own, no failover
  const r = relayScript(s, (backend, turn) => backend !== 'claude' ? { type: 'text', delta: 'should never run' }
    : turn === 1 ? editTool : { type: 'tool_call', id: `t${turn}`, name: 'RunShell', args: { command: 'true' } });
  try {
    await endlessly(r.run, r.seen);
    expect(new Set(r.seen)).toEqual(new Set(['claude']));
    expect(r.seen.length).toBeLessThan(60);
    expect(s.store.read(s.record.missionId)).toMatchObject({ status: 'failed', error: expect.stringContaining('no new result in') });
    expect(r.shipped()).toBe(false);
  } finally { s.dispose(); }
}, 60_000);

test('no-tool response leaves useful allowlisted diagnostics without secrets', async () => {
  const previous = debug.status();
  debug.setFileEnabled(false);
  debug.enable();
  debug.clear();
  const s = spot();
  const r = relayScript(s, () => ({ type: 'text', delta: 'I cannot use tools. password=supersecret user@example.com' }));
  try {
    await r.run();
    const events = debug.events().filter(event => event.category === 'brain.relay' && event.event === 'mission-backend-failover');
    expect(events.length).toBeGreaterThan(0);
    const data = events[0]!.data as Record<string, unknown>;
    expect(data.responseDiagnostic).toContain('cannot use tools');
    expect(JSON.stringify(data)).not.toContain('supersecret');
    expect(JSON.stringify(data)).not.toContain('user@example.com');
  } finally {
    s.dispose();
    debug.clear();
    debug.setFileEnabled(previous.file);
    debug.setVerboseEnabled(previous.verbose);
    if (!previous.mirror) debug.disable();
  }
});

test('every backend answering with no tool fails with the first-class reason and names the backends tried', async () => {
  const s = spot();
  const r = relayScript(s, () => ({ type: 'text', delta: 'no tools today' }));
  try {
    await r.run();
    expect(r.seen.length).toBe(8); // two ordinary nudges and one recovery on each of three backend sessions
    expect(new Set(r.seen).size).toBe(3);
    const err = String((s.store.read(s.record.missionId) as { error?: string }).error);
    expect(err).toContain('no tool ran on this host');
    expect(err).toMatch(/backends tried: claude → \w+ → \w+\)\n\[last-answer\] no tools today$/);
  } finally { s.dispose(); }
});

test('r1: failover takes the relay order AFTER the pinned backend (wrapping) · a later failure is the reason, not the earlier no-tool', async () => {
  const s = spot();
  const order = liveRelayPolicy().policy.order.filter(id => liveRelayPolicy().policy.backends[id]?.enabled);
  const pin = order[1]!;   // a middle pin: the next one is order[2], never order[0]
  s.env.ELANOUS_LLM_MODEL = `hq:${pin}`;
  // pin answers with no tool · the next one edits then repeats itself
  const r = relayScript(s, (backend, turn) => backend === pin ? { type: 'text', delta: 'plan only' }
    : turn === 1 ? { type: 'tool_call', id: 'secret', name: 'RunShell', args: { command: "printf 'TOP_SECRET_OUTPUT user@example.com\\n'" } }
    : { type: 'tool_call', id: `t${turn}`, name: 'RunShell', args: { command: 'true' } });
  try {
    await endlessly(r.run, r.seen);
    expect([...new Set(r.seen)]).toEqual([pin, order[2]!]);
    const err = String((s.store.read(s.record.missionId) as { error?: string }).error);
    expect(err).toContain('no new result in');
    expect(err).toContain('repeated the same calls');
    expect(err).toMatch(/turns=\d+; tool-calls=\d+; recent-tools=(?:RunShell:[01],?){1,5}\)/);
    expect(err).not.toContain('no tool ran on this host');
    expect(err).not.toContain('TOP_SECRET_OUTPUT');
    expect(err).not.toContain('user@example.com');
    expect(classifyEnvelope(`Error: agent exited with code 1: ${err.replace(/^Error: agent exited with code 1: /, '')}`, loadFleetConductorPolicy()).cls).toBe('relay-no-progress');
  } finally { s.dispose(); }
}, 60_000);

test('final text with no work under a turn limit keeps relay-max-turns class, says so, and carries the bounded, redacted last answer', async () => {
  const s = spot();
  const turns = 5;
  const r = relayScript(s, (_backend, turn) => turn < turns
    ? { type: 'tool_call', id: `read-${turn}`, name: 'RunShell', args: { command: 'true' } }
    : { type: 'text', delta: 'I stopped with password=supersecret and no work.' }, undefined, turns);
  try {
    await r.run();
    const err = String((s.store.read(s.record.missionId) as { error?: string }).error);
    expect(err).toContain(`max turns (no-work text termination; turns=${turns}; tool-calls=${turns - 1}; recent-tools=RunShell:0,RunShell:0,RunShell:0,RunShell:0)`);
    expect(err).toContain('[last-answer] I stopped with');
    expect(err).not.toContain('supersecret');
    expect(classifyEnvelope(`Error: agent exited with code 1: ${err.replace(/^Error: agent exited with code 1: /, '')}`, loadFleetConductorPolicy()).cls).toBe('relay-max-turns');
  } finally { s.dispose(); }
}, 60_000);

test('r2: failover order — middle pin continues after its place and wraps · disabled backends skipped · pin outside the order · bound', () => {
  const on = { enabled: true }, off = { enabled: false };
  const relay = { order: ['a', 'b', 'c', 'd'], backends: { a: on, b: on, c: off, d: on } };
  expect(relayFailoverOrder(relay, 'b', 3)).toEqual(['b', 'd', 'a']);      // c disabled · wraps to a
  expect(relayFailoverOrder(relay, 'd', 3)).toEqual(['d', 'a', 'b']);      // last pin wraps to the front
  expect(relayFailoverOrder(relay, 'a', 2)).toEqual(['a', 'b']);           // bound
  expect(relayFailoverOrder(relay, 'c', 3)).toEqual(['c', 'd', 'a']);      // a pinned disabled backend still goes first (the env asked for it)
  expect(relayFailoverOrder(relay, 'z', 3)).toEqual(['z', 'a', 'b']);      // pin outside the order → the enabled order
  expect(relayFailoverOrder(relay, 'b', 1)).toEqual(['b']);
});

test('r3: a real worker with a middle pin and a disabled next backend skips it and wraps (policy b · c off → d → a)', async () => {
  const s = spot();
  const live = liveRelayPolicy().policy;
  const b = (id: string, enabled: boolean) => ({ ...Object.values(live.backends)[0]!, id, enabled });
  const relayPolicy = { ...live, order: ['a', 'b', 'c', 'd'], backends: { a: b('a', true), b: b('b', true), c: b('c', false), d: b('d', true) } };
  s.env.ELANOUS_LLM_MODEL = 'hq:b';
  // every backend answers with no tool → the worker walks b → d → a (backend_attempts 3) and never asks the disabled c
  const r = relayScript(s, () => ({ type: 'text', delta: 'plan only' }), relayPolicy);
  try {
    await r.run();
    expect(r.seen).toEqual(['b', 'b', 'b', 'b', 'd', 'd', 'a', 'a']);
    expect(String((s.store.read(s.record.missionId) as { error?: string }).error)).toContain('(backends tried: b → d → a)');
  } finally { s.dispose(); }
});

test('relay refusal to connect terminates the mission and produces a failure latency sample', async () => {
  const s = spot();
  const samples: Array<[string, Record<string, unknown>]> = [];
  try {
    await runMissionOutWorker(s.root, s.record.missionId, undefined, {
      relay: {
        env: s.env, slotsDir: join(s.root, 'slots'),
        relay: { url: () => 'http://down.invalid', token: () => 'relay-only', restartWaitMs: 0,
          fetch: (async input => { if (String(input).endsWith('/mission-claim')) return Response.json({ ok: true }); throw new TypeError('connection refused'); }) as typeof fetch,
          log: (event, data) => samples.push([event, data]) },
      },
    });
    expect(s.store.read(s.record.missionId)).toMatchObject({ status: 'failed', error: expect.stringMatching(/brain relay (unreachable|relay-down)/) });
    expect(samples).toContainEqual(['fallback', expect.objectContaining({ code: 'unreachable', ms: expect.any(Number), to: null })]);
    const slot = await prepareHqRelayMission(s.record, { env: s.env, slotsDir: join(s.root, 'slots'),
      relay: { url: () => 'http://hq.invalid', token: () => 'relay-only', fetch: (async () => Response.json({ ok: true })) as unknown as typeof fetch } });
    await slot.release();
  } finally { s.dispose(); }
});

test('a stalled relay turn hits the deadline and leaves no final reply', async () => {
  const s = spot();
  const fetchRelay = (async (input, init) => {
    if (String(input).endsWith('/mission-claim')) return Response.json({ ok: true });
    if (String(input).endsWith('/close')) return Response.json({ parkedEnded: 0 });
    return new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
    });
  }) as typeof fetch;
  try {
    await runMissionOutWorker(s.root, s.record.missionId, undefined, {
      relay: {
        env: s.env, slotsDir: join(s.root, 'slots'),
        relay: { url: () => 'http://stalled.invalid', token: () => 'relay-only', fetch: fetchRelay, turnTimeoutMs: () => 20 },
      },
    });
    expect(s.store.read(s.record.missionId)).toMatchObject({ status: 'failed', error: expect.stringContaining('brain relay client-timeout') });
    expect(s.store.replies(s.record.missionId)).toEqual([]);
  } finally { s.dispose(); }
});

test('HQ asks again when the sender address is missing from the peer lookup', async () => {
  const head = 'a'.repeat(40);
  let launches = 0;
  const shipMission = makeMissionShipper({
    peers: async () => [{ hostName: 'other', ips: ['100.64.0.8'], dnsName: 'other', online: true }],
    hosts: () => [{ host: 'worker-one', state: 'active', hq: false }],
    spots: () => [],
    launch: async () => { launches++; return { head, url: 'https://github.example/o/r/pull/17' }; },
  });
  const policy = { ...RELAY_OFF, enabled: true };
  const handler = makeBrainRelayHandler({
    policy: () => policy, admission: new RelayAdmission(policy), token: () => 'relay-only',
    tailnetPeer: () => '100.64.0.7', refOf: () => null,
    provider: () => { throw new Error('unexpected provider'); }, endSession: () => 0, record: () => {}, shipMission,
  });
  const goalId = '4576da44-46b9-4e63-a97b-34aeef980a12';
  const { branchPrefix } = loadShipToHqPolicy(join(import.meta.dir, '../../graphs/policies/worker-fleet.yaml'));
  const response = await handler.handle(new Request('http://hq.invalid/v1/brain/relay/ship-mission', {
    method: 'POST', headers: { authorization: 'Bearer relay-only' },
    body: JSON.stringify({ capsule: 'worker-one', host: 'worker-one', goalId, branch: branchPrefix + goalId, expectedHead: head, title: 'Edit', body: 'Evidence' }),
  }));
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ error: { code: 'shipment-peer-unverified', detail: 'HQ has no peer row for the sender yet' } });
  expect(launches).toBe(0);
});

test('HQ accepts a fixed fleet worker and refuses unknown, HQ, retired and mismatched peers', async () => {
  const policy = { ...RELAY_OFF, enabled: true };
  const audit: RelayAuditRow[] = [];
  const launches: Array<Record<string, unknown>> = [];
  const head = 'a'.repeat(40);
  const url = 'https://github.example/owner/repo/pull/17';
  const shipMission = makeMissionShipper({
    peers: async () => [
      ...['worker-one', 'unknown-peer', 'hq-peer', 'retired-peer'].map(hostName =>
        ({ hostName, ips: ['100.64.0.7'], dnsName: `${hostName}.example`, online: true })),
      { hostName: 'other-worker', ips: ['100.64.0.8'], dnsName: 'other-worker.example', online: true },
    ],
    hosts: () => [
      { host: 'worker-one', state: 'active', hq: false, preemptible: false },
      { host: 'other-worker', state: 'active', hq: false },
      { host: 'hq-peer', state: 'active', hq: true },
      { host: 'retired-peer', state: 'retired', hq: false },
    ],
    spots: () => [],
    launch: async input => {
      launches.push(input);
      return input.title === 'Refuse' ? { detail: 'fetch: fatal: couldn\'t find remote ref refs/heads/capsule/x' } : { head, url };
    },
  });
  const handler = makeBrainRelayHandler({
    policy: () => policy, admission: new RelayAdmission(policy), token: () => 'relay-only',
    tailnetPeer: () => '100.64.0.7', refOf: () => null,
    provider: () => { throw new Error('shipping must not start a provider session'); },
    endSession: () => 0, record: row => audit.push(row), shipMission,
  });
  const goalId = '4576da44-46b9-4e63-a97b-34aeef980a12';
  const { branchPrefix } = loadShipToHqPolicy(join(import.meta.dir, '../../graphs/policies/worker-fleet.yaml'));
  const payload = { capsule: 'worker-one', host: 'worker-one', goalId, branch: branchPrefix + goalId, expectedHead: head, title: 'Edit', body: 'Evidence' };
  const submit = (data: Record<string, unknown>, token = 'relay-only') => handler.handle(new Request('http://hq.invalid/v1/brain/relay/ship-mission', {
    method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(data),
  }));
  expect((await submit(payload, 'wrong')).status).toBe(401);
  for (const host of ['hq-peer', 'retired-peer', 'other-worker']) {
    const refused = await submit({ ...payload, host });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ error: { code: 'shipment-peer-mismatch' } });
  }
  // HARVEST-REGARDLESS-OF-HEALTH: no row yet is «ask again» — still nothing launched for it (asserted below)
  const unknown = await submit({ ...payload, host: 'unknown-peer' });
  expect(unknown.status).toBe(503);
  expect(await unknown.json()).toMatchObject({ error: { code: 'shipment-host-unknown' } });
  expect((await submit({ ...payload, branch: 'main' })).status).toBe(400);
  expect(launches).toHaveLength(0);
  expect(await (await submit(payload)).json()).toEqual({ head, url });
  expect(launches).toEqual([expect.objectContaining({ host: 'worker-one', expectedHead: head, branch: payload.branch })]);
  expect(audit.at(-1)).toMatchObject({ peer: '100.64.0.7', code: 'mission-shipped', ms: expect.any(Number) });
  // RELAY-SHIP-STAGE-FAIL: the spot names its repository · HQ fetches from it · a failed step comes back with its reason
  for (const repo of ['relative/repo', '/home/u/../etc', '/home/u/x;rm']) expect((await submit({ ...payload, repo })).status).toBe(400);
  expect(launches).toHaveLength(1);
  expect(await (await submit({ ...payload, repo: '/home/u/source/elanous-agent/.git' })).json()).toEqual({ head, url });
  expect(launches.at(-1)).toMatchObject({ repo: '/home/u/source/elanous-agent/.git' });
  const refused = await submit({ ...payload, title: 'Refuse' });
  expect(refused.status).toBe(502);
  expect(await refused.json()).toEqual({ error: { code: 'shipment-worker-failed', detail: 'fetch: fatal: couldn\'t find remote ref refs/heads/capsule/x' } });
  expect(audit.at(-1)).toMatchObject({ code: 'shipment-worker-failed', detail: expect.stringContaining('fetch:') });
});

for (const scenario of ['cancel-before-shipment', 'cancel-during-shipment', 'lost-receipt'] as const) test(`shipment handles ${scenario}`, async () => {
  const s = spot();
  const outputUrl = 'https://github.example/team/project/pull/17';
  let shipment: { expectedHead: string; branch: string } | undefined, senders = 0;
  const fetchRelay = (async (input, init) => {
    if (String(input).endsWith('/mission-claim')) return Response.json({ ok: true });
    const path = new URL(String(input)).pathname;
    if (path.endsWith('/close')) {
      if (scenario === 'cancel-before-shipment') expect((await s.store.cancel(s.record.missionId)).transitioned).toBe(true);
      return Response.json({ parkedEnded: 0 });
    }
    if (path.endsWith('/ship-mission')) {
      if (scenario === 'cancel-during-shipment') {
        await expect(s.store.cancel(s.record.missionId)).rejects.toThrow('HQ shipment is in progress');
      }
      const request = JSON.parse(String(init?.body)) as { expectedHead: string; branch: string };
      shipment = request;
      if (scenario === 'lost-receipt') throw new TypeError('connection closed after HQ accepted the shipment');
      return Response.json({ head: request.expectedHead, url: outputUrl });
    }
    const body = JSON.parse(String(init?.body));
    const event = body.messages.at(-1).content[0].type === 'tool_result'
      ? { type: 'text', delta: 'Edited and verified.' }
      : { type: 'tool_call', id: 'tool', name: 'RunShell', args: { command: 'printf "verified\n" > greeting.txt && git add greeting.txt && git -c user.email=t@spot.invalid -c user.name=Sim commit -qm edit' } };
    return new Response([JSON.stringify({ admitted: { ref: 'claude:sim' } }), JSON.stringify({ event }), JSON.stringify({ done: true })].join('\n'),
      { headers: { 'content-type': 'application/x-ndjson' } });
  }) as typeof fetch;
  try {
    await runMissionOutWorker(s.root, s.record.missionId, undefined, {
      relay: { env: s.env, slotsDir: join(s.root, 'slots'), spawnSender: () => { senders++; }, relay: { url: () => 'http://hq.invalid', token: () => 'relay-only', fetch: fetchRelay } },
    });
    if (scenario === 'cancel-before-shipment') {
      expect(shipment).toBeUndefined();
      expect(s.store.read(s.record.missionId)?.status).toBe('cancelled');
      expect(s.store.replies(s.record.missionId)).toEqual([]);
    } else if (scenario === 'lost-receipt') {
      expect(shipment).toBeDefined();
      expect(s.git('rev-parse', shipment!.branch)).toBe(shipment!.expectedHead);
      // COREFIX-50954: no answer is not a failure. The mission waits, a sender asks again for the same head, and HQ returns the PR it has.
      expect(s.store.read(s.record.missionId)).toMatchObject({ status: 'running', shipmentWaiting: true });
      expect(senders).toBe(1);
      const asked: string[] = [];
      const again = (async (_url: string | URL | Request, init?: RequestInit) => {
        const request = JSON.parse(String(init?.body)) as { expectedHead: string };
        asked.push(request.expectedHead);
        return Response.json({ head: request.expectedHead, url: outputUrl });
      }) as typeof fetch;
      expect(await runShipmentSender({ queueDir: defaultShipQueueDir(s.root, s.record.outputPath), env: s.env, relay: { url: () => 'http://hq.invalid', token: () => 'relay-only', fetch: again } })).toMatchObject({ shipped: 1, waiting: 0, failed: 0 });
      expect(asked).toEqual([shipment!.expectedHead]);
      expect(s.store.read(s.record.missionId)?.status).toBe('completed');
    } else {
      expect(shipment).toBeDefined();
      expect(s.store.read(s.record.missionId)?.status).toBe('completed');
      expect(s.store.read(s.record.missionId)?.shipping).toBeUndefined();
      expect(readFileSync(s.record.targetOutputPath, 'utf8')).toContain(outputUrl);
    }
  } finally { s.dispose(); }
});

for (const receiptState of ['saved', 'published', 'missing'] as const) test(`status resolves an interrupted shipment (receipt: ${receiptState})`, async () => {
  const s = spot();
  const previous = process.exitCode;
  try {
    const expiredWorker = Bun.spawn([process.execPath, '-e', ''], { stdout: 'ignore', stderr: 'ignore' });
    await expiredWorker.exited;
    await s.store.setPids(s.record.missionId, { workerPid: expiredWorker.pid });
    await s.store.beginShipment(s.record.missionId);
    const receipt = `https://github.example/team/project/pull/17 · ${'9'.repeat(40)}\n\nVerified.`;
    if (receiptState === 'saved') writeFileSync(s.record.outputPath, receipt);
    if (receiptState === 'published') {
      await s.store.reply(s.record.missionId, receipt, true);
      writeFileSync(s.record.targetOutputPath, receipt);
    }
    const status = async () => {
      const program = new Command();
      let output = '';
      registerMissionOutCommand(program, { stateRoot: () => s.root, write: text => { output += text; } });
      await program.parseAsync(['mission', 'status', s.record.missionId, '--json'], { from: 'user' });
      return JSON.parse(output);
    };
    const recovered = await status();
    if (receiptState !== 'missing') {
      expect(recovered).toMatchObject({ status: 'done', result: receipt, replies: [expect.objectContaining({ done: true, text: receipt })] });
      expect(readFileSync(s.record.targetOutputPath, 'utf8')).toBe(receipt);
    } else {
      expect(recovered).toMatchObject({ status: 'failed', error: expect.stringContaining('Check HQ for its mission branch and PR before retrying.'), replies: [] });
    }
    expect(await status()).toEqual(recovered);
    expect(s.store.read(s.record.missionId)?.shipping).toBeUndefined();
  } finally {
    process.exitCode = previous ?? 0;
    s.dispose();
  }
});

const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };

test('a relay shell tool that times out leaves no background child behind', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-shell-'));
  try {
    const started = Date.now();
    const result = await runRelayMissionShell(`sleep 30 & echo $! > bg.pid; sleep 30`, { cwd: dir, env: { PATH: process.env.PATH }, timeoutMs: 200 });
    expect(Date.now() - started).toBeLessThan(5000);
    expect(result.exit).toBeNull();
    expect(result.out).toContain('Shell failed (timeout)');
    const bg = Number(readFileSync(join(dir, 'bg.pid'), 'utf8').trim());
    await Bun.sleep(50);
    expect(alive(bg)).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a relay shell tool that exits ends its backgrounded children with it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-shell-'));
  try {
    const result = await runRelayMissionShell(`sleep 30 & echo $! > bg.pid; echo done`, { cwd: dir, env: { PATH: process.env.PATH }, timeoutMs: 10_000 });
    expect(result).toEqual({ exit: 0, out: 'done\n' });
    expect(existsSync(join(dir, 'bg.pid'))).toBe(true);
    const bg = Number(readFileSync(join(dir, 'bg.pid'), 'utf8').trim());
    await Bun.sleep(50);
    expect(alive(bg)).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a failing relay shell tool reports its exit code and output', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-shell-'));
  try {
    const result = await runRelayMissionShell(`echo oops >&2; exit 3`, { cwd: dir, env: { PATH: process.env.PATH }, timeoutMs: 10_000 });
    expect(result.exit).toBe(3);
    expect(result.out).toBe('oops\n\nShell failed (3)');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a relay shell tool reaches a child that left its process group (setsid)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-shell-'));
  try {
    const escape = `perl -MPOSIX -e 'POSIX::setsid() or die "setsid"; open(my $f, ">", "sid.pid") or die; print $f $$; close $f; sleep 30' </dev/null >/dev/null 2>&1 &`;
    const result = await runRelayMissionShell(`${escape} sleep 1; sleep 30`, { cwd: dir, env: { PATH: process.env.PATH }, timeoutMs: 1500, trackMs: 100 });
    expect(result.exit).toBeNull();
    const sid = Number(readFileSync(join(dir, 'sid.pid'), 'utf8').trim());
    expect(sid).toBeGreaterThan(1);
    await Bun.sleep(100);
    expect(alive(sid)).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a setsid child survives neither the shell exit nor re-parenting', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-shell-'));
  try {
    const escape = `perl -MPOSIX -e 'POSIX::setsid() or die "setsid"; open(my $f, ">", "sid.pid") or die; print $f $$; close $f; sleep 30' </dev/null >/dev/null 2>&1 &`;
    const result = await runRelayMissionShell(`${escape} sleep 0.5; echo done`, { cwd: dir, env: { PATH: process.env.PATH }, timeoutMs: 10_000, trackMs: 100 });
    expect(result).toEqual({ exit: 0, out: 'done\n' });
    const sid = Number(readFileSync(join(dir, 'sid.pid'), 'utf8').trim());
    await Bun.sleep(100);
    expect(alive(sid)).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('prepareHqRelayMission catches RelayFailure from saturated backend and fails over to next backend', async () => {
  const s = spot();
  let clock = 1_000;
  const tried: string[] = [];
  const fetchRelay = (async (input, init) => {
    if (String(input).endsWith('/mission-claim')) return Response.json({ ok: true });
    const path = new URL(String(input)).pathname;
    if (path.endsWith('/close')) return Response.json({ parkedEnded: 0 });
    const body = JSON.parse(String(init?.body)) as { backend: string; messages: { content: unknown }[] };
    tried.push(body.backend);
    if (body.backend === 'codex') {
      return Response.json({ error: { code: 'saturated', status: 429, retryable: false, detail: 'codex: full', retryAfterSec: 10, retryForSec: 20 } }, { status: 429 });
    }
    const last = body.messages.at(-1)?.content;
    const isToolResult = Array.isArray(last) && last[0]?.type === 'tool_result';
    const event = isToolResult
      ? { type: 'text', delta: 'Done on claude.' }
      : editTool;
    return new Response([JSON.stringify({ admitted: { backend: body.backend, ref: 'claude:sim' } }), JSON.stringify({ event }), JSON.stringify({ done: true })].join('\n'),
      { headers: { 'content-type': 'application/x-ndjson' } });
  }) as typeof fetch;
  try {
    const rec = { ...s.record, prompt: 'Answer only: say ok' };
    const relayPolicy = {
      ...RELAY_OFF, enabled: true, order: ['codex', 'claude'],
      backends: {
        codex: { id: 'codex', route: 'codex', payer: 'openai-codex', maxSessions: 1, enabled: true },
        claude: { id: 'claude', route: 'claude', payer: 'claude-code', maxSessions: 1, enabled: true },
      },
    };
    const prepared = await prepareHqRelayMission(rec, {
      env: { ...s.env, ELANOUS_LLM_MODEL: 'hq:codex' }, slotsDir: join(s.root, 'slots'), relayPolicy,
      relay: { url: () => 'http://hq.invalid', token: () => 'relay-only', fetch: fetchRelay, now: () => clock, sleep: async (ms) => { clock += ms; }, log: () => {} },
    });
    try {
      const outcome = await prepared.run(rec, rec.prompt);
      expect(outcome).toEqual({ code: 0 });
      expect(tried).toContain('codex');
      expect(tried).toContain('claude');
    } finally { await prepared.release(); }
  } finally { s.dispose(); }
});

test('a permitted no-change explanation is followed by a structured receipt', async () => {
  const s = spot('If the named test example.test.ts is already green, make no change.');
  const receipt = 'CHILD_RESULT CASE-1 pr=none test-green aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa 12 pass 0 fail';
  const r = relayScript(s, (_backend, turn) => ({ type: 'text', delta: turn === 1 ? 'The named test passes; no change is needed.' : receipt }));
  try {
    await r.run();
    expect(r.seen).toHaveLength(2);
    expect(r.shipped()).toBe(false);
    expect(s.store.read(s.record.missionId)?.status).toBe('completed');
    expect(readFileSync(s.record.targetOutputPath, 'utf8')).toBe(receipt);
  } finally { s.dispose(); }
});

for (const prompt of [
  'If the named test example.test.ts passes, leave the code unchanged.',
  'If the named test example.test.ts already passes, do not modify the files.',
  'No code changes are needed if the named test example.test.ts is already passing.',
  'If the test passes, stop without editing.',
  // The two texts HQ itself sends (graphs/policies/fleet-conductor.yaml main-red · harvest-outcomes.ts evidenceCloseInstruction).
  'If the named checks all ran and passed on that clean main checkout, do not change files or open a PR. Report the command and output, then stop with this last line instead of the PR result:\nCHILD_RESULT CASE-1 pr=none test-green <40-char main sha> <positive count> pass 0 fail',
  'If the done-when permits closing without a PR and the named tests pass, end with: CHILD_RESULT CASE-1 pr=none test-green <tested commit sha, 40 hex> <positive pass count> pass 0 fail',
]) {
  test(`an explicitly permitted green test can end without changes: ${prompt}`, async () => {
    const s = spot(prompt);
    const receipt = 'CHILD_RESULT CASE-1 pr=none test-green aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa 12 pass 0 fail';
    const r = relayScript(s, (_backend, turn) => ({ type: 'text', delta: turn === 1 ? 'The named test already passes.' : receipt }));
    try {
      await r.run();
      expect(r.shipped()).toBe(false);
      expect(s.store.read(s.record.missionId)?.status).toBe('completed');
      expect(readFileSync(s.record.targetOutputPath, 'utf8')).toBe(receipt);
    } finally { s.dispose(); }
  });
}

for (const prompt of [
  'If the named test example.test.ts passes, do not leave the code unchanged; fix the code.',
  'If the named test example.test.ts passes, do not change the documentation; update the code.',
  'If the named test example.test.ts passes, make no changes to the documentation; update the code.',
]) {
  test(`an unsupported no-change claim fails: ${prompt}`, async () => {
    const s = spot(prompt);
    const r = relayScript(s, () => ({ type: 'text', delta: 'CHILD_RESULT CASE-1 pr=none test-green aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa 12 pass 0 fail' }));
    try {
      await r.run();
      expect(r.shipped()).toBe(false);
      expect(s.store.read(s.record.missionId)?.error).toContain('no-commit-after-2-nudges');
    } finally { s.dispose(); }
  });
}

test('a green receipt without no-change permission is not accepted', async () => {
  const s = spot('Implement the code; the test is not green.');
  const r = relayScript(s, () => ({ type: 'text', delta: 'CHILD_RESULT CASE-1 pr=none test-green aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa 12 pass 0 fail' }));
  try {
    await r.run();
    expect(r.shipped()).toBe(false);
    expect(s.store.read(s.record.missionId)?.error).toContain('no-commit-after-2-nudges');
    expect(s.store.read(s.record.missionId)?.status).toBe('failed');
  } finally { s.dispose(); }
});

 test('an unmeasured green receipt is forwarded whole without a commit nudge', async () => {
  const s = spot('If the named test example.test.ts is already green, make no change.');
  const receipt = `CHILD_RESULT FU-MAIN-1 pr=none test-green ${'a'.repeat(40)} 12 pass 0 fail`;
  const r = relayScript(s, () => ({ type: 'text', delta: `Measured elsewhere.\n${receipt}` }));
  try {
    await r.run();
    expect(r.seen).toHaveLength(1);
    expect(r.shipped()).toBe(false);
    expect(s.store.read(s.record.missionId)).toMatchObject({ status: 'completed' });
    expect(readFileSync(s.record.targetOutputPath, 'utf8')).toContain(receipt);
  } finally { s.dispose(); }
});
