import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse, stringify } from 'yaml';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { catalogModelId } from '../../../kit/resource-facts/llm-catalog.js';
import { liveWorkNext, liveWorkNextBoards, liveWorkNextContext } from '../../../kit/work-pull/board-walk-live.js';
import { workNextAcrossBoards } from '../../../kit/work-pull/board-walk.js';
import { panesCachePath } from '../../../kit/work-pull/panes-cache.js';
import { createReadModel } from '../../../kit/hq-query-gate/read-model.js';
import { FALLBACK_HQ_GATE_POLICY } from '../../../kit/hq-query-gate/index.js';
import { createSeatWorkPull } from '../../../tui/seat-work-pull.js';
import { addItem, listChecklist, setItem } from '../../../release-loop/checklist.js';
import { runWorkNextCli } from '../../../steward/space/work-next-cli.js';
import { pullLedgerPath } from '../../../steward/space/sources.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const SEAT = 'HAND-71';
const BLOCKED = catalogModelId('tier.best');
const ROOM = 'sim-model-with-room';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HAND-IDLE-PULL-SAYS-ITS-MODEL',
  title: 'The headquarters uses the running hand model',
  async run(ctx) {
    const scene = mkdtempSync(join(tmpdir(), 'hand-idle-model-'));
    const prev = getElanousConfigDirOverride();
    const prevSource = getElanousConfigDirOverrideSource();
    const keys = ['ELANOUS_STATE_DIR', 'ELANOUS_STATE_DIR_SOURCE', 'LLM_POLICY_PACK_DIR', 'CODEX_HOME', 'CODEX_THREAD_ID', 'ELANOUS_MODEL', 'ELANOUS_TRACK', 'ELANOUS_LLM_PROVIDER', 'ELANOUS_LLM_MODEL', 'ELANOUS_REMOTE_HOST', 'ELANOUS_HAND_MODEL'] as const;
    const old = Object.fromEntries(keys.map(k => [k, process.env[k]]));
    const oldEntry = process.argv[1] ?? '';
    process.argv[1] = join(import.meta.dir, 'HAND-IDLE-PULL-SAYS-ITS-MODEL.sim.test.ts');
    const failures: string[] = [];
    const version = `9.${ctx.seed ?? 0}.${ctx.engine === 'graph' ? 92 : 91}`;
    try {
      async function scenario(name: string, pane: unknown[], named: string | null, ownPr = false, idle = false, planned = false, stale = false, held = false) {
        const root = join(scene, name);
        const pack = join(root, 'pack');
        cpSync(join(REPO, 'graphs/policies/llm'), pack, { recursive: true });
        const handsPath = join(pack, 'hands.yaml');
        const hands = parse(readFileSync(handsPath, 'utf8'));
        hands.models['sim-room'] = { provider: 'sim', model: ROOM };
        hands.active_pool = { paced: true, ttl_minutes: 20, size: 1, models: { 'sim-room': 1 }, spread: 'any', others: 'no-new-cell' };
        writeFileSync(handsPath, stringify(hands));
        process.env.ELANOUS_STATE_DIR = root;
        process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
        process.env.LLM_POLICY_PACK_DIR = pack;
        process.env.CODEX_HOME = join(root, 'empty-home');
        process.env.ELANOUS_TRACK = SEAT;
        for (const key of ['CODEX_THREAD_ID', 'ELANOUS_MODEL', 'ELANOUS_LLM_PROVIDER', 'ELANOUS_LLM_MODEL', 'ELANOUS_REMOTE_HOST', 'ELANOUS_HAND_MODEL']) delete process.env[key];
        setElanousConfigDir(root, 'programmatic');
        const cache = panesCachePath(root);
        mkdirSync(join(root, 'steward'), { recursive: true });
        const setPane = (panes: unknown[], age = 0) => writeFileSync(cache, JSON.stringify({ atMs: Date.now() - age, body: { panes } }));
        setPane(pane, stale ? 86_400_000 : 0);
        if (planned) {
          mkdirSync(join(root, 'seat-model'), { recursive: true });
          writeFileSync(join(root, 'seat-model', `${SEAT}.json`), JSON.stringify({ provider: 'sim', model: BLOCKED, at: new Date().toISOString() }));
        }
        const id = `SIM-${name.toUpperCase()}`;
        addItem(version, { id, title: 'A ready cell', priority: 'P0', doneCriterion: 'The work is complete' });
        setItem(version, id, { status: 'yellow', ...(held ? { owner: SEAT } : {}) }, 'sim');
        if (held) {
          addItem(version, { id: `${id}-SECOND`, title: 'Another ready cell', priority: 'P0', doneCriterion: 'The other work is complete' });
          setItem(version, `${id}-SECOND`, { status: 'yellow' }, 'sim');
        }
        const makeCtx = () => {
          const now = Date.now();
          const prs = ownPr ? [{ number: 701, title: `fix ${id}`, headRefName: 'fix/sim', headRefOid: 'a'.repeat(40), body: `칸: ${id}\n작성: ${SEAT}\n`, isDraft: true, updatedAt: new Date(now).toISOString() }] : [];
          return liveWorkNextContext(now, { readOpenPrs: () => prs, receipts: () => [], verdicts: () => [], lanes: () => undefined, active: () => new Map([[SEAT, now]]), mergeLog: () => ({ log: '', shallow: false }) });
        };
        const rows = () => existsSync(pullLedgerPath(root)) ? readFileSync(pullLedgerPath(root), 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
        if (idle) {
          const gate = createReadModel({ now: Date.now, policy: () => FALLBACK_HQ_GATE_POLICY, makeCtx, stamp: () => '',
            boards: (q, walk) => liveWorkNextBoards(q.seat, { version, ctx: walk }), walk: workNextAcrossBoards,
            fact: () => {}, recipeLine: () => '', msgList: () => ({ code: 0, stdout: '', stderr: '' }) });
          const pull = createSeatWorkPull({ seat: SEAT, busy: () => false, waitingOn: () => null, hqEln: 'fixture', enqueueNotice: () => {}, injectKey: () => {}, queueWake: {},
            runHq: () => {
              const answer = gate.run({ query: 'work-next', seat: SEAT, json: true });
              if (answer.kind === 'answered') return { status: answer.code, stdout: answer.stdout, stderr: answer.stderr };
              const result = liveWorkNext(SEAT, { version, ctx: { ...makeCtx(), handPool: { model: null, unknownRecorded: false } } });
              return { status: result.code, stdout: JSON.stringify(result), stderr: '' };
            } });
          const result = pull();
          return { result, rows: rows(), setPane, pull };
        }
        if (named) { process.env.ELANOUS_REMOTE_HOST = 'fixture'; process.env.ELANOUS_HAND_MODEL = named; }
        const lines: string[] = [];
        const code = await runWorkNextCli({ seat: SEAT, version, ctx: makeCtx(), json: true, write: line => lines.push(line) });
        return { code, answer: lines.join('\n'), rows: rows(), cells: listChecklist(version).items };
      }
      const row = (model: string) => ({ seat: SEAT, model });
      const a = await scenario('idle-blocked', [row(BLOCKED)], null, false, true);
      if (!('result' in a) || !('noWork' in (a.result ?? {})) || !JSON.stringify(a.result).includes('active_pool') || !a.rows.some(r => r.handModelSource === 'pane' && r.handModel === BLOCKED)) failures.push(`idle blocked: ${JSON.stringify(a)}`);
      const repair = await scenario('idle-repair', [row(BLOCKED)], null, true, true);
      if (!('result' in repair) || !('claimed' in (repair.result ?? {})) || !(repair.result as { wip?: boolean }).wip) failures.push(`idle repair: ${JSON.stringify(repair)}`);
      for (const [name, model, blocked] of [['held-full', BLOCKED, true], ['held-room', ROOM, false]] as const) {
        const observed = await scenario(name, [row(model)], null, false, false, false, false, true);
        const id = `SIM-${name.toUpperCase()}`;
        const cells = observed.cells ?? [];
        const own = cells.find(c => c.id === id);
        const second = cells.find(c => c.id === `${id}-SECOND`);
        const answer = JSON.parse(observed.answer ?? '{}') as { line?: string; cell?: { id?: string } };
        if (observed.code !== 4 || answer.cell?.id !== id || !answer.line?.includes(id) || !answer.line?.includes('continue')) failures.push(`${name} continuation: expected code 4 and line saying continue ${id}; observed ${JSON.stringify({ code: observed.code, answer })}`);
        if (own?.owner !== SEAT || own?.status !== 'yellow' || second?.owner || second?.claimedBy) failures.push(`${name} ownership: expected ${id} yellow owned by ${SEAT} and second unowned and unclaimed; observed ${JSON.stringify({ own, second })}`);
        if (blocked && (!answer.line?.includes('active_pool') || !answer.line?.includes(model))) failures.push(`${name} capacity: expected line naming model ${model} and active_pool refusal; observed ${JSON.stringify(answer.line)}`);
      }
      const unknown = await scenario('unknown', [], null);
      if (unknown.code !== 0 || unknown.rows.filter(r => r.event === 'model-unknown').length !== 1) failures.push(`unknown: ${JSON.stringify(unknown)}`);
      const planned = await scenario('planned', [row(ROOM)], null, false, false, true);
      if (planned.code !== 0 || !planned.rows.some(r => r.handModelSource === 'pane' && r.handModel === ROOM)) failures.push(`planned: ${JSON.stringify(planned)}`);
      const named = await scenario('named', [row(BLOCKED)], ROOM);
      if (named.code !== 0 || !named.rows.some(r => r.handModelSource === 'hand' && r.handModel === ROOM)) failures.push(`named: ${JSON.stringify(named)}`);
      const changed = await scenario('changed', [row(BLOCKED)], null, false, true);
      if ('setPane' in changed && changed.setPane && changed.pull) {
        changed.setPane([row(ROOM)]);
        if (!('claimed' in (changed.pull() ?? {}))) failures.push('changed model was not used at the next idle pull');
      } else failures.push('changed model fixture missing');
      for (const [name, pane, stale] of [['missing-model', [{ seat: SEAT }], false], ['conflict', [row(BLOCKED), row(ROOM)], false], ['stale', [row(BLOCKED)], true]] as const) {
        const result = await scenario(name, [...pane], null, false, false, false, stale);
        if (result.code !== 0 || result.rows.filter(r => r.event === 'model-unknown').length !== 1) failures.push(`${name}: ${JSON.stringify(result)}`);
      }
      ctx.recorder.event('hand.idle-model', { failures });
      return failures.length ? { ok: false, reason: 'The running hand model was not respected', diff: failures.join('\n') } : { ok: true };
    } finally {
      if (prev) setElanousConfigDir(prev, prevSource ?? 'programmatic'); else resetElanousConfigDir();
      process.argv[1] = oldEntry;
      for (const k of keys) { const value = old[k]; if (value === undefined) delete process.env[k]; else process.env[k] = value; }
      rmSync(scene, { recursive: true, force: true });
    }
  },
}];
