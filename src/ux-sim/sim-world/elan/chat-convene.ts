import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { applyFeedbackEnvelope } from '../../../../apps/pwa/src/lib/feedback-block-accumulator.js';
import type { ChatBlock } from '../../../../apps/pwa/src/lib/chat-runtime.js';
import { conveneTurn, dispatchConveneOrgan, startConveneOrgan } from '../../../boot/daemon-tools/convene-organ.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { appendOrganEvent, handBoardPath, organStatePath, readHandBoard, readOrganEvents, readOrganMemory, readOrganState, runOrganTick } from '../../../kit/elan-organ/store.js';
import { dormantState } from '../../../kit/elan-organ/tick.js';
import { loadOrganRetryPolicy } from '../../../kit/elan-organ/retry.js';
import { processBirthId } from '../../../self-dev/run-store.js';
import { createElanLedger } from '../../../loop-agent/v5/elan-ledger.js';
import { runLiveOrganCli, type LiveOrganMission } from '../../../loop-agent/v5/elan-cli.js';
import { ProjectStore } from '../../../project/project-store.js';
import { createArtifactsLedger } from '../../../work-canvas/artifacts-ledger.js';
import { createOrganEventStore, type OrganEventStore } from '../../../work-canvas/organ-event-store.js';
import { workCanvasPolicy } from '../../../work-canvas/work-policy.js';
import type { SimWorldScenario } from '../types.js';

type PreviousGeneration = 'dead' | 'live' | 'reused' | 'remote-recent' | 'remote-expired' | 'sign-off';

