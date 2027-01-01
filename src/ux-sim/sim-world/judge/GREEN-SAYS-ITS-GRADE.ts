import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { writeDeviceReceipt } from '../../../kit/requirement-judge/live-proof.js';
import { signatureGrade } from '../../../kit/requirement-judge/evidence-grade.js';
import { sceneModule } from '../../../kit/requirement-judge/sim-evidence-scenes.js';
import { type } from '../green-grid/green-cli-hand.js';
import type { Checklist, ChecklistAddInput, ChecklistItem } from '../../../release-loop/checklist.js';
import { ensureLiveDebt } from '../../../release-loop/sim-forward-hole.js';
import { quotingReader } from './SCENE-READ-WHERE-IT-STANDS.js';
import type { SimWorldScenario } from '../types.js';

const ID = 'GREEN-SAYS-ITS-GRADE', SCENE = 'SETTLED-FORMULA-ONE', REF = `supervisors/${SCENE}`;
const proof = { kind: 'sim', ref: REF, status: 'exists' } as const;
const head = 'a'.repeat(40), pr = 901;
const contract = (security4: GoalContract['core'][number]['security4'] = 'none'): GoalContract => ({
  contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
  core: [{ id: 'C1', claim: 'The result is bound to the head', security4, proof }],
  edges: [{ id: 'E1', case: 'A different head', expect: 'pinned', proof }],
  universe: [{ id: 'U1', universe: 'test', event: 'Load the review ledger', proof }],
  live_proof: [{ kind: 'server', what: 'server boundary' }, { kind: 'windows', what: 'windows boundary' }],
});

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: ID, title: 'A green says how real its evidence is', async run(ctx) {
  const root = join(ctx.universeRoot, 'green-grade'); mkdirSync(root, { recursive: true });
  const before = process.env.ELANOUS_SEAT_STATE; process.env.ELANOUS_SEAT_STATE = root;
  const failures: string[] = [];
  const want = (label: string, got: unknown, expected: unknown) => { if (JSON.stringify(got) !== JSON.stringify(expected)) failures.push(`${label}: got ${JSON.stringify(got)}, expected ${JSON.stringify(expected)}`); };
  try {
    const source = readFileSync(join(process.cwd(), sceneModule('supervisors', SCENE)!), 'utf8');
    const summaries = [1, 2, 3, 4, 5].map(seed => ({ runId: `${pr}-${head.slice(0, 12)}-s${seed}-${SCENE}`, summary: { scenarios: (['legacy', 'graph'] as const).map(engine => ({ world: 'supervisors', scenario: SCENE, engine, seed, expected: 'green' as const, actual: 'pass' as const, verdict: 'pass' as const, diffFirstLine: null, observedReason: null, dir: 'd', wallMs: 1 })) } }));
    const fixture = (id: string, sec: GoalContract['core'][number]['security4'] = 'none', reject = false, threeRuns = false) => {
      const dir = join(root, id); mkdirSync(dir, { recursive: true });
      let cell: CellIn = { id, title: `${id} 핵심 경계: server`, status: 'yellow', owner: 'OP', contract: threeRuns ? { ...contract(sec), live_proof: [{ kind: 'server', what: '3 consecutive runs' }, { kind: 'windows', what: 'windows boundary' }] } : contract(sec),
        evidence: `#${pr}\nE4 test 층 — runId ${id} · 칸 ${id} · 명령: bun test src/kit/requirement-judge/contract-review.test.ts · rc 0` };
      const fact = { pr, merged: true, landedHead: head, files: ['src/kit/requirement-judge/contract-evidence.ts'], securityFindings: [],
        binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, reviewCoreClear: true, securityClear: true,
        receipt: { head, dir, focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0, focusedList: ['src/kit/requirement-judge/contract-evidence.ts'], grade: 'L2' } } as PrFacts;
      const facts = new Map([[pr, fact]]), debts = new Map<string, ChecklistAddInput>();
      const ports: ButlerPorts = { memory: fileMemory(dir), merged: new Set([pr]), freshFacts: () => facts, readCell: () => cell,
        sign(_id, evidence, _expected, by, commit) { commit(() => { cell = { ...cell, status: 'green', evidence, updatedBy: by.decidedBy }; }); },
        ensureLiveDebt(input) {
          const board = (): Checklist => ({ version: '9.9.9', released: '9.9.8', dev: '9.9.9', history: [], items: [...debts.values()].map(row => ({ ...row, status: 'yellow', updatedAt: '', updatedBy: 'sim' } as ChecklistItem)) });
          ensureLiveDebt('9.9.9', input, { list: board, addItem(_version, row) { if (reject) throw new Error('registration unavailable'); debts.set(row.id, row); return board(); } });
        },
        appendGrade(_cell, line) { cell = { ...cell, evidence: `${cell.evidence}\n${line}` }; },
        expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
        simSourceAt: () => source, simSummaries: () => summaries, doorHoldMs: 0, judgeCriterion: quotingReader };
      let round = 0;
      const tick = async () => runTick({ now: new Date(Date.UTC(2026, 11, 24 + round++, 9)), version: '9.9.9', cells: [cell], prFacts: facts, holds: [], blocks: [], hands: [] }, ports);
      const receipt = (kind: 'server' | 'windows', passed = true, tagged = true, hour = kind === 'server' ? 1 : 2) => {
        const path = join(dir, `${kind}-${passed}.log`); writeFileSync(path, `${id} ${kind} ${passed} ${hour}`);
        const line = writeDeviceReceipt({ cell: id, kind, device: `${kind}-test`, build: 'build1', passed, log: path, at: new Date(`2026-12-25T0${hour}:00:00Z`) });
        return tagged ? line.replace(/provenance: .+$/u, 'provenance: test/real') : line.split('\n')[0]!;
      };
      return { get cell() { return cell; }, debts, tick, receipt, append(line: string) { cell = { ...cell, evidence: `${cell.evidence}\n${line}` }; } };
    };
    const synthetic = fixture('GRADE-SIM');
    const first = await synthetic.tick(); await synthetic.tick(); await synthetic.tick();
    want('synthetic proof signs', [synthetic.cell.status, signatureGrade(synthetic.cell.evidence ?? ''), synthetic.debts.size], ['green', 'sim', 1]);
    want('follow-up identifies the source', synthetic.debts.get('GRADE-SIM-LIVE')?.predecessors, ['GRADE-SIM']);
    if (synthetic.cell.status !== 'green') failures.push(`synthetic refusal ${JSON.stringify({ refused: first.signRefused, waiting: first.notSigned })}`);
    synthetic.append(synthetic.receipt('server')); await synthetic.tick();
    want('real essential boundary lifts green', signatureGrade(synthetic.cell.evidence ?? ''), 'hybrid');
    synthetic.append(synthetic.receipt('windows')); await synthetic.tick();
    want('all boundaries real lift green', signatureGrade(synthetic.cell.evidence ?? ''), 'real');
    const shortRun = fixture('GRADE-SHORT', 'none', false, true); shortRun.append(shortRun.receipt('server')); await shortRun.tick();
    want('an unmet run count does not promote its boundary', [shortRun.cell.status, signatureGrade(shortRun.cell.evidence ?? ''), shortRun.debts.size], ['green', 'sim', 1]);
    const partialTags = fixture('GRADE-PARTIAL-TAGS', 'none', false, true);
    partialTags.append(partialTags.receipt('server', true, true, 1)); partialTags.append(partialTags.receipt('server', true, false, 3)); partialTags.append(partialTags.receipt('server', true, false, 4)); await partialTags.tick();
    want('unprovenance runs do not complete the real run count', [signatureGrade(partialTags.cell.evidence ?? ''), partialTags.debts.size], ['sim', 1]);
    const hybrid = fixture('GRADE-HYBRID'); hybrid.append(hybrid.receipt('server')); await hybrid.tick();
    want('hybrid at signing', [hybrid.cell.status, signatureGrade(hybrid.cell.evidence ?? '')], ['green', 'hybrid']);
    const real = fixture('GRADE-REAL'); real.append(real.receipt('server')); real.append(real.receipt('windows')); await real.tick();
    want('real at signing', [real.cell.status, signatureGrade(real.cell.evidence ?? '')], ['green', 'real']);
    for (const sec of ['secret', 'authz', 'exec-approval', 'data-loss'] as const) {
      const f = fixture(`GRADE-${sec.toUpperCase()}`, sec); const result = await f.tick();
      want(`${sec} waits`, [f.cell.status, f.debts.size], ['yellow', 0]);
      want(`${sec} waits for a held proof and DIRECTOR's reading`, result.signRefused.some(row => row.cell === f.cell.id && row.why.includes('is signed only by a held scene proof')), true);
    }
    const failed = fixture('GRADE-FAILED'); failed.append(failed.receipt('server', false)); const failedResult = await failed.tick();
    want('failed real proof waits', [failed.cell.status, failed.debts.size], ['yellow', 0]);
    want('failure reason is reported', failedResult.notSigned.some(row => row.why.includes('실제 증명 실패')), true);
    const untagged = fixture('GRADE-UNTAGGED'); untagged.append(untagged.receipt('server', true, false)); await untagged.tick();
    want('untagged proof is not real', signatureGrade(untagged.cell.evidence ?? ''), 'sim');
    const allUntagged = fixture('GRADE-ALL-UNTAGGED'); allUntagged.append(allUntagged.receipt('server', true, false)); allUntagged.append(allUntagged.receipt('windows', true, false)); await allUntagged.tick();
    want('untagged receipts leave live debt', [signatureGrade(allUntagged.cell.evidence ?? ''), allUntagged.debts.size], ['sim', 1]);
    const sensitiveUntagged = fixture('GRADE-SECRET-UNTAGGED', 'secret'); sensitiveUntagged.append(sensitiveUntagged.receipt('server', true, false)); sensitiveUntagged.append(sensitiveUntagged.receipt('windows', true, false));
    const noProvenance = await sensitiveUntagged.tick();
    want('real receipts alone do not sign a sensitive cell', [sensitiveUntagged.cell.status, noProvenance.signed.length, noProvenance.signRefused.some(row => row.why.includes('is signed only by a held scene proof'))], ['yellow', 0, true]);
    const refused = fixture('GRADE-REJECTED', 'none', true), refusal = await refused.tick();
    want('registration failure keeps yellow', refused.cell.status, 'yellow');
    want('registration failure is explained', [...refusal.signRefused, ...refusal.notSigned].some(r => /등록 실패/u.test(r.why)), true);
    const cells = () => [synthetic.cell, hybrid.cell, { status: 'green', evidence: '🟢 판정 집사 서명 old · grade=hybrid · mix: server=real' }]
      .map(cell => ({ status: cell.status === 'green' ? 'green' as const : 'yellow' as const, evidence: cell.evidence }));
    const deps = { history: () => [], cells, now: () => Date.now(), stampRoot: root };
    const json = await type(root, ['status', '--json'], deps), status = JSON.parse(json.said) as { grades: unknown };
    want('status JSON counts old signatures unknown', status.grades, { sim: 0, hybrid: 1, real: 1, unknown: 1 });
    const text = await type(root, ['status'], deps);
    want('status text includes counts', /hybrid 1.*real 1.*grade unknown 1/u.test(text.said), true);
    ctx.recorder.event('judge.evidence-grade', { failures, grade: signatureGrade(synthetic.cell.evidence ?? ''), debt: synthetic.debts.size });
    return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
  } finally { if (before === undefined) delete process.env.ELANOUS_SEAT_STATE; else process.env.ELANOUS_SEAT_STATE = before; }
} }];
