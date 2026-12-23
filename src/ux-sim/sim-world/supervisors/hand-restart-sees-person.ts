// HAND-RESTART-SEES-PERSON: real owner listing, HTTP window, federation, and Run Doctor; outside devices are fake.
import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { createElsCore, type ElsPty } from '../../../els/core.js';
import { emptyJournal } from '../../../els/space.js';
import { routeElsHttp } from '../../../els/http.js';
import { createFederation } from '../../../els/federation.js';
import { paneListLines } from '../../../cli/els-cli.js';
import { readHandStallPolicy } from '../../../kit/hand-stall/index.js';
import { liveHandStall } from '../../../kit/hand-stall/live.js';
import { buildWorkerCensus } from '../../../worker/census.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { readScreenSignatures } from '../../../kit/tab-health/index.js';
import { restartHold } from '../../../kit/stall-elan/restart-hold.js';
import { createBody, type RunDoctorDeps } from '../../../loop-agent/bodies/run-doctor.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentPorts } from '../../../loop-agent/runtime.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HAND-RESTART-SEES-PERSON', title: 'Remote hand activity protects a person from restart',
  async run(ctx) {
    const previousRoot = getElanousConfigDirOverride();
    const previousSource = getElanousConfigDirOverrideSource();
    setElanousConfigDir(join(ctx.universeRoot, 'config'));
    try {
      const now = Date.parse('2026-12-03T07:00:00Z');
      let clock = now - 10 * 60_000;
      let journal = emptyJournal();
      const pty: ElsPty = { id: 'fake', isAlive: () => true, write: () => {}, renderScreen: async () => '⟳ 재기동 필요 (새 판 5e1f)\n', onExit: () => {}, kill: () => {} };
      const owner = createElsCore({ load: () => journal, save: next => { journal = next; }, spawn: () => pty, now: () => clock });
      owner.start();
      const created = JSON.parse(owner.newPane({ ws: 'HND', cwd: '/work/seats/HAND-12', command: ['sh'] }).message) as { pane: string };
      assert.equal(owner.personInput(created.pane, 'hello\r').exitCode, 0);
      clock = now;
      const fed = createFederation({ localHost: 'hq', registry: { hosts: [{ name: 'remote', baseUrl: 'http://100.64.0.8' }], rejected: [] },
        askLocal: async () => ({ exitCode: 0, message: JSON.stringify({ workspaces: [], tabs: [], panes: [] }) }),
        fetchJson: async () => { const result = await routeElsHttp(owner, 'remote', 'GET', '/els/ls'); return { status: result.status, body: JSON.parse(result.body) }; } });
      const listing = await fed.list();
      assert.equal(listing.exitCode, 0);
      const row = JSON.parse(listing.message).panes[0];
      assert.equal(row.personKeyAt, 1796280600000);
      assert.equal(row.viewerCount, 0);
      assert.match(paneListLines(listing.message, now)[0]!, /viewers=0 person-input=2026-12-03T06:50:00.000Z/);
      const restarts: string[] = [];
      const pane = { ...row, status: { state: 'IDLE', since: now - 300_000 }, activityState: 'idle', lastEventAtMs: now - 60_000 };
      const census = buildWorkerCensus({ hands: [{ seat: 'HAND-12', home: '/work/seats/HAND-12', host: 'remote', state: 'idle', address: row.address }], discovery: null, registry: [], policy: null, census: null, now, panes: [pane] });
      const unread = await liveHandStall({ now, lookbackMin: 60, readCensus: async () => { throw new Error('census unavailable'); } });
      assert.equal(unread.views, null);
      const limits = { quietStartMin: 200, quietEndMin: 420, personQuietMin: 30 };
      assert.equal(restartHold({ nowMs: now, working: false }, limits), 'person-unknown');
      assert.equal(restartHold({ nowMs: now, working: false, personAtMs: now - 30 * 60_000 + 1 }, limits), 'person-recent');
      assert.equal(restartHold({ nowMs: now, working: false, personAtMs: now - 30 * 60_000 }, limits), null);
      const deps: RunDoctorDeps = {
        redGates: () => [], greens: () => new Map(), failedRuns: () => [], hosts: () => ['remote'], inflight: () => false,
        diagnoses: () => [], writeDiagnosis: () => {}, recordRunVisit: () => {}, retries: () => [], retry: () => ({ ok: false, line: 'none' }), recordRetry: () => {}, continueHand: async () => ({ ok: false, line: 'unexpected' }),
        handStall: { policy: () => readHandStallPolicy(), views: async (at) => (await liveHandStall({ now: at.getTime(), lookbackMin: 60, readCensus: async () => census, readScreens: async () => new Map([[row.address, 'tests 412 pass\n⟳ 재기동 필요 (새 판 5e1f)\n']]) })).views, recheck: async () => ({ ok: false, why: 'none' }), approve: async () => ({ ok: false, line: 'none' }), post: () => 1, record: () => {}, recordKpi: () => ({ ok: true, line: 'kpi' }) },
        elan: { unobserved: async () => [], signatures: () => readScreenSignatures(), restartHold: facts => restartHold(facts, { quietStartMin: 200, quietEndMin: 420, personQuietMin: 30 }), restart: async seat => { restarts.push(seat); return { ok: true, line: 'restarted' }; }, release: () => ({ ok: false, line: 'unexpected' }) },
      };
      const card = loadCard('run-doctor');
      const root = join(ctx.universeRoot, 'doctor');
      const ports: AgentPorts = { memory: fileAgentMemory(root, card.id, card.supervisor), post: () => 1, beat: () => {}, speak: () => {}, llm: null };
      const body = createBody({ stateRoot: root, card }, deps);
      await tickAgent(card, body, ports, new Date(now));
      await tickAgent(card, body, ports, new Date(now + 60_000));
      assert.deepEqual(restarts, []);
      assert.deepEqual({ presence: paneListLines(listing.message, now)[0]!.match(/viewers=\d+ person-input=\S+/)?.[0], restarts }, { presence: 'viewers=0 person-input=2026-12-03T06:50:00.000Z', restarts: [] });
      await tickAgent(card, body, ports, new Date(now + 31 * 60_000));
      assert.deepEqual(restarts, ['HAND-12']);
      ctx.recorder.event('remote-presence', { personKeyAt: row.personKeyAt, viewerCount: row.viewerCount, restarts });
      return { ok: true };
    } catch (error) { return simWorldFailure('remote-presence', String(error)); }
    finally { if (previousRoot) setElanousConfigDir(previousRoot, previousSource); else resetElanousConfigDir(); }
  },
}];
