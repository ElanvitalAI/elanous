import { expect, test } from 'bun:test';
import { Command } from 'commander';
import { mkdtempSync, readFileSync, mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMissionOutStore, registerMissionOutCommand, runMissionOutWorker } from './mission-out.js';
import { RelayAdmission } from '../llm/brain-relay/admission.js';
import { RELAY_OFF } from '../llm/brain-relay/policy.js';
import { makeBrainRelayHandler, type RelayAuditRow } from '../llm/brain-relay/server.js';
import { makeMissionShipper } from '../llm/brain-relay/mission-shipping.js';
import { loadShipToHqPolicy } from '../worker/capsule-ship-to-hq.js';
import { prepareHqRelayMission, relayMissionWorkerEnv, runRelayMissionShell } from './hq-relay-mission.js';

test('spot mission CLI accepts the HQ relay hand with no local agent CLI', async () => {
  const program = new Command();
  let output = '';
  registerMissionOutCommand(program, { write: text => { output += text; }, error: text => { output += text; } });
  const previous = process.exitCode;
  try {
    await program.parseAsync(['mission', 'run', '--agent', 'acp-hq-relay', '--prompt', 'edit', '--out', 'result', '--dry-run', '--json'], { from: 'user' });
    expect(JSON.parse(output)).toMatchObject({ agent: 'acp-hq-relay', resolved: true });
  } finally {
    process.exitCode = previous ?? 0;
  }
});


function spot() {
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
  const store = createMissionOutStore(root);
  const record = store.create({ agent: 'acp-hq-relay', cwd, prompt: 'Add a file', outputPath: join(root, 'internal'), targetOutputPath: join(root, 'result') });
  const env = { PATH: '/usr/bin:/bin', HOME: root, ELANOUS_LLM_MODEL: 'hq:claude', OPENAI_API_KEY: 'must-not-inherit',
    CLAUDE_CODE_OAUTH_TOKEN: 'must-not-inherit', OPENROUTER_API_KEY: 'must-not-inherit', GH_TOKEN: 'must-not-inherit',
    ELANOUS_BRAIN_RELAY_TOKEN: 'relay-only', ELANOUS_MISSION_RELAY_HOST: 'fleet-alias', CUSTOM_PROVIDER_SECRET: 'must-not-inherit' };
  return { root, cwd, git, store, record, env, dispose: () => rmSync(root, { recursive: true, force: true }) };
}

test('a login-less spot edits and commits locally, then HQ receives the exact branch head', async () => {
  const s = spot();
  const workerEnv = relayMissionWorkerEnv(s.env);
  expect(workerEnv).toEqual({ PATH: '/usr/bin:/bin', HOME: s.root, ELANOUS_LLM_MODEL: 'hq:claude', ELANOUS_BRAIN_RELAY_TOKEN: 'relay-only', ELANOUS_MISSION_RELAY_HOST: 'fleet-alias' });
  let turns = 0;
  let closed = false;
  const command = [
    'for cli in codex claude agy gh; do if command -v "$cli"; then exit 1; fi; done',
    'test -z "${OPENAI_API_KEY}${CLAUDE_CODE_OAUTH_TOKEN}${OPENROUTER_API_KEY}${GH_TOKEN}${ELANOUS_BRAIN_RELAY_TOKEN}${CUSTOM_PROVIDER_SECRET}"',
    'printf "hello spot\n" > greeting.txt',
    'test -s greeting.txt',
  ].join(' && ');
  const fetchRelay = (async (input, init) => {
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer relay-only');
    if (String(input).endsWith('/close')) {
      closed = true;
      return Response.json({ parkedEnded: 0 });
    }
    const request = JSON.parse(String(init?.body));
    if (String(input).endsWith('/ship-mission')) {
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

test('relay refusal to connect terminates the mission and produces a failure latency sample', async () => {
  const s = spot();
  const samples: Array<[string, Record<string, unknown>]> = [];
  try {
    await runMissionOutWorker(s.root, s.record.missionId, undefined, {
      relay: {
        env: s.env, slotsDir: join(s.root, 'slots'),
        relay: { url: () => 'http://down.invalid', token: () => 'relay-only',
          fetch: (async () => { throw new TypeError('connection refused'); }) as unknown as typeof fetch,
          log: (event, data) => samples.push([event, data]) },
      },
    });
    expect(s.store.read(s.record.missionId)).toMatchObject({ status: 'failed', error: expect.stringContaining('brain relay unreachable') });
    expect(samples).toContainEqual(['fallback', expect.objectContaining({ code: 'unreachable', ms: expect.any(Number), to: null })]);
    const slot = await prepareHqRelayMission(s.record, { env: s.env, slotsDir: join(s.root, 'slots') });
    slot.release();
  } finally { s.dispose(); }
});

test('a stalled relay turn hits the deadline and leaves no final reply', async () => {
  const s = spot();
  const fetchRelay = (async (input, init) => {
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
    launch: async input => { launches.push(input); return { head, url }; },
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
  for (const host of ['unknown-peer', 'hq-peer', 'retired-peer', 'other-worker']) {
    const refused = await submit({ ...payload, host });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({ error: { code: 'shipment-peer-mismatch' } });
  }
  expect((await submit({ ...payload, branch: 'main' })).status).toBe(400);
  expect(launches).toHaveLength(0);
  expect(await (await submit(payload)).json()).toEqual({ head, url });
  expect(launches).toEqual([expect.objectContaining({ host: 'worker-one', expectedHead: head, branch: payload.branch })]);
  expect(audit.at(-1)).toMatchObject({ peer: '100.64.0.7', code: 'mission-shipped', ms: expect.any(Number) });
});

for (const scenario of ['cancel-before-shipment', 'cancel-during-shipment', 'lost-receipt'] as const) test(`shipment handles ${scenario}`, async () => {
  const s = spot();
  const outputUrl = 'https://github.example/team/project/pull/17';
  let shipment: { expectedHead: string; branch: string } | undefined;
  const fetchRelay = (async (input, init) => {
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
      : { type: 'tool_call', id: 'tool', name: 'RunShell', args: { command: 'printf "verified\n" > greeting.txt' } };
    return new Response([JSON.stringify({ admitted: { ref: 'claude:sim' } }), JSON.stringify({ event }), JSON.stringify({ done: true })].join('\n'),
      { headers: { 'content-type': 'application/x-ndjson' } });
  }) as typeof fetch;
  try {
    await runMissionOutWorker(s.root, s.record.missionId, undefined, {
      relay: { env: s.env, slotsDir: join(s.root, 'slots'), relay: { url: () => 'http://hq.invalid', token: () => 'relay-only', fetch: fetchRelay } },
    });
    if (scenario === 'cancel-before-shipment') {
      expect(shipment).toBeUndefined();
      expect(s.store.read(s.record.missionId)?.status).toBe('cancelled');
      expect(s.store.replies(s.record.missionId)).toEqual([]);
    } else if (scenario === 'lost-receipt') {
      expect(shipment).toBeDefined();
      expect(s.git('rev-parse', shipment!.branch)).toBe(shipment!.expectedHead);
      expect(s.store.read(s.record.missionId)).toMatchObject({
        status: 'failed', error: expect.stringContaining(`Check the HQ PR for retained branch ${shipment!.branch} before retrying`),
      });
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
