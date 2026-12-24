import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, nodePass, nodePlace, nodePregate, readLedger, sendShipHere, takeShipTicketsFromLedger, writeShipResultToLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { salvagePush } from '../../../worker/capsule-salvage-push.js';
import { simWorldScenarios as sampleScene } from './sim-pack-no-duplicate-scene.js';
import type { SimWorldScenario } from '../types.js';

// Use real commits and the production salvage and harvest paths; only the remote and host are synthetic.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHILD-CLOCK-COMMITS-GO-OUTSIDE',
  title: 'A clock-stopped capsule hands its committed head to the outer check',
  async run(ctx) {
    const dir = mkdtempSync(join(ctx.universeRoot, 'child-clock-'));
    try {
      const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: 'pipe' }).trim();
      git('init', '-q', '-b', 'main');
      git('config', 'user.name', 'Simulation'); git('config', 'user.email', 'sim@example.invalid');
      writeFileSync(join(dir, 'work.txt'), 'base\n'); git('add', '.'); git('commit', '-qm', 'base');
      const base = git('rev-parse', 'HEAD');
      execFileSync('git', ['init', '--bare', '-q', join(dir, 'remote.git')]);
      git('remote', 'add', 'origin', join(dir, 'remote.git'));
      git('update-ref', 'refs/remotes/origin/main', base);
      writeFileSync(join(dir, '.git', 'info', 'exclude'), 'remote.git/\n');
      const end = { state: 'blocked' as const, turns: 1, sessionId: null, reply: '', reason: 'stopped: goal timeout: over 90 min' };
      const save = () => salvagePush({ id: 'clock', goal: 'clock scene', baseSha: base, end,
        policy: { remote: 'origin', branchPrefix: 'capsule/', titlePrefix: 'salvage' },
        ops: { git: args => git(...args), openDraftPr: () => 'https://example.invalid/pull/50005' } });
      const empty = save();
      writeFileSync(join(dir, 'work.txt'), 'first\n'); git('add', 'work.txt'); git('commit', '-qm', 'first');
      writeFileSync(join(dir, 'work.txt'), 'second\n');
      mkdirSync(join(dir, 'src'));
      writeFileSync(join(dir, 'src', 'done.test.ts'), "import { test, expect } from 'bun:test'; import { readFileSync } from 'node:fs'; test('done', () => expect(readFileSync('work.txt', 'utf8')).toBe('first\\n'));\n");
      git('add', 'work.txt', 'src/done.test.ts'); git('commit', '-qm', 'second');
      const head = git('rev-parse', 'HEAD');
      let testRed = false;
      try { execFileSync(process.execPath, ['test', 'src/done.test.ts'], { cwd: dir, stdio: 'pipe' }); }
      catch { testRed = true; }
      const saved = save();
      if (!saved.pushed || !saved.branch) return { ok: false, reason: 'salvage-failed', diff: saved.line };
      const pushedHead = saved.branch ? git('rev-parse', `refs/remotes/origin/${saved.branch}`) : null;
      const now = new Date('2026-12-24T06:00:00Z');
      const id = 'CLOCK-CELL';
      const contract = { contract: 'goal-contract@1', core: [{ id: 'C1', claim: 'green', security4: 'none', proof: { kind: 'sim', ref: 'supervisors/GOAL-SIM-PACK-NO-DUPLICATE-SCENE-PROOF', status: 'exists' } }], edges: [] };
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: {
        id, title: id, version: 'sim', kind: 'implement', world: 'supervisors', priority: 'P1', done: 'goal test passes',
        route: 'goal', why: '', status: 'placed', attempts: 0, at: now.toISOString(), triedHosts: [], batch: 'batch', host: 'host', files: ['src/done.test.ts'], contract,
      }, EMPTY: {
        id: 'EMPTY', title: 'EMPTY', version: 'sim', kind: 'implement', world: 'supervisors', priority: 'P1', done: 'goal test passes',
        route: 'goal', why: '', status: 'placed', attempts: 0, at: now.toISOString(), triedHosts: [], batch: 'batch', host: 'host',
      } }, batches: { batch: { id: 'batch', host: 'host', goals: [id, 'EMPTY'], at: now.toISOString(), state: 'placed', account: null } }, pregates: {} }));
      const envelope = { id, state: 'timeout', summary: `goal timeout · ${saved.line} · CHILD_CLOCK_CONTINUE pr=50005 head=${head} branch=${saved.branch} · CHILD_RESULT ${id} pr=50005 head=${head}`, head, branch: saved.branch, commits: 2 };
      let ships = 0;
      let checkedPlan = false;
      const ports = { hosts: () => ['host'], preemptible: () => false,
        readBatch: () => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [envelope,
          { id: 'EMPTY', state: 'timeout', summary: 'goal timeout · nothing to salvage', commits: 0 }] }),
        shipToHq: () => { ships++; return { ok: false, detail: 'unexpected ship' }; },
        prView: () => ({ state: 'OPEN', head, branch: saved.branch, isDraft: true }),
        pregateFacts: () => ({ cpus: 16, load1: 1, ramFreeMb: 64000 }),
        pregateStart: () => ({ ok: true, detail: 'started' }),
        pregatePoll: () => ({ rc: 0, lastLine: JSON.stringify({ status: 'LIGHT_PASS_NOT_FULL_GATE', head }) }),
        boardList: () => [], boardSet: () => true, prReady: () => { ships++; return true; },
        clockCheckStart: (input: { head: string; plan: { tests: string[]; scenes: string[] } }) => {
          checkedPlan = input.head === head && input.plan.tests.includes('src/done.test.ts') && input.plan.scenes.includes('supervisors/GOAL-SIM-PACK-NO-DUPLICATE-SCENE-PROOF');
          return { ok: checkedPlan, detail: 'fixture checked' };
        },
        clockCheckPoll: () => ({ head, tests: !testRed, scene: false }),
      } as unknown as ConductorPorts;
      const d = { dir, now, runId: 'child-clock', policy: loadFleetConductorPolicy(), ports };
      nodeHarvest(d);
      nodePregate(d);
      nodePregate(d);
      await nodePass(d);
      await nodePass(d);
      const ledger = readLedger(d);
      const goal = ledger.goals[id];
      const observed = { empty: empty.line, emptyStatus: ledger.goals.EMPTY?.status, pushed: saved.pushed, head, pushedHead, testRed, status: goal?.status, summary: goal?.summary, ships, gate: ledger.pregates['50005']?.state, clockHead: goal?.clockHead, clockResume: goal?.clockResume };
      ctx.recorder.event('child-clock.harvest', observed);
      if (empty.line !== 'nothing to salvage' || ledger.goals.EMPTY?.status !== 'autopsy' || !saved.pushed || pushedHead !== head || !testRed || !checkedPlan || ships !== 0 ||
          !goal || goal.status !== 'verified' || goal.clockHead?.head !== head || goal.clockResume !== true) {
        return { ok: false, reason: 'baseline-red', diff: JSON.stringify({ observed, expected: 'no empty salvage; pushed head reaches outer check without done, ship or failure' }) };
      }
      // The complementary green case uses a real passing goal test and a real independent scene. A light pregate alone must not
      // stand in for them; the conductor must actually consume the check and finish the same head.
      writeFileSync(join(dir, 'work.txt'), 'first\n'); git('add', 'work.txt'); git('commit', '-qm', 'green');
      const greenHead = git('rev-parse', 'HEAD');
      execFileSync(process.execPath, ['test', 'src/done.test.ts'], { cwd: dir, stdio: 'pipe' });
      const proof = await sampleScene[0]!.run(ctx);
      if (!proof.ok) return { ok: false, reason: 'baseline-red', diff: 'green fixture scene failed' };
      const greenDir = mkdtempSync(join(ctx.universeRoot, 'child-clock-green-'));
      try {
        const green = { ...goal, status: 'outer-check', clockResume: undefined, clockHead: { pr: 50005, head: greenHead, branch: 'capsule/clock' },
          files: ['src/done.test.ts'], contract };
        writeFileSync(join(greenDir, 'ledger.json'), JSON.stringify({ goals: { [id]: green }, batches: {}, pregates: {
          '50005': { pr: 50005, cell: id, world: 'supervisors', version: 'sim', state: 'pass', tried: [], requeues: 0,
            at: now.toISOString(), host: 'host', head: greenHead, clockGoal: { id, head: greenHead, branch: 'capsule/clock' } },
        } }));
        const greenPorts = { ...ports, prView: () => ({ state: 'OPEN', head: greenHead, branch: 'capsule/clock', isDraft: true }),
          boardList: () => [], boardSet: () => true, prReady: () => true,
          clockCheckStart: () => ({ ok: true, detail: 'fixture checks already executed' }),
          clockCheckPoll: () => ({ head: greenHead, tests: true, scene: true }) } as unknown as ConductorPorts;
        const greenDeps = { ...d, dir: greenDir, ports: greenPorts };
        await nodePass(greenDeps);
        await nodePass(greenDeps);
        const after = readLedger(greenDeps).goals[id];
        if (after?.status !== 'done') return { ok: false, reason: 'baseline-red', diff: JSON.stringify({ greenHead, status: after?.status, expected: 'done after all three checks pass at this head' }) };
      } finally { rmSync(greenDir, { recursive: true, force: true }); }
      // Every row starts at an actual harvested timeout, takes the shipped queue and pregate nodes,
      // then demonstrates the end state. The test and the independent scene above really ran.
      const cases = ['test-only', 'scene-only', 'neither', 'closed', 'merged', 'ready', 'moved', 'no-native', 'retry-limit', 'old-red'] as const;
      for (const kind of cases) {
        const caseDir = mkdtempSync(join(ctx.universeRoot, `clock-${kind}-`));
        try {
          const pr = 51000 + cases.indexOf(kind), branch = 'capsule/clock';
          const partialContract = kind === 'scene-only' ? contract : undefined;
          const files = kind === 'test-only' || kind === 'no-native' || kind === 'retry-limit' ? ['src/done.test.ts'] : undefined;
          writeFileSync(join(caseDir, 'ledger.json'), JSON.stringify({ goals: { [id]: {
            id, title: id, version: 'sim', kind: 'implement', world: 'supervisors', priority: 'P1', done: 'finish', route: 'goal', why: '',
            status: 'placed', attempts: 0, goal: 'Continue the committed work and make the check green.',
            at: now.toISOString(), triedHosts: [], batch: 'batch', host: 'host', files, contract: partialContract,
          } }, batches: { batch: { id: 'batch', host: 'host', goals: [id], at: now.toISOString(), state: 'placed', account: null } }, pregates: kind === 'old-red' ? {
            [String(pr)]: { pr, cell: null, world: 'supervisors', version: 'sim', state: 'red', tried: ['host'], requeues: 1, head: head, at: now.toISOString() },
          } : {} }));
          let ready = 0, comments = 0, checks = 0, lastPlan = '';
          const view = { state: kind === 'closed' ? 'CLOSED' : kind === 'merged' ? 'MERGED' : 'OPEN',
            head: kind === 'moved' ? head : greenHead, branch, isDraft: kind !== 'ready' };
          const casePorts = { ...ports,
            readBatch: () => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id, state: 'timeout',
              summary: `CHILD_CLOCK_CONTINUE pr=${pr} head=${greenHead} branch=${branch}` }] }),
            prView: () => view,
            pregatePoll: () => kind === 'no-native' || kind === 'retry-limit'
              ? { rc: 1, lastLine: JSON.stringify({ status: 'RED', head: greenHead, receipt: '/sim/receipt', receiptSha256: 'deadbeef' }) }
              : { rc: 0, lastLine: JSON.stringify({ status: 'LIGHT_PASS_NOT_FULL_GATE', head: view.head }) },
            prComment: () => { comments++; return true; }, prReady: () => { ready++; return true; },
            clockCheckStart: (input: { plan: { tests: string[]; scenes: string[] } }) => { checks++; lastPlan = JSON.stringify(input.plan); return { ok: true, detail: 'real fixture checks' }; },
            clockCheckPoll: () => ({ head: greenHead, tests: true, scene: true }),
            batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 60000, cpus: 8, load1: 1 }),
            accountPin: () => ({ account: null, why: 'scene' }),
            missionAvailable: () => ({ door: 'native', why: 'scene' }),
            launchMission: () => ({ ok: true, id: 'resume-mission' }),
            readMission: () => ({ status: 'done', id: 'resume-mission', summary: `CHILD_RESULT ${id} pr=${pr} head=${greenHead}` }),
          } as unknown as ConductorPorts;
          const caseDeps = { ...d, dir: caseDir, ports: casePorts };
          nodeHarvest(caseDeps);
          if (kind === 'old-red' && readLedger(caseDeps).pregates[String(pr)]?.state !== 'queued')
            return { ok: false, reason: 'baseline-red', diff: 'old red pregate did not queue for the saved head' };
          nodePregate(caseDeps); nodePregate(caseDeps);
          await nodePass(caseDeps); await nodePass(caseDeps);
          if (kind === 'retry-limit') {
            writeFileSync(join(caseDir, 'execution.json'), JSON.stringify({ run: caseDeps.runId, paths: { local: { implement: 'mission' }, spot: {} }, limited: {} }));
            for (let i = 1; i < d.policy.placement.retryMax; i++) {
              const placed = nodePlace(caseDeps);
              if (placed.outcome !== 'placed') return { ok: false, reason: 'baseline-red', diff: JSON.stringify({ kind, step: 'place-resume', placed, goal: readLedger(caseDeps).goals[id] }) };
              nodeHarvest(caseDeps); nodePregate(caseDeps); nodePregate(caseDeps);
            }
          }
          if (kind === 'no-native') {
            const noDoor = { ...caseDeps, ports: { ...casePorts, hosts: () => [] } as ConductorPorts };
            nodePlace(noDoor);
            nodePlace({ ...noDoor, now: new Date(+now + (d.policy.pregate.timeoutSec + 1) * 1000) });
          }
          const after = readLedger(caseDeps), goalAfter = after.goals[id]!, gate = after.pregates[String(pr)];
          const ended = kind === 'test-only' ? goalAfter.status === 'done' && checks === 1 && lastPlan.includes('src/done.test.ts') && !lastPlan.includes('supervisors/') && ready === 1
            : kind === 'scene-only' ? goalAfter.status === 'done' && checks === 1 && lastPlan.includes('supervisors/') && !lastPlan.includes('src/done.test.ts') && ready === 1
            : kind === 'neither' || kind === 'old-red' ? goalAfter.status === 'card' && comments === 1 && ready === 1 && gate?.state === 'handled'
            : kind === 'closed' ? goalAfter.status === 'card' && !goalAfter.clockHead
            : kind === 'merged' ? goalAfter.status === 'done' && !goalAfter.clockHead
            : kind === 'ready' || kind === 'moved' ? goalAfter.status === 'card' && gate?.state === 'handled' && !gate.clockGoal
            : ['card', 'failed'].includes(goalAfter.status) && !goalAfter.clockResume && !!goalAfter.why;
          ctx.recorder.event('child-clock.case', { kind, status: goalAfter.status, gate: gate?.state, checks, ready, comments, why: goalAfter.why });
          if (!ended) return { ok: false, reason: 'baseline-red', diff: JSON.stringify({ kind, goal: goalAfter, gate, checks, ready, comments, lastPlan }) };
        } finally { rmSync(caseDir, { recursive: true, force: true }); }
      }
      // A reclaimed spot is read through the real harvest and ship ticket/port/result path until its retry budget ends.
      const spotDir = mkdtempSync(join(ctx.universeRoot, 'clock-lost-spot-'));
      try {
        writeFileSync(join(spotDir, 'ledger.json'), JSON.stringify({ goals: { [id]: { id, title: id, version: 'sim', kind: 'implement', world: 'supervisors', priority: 'P1', done: 'finish', route: 'goal', why: '', status: 'placed', attempts: 0, at: now.toISOString(), triedHosts: [], batch: 'spot-batch', host: 'spot' } }, batches: { 'spot-batch': { id: 'spot-batch', host: 'spot', goals: [id], at: now.toISOString(), state: 'placed', account: null, ship: true } }, pregates: {} }));
        let calls = 0;
        const spotPorts = { ...ports, hosts: () => ['spot'], preemptible: () => true,
          readBatch: () => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id, state: 'continue', summary: `CHILD_CLOCK_LOCAL goal=${id} head=${greenHead} branch=capsule/clock` }] }),
          shipToHq: () => { calls++; return { ok: false, detail: 'spot reclaimed' }; },
        } as unknown as ConductorPorts;
        const spotDeps = { ...d, dir: spotDir, ports: spotPorts };
        nodeHarvest(spotDeps); const spot = readLedger(spotDeps);
        for (let i = 0; i < d.policy.ship.retryMax; i++) {
          const job = takeShipTicketsFromLedger(spotDeps, spot)[0];
          if (!job) return { ok: false, reason: 'baseline-red', diff: 'missing spot ship ticket' };
          writeShipResultToLedger(spotDeps, spot, job, await sendShipHere(spotDeps, job), []);
        }
        const result = spot.goals[id]!;
        ctx.recorder.event('child-clock.spot-lost', { calls, status: result.status, why: result.why });
        if (calls !== d.policy.ship.retryMax || result.status !== 'verified' || result.attempts !== 1 || result.ship || result.clockLocal || !result.why.includes(`spot:capsule/clock commit ${greenHead}`))
          return { ok: false, reason: 'baseline-red', diff: JSON.stringify({ calls, result }) };
      } finally { rmSync(spotDir, { recursive: true, force: true }); }
      return { ok: true };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  },
}];