export async function exerciseConvene(root: string, edge: boolean, observe?: {
  mission: string;
  before: (projectId: string, store: OrganEventStore) => Promise<void>;
  formed: (blocks: ChatBlock[]) => Promise<void>;
}, previous?: PreviousGeneration) {
  const prior = getElanousConfigDirOverride();
  setElanousConfigDir(root);
  try {
    const organ = 'weekly-rnd-rollup';
    const project = join(root, 'project');
    const context = join(project, 'context');
    mkdirSync(context, { recursive: true });
    writeFileSync(join(context, 'CONTEXT-INDEX.md'), 'Fictional Robotics task B is delayed.');
    const projectId = new ProjectStore(root).create({ name: 'Fictional R&D', primaryFolder: project }).id;
    const shipped = loadOrgans().find(o => o.spec?.level === 'live');
    if (!shipped?.spec) throw new Error('Expected a shipped live organ fixture');
    const fixture = { ...shipped, name: organ, spec: { ...shipped.spec, id: organ, form: { ...shipped.spec.form, unitsAtLeast: 1 } } };
    const member = fixture.spec.members.find(m => m.kind === 'task');
    if (!member) throw new Error('Expected a fixture task member');
    const policy = workCanvasPolicy();
    const ledger = createArtifactsLedger(join(root, 'artifact-ledger'), policy);
    const store = createOrganEventStore({ dir: join(root, 'stage'), policy, ledger });
    const blocks: ChatBlock[] = [];
    const report = join(root, 'report.csv');
    writeFileSync(report, 'task,status\nRB-B,delayed\n');
    let starts = 0;
    let supersededBody: string | undefined;
    let oldElan: string | undefined;
    const memberLedger = createElanLedger(join(root, 'elans', 'ledger'), () => new Date());
    let contextSeen: string | null = null;
    const load = () => [fixture];
    const start = (args: Record<string, unknown>, currentProject?: string) => startConveneOrgan(args, currentProject, {
      load, stateRoot: () => root,
      run: (id: string, mission: LiveOrganMission) => runLiveOrganCli(id, undefined, null, true, mission, {
        stateRoot: root, load,
        decompose: async (_root, spec, goal, contextDir) => {
          contextSeen = contextDir;
          return { spec, record: {}, units: [{ id: 'rollup', role: member.role, title: 'Rollup', goal,
            checks: [{ id: 'report', kind: 'file', path: 'report.csv' }] }] };
        },
        post: async (ref, body) => {
          const accepted = !('error' in store.append(ref, body.events, body));
          if (accepted && body.events.some(event => event && typeof event === 'object' && 'type' in event && event.type === 'organ.formed')) await observe?.formed([...blocks]);
          return accepted;
        },
        deps: async (spec) => ({
          now: () => new Date(), sleep: async () => {},
          emit: line => appendOrganEvent(root, line),
          recoverState: () => readOrganState(root, organ),
          tick: (facts, now, deps) => runOrganTick(spec, root, facts, now, deps, deps.ownerGeneration, deps.ownerPhase),
          brainOf: () => ({ declared: null, grade: null, route: 'fixture', family: 'fixture', channel: 'native', model: 'fixture', skipped: [] }),
          door: {
            async open(_need, _brain, spawn) {
              const handle = await spawn();
              return 'refused' in handle ? handle : { body: `elan:${handle.elan}`, handle };
            },
            release(_organ, _slot, previousBody) { if (previousBody) supersededBody = previousBody; },
          },
          start: async () => {
            starts++;
            return { elan: 'fixture-elan', done: Promise.resolve({ verdict: 'done', reason: 'report created', artifacts: [{
              apiVersion: 'elanous/elan-artifact@1', id: 'report', kind: 'sheet', title: 'Rollup', path: report, version: 1,
              producedBy: { elan: 'fixture-elan', template: 'fixture', role: member.role }, facts: {},
            }] }) };
          },
        }),
      }),
    });
    const args = { organ, mission: observe?.mission ?? 'Report delayed tasks' };
    if (edge) {
      for (const [bad, error] of [['lecture-prep', 'allowed'], ['inquiry-proposal', 'installed']]) {
        try { start({ ...args, organ: bad }); throw new Error('unexpected start'); }
        catch (e) { if (!String(e).includes(error!)) throw e; }
      }
    }
    await observe?.before(projectId, store);
    const runId = 'previous-cli-run';
    const refuse = previous === 'live' || previous === 'remote-recent' || previous === 'sign-off';
    if (previous) {
      const remote = previous === 'remote-recent' || previous === 'remote-expired';
      const child = previous === 'dead' || remote ? Bun.spawn([process.execPath, '-e', '']) : null;
      await child?.exited;
      const now = new Date();
      const old = new Date(now.getTime() - (loadOrganRetryPolicy().generationStaleSeconds + 1) * 1000).toISOString();
      const birth = previous === 'reused' ? 'previous-process-birth' : processBirthId(process.pid);
      const state: ReturnType<typeof dormantState> = { ...dormantState(organ), phase: 'active', generation: 1, formedAt: old,
        lastTickAt: remote || previous === 'sign-off' ? old : now.toISOString(),
        generationOwner: { pid: child?.pid ?? process.pid, host: remote ? `remote.${hostname()}` : hostname(), ...(birth ? { start: birth } : {}), runId } };
      if (previous === 'reused' && !processBirthId(process.pid)) throw new Error('Process birth probe unavailable');
      if (previous === 'dead' || previous === 'live') {
        const claimed = memberLedger.claim({ template: 'fixture', area: root, goal: 'Old task', owner: organ, parent: `organ:${organ}:slot-1`,
          holder: `cli-${state.generationOwner!.pid}-fixture`, maxActive: 1, staleMs: Infinity, reuse: null });
        if (!claimed.ok) throw new Error(claimed.detail);
        oldElan = claimed.row.id;
        state.slots.push({ id: 'slot-1', units: [], lane: 'fixture', verb: 0, status: 'running', hand: 'hand',
          launchedAt: now.toISOString(), body: `elan:${oldElan}` });
      }
      const path = organStatePath(root, organ);
      mkdirSync(join(path, '..'), { recursive: true });
      writeFileSync(path, JSON.stringify(state));
      writeFileSync(handBoardPath(root), JSON.stringify({ claims: { hand: { organ, slot: 'slot-1' } }, requests: {} }));
      if (remote || previous === 'sign-off') {
        const event = {
          organ, gen: 1, at: previous === 'remote-expired' ? old : now.toISOString(),
          type: previous === 'sign-off' ? 'human.needed' : 'organ.formed', node: 'sign-off', seq: 1,
        };
        appendOrganEvent(root, event);
      }
    }
    const done = conveneTurn.run({ project: edge ? undefined : projectId, member: false }, () => dispatchConveneOrgan(args, {
      cwd: root, signal: new AbortController().signal, sessionId: 'fixture-session',
      emitFeedback: env => { applyFeedbackEnvelope(blocks, env); },
    }, start));
    if (refuse) {
      const error = await done.then(() => '', e => String(e));
      if (!error.includes(runId) || !error.includes(oldElan ? `eln elan stop ${oldElan}` : "Stop here") || starts || readOrganMemory(root, organ).length) {
        throw new Error(`Expected live refusal for ${previous}: ${error}`);
      }
      return { starts, refusal: error };
    }
    const early = blocks[0];
    if (early?.kind !== 'organ_run' || early.result || starts !== 0) throw new Error('The live card did not arrive before member start');
    if (edge && start(args).receipt !== early.receipt) throw new Error('Duplicate invocation started another run');
    const result: Record<string, unknown> = await done;
    if (previous) {
      const ended = readOrganEvents(root, organ, 1).filter(e => e.type === 'organ.superseded');
      if (oldElan && (memberLedger.get(oldElan)?.reason !== 'superseded-stale-owner' || supersededBody !== `elan:${oldElan}`)) {
        throw new Error('The dead member ledger or lease was left open');
      }
      if (ended.length !== 1 || ended[0]?.reason !== 'superseded-stale-owner'
        || readOrganMemory(root, organ)[0]?.reason !== 'superseded-stale-owner' || readHandBoard(root).claims.hand) {
        throw new Error(`Supersession evidence missing for ${previous}`);
      }
    }
    const { stageRef, folder } = early.receipt;
    const card = blocks[0];
    const events = store.all(stageRef) ?? [];
    const checks = result.checks as { passed?: number } | null;
    if (Number(starts) !== 1 || contextSeen !== (edge ? null : context) || !folder.startsWith(join(realpathSync(edge ? root : project), 'outputs') + '/')
      || blocks.length !== 1 || card?.kind !== 'organ_run' || card.result?.status !== 'done'
      || !events.some(e => e.type === 'organ.formed') || !events.some(e => e.type === 'organ.dissolved')
      || !readOrganEvents(root, organ, previous ? 2 : 1).some(e => e.type === 'artifact.produced') || checks?.passed !== 1
      || JSON.stringify(result.artifacts) !== JSON.stringify([join(folder, 'report.csv')])) {
      throw new Error(JSON.stringify({ starts, contextSeen, folder, card, events: events.map(e => e.type), result }));
    }
    return { runId: early.receipt.runId, starts, events: events.length, checks: checks.passed };
  } finally {
    if (prior) setElanousConfigDir(prior);
    else resetElanousConfigDir();
  }
}

