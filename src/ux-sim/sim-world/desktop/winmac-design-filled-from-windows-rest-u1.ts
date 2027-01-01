// Partial evidence: three simulated Windows PCs contribute their real sales files to the office fan-out table.
// The office receipt carries the generated page, containing the gathered sales and eight empty places.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as XLSX from 'xlsx';
import { runOfficeJob, type OfficeHost } from '../../../rtcu/office-fanout-job.js';
import { finishPage } from '../../../design/page-kit/finish.js';
import { pageSource } from '../../../design/page-kit/lay.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WINMAC-DESIGN-FILLED-FROM-WINDOWS-REST-U1',
  title: 'Three shops contribute sales from simulated PCs',
  async run(ctx) {
    const ids = ['Shop A', 'Shop B', 'Shop C'];
    const files = ids.map((_, i) => join(ctx.universeRoot, `shop-${i}.csv`));
    writeFileSync(files[0]!, 'item,sales\nBread,10\n');
    writeFileSync(files[1]!, 'item,sales\nTea,20\n');
    writeFileSync(files[2]!, 'item,sales\nCake,30\n');
    let card = '';
    let publishedPage: string | undefined;
    const host: OfficeHost = {
      owner: 'fixture',
      target: pc => ({ handle: pc.id, stopInputs: async () => true, cancelJobs: async () => true, onReconnect: () => () => {} }),
      ledger: async () => ids.map(id => ({ id, tags: ['shops'] })),
      plan: async task => [{ layer: 'cim', task, readOnly: true }],
      stopped: () => false,
      screenAdmission: async () => 'needs-human',
      remoteAct: async () => { throw Error('Unexpected screen access'); },
      subCaptain: async pc => ({ status: 'done', reason: 'Finished', part: pc.id, file: files[ids.indexOf(pc.id)] }),
      guests: {
        fits: () => 3, owned: () => true,
        lock: { run: args => ({ status: 0, stdout: args[0] === 'list' ? `ID: 00000000-0000-0000-0000-00000000000${ids.indexOf(args[2]!) + 1}\n` : '' }),
          sh: command => ({ status: 0, stdout: command.includes('mkdir -p') ? 'got' : '' }), dir: 'sim-locks', ttlSec: 60 },
        wake: async () => true, sleep: async () => true,
        combine: async () => { throw Error('Unexpected combine'); },
      },
      publish: async (receipt, output) => { card = output.result; publishedPage = receipt.pageHtml; },
    };
    const csv = join(ctx.universeRoot, 'sales.csv');
    const xlsx = join(ctx.universeRoot, 'sales.xlsx');
    const receipt = await runOfficeJob({ kind: 'office-fanout', targetTags: ['shops'], task: 'Collect shop sales', table: { parts: ids, csv, xlsx } }, host);
    assert.equal(receipt.status, 'done', JSON.stringify({ receipt, card }));
    assert.ok(card.includes('3 of 3 parts included'));
    const expected = [['PC', 'Part', 'item', 'sales'], ['Shop A', 'Shop A', 'Bread', '10'], ['Shop B', 'Shop B', 'Tea', '20'], ['Shop C', 'Shop C', 'Cake', '30'], ['3 of 3 parts included']];
    for (const file of [csv, xlsx]) {
      const book = XLSX.read(readFileSync(file), { type: 'buffer', raw: true });
      assert.deepEqual(XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]!]!, { header: 1, raw: true }), expected);
    }
    assert.ok(receipt.pageHtml, 'the gathered table is available as a page');
    assert.equal(publishedPage, receipt.pageHtml, 'the page is passed to the host for publication');
    assert.ok(receipt.pageHtml.includes('<tr><td>Shop A</td><td>Shop A</td><td>Bread</td><td>10</td></tr>'), 'Shop A sales are on the page');
    assert.ok(receipt.pageHtml.includes('<tr><td>Shop B</td><td>Shop B</td><td>Tea</td><td>20</td></tr>'), 'Shop B sales are on the page');
    assert.ok(receipt.pageHtml.includes('<tr><td>Shop C</td><td>Shop C</td><td>Cake</td><td>30</td></tr>'), 'Shop C sales are on the page');
    assert.equal((receipt.pageHtml.match(/<div data-place="[1-8]"><\/div>/g) ?? []).length, 8, 'the sales page has exactly eight empty places');
    const original = '<!doctype html><html data-kit="plum"><head></head><body>' +
      '<figure data-art="flower"></figure><figure data-art="workshop"></figure>' +
      '<figure data-art="classroom"></figure><figure data-art="bedroom"></figure>' +
      '<figure data-art="cabin"></figure><figure data-art="cafe"></figure>' +
      '<figure data-art="street"></figure><figure data-art="desk"></figure></body></html>';
    const rendered = finishPage(original);
    // Captured from origin/main with identical page-kit and policy files, before this change.
    assert.equal(createHash('sha256').update(rendered).digest('hex'), 'ef5e58a9be5a6d5109ad9b1673951b5b510bf6b6d921df5cda878c76db12380d', 'the existing page-kit output remains byte-for-byte unchanged');
    assert.equal((rendered.match(/<svg\b/g) ?? []).length, 8, 'the eight art places are filled');
    const restored = pageSource(rendered);
    assert.equal((restored.match(/<figure\b[^>]*>\s*<\/figure>/g) ?? []).length, 8, 'the source retains eight empty art places');
    assert.equal((restored.match(/<svg\b/g) ?? []).length, 0, 'the source has no laid-in pictures');
    ctx.recorder.event('page.eight-art-places', { count: 8 });
    ctx.recorder.event('sales.three-shops', { status: receipt.status, included: 3 });
    return { ok: true };
  },
}];
