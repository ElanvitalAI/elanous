// Main moved, but not at the place of the landing: a proof of the last three hours signs, and the signature is measured again or taken back.
import { lend, readLoans, settleLoans } from '../../../kit/cell-proof/unmeasured.js';
import type { SimWorldScenario } from '../types.js';
import { KEEPER, withSceneProofs } from './GREEN-BY-SCENE-PROOF.js';

export const run = withSceneProofs(async ({ green, yellow, example, want, ran, at: { main, elsewhere, otherFunction, sameFunction, textGone, helper, shared, sceneMoved, noFunction, born } }) => {
  const hour = (n: number): string => new Date(born + n * 3_600_000).toISOString(), proof = { reverted: [KEEPER] }, near = { proof, now: hour(1) };
  const roots = new Map<string, string>(), keep = (name: string) => (root: string): void => { roots.set(name, root); };
  const loans = (name: string) => readLoans(roots.get(name)!);

  const other = await green('another-function', { ...near, at: otherFunction, prepare: keep('another-function') });
  want('the signature says that no new run stands behind it', /signed without a new run/u.test(other.evidence ?? '') && loans('another-function').open.length === 1, other);
  await green('another-scene-was-added', { ...near, at: shared, prepare: keep('another-scene-was-added') });
  want('a shared file alone is a loan too', loans('another-scene-was-added').open.length === 1, loans('another-scene-was-added'));
  const plain = await green('nothing-of-it-moved', { ...near, at: elsewhere, prepare: keep('nothing-of-it-moved') });
  want('an unmoved proof is no loan', loans('nothing-of-it-moved').open.length === 0 && !/without a new run/u.test(plain.evidence ?? ''), plain);
  await yellow('the-same-function', /the product changed after the scene proof/u, { ...near, at: sameFunction });
  await yellow('the-text-is-gone', /the product changed after the scene proof/u, { ...near, at: textGone });
  await yellow('no-function-around-it', /the product changed after the scene proof/u, { now: hour(1), at: noFunction });
  await yellow('its-own-scene', /the scene changed after the scene proof/u, { ...near, at: sceneMoved });
  await yellow('a-helper-of-its-scene', /the scene changed after the scene proof/u, { ...near, at: helper });
  await yellow('older-than-three-hours', /the product changed after the scene proof/u, { ...near, now: hour(3.1), at: otherFunction });
  await yellow('customer', /measure it again/u, { ...near, at: otherFunction, claim: 'The approval of a customer keeps the evidence', person: true });
  await yellow('money', /measure it again/u, { ...near, at: otherFunction, claim: 'The payment keeps the evidence' });
  await yellow('secrets', /measure it again/u, { ...near, at: otherFunction, claim: 'The secret keeps the evidence' });
  await yellow('deletion', /measure it again/u, { ...near, at: otherFunction, claim: 'The deletion keeps the evidence' });
  await yellow('permissions', /measure it again/u, { ...near, at: otherFunction, claim: 'The permission keeps the evidence' });

  const measured = await example('measured-green', { ...near, at: otherFunction, prepare: keep('measured-green'), later: [{ now: hour(2), then: { ...proof, main: otherFunction } }, { now: hour(5) }] });
  want('a new green run settles the loan', measured.rounds.join() === 'green,green,green' && loans('measured-green').open.length === 0 && loans('measured-green').checked === 1, { ...measured, loans: loans('measured-green') });
  const old = await example('measured-on-an-older-main', { ...near, at: otherFunction, prepare: keep('measured-on-an-older-main'), later: [{ now: hour(2), then: { ...proof, main } }] });
  want('a run on an older main does not settle it', old.rounds.join() === 'green,green' && loans('measured-on-an-older-main').open.length === 1, old);
  const red = await example('measured-red', { ...near, at: otherFunction, prepare: keep('measured-red'), later: [{ now: hour(2), then: { ...proof, main: otherFunction, outcome: 'main-red', onmain: [ran(false, 'C1 the approval keeps the evidence')] } }] });
  want('a red run takes the signature back and is counted', red.rounds.join() === 'green,yellow' && loans('measured-red').red === 1 && /red on main/u.test(red.evidence ?? ''), red);
  const late = await example('never-measured', { ...near, at: otherFunction, prepare: keep('never-measured'), later: [{ now: hour(3.5) }, { now: hour(4.1) }, { now: hour(4.2) }] });
  want('three hours without a run take the signature back', late.rounds.join() === 'green,green,yellow,yellow' && loans('never-measured').red === 0, late);

  const settled = (reds: number, calls: string[] = []) => (root: string): void => {
    const cells = Array.from({ length: 5 }, (_, i) => `CELL-${i}`);
    for (const cell of cells) lend(root, { at: hour(0), cell, version: '9.9.9', main, proven: main });
    settleLoans({ root, now: new Date(hour(0.5)), version: '9.9.9', status: () => 'green', measured: cell => Number(cell.slice(5)) < reds ? 'red' : 'green', setBack: () => {}, call: mark => { calls.push(mark); } });
  };
  const calls: string[] = [];
  await green('two-reds', { ...near, at: otherFunction, prepare: root => { keep('two-reds')(root); settled(2, calls)(root); } });
  want('two reds do not close the road', calls.length === 0, calls);
  await yellow('three-reds', /the product changed after the scene proof/u, { ...near, at: otherFunction, prepare: settled(3, calls) });
  want('three reds close it and call DIRECTOR once', calls.length === 1, calls);
  await yellow('three-reds-later', /the product changed after the scene proof/u, { ...near, at: otherFunction, prepare: root => { settled(3, calls)(root); settled(0, calls)(root); } });
  want('the closed road calls DIRECTOR no second time', calls.length === 2, calls);

  const own = (name: string, version: string, at: number) => (root: string): void => { keep(name)(root); lend(root, { at: hour(at), cell: `CELL-${name.toUpperCase()}`, version, main, proven: main }); };
  const failed = await example('the-signature-failed', { ...near, at: otherFunction, prepare: own('the-signature-failed', '9.9.9', 0.8), later: [{ now: hour(1.1) }] });
  want('a loan whose signature was never written is closed after ten minutes and the cell is signed', failed.rounds.at(-1) === 'green' && loans('the-signature-failed').open.length === 1, { ...failed, loans: loans('the-signature-failed') });
  const fresh = await example('the-signature-is-being-written', { ...near, at: otherFunction, prepare: own('the-signature-is-being-written', '9.9.9', 0.95) });
  want('a loan of the last minutes is left alone', fresh.rounds.join() === 'yellow' && loans('the-signature-is-being-written').open.length === 1, fresh);
  await green('a-loan-of-the-last-version', { ...near, at: otherFunction, prepare: own('a-loan-of-the-last-version', '9.9.8', 0.95) });
  const back: string[] = [];
  const old98 = (name: string, setBack: (cell: string, line: string, version: string) => void, at: number) => { const root = roots.get('two-reds')!, cell = `OLD-${name}`; lend(root, { at: hour(0), cell, version: '9.9.8', main, proven: main });
    return settleLoans({ root, now: new Date(hour(at)), version: '9.9.9', status: (_, version) => version === '9.9.8' ? 'green' : undefined, measured: which => which === cell && at < 3 ? 'red' : undefined, setBack, call: () => {} }); };
  const redOld = old98('RED', (cell, _, version) => { back.push(`${cell} ${version}`); }, 1), closedBoard = old98('CLOSED', () => { throw new Error('the version is released'); }, 3.5);
  want('a loan of a released version is settled on its own board', redOld.red.join() === 'OLD-RED' && back.join() === 'OLD-RED 9.9.8', { redOld, back });
  want('a board that takes no change is named and the loan ends', /OLD-CLOSED stays green on the closed board 9\.9\.8/u.test(closedBoard.errors.join()) && loans('two-reds').open.every(loan => loan.version === '9.9.9'), { closedBoard, open: loans('two-reds').open });
  await green('opened-again-by-director', { ...near, at: otherFunction, person: true, prepare: settled(3) });
  await green('closed-road-leaves-the-others', { ...near, at: elsewhere, prepare: settled(3) });
});

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'SIGN-WITHOUT-A-NEW-RUN', title: 'A proof of the last hours signs a cell whose place on main did not move, and the signature is measured again', run },
];
