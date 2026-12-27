import { describe, expect, test } from 'bun:test';
import { bindingOf } from './pr-binding.js';
import { bindsCell } from './cell-link.js';
import { judgeCell, type PrFacts } from '../judge-butler/done-when.js';

const target = 'M5-UNION-SCALE-OUT-PACK';
const follow = `PROMISE-KEPT-${target}`;
const head = 'a'.repeat(40);
const board = [{ id: target }, { id: follow, body: `Cells: ${target}` }];
const binding = (items = board, body = `칸: ${follow}`, title = follow) => bindingOf(56858, { title, body }, { cells: items })!;
const facts = (merged: boolean, finding: string[] = []): Map<number, PrFacts> => new Map([[56858, {
  pr: 56858, merged, landedHead: head, files: ['docs/a.md'], securityFindings: finding,
  receipt: { head, dir: `PREGATE-GREEN/56858-${head.slice(0, 12)}-test`, focusedFiles: 0, focused: null, grade: 'L0', focusedExit: null },
  binding: binding(),
}]]);

describe('registered follow-up binding', () => {
  test('the declared follow-up serves the cell and the judge signs only its merged landing', () => {
    expect(bindsCell(binding(), target)).toEqual({ ok: true, basis: 'follow-up' });
    expect(judgeCell({ id: target, status: 'yellow', evidence: '#56858' }, facts(true)).kind).toBe('sign');
    expect(judgeCell({ id: target, status: 'yellow', evidence: '#56858' }, facts(false)).kind).toBe('missing');
  });
  test('a security finding on the landing blocks the served cell', () => {
    expect(judgeCell({ id: target, status: 'yellow', evidence: '#56858' }, facts(true, ['open finding'])).kind).toBe('security');
  });
  test('running text, an unregistered follow-up and a wrong label do not bind', () => {
    expect(bindsCell(binding([{ id: target }, { id: follow, body: `serves ${target}` }]), target).ok).toBe(false);
    expect(bindsCell(binding([{ id: target }]), target).ok).toBe(false);
    const wrong = 'OTHER-CELL';
    expect(bindsCell(binding([...board, { id: wrong }], `칸: ${follow}`, wrong), target).ok).toBe(false);
  });
});
