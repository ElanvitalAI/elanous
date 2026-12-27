// BODY-WRAP-TO-MAIN — proof scenes:
// 1. land/GOAL-TO-MAIN-WRAPPED: implement walks body-wrap before gates, and a red check returns to the same session in the same folder.
// 2. land/GOAL-TO-MAIN-SESSION-GONE: when the prior session is gone, repair falls back to a new body.
// 3. land/GOAL-TO-MAIN-WRAP-UP: when body-wrap goes up, goal-to-main goes to person without asking any gate.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { execFileSync, type spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { Command } from 'commander';
import type { LiveCodexHomePorts } from '../../../agent-mission/codex-cli-home.js';
import { continueRefusal } from '../../../agent-mission/mission-continue.js';
import { createMissionOutStore, createProcessAgentRunner, registerMissionOutCommand, runMissionOutWorker } from '../../../agent-mission/mission-out.js';
import { liveDeskStore } from '../../../kit/gate-desk/live.js';
import { liveFlowPorts, runGoalFlow, type runGoal } from '../../../land-graph/goal-flow/live.js';
import type { FlowAnswer, FlowGate, FlowPorts, FlowRow } from '../../../land-graph/goal-flow/index.js';
import type { WrapPorts, WrapRow, WrapStep } from '../../../worker/body-wrap.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const SESSION = '019f0000-1111-7222-8333-444455557777';
const proof = { kind: 'sim', ref: 'land/GOAL-TO-MAIN-WRAPPED', status: 'exists' };
const CONTRACT = {
  contract: 'goal-contract@1',
  sim: { device: 'land', status: 'exists' },
  core: [{ id: 'C1', claim: 'implement walks body-wrap and repairs in same session', security4: 'none', proof }],
  edges: [{ id: 'E1', case: 'session gone falls back to new body', expect: 'fixed', proof }],
  universe: [{ id: 'U1', universe: 'test', event: 'one run from wrap to confirm', proof }],
  proof_budget: { scenes_max: 3, seeds: 1 },
};
const GOAL = `Fix the red check in src/ux-sim/sim-world/land/GOAL-TO-MAIN-WRAPPED.test.ts.\n\n## CONTRACT\n\n\`\`\`yaml\n${JSON.stringify(CONTRACT, null, 1)}\n\`\`\`\n`;

interface Spawned { args: string[]; cwd: string; prompt: string }

function setupMissionWorld(root: string, hasSession = true) {
  const host = join(root, 'host'), work = join(root, 'work'), store = createMissionOutStore(root), spawned: Spawned[] = [];
  mkdirSync(work, { recursive: true });
  mkdirSync(join(host, '.codex'), { recursive: true });
  writeFileSync(join(host, '.codex', 'auth.json'), JSON.stringify({ tokens: { access_token: 'synthetic' } }));
  const ports: LiveCodexHomePorts = {
    accounts: () => [{ account: 'default', homes: [] }],
    pace: () => ({ 'openai-codex:default': { pace: 0.1 } }),
    hasLogin: home => home === join(host, '.codex'),
    home: () => host,
  };
  const frame = hasSession
    ? JSON.stringify({ type: 'thread.started', thread_id: SESSION })
    : JSON.stringify({ type: 'thread.started' });

  const runWorker = async (id: string) => {
    const record = store.read(id)!;
    const fake = ((_cmd: string, args: string[], o: { cwd: string }) => {
      const child = Object.assign(new EventEmitter(), {
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        stdin: {
          end(prompt: string) {
            spawned.push({ args, cwd: o.cwd, prompt });
            child.stdout.write(`${frame}\n`);
            writeFileSync(record.outputPath, 'RESULT: CELL pr=7');
            setTimeout(() => child.emit('close', 0), 5);
          },
        },
      });
      return child;
    }) as unknown as typeof spawn;
    await runMissionOutWorker(root, id, createProcessAgentRunner(root, fake, { PATH: '/bin', HOME: host }, ports), { progress: () => null });
    return store.read(id)!;
  };

  const startFirst = async () => {
    const out = join(root, `${crypto.randomUUID()}.md`);
    return runWorker(store.create({ agent: 'codex', prompt: GOAL, cwd: work, outputPath: `${out}.tmp`, targetOutputPath: out }).missionId);
  };

  const continueMission = async (missionId: string, promptText: string): Promise<{ ok: true; id: string } | { ok: false; refused: string }> => {
    const refused = continueRefusal(id => store.read(id), missionId);
    if (refused) return { ok: false, refused };
    const file = join(root, `repair-${crypto.randomUUID()}.md`), code = process.exitCode, hq = process.env.ELANOUS_HQ_ROOT;
    writeFileSync(file, promptText);
    let printed = '', started: string | undefined;
    const program = new Command();
    registerMissionOutCommand(program, {
      stateRoot: () => root,
      write: t => { printed += t; },
      error: () => {},
      resolveNexusUrl: () => null,
      startWorker: (_r, m) => { started = m; return process.pid; },
    });
    process.env.ELANOUS_HQ_ROOT = root;
    try {
      await program.parseAsync(['node', 'eln', 'mission', 'continue', missionId, '--prompt-file', file, '--output-format', 'json']);
    } finally {
      process.exitCode = code;
      if (hq === undefined) delete process.env.ELANOUS_HQ_ROOT;
      else process.env.ELANOUS_HQ_ROOT = hq;
    }
    if (!started) return { ok: false, refused: (JSON.parse(printed) as { reason: string }).reason };
    await runWorker(started);
    return { ok: true, id: started };
  };

  return { store, spawned, work, startFirst, continueMission };
}

