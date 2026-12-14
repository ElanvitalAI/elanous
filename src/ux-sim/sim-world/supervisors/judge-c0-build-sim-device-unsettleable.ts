import { join } from 'node:path';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import { notSignedFingerprint } from '../../../kit/requirement-judge/binding-fingerprint.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { parseGoalContract } from '../../../kit/goal-contract/index.js';
import { contractUnregisteredScenes } from '../../../kit/requirement-judge/contract-evidence.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { addItem, listChecklist, setItem } from '../../../release-loop/checklist.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-C0-BUILD-SIM-DEVICE-UNSETTLEABLE',
  title: 'A registered device clears C0 in the judge lane',
  async run(ctx) {
    const id = ctx.scenarioId;
    const test = { kind: 'test', ref: 'change.test.ts', status: 'exists' } as const;
    const command = `bun test ${test.ref}`;
    const result = parseGoalContract({
      contract: 'goal-contract@1', sim: { device: 'ops', status: 'new' },
      core: [{ id: 'C1', claim: 'Exercise the PR change', security4: 'none', proof: test }],
      edges: [{ id: 'E1', case: 'Exercise the edge', expect: 'pinned', proof: test }],
      universe: [{ id: 'U1', universe: 'test', event: 'Run the test in isolation',
        proof: { kind: 'synthetic', ref: command, status: 'exists' } }],
    });
    if ('error' in result) return { ok: false, diff: result.error };

    for (const world of ['desktop', 'op', 'ops', 'supervisors']) {
      const proof = { kind: 'sim', ref: `${world}/BUILD-SIM-DEVICE`, status: 'exists' } as const;
      const ordinary = { ...result.value, core: [{ ...result.value.core[0]!, id: 'C1', proof }] };
      const unregistered = contractUnregisteredScenes(ordinary);
      if (unregistered.length) return { ok: false, diff: `World registration lost: ${unregistered.join(', ')}` };
    }

    // the judge: a «no merged PR» binding verdict records once per change, whichever foreign PRs this tick's facts loaded
    const binding = (why: string) => ({ kind: 'missing' as const, why, missing: [`merged PR declaring «칸: ${id}»`] });
    const w1 = `no merged PR of ${id} — #${ctx.seed + 1} declares a cell of another release · #${ctx.seed + 2} declares a cell of another release`;
    const w2 = `no merged PR of ${id} — #${ctx.seed + 2} declares a cell of another release`;
    if (notSignedFingerprint(id, binding(w1), w1) !== notSignedFingerprint(id, binding(w2), w2)) return { ok: false, diff: 'not-signed fingerprint flaps with the PR list' };

    const pr = ctx.seed;
    const head = 'a'.repeat(40);
    const now = new Date();
    const facts = new Map<number, PrFacts>([[pr, {
      pr, merged: true, landedHead: head, files: [test.ref], securityFindings: [],
      reviewCoreClear: true, securityClear: true,
      binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
      receipt: { head, dir: `PREGATE-GREEN/${pr}-${head.slice(0, 12)}-sim`, focusedFiles: 1,
        focused: { pass: 1, fail: 0 }, focusedExit: 0, focusedList: [test.ref], grade: 'L2' },
    }]]);
    let cell: CellIn = { id, title: id, status: 'yellow', owner: 'SIM-H', contract: result.value,
      evidence: `pull/${pr} merged\nE4 test 층 — runId ${id} · 칸 ${id} · 명령: ${command} · rc 0` };
    const ports: ButlerPorts = {
      memory: fileMemory(join(ctx.universeRoot, 'judge-c0')), merged: new Set([pr]),
      readCell: () => cell, freshFacts: () => facts, simSummaries: () => [],
      // the verify node reads the ledger back: green, written by the butler
      sign: (_id, evidence) => { cell = { ...cell, status: 'green', evidence, updatedBy: 'JUDGE-BUTLER' } as CellIn; },
      expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
    };
    const tick = await runTick({ now, version: null, cells: [cell], prFacts: facts, holds: [], blocks: [], hands: [] }, ports);
    if (cell.status !== 'green' || !tick.signed.includes(id) || tick.signRefused.length) return { ok: false, diff: JSON.stringify(tick) };
    // the door → the ledger → the judge (isolated config dir): a cell added through the REAL store door with sim {ops, new} is stored
    // with C0 settled (sim exists · proof exists), and the butler signs it from the ledger it reads back (verify node: green by the butler)
    const prevDir = getElanousConfigDirOverride();
    setElanousConfigDir(join(ctx.universeRoot, 'judge-c0-ledger'), 'programmatic');
    try {
      const V = '9.13.0'; const doorId = `${id}-DOOR`;
      const real = { kind: 'test', ref: 'src/kit/requirement-judge/judge-c0-device-door.test.ts', status: 'exists' } as const;
      const realCmd = `bun test ${real.ref}`;
      addItem(V, { id: doorId, title: doorId, dispatchKind: 'code', origin: { by: 'hand', via: 'cli' }, doneProof: { universe: 'test', command: realCmd },
        contract: { contract: 'goal-contract@1', goal: doorId, sim: { device: 'ops', status: 'new' },
          core: [{ id: 'C1', claim: 'Exercise the PR change', security4: 'none', proof: real }],
          edges: [{ id: 'E1', case: 'Exercise the edge', expect: 'pinned', proof: real }],
          universe: [{ id: 'U1', universe: 'test', event: 'Run the test in isolation', proof: { kind: 'synthetic', ref: realCmd, status: 'exists' } }] } as never });
      const ledger = (): CellIn | null => (listChecklist(V).items.find(x => x.id === doorId) as unknown as CellIn | undefined) ?? null;
      const stored = ledger();
      if (stored?.contract?.sim?.status !== 'exists' || stored.contract.core.find(r => r.id === 'C0')?.proof.status !== 'exists') {
        return { ok: false, diff: `door stored C0 on an existing device as unbuilt: ${JSON.stringify(stored?.contract?.sim)}` };
      }
      const pr2 = pr + 1000;
      setItem(V, doorId, { evidence: `pull/${pr2} merged\nE4 test 층 — runId ${doorId} · 칸 ${doorId} · 명령: ${realCmd} · rc 0` }, 'OP');
      const doorFacts = new Map<number, PrFacts>([[pr2, { ...facts.get(pr)!, pr: pr2, files: [real.ref],
        binding: { declared: [doorId], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
        receipt: { ...facts.get(pr)!.receipt!, dir: `PREGATE-GREEN/${pr2}-${head.slice(0, 12)}-sim`, focusedList: [real.ref] } }]]);
      const doorPorts: ButlerPorts = { ...ports, memory: fileMemory(join(ctx.universeRoot, 'judge-c0-door')), merged: new Set([pr2]),
        readCell: () => ledger(), freshFacts: () => doorFacts,
        sign: (cid, evidence) => { setItem(V, cid, { status: 'green', evidence }, 'JUDGE-BUTLER'); } };
      const doorTick = await runTick({ now, version: null, cells: [ledger()!], prFacts: doorFacts, holds: [], blocks: [], hands: [] }, doorPorts);
      if (ledger()?.status !== 'green' || !doorTick.signed.includes(doorId) || doorTick.signRefused.length) {
        return { ok: false, diff: `door-written C0: ledger ${ledger()?.status} · ${JSON.stringify({ signed: doorTick.signed, refused: doorTick.signRefused, notSigned: doorTick.notSigned })}` };
      }
    } finally {
      resetElanousConfigDir();
      if (prevDir) setElanousConfigDir(prevDir, 'programmatic');
    }
    ctx.recorder.event('contract-c0-signed', { cell: id, device: result.value.sim?.device, pr });
    return { ok: true };
  },
}];
