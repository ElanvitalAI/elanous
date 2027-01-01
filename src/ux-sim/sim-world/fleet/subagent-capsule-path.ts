import { buildCliAgentTools } from '../../../cli/agent-cli.js';
// Done-when: real batch → fleet → AgentRegistry → isolated worktrees → shared salvage/cleanup.
// Edge scenes: overlapping writers; dirty completion. Provider and PR transport are synthetic, git is real.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AgentRegistry } from '../../../agent/registry.js';
import { testFakeLlmProvider } from '../../fake-llm.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { createWorkerFleet } from '../../../worker/fleet.js';
import { loadFleetBatchPolicy, loadBatchBodyKinds, runFleetBatch } from '../../../worker/fleet-batch.js';
import { currentElanWorkdirFacts, resolveElanWorkdirContract, loadElanWorkdirPolicy } from '../../../worker/workdir-contract.js';
import { createSubagentCapsuleFleetDriver } from '../../../worker/fleet-subagent-capsule.js';
import type { ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import type { SimWorldScenario } from '../types.js';
import { loadFleetConductorPolicy, nodeHarvest, nodePlace, readLedger, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';

export async function capsuleScene(root: string, overlap: boolean, scale?: { count: number; serial?: boolean }, overlay = false, fresh?: { failFetch?: boolean; explicitBase?: boolean }, prOrigin = 'https://example.invalid/repo', isolationLevel?: 'L2a' | 'L2b', refusePr = false, document?: { level: 'L1' | 'L2a'; artifact: 'empty' | 'broken' | 'valid' }, noChange = false) {
  const env: Record<string, string | undefined> = {
    ELANOUS_LLM_MODE: 'fake', ELANOUS_TEST_FAKE_LLM_TOOL_CALL: JSON.stringify({ when: 'Update', name: 'Write', args: {} }),
    ELANOUS_TEST_FAKE_LLM_RESPONSE: 'The requested change is complete and ready for handoff.',
    ELANOUS_TEST_FAKE_LLM_RESPONSE_RULES: undefined, ELANOUS_TEST_FAKE_LLM_SCRIPT: undefined,
    ELANOUS_UNIVERSE_HEAD_SHA: undefined,
  };
  if (document) {
    const envelope = JSON.stringify({ apiVersion: 'elanous/elan-artifact@1', id: 'test.report', kind: 'doc', title: 'Report', path: 'report.md', producedBy: { elan: 'test', template: 'test', role: 'test' }, version: 1, facts: {} });
    const content = document.artifact === 'valid' ? envelope : '{';
    const command = document.artifact === 'empty' ? 'true' : `mkdir -p artifacts && printf '%s' '${content}' > artifacts/result.artifact.json && printf '| report |\\n| --- |\\n| ready |\\n' > artifacts/report.md`;
    env.ELANOUS_TEST_FAKE_LLM_TOOL_CALL = JSON.stringify({ when: 'Update', name: 'Bash', args: { command } });
  }
  const saved = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]));
  for (const [k, v] of Object.entries(env)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  const previous = getTestStateRoot();
  setTestStateRoot(join(root, 'state'));
  const repo = join(root, 'repo'); mkdirSync(repo, { recursive: true });
  const git = (cwd: string, args: readonly string[]) => execFileSync('git', ['-C', cwd,
    '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args],
  { encoding: 'utf8', env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
  git(repo, ['init', '-q', '-b', 'main']);
  writeFileSync(join(repo, 'shared.txt'), 'base\n');
  git(repo, ['add', '.']); git(repo, ['commit', '-qm', 'base']);
  const snapshot = join(root, 'snapshot');
  if (overlay) { mkdirSync(snapshot); writeFileSync(join(snapshot, 'shared.txt'), 'base\n'); git(repo, ['config', 'user.name', 'sim']); git(repo, ['config', 'user.email', 'sim@example.invalid']); }
  const remote = join(root, 'remote.git'); git(repo, ['init', '-q', '--bare', remote]);
  git(repo, ['remote', 'add', 'origin', remote]); git(repo, ['push', '-qu', 'origin', 'main']);
  const originalBase = git(repo, ['rev-parse', 'HEAD']).trim();
  let newest = originalBase;
  if (fresh) {
    const writer = join(root, 'writer');
    git(root, ['clone', '-q', '-b', 'main', remote, writer]);
    writeFileSync(join(writer, 'new-on-main.txt'), 'new main\n');
    git(writer, ['add', '.']); git(writer, ['commit', '-qm', 'new main']); git(writer, ['push', '-q', 'origin', 'main']);
    newest = git(writer, ['rev-parse', 'HEAD']).trim();
  }
  const bases: string[] = []; let mainReads = 0;
  const store = new WorkerRegistryStore(':memory:');
  const registry = new AgentRegistry();
  const worktrees: string[] = []; const artifacts: string[] = []; const timeline: string[] = []; const drafts: string[] = [];
  const requests: Array<{ head: string; branch: string; base: string; title: string; body: string; isDraft: boolean }> = [];
  let childStarts = 0;
  let active = 0; let peak = 0;
  let release!: () => void;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  // Safety drain only; the verdict measures simultaneous tool entries, never elapsed time.
  const drain = scale ? setTimeout(release, 5_000) : undefined;
  const host: ChildHarnessHost = {
    git(cwd, args) {
      if (args[0] === 'ls-remote' && args.includes('refs/heads/main')) {
        mainReads++; if (fresh?.failFetch) throw new Error('synthetic network failure');
      }
      return git(cwd, args);
    },
    start() { childStarts++; throw new Error('In-process capsule must not start a child harness'); },
    rssBytes: () => null,
    openDraftPr(cwd, pr) {
      if (refusePr) throw new Error('Synthetic PR door refusal');
      const head = overlay ? pr.head : 'HEAD';
      const file = scale ? git(cwd, ['diff-tree', '--no-commit-id', '--name-only', '-r', head]).trim() : 'shared.txt';
      drafts.push(git(cwd, ['show', `${head}:${file}`]).trim()); requests.push({ head: git(cwd, ['rev-parse', head]).trim(), branch: pr.head, base: pr.base, title: pr.title, body: pr.body, isDraft: pr.draft === true }); timeline.push(`draft:${drafts.at(-1)}`); return `${prOrigin}/pull/${drafts.length}`; },
    prExists: () => true,
  };
  try {
    const driver = createSubagentCapsuleFleetDriver(registry, body => {
      const id = String(worktrees.length + 1);
      if (fresh) bases.push(git(body.cwd, ['rev-parse', 'HEAD']).trim());
      worktrees.push(body.cwd); artifacts.push(body.workdir.body!.artifactsDir); timeline.push(`start:${id}`);
      if (document) {
        const tools = buildCliAgentTools(undefined, undefined, body.cwd);
        return { definition: { name: 'capsule-proof', tools: ['Bash'], systemPrompt: 'Perform the requested work.', omitInheritedContext: true },
          provider: testFakeLlmProvider, tools: tools.specs.filter(spec => spec.name === 'Bash'), dispatchTool: (name, args) => tools.dispatch(name, args) };
      }
      return { definition: { name: 'capsule-proof', tools: ['Write'], systemPrompt: 'Perform the requested edit.', omitInheritedContext: true },
        provider: testFakeLlmProvider, tools: [{ name: 'Write', description: 'Write the requested file', parameters: { type: 'object', properties: {} } }],
        dispatchTool: async () => {
          if (scale) {
            active++; peak = Math.max(peak, active);
            if (active === scale.count || scale.serial) release();
            await barrier;
            active--;
          }
          if (noChange) return 'nothing changed';
          const file = scale && !scale.serial ? `result-${Number(id) - 1}.txt` : 'shared.txt';
          if (body.overlay) return buildCliAgentTools(undefined, undefined, body.cwd, undefined, body.overlay).dispatch('Write', { file_path: file, content: `agent-${id}\n` });
          writeFileSync(join(body.cwd, file), `agent-${id}\n`); return 'written'; } };
    }, host, { rulesGatePolicy: null, afterDone: null, shipToHqPolicy: null, spotCheckpointPolicy: null }, overlay ? { acquireSnapshot: async () => ({ root: snapshot, release() {} }) } : {});
    const refs: string[] = [];
    const spawn = driver.spawn.bind(driver);
    driver.spawn = async (...args) => { const started = await spawn(...args); refs.push(started.ref); return started; };
    const fleet = createWorkerFleet({ store, drivers: [driver] });
    const workdir = resolveElanWorkdirContract({ ...currentElanWorkdirFacts({ run: 'capsule-proof', repo }),
      universe: 'sim', stateRoot: join(root, 'state'), configDir: join(root, 'config'), prodRoot: join(root, 'prod'),
      stateDirSource: 'sim' }, loadElanWorkdirPolicy());
    const result = await runFleetBatch({
      goals: document ? [{ id: 'doc', goal: 'Update document', deliverable: 'document', isolationLevel: document.level, isolationTags: ['verb:verify'] }] : scale ? Array.from({ length: scale.count }, (_, i) => ({ id: `task-${i}`, goal: `Update result ${i}`, files: [scale.serial ? 'shared.txt' : `result-${i}.txt`] })) : [{ id: 'first', goal: 'Update shared.txt', files: ['shared.txt'] },
        ...(overlap ? [{ id: 'second', goal: 'Update shared.txt again', files: ['shared.txt'] },
          { id: 'independent', goal: 'Update a separate checkout', files: ['other.txt'] }] : [])],
      ...(document ? { bodyKinds: await loadBatchBodyKinds() } : {}),
      kind: 'subagent', params: { repo, workdir, isolationTags: ['verb:make'], ...(isolationLevel ? { isolationLevel } : {}), ...(fresh?.explicitBase ? { base: originalBase } : {}) }, owner: 'sim', fleet,
      host: { hostname: 'synthetic', totalRamMb: scale ? 65536 : 16384, freeRamMb: scale ? 65536 : 16384, cpus: 8 },
      policy: { ...loadFleetBatchPolicy(), refuseLocalOnHq: false }, sleep: () => Bun.sleep(1),
    });
    const handoffs = refs.map(ref => driver.handoff?.(ref) ?? null);
    return { peak, result, timeline, worktrees, artifacts, handoffs, drafts, requests, childStarts, newest, originalBase, bases, mainReads, head: git(repo, ['rev-parse', 'HEAD']).trim(),
      left: worktrees.filter(existsSync), original: readFileSync(join(repo, 'shared.txt'), 'utf8'),
      agents: registry.list().map(t => ({ cwd: t.cwd, state: t.state })) };
  } finally {
    if (drain) clearTimeout(drain);
    release();
    store.close(); setTestStateRoot(previous ?? null);
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}

/** SUBAGENT-STARTS-AT-MAIN: the server's shared checkout is old. A body starts at main as it is now, or does not start there at all. */
const startsAtMain: SimWorldScenario = {
  id: 'SUBAGENT-STARTS-AT-MAIN', title: 'A subagent starts at the newest main, and where main cannot be fetched its goal goes to another server',
  async run(ctx) {
    const now = new Date('2026-12-23T00:10:00.000Z'), at = '2026-12-23T00:00:00.000Z';
    const fresh = await capsuleScene(join(ctx.universeRoot, 'fresh'), true, undefined, false, {});
    const cut = await capsuleScene(join(ctx.universeRoot, 'cut'), true, undefined, false, { failFetch: true });
    // The conductor reads the refusal the first server really wrote, and places the same goals again.
    const dir = join(ctx.universeRoot, 'state', 'fleet-conductor'), ids = cut.result.envelopes.map(e => e.id), policy = loadFleetConductorPolicy(); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ pregates: {}, goals: Object.fromEntries(ids.map(id => [id, { id, title: id, done: '', version: 'sim', kind: 'implement', world: 'fleet', priority: 'P0', route: 'goal',
      why: '', status: 'placed', batch: 'b', at, attempts: 0, triedHosts: [], goal: 'Make the part.', files: [`docs/${id}.md`] }])),
      batches: { b: { id: 'b', host: 'pad-1', goals: ids, at, state: 'placed', account: null, executionPath: 'capsule', hostClass: 'local' } } }));
    const sent: { host: string; goals: string[] }[] = [];
    const ports: Partial<ConductorPorts> = { hosts: () => ['pad-1', 'pad-2'], batchHost: hostname => ({ hostname, totalRamMb: 65536, freeRamMb: 65536, cpus: 32 }), typecheckSlot: () => true, githubLogin: () => true,
      accountPin: () => ({ account: null, why: 'synthetic' }), mail: () => true, prView: () => null, crossStatus: () => new Map(), mainSubjectsRead: () => [], boardList: () => [],
      readBatch: () => JSON.stringify({ plan: { slots: { slots: 4 } }, envelopes: cut.result.envelopes }),
      launch: (host, _batch, goals) => { sent.push({ host, goals: goals.map(g => g.id) }); return { ok: true, detail: 'synthetic' }; } };
    const d = { dir, runId: 'sim', now, ports: ports as ConductorPorts, policy: { ...policy, yield: { ...policy.yield, subagentShare: 0 } } } as ConductorDeps;
    await nodeHarvest(d);
    const after = readLedger(d); nodePlace(d);
    // One goal of a batch was turned away and another one ran and failed: only the one that ran used up a try.
    const mixed = join(ctx.universeRoot, 'mixed', 'fleet-conductor'); mkdirSync(mixed, { recursive: true });
    const row = (id: string) => ({ ...after.goals.first!, id, status: 'placed', batch: 'm', triedHosts: [], why: '', attempts: 0 });
    writeFileSync(join(mixed, 'ledger.json'), JSON.stringify({ pregates: {}, goals: { away: row('away'), ran: row('ran') },
      batches: { m: { id: 'm', host: 'pad-1', goals: ['away', 'ran'], at, state: 'placed', account: null, executionPath: 'capsule', hostClass: 'local' } } }));
    const replies = JSON.stringify({ plan: { slots: { slots: 4 } }, envelopes: [{ ...cut.result.envelopes[0]!, id: 'away' }, { id: 'ran', state: 'failed', summary: 'the test failed', left: [] }] });
    const dm = { ...d, dir: mixed, ports: { ...ports, readBatch: () => replies } as ConductorPorts };
    await nodeHarvest(dm); const both = readLedger(dm).goals;
    // One commit of main that was not there is not a dead server: it stays in placement. A second one soon after takes it out for the cooldown.
    const again = join(ctx.universeRoot, 'again', 'fleet-conductor'); mkdirSync(again, { recursive: true });
    writeFileSync(join(again, 'ledger.json'), JSON.stringify({ pregates: {}, goals: { away: { ...row('away'), batch: 'n' } },
      batches: { ...Object.fromEntries(Object.entries(after.batches).filter(([id]) => id === 'b')), n: { id: 'n', host: 'pad-1', goals: ['away'], at, state: 'placed', account: null, executionPath: 'capsule', hostClass: 'local' } } }));
    const da = { ...d, dir: again, ports: { ...ports, readBatch: () => JSON.stringify({ plan: { slots: { slots: 4 } }, envelopes: [{ ...cut.result.envelopes[0]!, id: 'away' }] }) } as ConductorPorts };
    await nodeHarvest(da); const second = readLedger(da).hostHolds ?? {};
    const checks = {
      firstNotHeld: !after.hostHolds?.['pad-1'], secondHeld: second['pad-1']?.why.includes('main could not be fetched') === true,
      newest: fresh.bases.length === 3 && fresh.bases.every(b => b === fresh.newest) && fresh.newest !== fresh.originalBase,
      sharedKept: fresh.head === fresh.originalBase,
      refused: cut.bases.length === 0 && cut.result.envelopes.every(e => e.state === 'refused' && e.refusal === 'main-unavailable'),
      noAttempt: ids.every(id => after.goals[id]!.status === 'verified' && after.goals[id]!.attempts === 0 && after.goals[id]!.why.includes('main could not be fetched')),
      oneOfTwo: both.away!.status === 'verified' && both.away!.attempts === 0 && both.away!.why.includes('main could not be fetched') && both.ran!.status !== 'verified',
      elsewhere: sent.length > 0 && sent.every(s => s.host === 'pad-2') && sent.flatMap(s => s.goals).length > 0,
    };
    return Object.values(checks).every(Boolean) ? { ok: true as const } : { ok: false as const, reason: `Subagent start: ${JSON.stringify(checks)}`, diff: JSON.stringify({ sent, goals: after.goals, cut: cut.result.envelopes }) };
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [startsAtMain, ...[false, true].map<SimWorldScenario>(overlap => ({
  id: overlap ? 'FLEET-SUBAGENT-CAPSULE-CONCURRENT-WRITERS' : 'FLEET-SUBAGENT-CAPSULE-DIRTY-SALVAGE',
  title: overlap ? 'Overlapping subagents serialize through the real batch lane' : 'Uncommitted subagent output is salvaged to a draft PR',
  async run(ctx) {
    const r = await capsuleScene(join(ctx.universeRoot, 'capsule'), overlap);
    const count = overlap ? 3 : 1;
    const ok = r.childStarts === 0 && r.agents.length === count && r.agents.every(t => t.state === 'done')
      && new Set(r.worktrees).size === count && new Set(r.artifacts).size === count
      && r.drafts.length === count && r.original === 'base\n' && r.left.length === 0
      && r.result.envelopes.every(e => e.state === 'done' && e.summary?.includes('/pull/'))
      && (!overlap || (r.result.plan.lanes.some(l => l.goals.join(',') === 'first,second') && r.timeline.indexOf('draft:agent-1') < r.timeline.indexOf('start:3')));
    return ok ? { ok: true as const } : { ok: false as const, reason: 'capsule lifecycle mismatch', diff: JSON.stringify(r) };
  },
}))];