const chatConveneScenarios: readonly SimWorldScenario[] = ['chat-convene', 'chat-convene-edge'].map((id, index) => ({
  id, title: index ? 'Chat refusals, duplicate attachment, and default outputs' : 'Chat convenes a live organ and receives a checked package',
  async run(ctx) {
    ctx.recorder.event('chat-convene', await exerciseConvene(ctx.universeRoot, index > 0));
    return { ok: true, reason: 'One live run, one card, and one checked artifact' };
  },
}));

const generationCases = [
  ['convene-stale-generation', ['dead', 'live']],
  ['convene-stale-generation-edge', ['reused', 'remote-recent', 'remote-expired', 'sign-off']],
] as const satisfies readonly (readonly [string, readonly PreviousGeneration[]])[];
const staleGenerationScenarios: readonly SimWorldScenario[] = generationCases.map(([id, cases]) => ({
  id, title: 'Chat convene checks the active generation owner',
  async run(ctx) {
    for (const mode of cases) {
      const result = await exerciseConvene(join(ctx.universeRoot, mode), false, undefined, mode);
      ctx.recorder.event(mode, result);
    }
    return { ok: true, reason: 'Stale generations superseded and live runs preserved' };
  },
}));

export const simWorldScenarios = [...chatConveneScenarios, ...staleGenerationScenarios];
