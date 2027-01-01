import { transformMarkdownTable } from '../../../../apps/pwa/src/lib/design/markdown-table.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCS-TABLE-SERIALIZATION',
  title: 'Table serialization preserves surrounding text and aligns escaped multilingual cells',
  async run(ctx) {
    const source = '앞\r\n| Name | 값 |\r\n| --- | --- |\r\n| old | x |\r\n뒤\n';
    const actual = transformMarkdownTable(source, source.indexOf('| Name'), source.indexOf('뒤'), [
      { kind: 'edit', row: 1, column: 0, value: '한|글' },
      { kind: 'insert', row: 2, cells: ['ABC', '나|z'] },
    ]);
    const expected = '앞\r\n| Name  | 값   |\r\n| ----- | ---- |\r\n| 한\\|글 | x    |\r\n| ABC   | 나\\|z |\r\n뒤\n';
    ctx.recorder.event('design.table.serialization', { actual, expected });
    if (ctx.scenarioId !== 'DOCS-TABLE-SERIALIZATION') return simWorldFailure('Wrong scene entry point', 'scene identity differs');
    if (!actual.includes('| 한\\|글 | x    |') || !actual.includes('| ABC   | 나\\|z |')) return simWorldFailure('Edited and inserted pipes must be escaped', 'escaped pipes missing');
    if (actual.split('\r\n').slice(1, 5).join('\n') !== '| Name  | 값   |\n| ----- | ---- |\n| 한\\|글 | x    |\n| ABC   | 나\\|z |') return simWorldFailure('Korean and Latin columns must align by display width', 'column alignment differs');
    if (actual !== expected) return simWorldFailure(`Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`, 'table serialization differs');
    return { ok: true };
  },
}];
