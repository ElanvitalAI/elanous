import { expect, test } from 'bun:test';
import { contractEvidenceCommand } from './e4-command.js';

const parse = (registered: string[]) => (c: string) => {
  const m = /^eln sim run (\S+)/u.exec(c);
  if (m) return registered.includes(m[1]!) ? { argv: c.split(' ') } : { refused: `등록된 시뮬레이션 장면 또는 샤드가 아니다: ${m[1]}` };
  return /^bun test [A-Za-z0-9_./ -]+$/u.test(c) ? { argv: c.split(' ') } : { refused: 'x' };
};
const c = (rows: [string, string, string][]) => ({ core: rows.map(([id, kind, ref]) => ({ id, proof: { kind, ref } })), edges: [] });

test('registered scene wins · device row skipped · cell named', () => {
  const d = contractEvidenceCommand('A', c([['C0', 'sim', 'supervisors/BUILD-SIM-DEVICE'], ['C1', 'sim', 'land/A']]), () => true, parse(['land/A', 'supervisors/BUILD-SIM-DEVICE']));
  expect(d).toEqual({ outcome: 'derived', command: 'eln sim run land/A --cell A', universe: 'sim', from: 'C1 sim land/A' });
});

test('a core of test proofs → the test files the E4 tree holds only', () => {
  const d = contractEvidenceCommand('B', c([['C0', 'sim', 'supervisors/BUILD-SIM-DEVICE'], ['C2', 'test', 'src/a.test.ts'], ['C3', 'test', 'src/gone.test.ts']]), p => p === 'src/a.test.ts', parse([]));
  expect(d).toEqual({ outcome: 'derived', command: 'bun test src/a.test.ts', universe: 'test', from: 'core test src/a.test.ts' });
});

test('an unregistered core scene is never replaced by a core test file', () => {
  expect(contractEvidenceCommand('S', c([['C1', 'sim', 'x/S'], ['C2', 'test', 'src/a.test.ts']]), () => true, parse([]))).toEqual({ outcome: 'none', reason: 'core-proof-absent: core scene not registered x/S' });
});

test('an edge row never stands in for an absent core proof', () => {
  const contract = { core: [{ id: 'C1', proof: { kind: 'sim', ref: 'x/CORE' } }], edges: [{ id: 'E1', proof: { kind: 'sim', ref: 'land/EDGE' } }, { id: 'E2', proof: { kind: 'test', ref: 'src/e.test.ts' } }] };
  expect(contractEvidenceCommand('E', contract, () => true, parse(['land/EDGE']))).toEqual({ outcome: 'none', reason: 'core-proof-absent: core scene not registered x/CORE' });
});

test('nothing runnable → none with the reason · never an invented command', () => {
  expect(contractEvidenceCommand('C', c([['C1', 'sim', 'x/C']]), () => false, parse([]))).toEqual({ outcome: 'none', reason: 'core-proof-absent: core scene not registered x/C' });
  expect(contractEvidenceCommand('D', null, () => true, parse([]))).toEqual({ outcome: 'none', reason: 'core-proof-absent: no core proof rows' });
});
