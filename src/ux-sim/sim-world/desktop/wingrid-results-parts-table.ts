import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as XLSX from 'xlsx';
import { OFFICE_FANOUT_JOB, runOfficeJob, type OfficeHost } from '../../../rtcu/office-fanout-job.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WINGRID-RESULTS-PARTS-TABLE',
  title: 'Office result parts become one named table',
  async run(ctx) {
    const dir = mkdtempSync(join(ctx.universeRoot, 'one-table-'));
    try {
      const ids = ['first', 'second', 'moved', 'third'];
      const files = ids.map(id => join(dir, `${id}.csv`));
      writeFileSync(files[0]!, 'code,value\n001,12345678901234567890\n');
      writeFileSync(files[1]!, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('code,value\n002,=literal\n', 'utf16le')]));
      writeFileSync(files[2]!, 'code,value\n002,=literal\n');
      writeFileSync(files[3]!, 'code,value,extra\n003,x,y\n');
      let published = '';
      const host: OfficeHost = {
        owner: 'simulation',
        target: pc => ({ handle: pc.id, stopInputs: async () => true, cancelJobs: async () => true, onReconnect: () => () => {} }),
        ledger: async () => ids.map(id => ({ id, tags: ['office'] })),
        plan: async task => [{ layer: 'cim', task, readOnly: true }],
        stopped: () => false,
        screenAdmission: async () => 'needs-human',
        remoteAct: async () => { throw Error('Expected no screen access; observed screen access'); },
        subCaptain: async pc => ({ status: 'done', reason: 'Finished', file: files[ids.indexOf(pc.id)]!, part: ['A', 'B', 'B', 'C'][ids.indexOf(pc.id)]! }),
        guests: {
          fits: () => 4, owned: () => true,
          lock: {
            run: args => ({ status: 0, stdout: args[0] === 'list' ? `ID: 00000000-0000-0000-0000-00000000000${ids.indexOf(args[2]!) + 1}\n` : '' }),
            sh: command => ({ status: 0, stdout: command.includes('mkdir -p') ? 'got' : '' }),
            dir: 'sim-locks', ttlSec: 60,
          },
          wake: async () => true, sleep: async () => true,
          combine: async () => { throw Error('Expected table gather; observed generic combine'); },
        },
        publish: async (_receipt, card) => { published = card.result; },
      };
      const csv = join(dir, 'joined.csv'), xlsx = join(dir, 'joined.xlsx');
      const receipt = await runOfficeJob({ kind: OFFICE_FANOUT_JOB, targetTags: ['office'], task: 'Read workbooks', table: { parts: ['A', 'B', 'C', 'D'], csv, xlsx } }, host);
      const summary = '2 of 4 parts included; missing: D; mismatched headings: C; incomplete';
      assert.ok(published.includes(summary), `Expected ${summary}; observed ${published}`);
      assert.ok(receipt.pageHtml?.includes(summary), `Expected summary on page; observed ${receipt.pageHtml}`);
      const expected = [['PC', 'Part', 'code', 'value'], ['first', 'A', '001', '12345678901234567890'], ['second', 'B', '002', '=literal'], [summary]];
      for (const file of [csv, xlsx]) {
        const wb = file === csv ? XLSX.read(readFileSync(file, 'utf8'), { type: 'string', raw: true }) : XLSX.readFile(file);
        const actual = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]!]!, { header: 1, raw: true });
        assert.deepEqual(actual, expected, `Expected ${JSON.stringify(expected)} in ${file}; observed ${JSON.stringify(actual)}`);
      }
      const xlsxBook = XLSX.readFile(xlsx);
      const formulaCell = xlsxBook.Sheets[xlsxBook.SheetNames[0]!]!['D3'];
      assert.ok(formulaCell?.t === 's' && formulaCell.v === '=literal' && !formulaCell.f,
        `Expected literal xlsx string =literal, not a formula; observed ${JSON.stringify(formulaCell)}`);
      writeFileSync(files[3]!, 'code,value\n003,third\n');
      await runOfficeJob({ kind: OFFICE_FANOUT_JOB, targetTags: ['office'], task: 'Read workbooks', table: { parts: ['A', 'B', 'C'], csv, xlsx } }, host);
      const complete = XLSX.readFile(xlsx);
      const actualComplete = XLSX.utils.sheet_to_json(complete.Sheets[complete.SheetNames[0]!]!, { header: 1, raw: true });
      const expectedComplete = [...expected.slice(0, -1), ['third', 'C', '003', 'third'], ['3 of 3 parts included']];
      assert.deepEqual(actualComplete, expectedComplete, `Expected ${JSON.stringify(expectedComplete)}; observed ${JSON.stringify(actualComplete)}`);
      ctx.recorder.event('wingrid.results.one-table', { incompleteIncluded: 2, incompleteExpected: 4, completeIncluded: 3 });
      return { ok: true };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  },
}];