async function runWrapped(root: string): Promise<void> {
  const mw = setupMissionWorld(root, true);
  let clock = 0, head = 1, prReady = false, missionId: string | undefined;
  const rows: FlowRow[] = [], wrapRows: WrapRow[] = [], askedGates: string[] = [];
  let newBodyCalls = 0, checkFailures = 1;

  const wrap: WrapPorts = {
    acts: ['body', 'continue', 'retry'],
    now: () => clock,
    record: r => { wrapRows.push(r); },
    repair: async () => null,
    step: async (name: WrapStep) => {
      if (name === 'work') {
        const rec = await mw.startFirst();
        missionId = rec.missionId;
        prReady = true;
      }
      return null;
    },
  };

  const ports = {
    wrap,
    implemented: async () => (prReady ? 7 : undefined),
    headOf: async () => String(head).repeat(40),
    gate: async (name: FlowGate): Promise<FlowAnswer> => {
      askedGates.push(`${name}@${head}`);
      if (name === 'checks' && checkFailures > 0) {
        checkFailures--;
        return { ok: false, code: 'new-failure', why: 'src/a.test.ts > fails' };
      }
      return { ok: true, evidence: 'pass' };
    },
    repairSameSession: async (_work: { pr: number; head: string }, r: { code: string; why: string; step: string }) => {
      if (!missionId) return { ok: false as const, refused: 'continue-not-found: no mission' };
      const res = await mw.continueMission(missionId, `Repair ${r.code}: ${r.why}`);
      if (!res.ok) return { ok: false as const, refused: res.refused };
      missionId = res.id;
      head++;
      return { ok: true as const, via: 'same-session' as const, id: res.id };
    },
    repair: async () => {
      newBodyCalls++;
      head++;
      return null;
    },
    seats: async () => {},
    landed: async () => ({ ok: true, landed: true, evidence: 'landed' }),
    confirm: async () => ({ ok: true, evidence: 'green' }),
    rows: () => rows,
    record: (r: FlowRow) => { rows.push(r); },
    now: () => clock,
    sleep: async (ms: number) => { clock += ms; },
  } as FlowPorts;

  const res = await runGoalFlow(ports, true);
  assert.equal(res.green, true, `expected green, got ${res.run.path.at(-1)}: ${res.refusal?.why ?? res.run.reason}`);
  assert.equal(res.run.path.at(-1), 'done');

  const nodeNames = rows.map(r => r.node);
  assert.ok(nodeNames.includes('wrap:pick'), `expected wrap:pick in ${nodeNames.join(',')}`);
  assert.ok(nodeNames.includes('wrap:work'), `expected wrap:work in ${nodeNames.join(',')}`);
  assert.ok(nodeNames.includes('wrap:pr'), `expected wrap:pr in ${nodeNames.join(',')}`);
  assert.ok(nodeNames.indexOf('wrap:pr') < nodeNames.indexOf('merge-state'), 'wrap must finish before gates');

  const repairRow = rows.find(r => r.node === 'repair');
  assert.ok(repairRow, 'expected a repair row');
  assert.equal((repairRow as FlowRow & { via?: string }).via, 'same-session', 'expected repair in same session');
  assert.equal(newBodyCalls, 0, 'new body must not be called when same session succeeded');
  assert.equal(mw.spawned.length, 2, 'expected initial mission + continued mission');
  assert.equal(realpathSync(mw.spawned[1]!.cwd), realpathSync(mw.work));
  assert.ok(mw.spawned[1]!.args.includes(SESSION));
  assert.deepEqual(wrapRows.length > 0, true);
}

