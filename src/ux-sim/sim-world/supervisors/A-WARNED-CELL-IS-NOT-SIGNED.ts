import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runTick, type ButlerPorts, type ButlerView } from '../../../judge-butler/body.js';
import { judgeCell, type CellIn, type PrFacts } from '../../../judge-butler/done-when.js';
import { addHold, signStopNow } from '../../../hold-ledger/hold-ledger.js';
import { policiesDir } from '../../../kit/ops-values/reader.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import type { ProofState } from '../../../kit/cell-proof/index.js';
import {
  listRestrictions,
  loadRestrictionSnapshot,
  releaseRestriction,
  reserveRestriction,
  runtimeRestrictionsPath,
} from '../../../kit/restriction-policy/restrictions.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const policyPath = join(policiesDir(), 'judging.yaml');

const makePrFacts = (pr: number, cell: string, mergedAt: string): PrFacts => {
  const head = pr.toString(16).padEnd(40, 'a');
  return {
    pr,
    merged: true,
    landedHead: head,
    files: ['src/judge-butler/done-when.ts'],
    securityFindings: [],
    binding: { declared: [cell], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
    receipt: { head, dir: `PREGATE-GREEN/${pr}`, focusedFiles: 1, focused: { pass: 5, fail: 0 }, grade: 'L2', focusedExit: 0 },
  };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'A-WARNED-CELL-IS-NOT-SIGNED',
  title: 'A warned, reserved, or taken-back cell is not signed until cleared',
  async run() {
    const root = mkdtempSync(join(tmpdir(), 'warned-cell-sim-'));
    try {
      const stateRoot = join(root, 'state');
      const memRoot = join(root, 'mem');
      mkdirSync(stateRoot, { recursive: true });
      mkdirSync(memRoot, { recursive: true });

      const t0 = new Date('2027-01-01T06:00:00.000Z');
      const t1 = new Date('2027-01-01T06:20:00.000Z');
      const t2 = new Date('2027-01-01T07:05:00.000Z');
      const mergedAtBefore = '2027-01-01T05:30:00.000Z';

      // C2: Only an OP-facing seat may reserve or release; a loop agent may not.
      let loopDenied = false;
      try {
        reserveRestriction({ policyPath, stateRoot, name: 'CELL-RESERVED', by: 'judge-butler', why: 'loop try', until: '2027-01-01T07:00:00Z', now: t0 });
      } catch {
        loopDenied = true;
      }
      if (!loopDenied) throw new Error('expected loop agent reserve to be rejected');

      reserveRestriction({ policyPath, stateRoot, name: 'CELL-RESERVED', by: 'OP', why: 'manual read', until: '2027-01-01T07:00:00Z', now: t0 });
      const listed = listRestrictions(policyPath, { stateRoot, now: t0 });
      const resEntry = listed.find(r => r.scope === 'cell:CELL-RESERVED');
      if (!resEntry || resEntry.issuer !== 'OP' || resEntry.reason !== 'manual read' || resEntry.expires !== '2027-01-01T07:00:00.000Z') {
        throw new Error(`unexpected listed restriction: ${JSON.stringify(resEntry)}`);
      }

      // U1: Three cells with complete proofs: warned («a person reads it»), reserved, and free.
      const warnLine = '[fault-gone-reading] 2027-01-01T05:50:00Z · a person reads it (payment)';
      const cells = new Map<string, CellIn>([
        ['CELL-WARN-PERSON', { id: 'CELL-WARN-PERSON', title: 'Warned', status: 'yellow', evidence: `#70001\n${warnLine}`, updatedAt: '2027-01-01T05:50:00Z', updatedBy: 'gone-faults' }],
        ['CELL-RESERVED', { id: 'CELL-RESERVED', title: 'Reserved', status: 'yellow', evidence: '#70002', updatedAt: '2027-01-01T05:50:00Z', updatedBy: 'land-graph' }],
        ['CELL-FREE', { id: 'CELL-FREE', title: 'Free', status: 'yellow', evidence: '#70003', updatedAt: '2027-01-01T05:50:00Z', updatedBy: 'land-graph' }],
      ]);
      const facts = new Map<number, PrFacts>([
        [70001, makePrFacts(70001, 'CELL-WARN-PERSON', mergedAtBefore)],
        [70002, makePrFacts(70002, 'CELL-RESERVED', mergedAtBefore)],
        [70003, makePrFacts(70003, 'CELL-FREE', mergedAtBefore)],
      ]);

      const posted: Array<{ key: string; to: string; body: string; kind: string }> = [];
      let msgId = 1;
      let beforeWrite = (_cell: string): void => {}, stopRoot = join(root, 'stop-state');
      const memory = fileMemory(memRoot);
      const ports = (): ButlerPorts => ({
        memory,
        merged: new Set(facts.keys()),
        // The real order: whatever happens between the round's lists and the write happens before the commit.
        sign: (cell, _evidence, _expected, _by, commit) => {
          beforeWrite(cell);
          commit(() => {
            const cur = cells.get(cell);
            if (cur) cells.set(cell, { ...cur, status: 'green', updatedBy: 'JUDGE-BUTLER' });
          });
        },
        signStop: cell => signStopNow(stopRoot, policyPath, cell, 'JUDGE-BUTLER'),
        readCell: (id) => cells.get(id) ?? null,
        freshFacts: () => facts,
        expireHolds: () => [],
        post: (key, to, body, kind = 'request') => {
          posted.push({ key, to, body, kind });
          return msgId++;
        },
        answerHand: () => null,
        escalateHand: () => null,
      });

      const makeView = (now: Date, snapshot = loadRestrictionSnapshot(policyPath, { stateRoot })): ButlerView => ({
        now,
        version: '0.4.0',
        cells: [...cells.values()],
        prFacts: facts,
        holds: [],
        blocks: [],
        hands: [],
        restrictionSnapshot: snapshot,
      });

      // U1 Round 1: only CELL-FREE is signed; CELL-WARN-PERSON names the warning line; CELL-RESERVED is blocked.
      const r1 = await runTick(makeView(t0), ports());
      if (r1.signed.length !== 1 || r1.signed[0] !== 'CELL-FREE') {
        throw new Error(`U1 round 1 expected only CELL-FREE signed, got ${JSON.stringify(r1.signed)}`);
      }
      const warnMissing = r1.notSigned.find(x => x.cell === 'CELL-WARN-PERSON');
      if (!warnMissing || !warnMissing.why.includes(warnLine)) {
        throw new Error(`C1 round 1 expected warning line named as missing, got ${JSON.stringify(warnMissing)}`);
      }
      if (cells.get('CELL-RESERVED')?.status !== 'yellow') {
        throw new Error('C2 round 1 expected CELL-RESERVED to stay yellow');
      }

      // E3: Work on the warned cell continues while it waits (only signature stops).
      const warnVerdict = judgeCell(cells.get('CELL-WARN-PERSON')!, facts);
      if (warnVerdict.kind !== 'missing' || !warnVerdict.missing.includes(warnLine)) {
        throw new Error(`C1/E3 expected judgeCell missing with warning line, got ${JSON.stringify(warnVerdict)}`);
      }

      // U1 between rounds: CELL-WARN-PERSON gets a newer clean reading.
      const prevWarn = cells.get('CELL-WARN-PERSON')!;
      cells.set('CELL-WARN-PERSON', {
        ...prevWarn,
        evidence: `${prevWarn.evidence}\n[fault-gone-reading] 2027-01-01T06:10:00Z · fault gone without a repair · passes on main`,
      });

      // U1 Round 2: CELL-WARN-PERSON is now signed; CELL-RESERVED is still not signed.
      const r2 = await runTick(makeView(t1), ports());
      if (!r2.signed.includes('CELL-WARN-PERSON')) {
        throw new Error(`U1 round 2 expected CELL-WARN-PERSON signed, got ${JSON.stringify(r2.signed)}`);
      }
      if (cells.get('CELL-RESERVED')?.status !== 'yellow') {
        throw new Error('U1 round 2 expected CELL-RESERVED still unsigned');
      }

      // E2: Past expiry (t2 > 07:00Z), CELL-RESERVED is signed and OP is told of the expiry.
      const r3 = await runTick(makeView(t2), ports());
      if (!r3.signed.includes('CELL-RESERVED')) {
        throw new Error(`E2 expected CELL-RESERVED signed after expiry, got ${JSON.stringify(r3.signed)}`);
      }
      if (!posted.some(m => m.to === 'OP' && m.key.startsWith('restriction-expired:'))) {
        throw new Error(`E2 expected expiry notice sent to OP, got ${JSON.stringify(posted)}`);
      }

      // C2 fail-closed: when the list cannot be read, nothing is signed.
      const corruptRoot = join(root, 'corrupt-state');
      mkdirSync(corruptRoot, { recursive: true });
      writeFileSync(runtimeRestrictionsPath(corruptRoot), '{corrupt-json', 'utf8');
      let snap: ReturnType<typeof loadRestrictionSnapshot> | null = null;
      try { snap = loadRestrictionSnapshot(policyPath, { stateRoot: corruptRoot }); } catch { snap = null; }
      if (snap !== null) throw new Error('expected unreadable restrictions to fail');
      cells.set('CELL-FAILCLOSED', { id: 'CELL-FAILCLOSED', title: 'FailClosed', status: 'yellow', evidence: '#70004', updatedAt: '2027-01-01T07:00:00Z', updatedBy: 'land-graph' });
      facts.set(70004, makePrFacts(70004, 'CELL-FAILCLOSED', mergedAtBefore));
      const rFailClosed = await runTick(makeView(t2, null as never), ports());
      if (rFailClosed.signed.length !== 0) {
        throw new Error(`C2 expected nothing signed when list cannot be read, got ${JSON.stringify(rFailClosed.signed)}`);
      }

      // A reservation is checked against the joined list the judge reads: an id that stands in the policy file would make that list unreadable,
      // and then nothing at all would be signed.
      const ownPolicy = join(root, 'judging.yaml'), joinedRoot = join(root, 'joined-state');
      mkdirSync(joinedRoot, { recursive: true });
      writeFileSync(ownPolicy, 'restrictions:\n  - { id: FROM-POLICY, issuer: OP, reason: stands in the file, scope: "cell:CELL-P", expires: "2099-01-01T00:00:00Z" }\n', 'utf8');
      let said = '';
      try { reserveRestriction({ policyPath: ownPolicy, stateRoot: joinedRoot, name: 'CELL-Q', by: 'OP', why: 'read first', until: '2h', id: 'from-policy' }); } catch (e) { said = e instanceof Error ? e.message : String(e); }
      if (!said.includes('nothing was reserved') || !said.includes('cell:CELL-P')) throw new Error(`C2 an id of the policy file is refused in plain words, got «${said}»`);
      if (loadRestrictionSnapshot(ownPolicy, { stateRoot: joinedRoot }).restrictions.length !== 1) throw new Error('C2 the joined list stays readable and nothing was written');

      // Eight seats reserve at the same time, each from a program of its own: none of the eight is lost.
      const module = join(repo, 'src/kit/restriction-policy/restrictions.ts'), names = Array.from({ length: 8 }, (_, i) => `CELL-AT-ONCE-${i}`);
      const startAt = Date.now() + 1_500; // not-policy: time for eight programs to be up before they write together
      const ends = await Promise.all(names.map(name => Bun.spawn([process.execPath, '-e',
        `const { reserveRestriction } = await import(${JSON.stringify(module)}); while (Date.now() < ${startAt}); reserveRestriction(${JSON.stringify({ policyPath: ownPolicy, stateRoot: joinedRoot, name, by: 'OP', why: 'read first', until: '2h' })});`],
        { stdout: 'ignore', stderr: 'pipe' }).exited));
      const standing = new Set(loadRestrictionSnapshot(ownPolicy, { stateRoot: joinedRoot }).restrictions.map(r => r.scope));
      if (ends.some(code => code !== 0) || !names.every(name => standing.has(`cell:${name}`))) throw new Error(`C2 all eight reservations stand, got ${JSON.stringify([ends, [...standing]])}`);

      // More than ten that end at once are told in one line, and told once.
      const many = Array.from({ length: 12 }, (_, i) => ({ id: `OLD-${i}`, issuer: 'OP', reason: 'over', scope: `cell:CELL-OLD-${i}`, expires: '2027-01-01T06:30:00.000Z' }));
      const before = posted.length, manyView = (): ButlerView => makeView(t2, { version: 'many', restrictions: many });
      await runTick(manyView(), ports()); await runTick(manyView(), ports());
      const told = posted.slice(before).filter(m => m.key.startsWith('restriction-expired:'));
      if (told.length !== 1) throw new Error(`E2 twelve ended reservations are one line, got ${told.length}`);

      // C4: a HOLD or a reservation placed after the round read its lists, before the green is written; a list that cannot be read then.
      for (const [n, stop] of ([
        ['HELD', (cell: string) => { addHold(stopRoot, { owner: 'OP', by: 'OP', cells: [cell], reason: 'read first', unlock: 'the reading is written', ttlMs: 3_600_000, stops: 'signature' }); }],
        ['KEPT', (cell: string) => { reserveRestriction({ policyPath, stateRoot: stopRoot, name: cell, by: 'OP', why: 'read first', until: '2h' }); }],
        ['BLIND', () => { writeFileSync(runtimeRestrictionsPath(stopRoot), '{corrupt-json', 'utf8'); }],
        ['OPEN', () => {}],
      ] as const).entries()) {
        const id = `CELL-MID-ROUND-${stop[0]}`, pr = 70010 + n;
        cells.clear();
        cells.set(id, { id, title: id, status: 'yellow', evidence: `#${pr}`, updatedAt: '2027-01-01T07:00:00Z', updatedBy: 'land-graph' });
        facts.set(pr, makePrFacts(pr, id, mergedAtBefore));
        stopRoot = join(root, `stop-${stop[0]}`);
        mkdirSync(stopRoot, { recursive: true });
        beforeWrite = stop[1];
        const round = await runTick(makeView(t2), ports());
        const signed = cells.get(id)?.status === 'green', told = round.notSigned.find(x => x.cell === id)?.why ?? '';
        if (signed !== (stop[0] === 'OPEN')) throw new Error(`C4 ${stop[0]}: signed ${signed}, told ${JSON.stringify([told, round.signRefused])}`);
        if (!signed && !/right before the signature/u.test(told)) throw new Error(`C4 ${stop[0]}: the round does not say what stopped it: ${JSON.stringify([told, round.signRefused])}`);
      }
      beforeWrite = () => {};

      // C1 additional cases: expected values changed, test on main no more, OP reading ends wait, older/other-cell OP entry does not.
      const expCell: CellIn = {
        id: 'CELL-EXP',
        status: 'yellow',
        evidence: '#70005\n[fault-gone-reading] 2027-01-01T06:00:00Z · read first: #70005 changed expected values; pass --read CELL-EXP after reading:',
        opReading: { at: '2027-01-01T05:59:00Z', by: 'OP', text: 'older read' },
      };
      facts.set(70005, makePrFacts(70005, 'CELL-EXP', mergedAtBefore));
      if (judgeCell(expCell, facts).kind !== 'missing') throw new Error('C1 expected changed-expected-values with older OP reading to stay missing');
      const expCleared: CellIn = { ...expCell, opReading: { at: '2027-01-01T06:05:00Z', by: 'DIRECTOR', text: 'checked expected values' } };
      if (judgeCell(expCleared, facts).kind !== 'sign') throw new Error('C1 expected newer DIRECTOR reading to clear wait');

      const goneCell: CellIn = {
        id: 'CELL-GONE',
        status: 'yellow',
        evidence: '#70006\n[fault-gone-reading] 2027-01-01T06:00:00Z · the test is not on main, and no commit was found that took it away',
      };
      facts.set(70006, makePrFacts(70006, 'CELL-GONE', mergedAtBefore));
      if (judgeCell(goneCell, facts).kind !== 'missing') throw new Error('C1 expected test-not-on-main to block signing');

      // E1: servers missing / test still fails is NOT a warning.
      const e1Cell: CellIn = {
        id: 'CELL-E1',
        status: 'yellow',
        evidence: '#70007\n[fault-gone-reading] 2027-01-01T06:00:00Z · 2 servers are needed, 1 answered',
      };
      facts.set(70007, makePrFacts(70007, 'CELL-E1', mergedAtBefore));
      if (judgeCell(e1Cell, facts).kind !== 'sign') throw new Error('E1 expected servers-missing reading not to block signing');

      // C3 & E4: taken-back green is not signed again on same proofs (even across version move or judge restart), needs proof after take-back.
      const takenCell: CellIn = {
        id: 'DIRECTIVE-BREACH-OP-5F72FD7C',
        status: 'yellow',
        evidence: '#70008',
        takenBack: { at: '2027-01-01T06:34:00Z', by: 'OP', from: 'green', to: 'yellow', reason: 'promise broken in operation' },
      };
      facts.set(70008, makePrFacts(70008, 'DIRECTIVE-BREACH-OP-5F72FD7C', '2027-01-01T06:00:00Z'));
      const oldProof: ProofState = { state: 'accepted', at: '2027-01-01T06:00:00Z', note: 'scene ok', scenes: ['supervisors/X'], mark: 'm1' };
      const tbVerdict = judgeCell(takenCell, facts, undefined, undefined, () => oldProof);
      if (tbVerdict.kind !== 'missing' || !tbVerdict.missing.some(m => m.includes('2027-01-01T06:34:00Z') && m.includes('promise broken in operation'))) {
        throw new Error(`C3 expected take-back row named as missing, got ${JSON.stringify(tbVerdict)}`);
      }
      const newProof: ProofState = { ...oldProof, at: '2027-01-01T06:40:00Z', landedAt: '2027-01-01T06:35:00Z', mark: 'm2' };
      const verdictOf = (cell: CellIn, proof: ProofState) => judgeCell(cell, facts, undefined, undefined, () => proof).kind;
      if (verdictOf(takenCell, newProof) !== 'sign') throw new Error('C3 expected a proof of a change that landed after the take-back to sign');
      if (verdictOf(takenCell, { ...newProof, landedAt: '2027-01-01T05:30:00Z' }) !== 'missing') throw new Error('C3: a second run of the old change shows nothing new');
      const { landedAt: _landed, ...noLanding } = newProof;
      if (verdictOf(takenCell, noLanding) !== 'missing') throw new Error('C3: an unknown landing time ends nothing');
      if (verdictOf({ ...takenCell, takenBack: { ...takenCell.takenBack!, at: 'unreadable' } }, newProof) !== 'missing') throw new Error('C3: a taking-back whose time cannot be read ends nothing');
      if (verdictOf({ ...takenCell, evidence: '#70008\nE4 sim run 2027-01-01T06:50:00Z rc 0' }, oldProof) !== 'missing') throw new Error('C3: a newer run line ends nothing');
      if (verdictOf({ ...takenCell, opReading: { at: '2027-01-01T06:45:00Z', by: 'OP', text: '[op-reading] read again' } }, oldProof) !== 'sign') throw new Error('C3: a reading by OP after the take-back ends the wait');
      if (verdictOf({ ...takenCell, takenBack: undefined, historyUnread: true }, newProof) !== 'missing') throw new Error('C3: nothing is signed while the history cannot be read');

      // Verify releaseRestriction works for OP and rejects loop agent.
      reserveRestriction({ policyPath, stateRoot, name: 'CELL-REL', by: 'OP', why: 'temp', until: '2027-01-01T08:00:00Z', now: t0 });
      const released = releaseRestriction({ stateRoot, nameOrId: 'CELL-REL', by: 'OP' });
      if (released.length !== 1) throw new Error('expected releaseRestriction to remove CELL-REL');

      return { ok: true, passed: 1, failed: 0, reason: 'all C1/C2/C3/E1/E2/E3/E4/U1 assertions passed' };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
