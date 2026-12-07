import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../ux-sim/simkit/run.js';
import { nurionFixture, nurionPage, runNurionScene } from '../ux-sim/sim-world/browser-world/kr-docs.js';
import { readHangulRfp } from './kr-docs.js';
import { parseWorldPolicy } from './policy.js';

const parent = mkdtempSync(join(tmpdir(), 'kr-docs-test-'));
const root = () => mkdtempSync(join(parent, 'scene-'));
afterAll(() => rmSync(parent, { recursive: true, force: true }));

const requirement = '행사 운영 계획서';

test('unknown certificate requirement hands off and keeps the sourced checklist inline', async () => {
  const { outcome } = await runNurionScene(root(), { read: async () => requirement });
  expect(outcome).toMatchObject({ status: 'waiting', card: { browserTarget: 'person-browser' } });
  expect(outcome.text).toContain('Certificate requirement unknown.');
  expect(outcome.text).toContain('Nurion Fair seeks an event operator.');
  expect(outcome.text).toContain('"Submit an operations plan","행사 운영 계획서","nurion-rfp.hwp"');
});

test.each(['인증서 필요', '금융인증서', '공동인증서', '공인인증서', '간편인증', '공동 인증서'])('certificate hint %s hands off', async phrase => {
  const { outcome } = await runNurionScene(root(), { read: async () => requirement + '\n' + phrase });
  expect(outcome).toMatchObject({
    status: 'waiting', card: { browserTarget: 'person-browser', url: nurionPage, manualBrowserAction: true },
    receipt: { action: 'kr-docs', status: 'waiting' },
  });
  expect(outcome.text).toContain('```csv');
  expect(outcome.text).toContain('Certificate or sign-in mentioned.');
});

test('an oversized report displays the exact input coverage', async () => {
  const limit = parseWorldPolicy().krDocs!.maxDocumentChars;
  const text = requirement.padEnd(limit, ' ') + '금융인증서';
  let submitted = '';
  const { outcome } = await runNurionScene(root(), {
    read: async () => text,
    summarize: async (_prompt, input) => {
      submitted = input;
      return JSON.stringify({ summary: 'Report excerpt', rows: [{ item: 'Submit an operations plan', evidence: requirement }] });
    },
  });
  expect(submitted).toBe(text.slice(0, limit));
  expect(outcome.text).toStartWith(`Partial: ${limit} of ${text.length} chars read`);
  expect(outcome.text).toContain('Certificate or sign-in mentioned.');
});

test('downloaded file read failure is visible and produces no report', async () => {
  const { outcome } = await runNurionScene(root(), { async read() { throw Error('read denied'); } });
  expect(outcome).toMatchObject({ status: 'failed', receipt: { status: 'failed', code: 'kr-docs-failed' } });
  expect(outcome.text).toBe('The downloaded RFP could not be read. The downloaded file was kept.');
});

test('report write failure is visible and preserves the downloaded file', async () => {
  const { outcome, downloadedPath } = await runNurionScene(root(), {
    read: async () => requirement,
    async write() { throw Error('write denied'); },
  });
  expect(outcome).toMatchObject({ status: 'failed', receipt: { status: 'failed' } });
  expect(outcome.text).toBe('The checklist sheet could not be written. The downloaded file was kept.');
  expect(await readFile(downloadedPath)).toEqual(await readFile(nurionFixture));
});

test('SimKit runs the registered done-when scene', async () => {
  const result = await runSimKit({
    ref: 'browser-world/kr-docs', seeds: [1], isolate: 'inline', parent, publish: () => null, sourceHead: null,
    // This scene has no sockets. Keep the isolation allocation deterministic under a network sandbox.
    isolationDeps: { lockParent: parent, portFree: async () => true },
  });
  expect(result.receipt.verdict).toBe('green');
  expect(result.receipt.scenes).toEqual(['ELANOUS-BROWSER-KR-DOCS']);
}, 15_000);

test('the real Hangul Docs reader includes a requirement from a table', async () => {
  const limits = parseWorldPolicy().krDocs!;
  const input = join(import.meta.dir, '../../test/fixtures/kr-docs/table-only-rfp.hwpx');
  const text = await readHangulRfp(input, limits.timeoutMs, limits.maxBytes);
  expect(text).toContain('Table 1 (CSV)\nCategory,Required attachment\nSafety,행사장 안전 점검표');
}, 30_000);
