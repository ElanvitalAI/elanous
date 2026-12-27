// IMMUNE-STUCK-HAND-REAP — SimKit scene driving the RUN-DOCTOR observation entrance
// against fake git hub, checkout, and cell-writer-lease stores in ctx.universeRoot.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { createBody, type RunDoctorDeps } from '../../../loop-agent/bodies/run-doctor.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { createBody as createDspBody, liveDeps as liveDspDeps, type DspDeps } from '../../../loop-agent/bodies/hand-steward.js';
import { tickAgent, type AgentPorts } from '../../../loop-agent/runtime.js';
import { readHandStallPolicy } from '../../../kit/hand-stall/index.js';
import { setElanousConfigDir, resetElanousConfigDir, getElanousConfigDirOverride, getElanousConfigDirOverrideSource } from '../../../elanous-config-dir.js';
import { releaseStalledCell } from '../../../kit/stall-elan/zombie-live.js';
import { listChecklist } from '../../../release-loop/checklist.js';
import { triagePolicy } from '../../../kit/stall-elan/triage-policy.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const MINUTE_MS = 60_000;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-REMEASURE-IMMUNE-STUCK-HAND-REAP-PROOF',
    title: 'Reclaim and reassign a stuck hand once beyond stuck_hand_reap_minutes',
    async run(ctx) {
      const root = realpathSync(mkdtempSync(join(ctx.universeRoot, `immune-reap-${ctx.engine}-s${ctx.seed}-`)));
      const policyPath = join(import.meta.dir, '../../../../graphs/loop-agents/run-doctor/policies.yaml');
      const policy = parse(readFileSync(policyPath, 'utf8'));
      const triage = triagePolicy();

      // Independent literal checks for the shipped hand-triage policy
      if (triage.stuck_hand_reap_minutes !== 20 || triage.period_min !== 10 || policy.stuck_hand_recovery_min !== 10) {
        return simWorldFailure(
          'unexpected hand-triage policy defaults',
          `expected stuck_hand_reap_minutes=20, period_min=10, stuck_hand_recovery_min=10; got ${JSON.stringify({
            stuck_hand_reap_minutes: triage.stuck_hand_reap_minutes,
            period_min: triage.period_min,
            stuck_hand_recovery_min: policy.stuck_hand_recovery_min,
          })}`,
        );
      }

      const hub = join(root, 'hub');
      const cwd = join(root, 'checkout');
      const git = (...args: string[]) =>
        execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

      const seat = 'HAND-SIM';
      const cell = 'SIM';
      const start = Date.parse('2026-12-01T00:00:00Z');
      const delayMin = 10; // ceil(min(20, 10) / 10) * 10


      const oldConfig = getElanousConfigDirOverride(), oldSource = getElanousConfigDirOverrideSource();
      setElanousConfigDir(root);
      try {
        mkdirSync(join(root, 'release', '9.9.9'), { recursive: true });
        writeFileSync(join(root, 'release', 'current-board.json'), JSON.stringify({ current: '9.9.9', flippedAt: new Date(start).toISOString(), by: 'SIM', cause: 'sim' }));
        writeFileSync(join(root, 'release', '9.9.9', 'checklist.json'), JSON.stringify({ version: '9.9.9', released: '', dev: '9.9.9', items: [{ id: cell, title: 'Simulation', doneCriterion: 'Preserve and reassign the work', status: 'yellow', owner: seat, updatedAt: new Date(start).toISOString(), updatedBy: 'SIM' }, { id: 'APPROVAL-SIM', title: 'Approval simulation', doneCriterion: 'Keep the waiting hand', status: 'yellow', owner: 'HAND-APP', updatedAt: new Date(start).toISOString(), updatedBy: 'SIM' }], history: [] }));
        git('init', '-q', '--bare', hub);
        git('init', '-q', cwd);
        git('-C', cwd, 'config', 'user.name', 'SimKit');
        git('-C', cwd, 'config', 'user.email', 'sim@elanous.local');
        writeFileSync(join(cwd, 'work.txt'), 'base\n', 'utf8');
        git('-C', cwd, 'add', 'work.txt');
        git('-C', cwd, 'commit', '-qm', 'base');
        writeFileSync(join(cwd, 'work.txt'), 'preserve this unfinished work\n', 'utf8');

        const mail = new MsgStore(join(root, 'mail.sqlite'));
        let handoffId: number | undefined;

        const actions: string[] = [];
        let harvestContent = '';
        let releasedSeat: string | undefined;

        let elapsedMin = 0, held = true, approval = false;
        const card = loadCard('run-doctor');
        const memory = fileAgentMemory(root, card.id, card.supervisor);
        const deps: RunDoctorDeps = {
          redGates: () => [], greens: () => new Map(), failedRuns: () => [], hosts: () => [], inflight: () => false,
          diagnoses: () => [], writeDiagnosis: () => {}, recordRunVisit: () => {}, retries: () => [],
          retry: () => ({ ok: false, line: 'none' }), recordRetry: () => {},
          handStall: {
            policy: () => readHandStallPolicy(),
            views: async () => [{ seat: approval ? 'HAND-APP' : seat, address: 'sim/work/hand', ledger: { heldCells: held ? [approval ? 'APPROVAL-SIM' : cell] : [] },
              progress: start - 16 * MINUTE_MS, heartbeat: start + elapsedMin * MINUTE_MS,
              status: approval ? { state: 'WAITING_APPROVAL', since: start } : undefined }],
            recheck: async () => ({ ok: false, why: 'no approval' }),
            approve: async () => ({ ok: false, line: 'no approval' }),
            post: () => 1, record: () => {},
            reap: () => ({
              hub, mail: [], paths: () => [cwd], committed: () => false,
              async nudge() { actions.push('nudge'); },
              release() {
                if (approval) { actions.push('approval-release'); return; }
                harvestContent = git('-C', hub, 'show', `OP/harvest/${seat}/${cell}:work.txt`);
                const r = releaseStalledCell(seat, cell, new Date(start + elapsedMin * MINUTE_MS), true);
                if (!r.ok) throw new Error(r.line);
                releasedSeat = seat;
                actions.push('release');
              },
              post(_, to, body) {
                if (approval) { actions.push('approval-post'); return true; }
                if (to !== 'DSP') return true;
                if (listChecklist('9.9.9').items.find(i => i.id === cell)?.owner) throw new Error('board owner not released');
                if (body !== 'Reassign SIM from HAND-SIM') throw new Error(`Unexpected handoff ${body}`);
                handoffId = mail.post({ from: 'RUN-DOCTOR', to, body, kind: 'request' }).id;
                actions.push('reassign'); return true;
              },
              async close() {
                if (approval) { actions.push('approval-close'); return; }
                if (listChecklist('9.9.9').items.find(i => i.id === cell)?.owner) throw new Error('board owner not released');
                actions.push('close');
              },
            }),
          },
        };
        const body = createBody({ stateRoot: root, card }, deps);
        const tick = async (elapsed: number, stillHeld = true) => {
          elapsedMin = elapsed; held = stillHeld;
          await withPolicies(card.policies, async () => body.observe({ now: new Date(start + elapsed * MINUTE_MS), card,
            state: memory.readState(), recall: null, level: 'live' }));
          return { kpi: JSON.parse(readFileSync(join(root, 'loop-agents/run-doctor/hand-reap-kpi.json'), 'utf8')) };
        };

        // 1. Initial tick probes the stuck hand (nudge)
        await tick(0);
        ctx.recorder.event('reap-probe', { actions: [...actions] });

        // 2. Tick at stuck_hand_recovery_min / stuck_hand_reap_minutes boundary reaps & reassigns once
        const result = await tick(delayMin);
        ctx.recorder.event('reap-executed', {
          actions: [...actions],
          kpi: result.kpi,
          harvestContent,
          releasedSeat,
        });

        // 3. Repeated ticks in same window and next window must NOT reap a second time
        await tick(delayMin);
        await tick(delayMin + 10, false);

        const expectedActions = ['nudge', 'release', 'reassign', 'close'];
        if (
          actions.join(',') !== expectedActions.join(',') ||
          listChecklist('9.9.9').items.find(i => i.id === cell)?.owner != null ||
          !handoffId || mail.getMessage(handoffId)?.body !== 'Reassign SIM from HAND-SIM' || mail.getMessage(handoffId)?.to !== 'DSP' ||
          releasedSeat !== seat ||
          harvestContent !== 'preserve this unfinished work' ||
          result.kpi.stuck_hands_open !== 0 ||
          result.kpi.stuck_hand_reap_minutes !== 11 ||
          result.kpi.harvested_commit_ratio !== 1 ||
          result.kpi.heal_success_ratio !== 1
        ) {
          return simWorldFailure(
            'stuck hand was not reclaimed exactly once and reassigned',
            `actions=${JSON.stringify(actions)} releasedSeat=${releasedSeat} harvest=${JSON.stringify(harvestContent)} kpi=${JSON.stringify(result.kpi)}`,
          );
        }

        approval = true;
        await tick(delayMin + 20, true);
        await tick(delayMin + 20 + delayMin, true);
        if (actions.join(',') !== 'nudge,release,reassign,close' || listChecklist('9.9.9').items.find(i => i.id === 'APPROVAL-SIM')?.owner !== 'HAND-APP') {
          return simWorldFailure('WAITING_APPROVAL hand must not be reaped', `actions=${JSON.stringify(actions)}`);
        }

        ctx.recorder.event('simkit.metric', {
          tasks: 2,
          completed: 2,
          hints: 0,
          calls: actions.length,
        });

        const dspCard = loadCard('dsp');
        const dspMemory = fileAgentMemory(root, dspCard.id, dspCard.supervisor);
        const live = liveDspDeps(root, dspCard);
        const dspDeps: DspDeps = {
          readHands: () => [{ seat: 'HAND-NEXT', state: 'idle', since: start }],
          readCells: live.readCells, readHints: live.readHints, hint: live.hint, unhint: live.unhint,
          modelFor: () => ({ line: 'model: simulated', tier: 'easy' }),
          post: (_key, to, body) => mail.post({ from: 'DSP', to, body, kind: 'request' }).id,
          wake: () => 'simulated wake',
        };
        const ports: AgentPorts = { memory: dspMemory, post: () => 1, beat: () => {}, speak: () => {}, llm: null };
        const dspBody = createDspBody({ stateRoot: root, card: dspCard }, dspDeps);
        const dspNow = new Date(start + 30 * MINUTE_MS);
        const dispatch = await tickAgent(dspCard, dspBody, ports, dspNow);
        const hint = live.readHints(dspNow)?.SIM;
        if (hint?.seat !== 'HAND-NEXT') return simWorldFailure('DSP did not reassign the released cell', JSON.stringify({ hint, dispatch, board: live.readCells() }));
        mail.close();
        return { ok: true, notes: 'Board released and DSP assigned SIM to HAND-NEXT through its live hint store.' };
      } finally {
        if (oldConfig) setElanousConfigDir(oldConfig, oldSource); else resetElanousConfigDir();
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