async function runSessionGone(root: string): Promise<void> {
  const mw = setupMissionWorld(root, false); // no session id -> continueRefusal refuses
  let clock = 0, head = 1, prReady = false, missionId: string | undefined;
  const rows: FlowRow[] = [];
  let newBodyCalls = 0, checkFailures = 1;

  const wrap: WrapPorts = {
    acts: ['body', 'continue', 'retry'],
    now: () => clock,
    record: () => {},
    repair: async () => null,
    step: async (name: WrapStep) => {
      if (name === 'work') {
        const rec = await mw.startFirst();
        missionId = rec.missionId;
        prReady = true;
      }
      return null;
    },
  };

  const ports = {
    wrap,
    implemented: async () => (prReady ? 7 : undefined),
    headOf: async () => String(head).repeat(40),
    gate: async (name: FlowGate): Promise<FlowAnswer> => {
      if (name === 'checks' && checkFailures > 0) {
        checkFailures--;
        return { ok: false, code: 'new-failure', why: 'src/a.test.ts > fails' };
      }
      return { ok: true, evidence: 'pass' };
    },
    repairSameSession: async (_work: { pr: number; head: string }, r: { code: string; why: string; step: string }) => {
      if (!missionId) return { ok: false as const, refused: 'continue-not-found: no mission' };
      const res = await mw.continueMission(missionId, `Repair ${r.code}: ${r.why}`);
      if (!res.ok) return { ok: false as const, refused: res.refused };
      head++;
      return { ok: true as const, via: 'same-session' as const, id: res.id };
    },
    repair: async () => {
      newBodyCalls++;
      head++;
      return null;
    },
    seats: async () => {},
    landed: async () => ({ ok: true, landed: true, evidence: 'landed' }),
    confirm: async () => ({ ok: true, evidence: 'green' }),
    rows: () => rows,
    record: (r: FlowRow) => { rows.push(r); },
    now: () => clock,
    sleep: async (ms: number) => { clock += ms; },
  } as FlowPorts;

  const res = await runGoalFlow(ports, true);
  assert.equal(res.green, true, `expected green fallback, got ${res.run.path.at(-1)}`);
  assert.equal(newBodyCalls, 1, 'expected fallback to new body when session is gone');
  const repairRow = rows.find(r => r.node === 'repair');
  assert.equal((repairRow as FlowRow & { via?: string }).via, 'new-body');
}

async function runWrapUp(root: string): Promise<void> {
  let clock = 0;
  const rows: FlowRow[] = [], askedGates: string[] = [];

  const wrap: WrapPorts = {
    acts: ['body', 'continue', 'retry'],
    now: () => clock,
    record: () => {},
    repair: async () => null,
    step: async (name: WrapStep) => (name === 'push' ? 'security-result-refused: blocked' : null),
  };

  const ports = {
    wrap,
    implemented: async () => 7,
    headOf: async () => '1'.repeat(40),
    gate: async (name: FlowGate): Promise<FlowAnswer> => {
      askedGates.push(name);
      return { ok: true, evidence: 'pass' };
    },
    repair: async () => null,
    seats: async () => {},
    landed: async () => ({ ok: true, landed: true, evidence: 'landed' }),
    confirm: async () => ({ ok: true, evidence: 'green' }),
    rows: () => rows,
    record: (r: FlowRow) => { rows.push(r); },
    now: () => clock,
    sleep: async (ms: number) => { clock += ms; },
  } as FlowPorts;

  const res = await runGoalFlow(ports, true);
  assert.equal(res.green, false);
  assert.equal(res.run.path.at(-1), 'person', `expected person, got ${res.run.path.at(-1)}`);
  assert.deepEqual(askedGates, [], 'no gate may be asked when body-wrap goes up');
  assert.ok(rows.some(r => r.node === 'wrap:push' && r.outcome === 'refused'));
}

