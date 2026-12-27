import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readJson, writeJsonAtomic } from '../../kit/homeostasis/ledger.js';
import { mainRedStatePath } from '../../kit/silence-sources/index.js';
import { freshenOverall, recordGreen, saveIncident } from './main-red-state.js';
import { serveMainStatus } from './main-refresh.js';
import { mainStatus } from './main-status.js';
import { webBuildPath } from './main-web-build.js';

const HASH_LENGTH = 40, PR = 57639; // not-policy: fixture commit and PR

test('the web failure is visible while the check remains green', () => {
  const root = mkdtempSync(join(tmpdir(), 'main-web-status-'));
  const head = 'a'.repeat(HASH_LENGTH), good = 'b'.repeat(HASH_LENGTH), now = new Date('2026-12-26T01:11:00Z');
  try {
    recordGreen(root, head, now);
    writeJsonAtomic(webBuildPath(root), { commit: head, at: now.toISOString(), since: now.toISOString(), ok: false, broken: { after: good }, first: { commit: head, pr: PR } });
    const status = mainStatus(root, now, head);
    expect(status).toMatchObject({ status: 'web-broken', checkStatus: 'green', stale: false });
    expect(status.summary).toContain(good); expect(status.summary).toContain(head); expect(status.summary).toContain(`#${PR}`);
    // Main moved on while nothing newer was built: still broken.
    const next = 'c'.repeat(HASH_LENGTH);
    recordGreen(root, next, now);
    expect(mainStatus(root, now, next)).toMatchObject({ status: 'web-broken', checkStatus: 'green' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the file a person opens says the overall word, and the result of the tests keeps its own', () => {
  const root = mkdtempSync(join(tmpdir(), 'main-overall-'));
  const head = 'a'.repeat(HASH_LENGTH), now = new Date('2026-12-26T01:11:00Z'), file = () => readJson<Record<string, unknown>>(mainRedStatePath(root));
  const build = (ok: boolean) => writeJsonAtomic(webBuildPath(root), { commit: head, at: now.toISOString(), ok });
  try {
    recordGreen(root, head, now);
    expect(Object.keys(file()!)[0]).toBe('overall');
    expect(file()).toMatchObject({ overall: 'green', checkStatus: 'green', status: 'green' });
    build(false); freshenOverall(root);
    expect(file()).toMatchObject({ overall: 'web-broken', checkStatus: 'green', status: 'green', head });
    saveIncident(root, { status: 'red', head, checkedAt: now.toISOString(), failingChecks: ['ratchet'] });
    expect(file()).toMatchObject({ overall: 'red', checkStatus: 'red', status: 'red' });
    recordGreen(root, head, now);
    expect(file()).toMatchObject({ overall: 'web-broken', status: 'green' });
    build(true); freshenOverall(root);
    expect(file()).toMatchObject({ overall: 'green', status: 'green' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the service of main keeps the overall word of the file right', async () => {
  const root = mkdtempSync(join(tmpdir(), 'main-overall-serve-'));
  const head = 'a'.repeat(HASH_LENGTH), now = new Date('2026-12-26T01:11:00Z');
  try {
    recordGreen(root, head, now);
    writeJsonAtomic(webBuildPath(root), { commit: head, at: now.toISOString(), ok: false });
    let sampled: () => void = () => {};
    const started = new Promise<void>(resolve => { sampled = resolve; });
    const stop = serveMainStatus(root, { clock: () => now, ready: () => false, check: async () => undefined, gate: { tip: () => head } as never,
      landed: async () => { sampled(); } });
    await started; await stop();
    expect(readJson(mainRedStatePath(root))).toMatchObject({ overall: 'web-broken', status: 'green' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
