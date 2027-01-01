// OWN-REPAIR-FIRST — «고쳐 줘» in the owner's own chat: the row that chat writes is the mark, so the repair stands before the seats' requests, at most
// two at once, and nothing that runs is pushed out. The chat says once that it waits and where, once that it began; when it is installed the
// phone is told once and stays silent at night. Real: the tool of the chat, the placing step, the news of the chat, the notice door. Stand-ins:
// the servers, the launch, what became of the pull request.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { saidYesTo } from '../../../acp/coding-agent-ask.js';
import { appFixesDir } from '../../../domains/app-fix-ledger.js';
import { dispatchAppFix, tellFixes, type FixState } from '../../../domains/app-fix-tool.js';
import { runGitCommand } from '../../../git-fs/runner.js';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import { askedState } from '../../../kit/fleet-conductor/ask-terms.js';
import { loadFleetConductorPolicy, nodePlace, readLedger, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { repairInstalled } from '../../../notices/chat-notices.js';
import { withTrialDoor } from '../../../notices/trial-door.js';
import type { SimWorldScenario } from '../types.js';
import { simCellContract } from './cell-contract.js';

const now = new Date('2026-12-29T18:20:00.000Z');
const FRESH = JSON.parse('{"attempts":0}') as { attempts: number };
const row = (id: string, status: string, at: string, more: object = {}): GoalRow => ({ id, title: id, done: '', version: 'sim', kind: 'implement', world: 'fleet', priority: 'P0', route: 'goal', why: '', status, at,
  triedHosts: [], ...FRESH, isolationTags: ['verb:make'], isolationLevel: 'L3', goal: `Implement ${id} in src/example/${id}.ts and verify src/example/${id}.test.ts\n\n${contractDocumentBlock({ ...simCellContract(id), goal: id })}`,
  askRunId: `run-${id}`, seat: 'OP', ...more }) as unknown as GoalRow;

function round(root: string, goals: Record<string, GoalRow>, free: number): Record<string, GoalRow> {
  const dir = join(root, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
  let n = 0;
  const policy = loadFleetConductorPolicy(undefined, root), hosts = Array.from({ length: Math.max(1, free) }, (_, i) => `host-${i}`);
  const ports = { hosts: () => hosts, githubLogin: () => true, batchHost: (hostname: string) => ({ hostname, totalRamMb: 262144, freeRamMb: 262144, cpus: 64 }),
    resourceRoom: (_h: string, held: number) => ({ cap: 1, left: free ? Math.max(0, 1 - held) : 0, slots: free ? 1 : 0 }),
    accountPin: () => ({ account: null, why: 'synthetic', brain: { route: `synthetic-${++n}`, payer: `payer-${n}` } }), launch: () => ({ ok: true, detail: 'synthetic' }), mergedOnMain: () => false } as unknown as ConductorPorts;
  const deps = { dir, runId: 'own', now, ports, policy: { ...policy, placement: { ...policy.placement, hostBatchesMax: 1, hostCoresPerBatch: 1 }, yield: { ...policy.yield, explorationShare: 0, subagentShare: 0 } } } as ConductorDeps;
  nodePlace(deps);
  return readLedger(deps).goals;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OWN-REPAIR-FIRST',
  title: 'A repair the owner orders in the own chat goes first, two at most, and the chat and the phone say how it goes',
  async run(ctx) {
    const root = ctx.universeRoot, repo = join(root, 'source'), dir = appFixesDir(root);
    const fail = (reason: string, diff: unknown) => ({ ok: false as const, reason, diff: JSON.stringify(diff) });
    for (const file of ['apps/ios/SCREENS.md', 'src/one.ts', 'src/two.ts', 'src/three.ts']) { mkdirSync(join(repo, file, '..'), { recursive: true }); writeFileSync(join(repo, file), 'x\n'); }
    runGitCommand(repo, ['init', '-q']); runGitCommand(repo, ['add', '-A', '-f']);

    // The mark comes only from a yes in the own chat: without it nothing is written.
    const order = (file: string) => dispatchAppFix({ cause: '안내가 딱딱해요', after: '안내가 부드러워요', files: [file], sure: true }, 'chat-own', { repo: () => repo, dir, ask: async () => ({ runId: `run-HIS-${file.slice(4, -3).toUpperCase()}` }) });
    await order('src/one.ts');
    const goals = (busy: number, his: readonly string[]): Record<string, GoalRow> => Object.fromEntries([
      ...Array.from({ length: busy }, (_, i) => row(`RUNS-${i}`, 'placed', '2026-12-29T17:00:00.000Z')),
      ...Array.from({ length: 30 }, (_, i) => row(`SEAT-${i}`, 'verified', '2026-12-29T17:30:00.000Z', { correlation: 'app-fix-1' })),
      ...his.map((id, i) => row(id, 'verified', `2026-12-29T18:1${i}:00.000Z`))].map(g => [g.id, g]));
    const placed = (l: Record<string, GoalRow>, name: string): string[] => Object.values(l).filter(g => g.status === 'placed' && g.id.startsWith(name)).map(g => g.id).sort();
    const ALL = ['HIS-ONE', 'HIS-TWO', 'HIS-THREE'];
    const unmarked = round(join(root), goals(0, ['HIS-ONE']), 2);
    if (placed(unmarked, 'HIS').length) return fail('a request nobody ordered in the own chat went first', placed(unmarked, 'HIS'));

    for (const file of ['src/one.ts', 'src/two.ts', 'src/three.ts']) await saidYesTo.run('app_fix', () => order(file));
    // Every server is full: nothing starts, nothing is pushed out, each repair knows its place.
    const full = round(root, goals(4, ALL), 0), at = (id: string) => askedState(join(root, 'loop-agents', 'fleet-conductor'), `run-${id}`, 'work');
    const lines = ALL.map(id => at(id)?.line);
    ctx.recorder.event('own-repair', { lines, runs: placed(full, 'RUNS').length });
    if (placed(full, 'HIS').length || placed(full, 'RUNS').length !== 4 || JSON.stringify(lines) !== '[1,2,3]') return fail('the place in the line is wrong', { lines, full: placed(full, '') });
    // Three places: two are his, the third repair waits its turn and a seat's request goes.
    const three = round(root, full, 3);
    if (placed(three, 'HIS').join() !== 'HIS-ONE,HIS-TWO' || placed(three, 'SEAT').length !== 1 || placed(three, 'RUNS').length !== 4) return fail('not two repairs first', placed(three, ''));
    if (at('HIS-ONE')?.line !== undefined) return fail('a repair at work still has a place in the line', at('HIS-ONE'));
    // While two are at work the third gets no front place.
    const next = round(root, three, 1);
    if (placed(next, 'HIS').length !== 2 || placed(next, 'RUNS').length !== 4) return fail('more than two at once', placed(next, ''));

    const said: string[] = [], night = Date.parse('2026-12-29T18:20:00.000Z'); // 03:20 where the phone is
    return withTrialDoor(root, async trial => {
      trial.door.ledger.saveSettings({ ...trial.door.settings(), quiet: { on: true, from: '23:00', to: '08:00' }, phoneZone: 'Asia/Seoul' });
      const news = (state: Partial<FixState>) => tellFixes(async fix => fix.n === 1 ? { status: 'verified', pr: null, landed: false, installed: false, ...state } : null, (_chat, text) => { said.push(text); }, dir, repairInstalled, () => +now);
      for (const state of [{ line: 1 }, { line: 1 }, { status: 'placed' }, { status: 'placed' }, { status: 'done', pr: 7, landed: true }, { status: 'done', pr: 7, landed: true, installed: true }, { status: 'done', pr: 7, landed: true, installed: true }]) await news(state);
      await trial.pass(); await trial.pass(60_000);
      const atNight = trial.sent.length;
      await trial.pass(5 * 3_600_000); await trial.pass(60_000);
      ctx.recorder.event('own-repair-told', { said, atNight, morning: trial.sent.length });
      const words = [/^고침 1번은 자리를 기다리는 중이에요\. 지금 1번째예요\./u, /^고침 1번을 고치기 시작했어요/u, /코드에 들어갔어요/u, /설치됐어요/u];
      if (said.length !== words.length || !words.every((want, i) => want.test(said[i]!))) return fail('the chat does not say how it goes', said);
      const text = JSON.stringify(trial.sent.map(one => one.payload));
      if (atNight !== 0 || trial.sent.length !== 1 || !text.includes('맡긴 일이 끝났어요') || text.includes('딱딱')) return fail('not one silent notice of a finished task', { atNight, sent: trial.sent });
      return { ok: true as const };
    }, { start: night });
  },
}];