function setupGitWorld(root: string): { repo: string; origin: string; pushPrHead: (pr: number, msg: string) => string } {
  const origin = join(root, 'origin.git'), repo = join(root, 'repo'), scratch = join(root, 'scratch');
  const git = (cwd: string, args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  mkdirSync(origin, { recursive: true });
  git(origin, ['init', '--bare', '-b', 'main']);
  git(root, ['clone', origin, 'repo']);
  git(repo, ['config', 'user.name', 'sim']);
  git(repo, ['config', 'user.email', 'sim@example.invalid']);
  writeFileSync(join(repo, 'README.md'), 'init\n');
  git(repo, ['add', 'README.md']);
  git(repo, ['commit', '-m', 'init']);
  git(repo, ['push', '-u', 'origin', 'main']);
  git(root, ['clone', origin, 'scratch']);
  git(scratch, ['config', 'user.name', 'sim']);
  git(scratch, ['config', 'user.email', 'sim@example.invalid']);
  const pushPrHead = (pr: number, msg: string): string => {
    writeFileSync(join(scratch, 'work.txt'), `${msg}\n`);
    git(scratch, ['add', 'work.txt']);
    git(scratch, ['commit', '-m', msg]);
    const sha = git(scratch, ['rev-parse', 'HEAD']);
    git(scratch, ['push', 'origin', `HEAD:refs/pull/${pr}/head`, '--force']);
    return sha;
  };
  return { repo, origin, pushPrHead };
}

function markConductorDone(root: string, pr: number, missionId?: string): void {
  const ledgerPath = join(root, 'loop-agents', 'fleet-conductor', 'ledger.json');
  if (!existsSync(ledgerPath)) return;
  const ledger = JSON.parse(readFileSync(ledgerPath, 'utf8')) as {
    goals: Record<string, { status: string; pr?: number | null; batch?: string; host?: string }>;
    batches?: Record<string, unknown>;
  };
  let dirty = false;
  for (const [id, g] of Object.entries(ledger.goals ?? {})) {
    if (g.status === 'verified' || g.status === 'routed') {
      g.status = 'done';
      g.pr = pr;
      g.host = 'sim-host';
      if (missionId) {
        g.batch = 'b1';
        ledger.batches ??= {};
        ledger.batches['b1'] = { id: 'b1', host: 'sim-host', at: new Date().toISOString(), state: 'harvested', goals: [id], missionId };
      }
      dirty = true;
    }
  }
  if (dirty) writeFileSync(ledgerPath, JSON.stringify(ledger, null, 2));
}

async function runLiveWrapFail(root: string): Promise<void> {
  const { repo } = setupGitWorld(root); // PR head is NOT pushed to origin
  let clock = 0;
  const rows: FlowRow[] = [];
  const ports = liveFlowPorts(root, repo, { goal: GOAL, wait: true }, 'live-wrap-fail', {
    now: () => clock,
    sleep: async ms => { clock += ms; markConductorDone(root, 7); },
  });
  const res = await runGoalFlow({ ...ports, record: r => { rows.push(r); ports.record(r); } }, true);
  assert.equal(res.green, false, 'expected wrap failure when PR head is missing on origin');
  assert.equal(res.run.path.at(-1), 'person', `expected person, got ${res.run.path.at(-1)}`);
  assert.ok(rows.some(r => r.node.startsWith('wrap:') && r.outcome === 'refused'), `expected refused wrap step in ${rows.map(r => `${r.node}:${r.outcome}`).join(',')}`);
  assert.ok(!rows.some(r => r.node === 'merge-state'), 'no gate may be asked when wrap step fails');
}

async function runLiveMissionId(root: string): Promise<void> {
  const { repo, pushPrHead } = setupGitWorld(root);
  const mw = setupMissionWorld(root, true);
  const firstMission = await mw.startFirst();
  let currentHead = pushPrHead(7, 'initial work');
  let clock = 0, checkCalls = 0;
  const advanceExternal = () => {
    markConductorDone(root, 7, firstMission.missionId);
    const store = liveDeskStore(root);
    for (const job of store.open()) {
      if (job.status === 'queued' && job.kind === 'cheap-check') {
        checkCalls++;
        const red = checkCalls === 1;
        store.write({ ...job, status: 'done', host: 'sim-host', result: { rc: red ? 1 : 0, outTail: red ? 'src/a.test.ts > fails' : '' } });
      }
    }
  };
  const rows: FlowRow[] = [];
  const spawnElanous = ((args: readonly string[]) => {
    const textStream = (s: string) => new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new TextEncoder().encode(s)); c.close(); } });
    if (args[0] === 'land' && args[1] === 'review-gate') {
      return { stdout: textStream(JSON.stringify({ head: currentHead, admit: true, via: 'sim', why: 'ok' })), stderr: textStream(''), exited: Promise.resolve(0) };
    }
    if (args[0] === 'mission' && args[1] === 'continue') {
      const targetId = args[2]!;
      const promptFile = args[args.indexOf('--prompt-file') + 1]!;
      let out = '', err = '';
      const exited = mw.continueMission(targetId, readFileSync(promptFile, 'utf8')).then(r => {
        if (!r.ok) { err = r.refused; return 1; }
        currentHead = pushPrHead(7, 'same-session repair');
        out = JSON.stringify({ missionId: r.id });
        return 0;
      });
      return {
        stdout: new ReadableStream<Uint8Array>({ start(c) { exited.then(() => { c.enqueue(new TextEncoder().encode(out)); c.close(); }); } }),
        stderr: new ReadableStream<Uint8Array>({ start(c) { exited.then(() => { c.enqueue(new TextEncoder().encode(err)); c.close(); }); } }),
        exited,
      };
    }
    return { stdout: textStream(''), stderr: textStream(''), exited: Promise.resolve(1) };
  }) as unknown as NonNullable<Parameters<typeof liveFlowPorts>[4]>['spawnElanous'];

  // Also verify public runGoal accepts missionId in its ask parameter.
  const _acceptsMissionId: Parameters<typeof runGoal>[2] = { goal: GOAL, missionId: firstMission.missionId };
  void _acceptsMissionId;
  const ports = liveFlowPorts(root, repo, { goal: GOAL, wait: false }, 'live-mission-id', {
    spawnElanous,
    now: () => clock,
    sleep: async ms => { clock += ms; advanceExternal(); },
  });
  const res = await runGoalFlow({ ...ports, record: r => { rows.push(r); ports.record(r); } }, true);
  assert.equal(res.green, true, `expected green, got ${res.run.path.at(-1)}: ${res.refusal?.why ?? res.run.reason}`);
  const repairRow = rows.find(r => r.node === 'repair');
  assert.ok(repairRow, 'expected a repair row');
  assert.equal((repairRow as FlowRow & { via?: string }).via, 'same-session', 'expected first red check to repair in initial body mission');
  assert.equal(mw.spawned.length, 2, 'expected initial mission + continued mission');
  assert.ok(mw.spawned[1]!.args.includes(SESSION));
}

