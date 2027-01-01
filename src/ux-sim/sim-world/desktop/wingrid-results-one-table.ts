import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFileSync, readFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { OFFICE_FANOUT_JOB, runOfficeJob, type OfficeHost } from '../../../rtcu/office-fanout-job.js';
import type { PrlRun } from '../../../land-graph/win-scenario-prlctl-transport.js';
import type { SimWorldScenario } from '../types.js';
import * as XLSX from 'xlsx';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WINGRID-RESULTS-ONE-TABLE', title: 'Incomplete guest totals disclose missing result files',
  async run(ctx) {
    const ids = ['PC A', 'PC B', 'PC C'];
    const run: PrlRun = args => args[0] === 'list'
      ? { status: 0, stdout: `ID: 00000000-0000-0000-0000-00000000000${ids.indexOf(args[2]!) + 1}\n` }
      : { status: 0, stdout: '' };
    async function exercise(missing: boolean) {
      let card = '';
      const host: OfficeHost = {
        owner: 'fixture', target: pc => ({ handle: pc.id, stopInputs: async () => true, cancelJobs: async () => true, onReconnect: () => () => {} }),
        ledger: async () => ids.map(id => ({ id, tags: ['office'] })),
        plan: async task => [{ layer: 'cim', task, readOnly: true }],
        stopped: () => false, screenAdmission: async () => 'needs-human', remoteAct: async () => { throw Error('unexpected screen'); },
        subCaptain: async pc => {
          if (missing && pc.id === 'PC B') return { status: 'failed', reason: 'Offline' };
          const file = join(ctx.universeRoot, `amount-${ids.indexOf(pc.id)}`);
          writeFileSync(file, pc.id === 'PC A' ? '10' : '20');
          return { status: 'done', reason: 'Finished', file };
        },
        guests: {
          fits: () => 2, owned: () => true,
          lock: { run, sh: command => ({ status: 0, stdout: command.includes('mkdir -p') ? 'got' : '' }), dir: 'sim-locks', ttlSec: 60 },
          wake: async () => true, sleep: async () => true,
          combine: async files => `Total ${files.reduce((n, f) => n + Number(readFileSync(f.file, 'utf8')), 0)}`,
        },
        publish: async (_receipt, output) => { card = output.result; },
      };
      await runOfficeJob({ kind: 'office-fanout', targetTags: ['office'], task: 'Count' }, host);
      return card;
    }
    const partial = await exercise(true);
    assert.ok(partial.includes('Total 30. Result files available: 2 of 3 PCs; incomplete; missing: PC B'), `expected partial total with 2 of 3 and PC B; observed ${partial}`);
    const whole = await exercise(false);
    assert.ok(whole.includes('Total 50. Result files available: 3 of 3 PCs'), `expected total 50 with 3 of 3; observed ${whole}`);
    let tableCard = '';
    const source = [
      'Code,Value\r\n001,12345678901234567890\r\n002,=literal\r\n',
      'Code,Value\r\n003,café\r\n',
      'Code,Value\r\n004,last\r\n',
    ];
    const tableHost: OfficeHost = {
      owner: 'table-fixture', target: pc => ({ handle: pc.id, stopInputs: async () => true, cancelJobs: async () => true, onReconnect: () => () => {} }),
      ledger: async () => ids.map(id => ({ id, tags: ['table'] })),
      plan: async task => [{ layer: 'cim', task, readOnly: true }], stopped: () => false,
      screenAdmission: async () => 'needs-human', remoteAct: async () => { throw Error('unexpected screen'); },
      subCaptain: async pc => {
        const i = ids.indexOf(pc.id), file = join(ctx.universeRoot, `table-${i}.csv`);
        writeFileSync(file, i === 1 ? Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(source[i]!, 'utf16le')]) : source[i]!);
        return { status: 'done', reason: 'Verified', part: `part-${i + 1}`, file };
      },
      guests: { fits: () => 3, owned: () => true,
        lock: { run, sh: command => ({ status: 0, stdout: command.includes('mkdir -p') ? 'got' : '' }), dir: 'sim-locks', ttlSec: 60 },
        wake: async () => true, sleep: async () => true, combine: async () => { throw Error('unexpected legacy combine'); } },
      publish: async (_receipt, card) => { tableCard = card.result; },
    };
    const csv = join(ctx.universeRoot, 'joined.csv'), xlsx = join(ctx.universeRoot, 'joined.xlsx');
    await runOfficeJob({ kind: 'office-fanout', targetTags: ['table'], task: 'Read workbooks', table: { parts: ['part-1', 'part-2', 'part-3'], csv, xlsx } }, tableHost);
    const expected = [
      ['PC', 'Part', 'Code', 'Value'], ['PC A', 'part-1', '001', '12345678901234567890'],
      ['PC A', 'part-1', '002', '=literal'], ['PC B', 'part-2', '003', 'café'], ['PC C', 'part-3', '004', 'last'],
      ['3 of 3 parts included'],
    ];
    for (const path of [csv, xlsx]) {
      assert.ok(existsSync(path), `expected output file ${path}; observed missing; card ${tableCard}`);
      const book = path === csv ? XLSX.read(readFileSync(path, 'utf8'), { type: 'string', raw: true }) : XLSX.readFile(path, { raw: true });
      const actual = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]!]!, { header: 1, raw: true, blankrows: false });
      assert.deepEqual(actual, expected, `expected ordered rows, unchanged values and coverage in ${path}; observed ${JSON.stringify(actual)}; card ${tableCard}`);
    }
    let incompleteCard = '';
    const incompleteHost: OfficeHost = {
      ...tableHost,
      subCaptain: async pc => {
        if (pc.id === 'PC C') return { status: 'failed', reason: 'Offline' };
        const file = join(ctx.universeRoot, `partial-${ids.indexOf(pc.id)}.csv`);
        writeFileSync(file, pc.id === 'PC A' ? 'Code,Value\n001,kept\n' : 'Different,Value\n002,rejected\n');
        return { status: 'done', reason: 'Verified', part: pc.id === 'PC A' ? 'part-1' : 'part-2', file };
      },
      publish: async (_receipt, card) => { incompleteCard = card.result; },
    };
    const partialCsv = join(ctx.universeRoot, 'partial-joined.csv');
    await runOfficeJob({ kind: 'office-fanout', targetTags: ['table'], task: 'Read workbooks', table: { parts: ['part-1', 'part-2', 'part-3'], csv: partialCsv, xlsx: join(ctx.universeRoot, 'partial-joined.xlsx') } }, incompleteHost);
    const partialBook = XLSX.read(readFileSync(partialCsv, 'utf8'), { type: 'string', raw: true });
    assert.deepEqual(XLSX.utils.sheet_to_json(partialBook.Sheets[partialBook.SheetNames[0]!]!, { header: 1, raw: true, blankrows: false }), [
      ['PC', 'Part', 'Code', 'Value'], ['PC A', 'part-1', '001', 'kept'],
      ['1 of 3 parts included; missing: part-3; mismatched headings: part-2; incomplete'],
    ]);
    assert.ok(incompleteCard.includes('1 of 3 parts included; missing: part-3; mismatched headings: part-2; incomplete'));
    await (async () => {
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
    })();
    ctx.recorder.event('guest.coverage', { partial, whole, tableCard, incompleteCard });
    return { ok: true };
  },
}];
