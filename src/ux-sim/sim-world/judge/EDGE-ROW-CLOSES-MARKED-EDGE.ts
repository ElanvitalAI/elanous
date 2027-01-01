// 12-28: seven landed heads had no core finding left, yet their cells stayed yellow. Each review had an edge finding that says «the new work is not
// finished» or «the proof is weak», and no word of DIRECTOR closed it. Real: everything JUDGE-READS-EDGE-RULING runs, and the board of the test universe.
// Seeded: the cells and the rows. The findings are those of the reviews of #52159 and #58054.
import type { SimWorldScenario } from '../types.js';
import { judgeSigns, type Case } from './JUDGE-READS-EDGE-RULING.js';

const UNFINISHED = '새 기능 미완: fleet canary의 현행 버전 선택 및 incident 전달 경로에는 과거 결함을 되살리는 변이 증명이 없다.';
const PLAIN = '두 프로세스의 최초 초기화가 이번 업그레이드 장면에서는 강제되지 않았다.';
const WEAK = '증명 부족: the row is written by the fixture and never comes from the real collector.';
const edge = (text: string) => ({ text, class: 'edge', scene: 'a-name-of-the-reviewer' });
const landed = [edge(UNFINISHED), edge(PLAIN)], later = ['EDGE', 'this'] as const, sorted = ['PROOF-OK', 'this'] as const, NONE: readonly string[] = [];

const CASES: readonly Case[] = [
  { cell: 'MARKED-NO-ROW', signs: false, findings: landed, rows: [sorted] },
  { cell: 'MARKED-EDGE-ROW-ALONE', signs: false, findings: landed, rows: [later] },
  { cell: 'MARKED-OLDER-ROW', signs: false, at: '2026-12-23T05:40:00.000Z', findings: landed, rows: [later, sorted] },
  { cell: 'MARKED-LATER-ROW', signs: true, findings: landed, rows: [later, sorted], says: NONE, left: [UNFINISHED] },
  { cell: 'MARKED-LEDGER', signs: true, ledger: true, findings: landed, rows: [later, sorted], says: NONE, left: [UNFINISHED] },
  { cell: 'MARKED-TWICE', signs: true, findings: [edge(UNFINISHED), edge(WEAK)], rows: [later, sorted], says: NONE, left: [UNFINISHED, WEAK] },
  { cell: 'MARKED-OTHER-HEAD', signs: false, findings: landed, rows: [['EDGE', 'other'], sorted] },
  { cell: 'MARKED-NOT-DIRECTOR', signs: false, findings: landed, rows: [['EDGE', 'this', 'OP'], sorted] },
  { cell: 'MARKED-CORE', signs: false, findings: [{ ...edge(UNFINISHED), class: 'core' }], rows: [later, sorted] },
  { cell: 'MARKED-MONEY', signs: false, promise: 'A payment is taken once', findings: landed, rows: [later, sorted] },
  { cell: 'MARKED-SECRET', signs: false, promise: 'A secret is never written to the log', findings: landed, rows: [later, sorted] },
  { cell: 'MARKED-PERMISSION', signs: false, promise: 'A permission is asked before the first use', findings: landed, rows: [later, sorted] },
  { cell: 'MARKED-DELETION', signs: false, promise: 'The deletion of a folder can be undone', findings: landed, rows: [later, sorted] },
  { cell: 'MARKED-CUSTOMER', signs: false, promise: 'A customer sees only his own files', findings: landed, rows: [later, sorted] },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [judgeSigns('EDGE-ROW-CLOSES-MARKED-EDGE',
  'A marked edge finding that DIRECTOR ruled an edge case frees an ordinary cell and becomes a cell of its own', CASES)];