const cases: Record<string, { title: string; fn(root: string): Promise<void> }> = {
  'GOAL-TO-MAIN-WRAPPED': { title: 'implement walks body-wrap before gates and repairs red checks in the same session', fn: runWrapped },
  'GOAL-TO-MAIN-SESSION-GONE': { title: 'when the prior session is gone, repair falls back to a new body', fn: runSessionGone },
  'GOAL-TO-MAIN-WRAP-UP': { title: 'when body-wrap goes up, goal-to-main goes to person without asking any gate', fn: runWrapUp },
  'GOAL-TO-MAIN-LIVE-WRAP-FAIL': { title: 'liveFlowPorts.wrap.step verifies push/pr against origin and sends missing delivery to person', fn: runLiveWrapFail },
  'GOAL-TO-MAIN-LIVE-MISSION-ID': { title: 'liveFlowPorts collects initial body missionId for same-session repair on first red check', fn: runLiveMissionId },
};

export const simWorldScenarios: SimWorldScenario[] = Object.entries(cases).map(([id, c]) => ({
  id,
  title: c.title,
  async run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
    const root = join(ctx.universeRoot, id);
    mkdirSync(root, { recursive: true });
    try {
      await c.fn(root);
      ctx.recorder.event('body-wrap-to-main', { id, ok: true });
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'body-wrap-to-main failed', diff: String(error).slice(0, 1500) };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}));
