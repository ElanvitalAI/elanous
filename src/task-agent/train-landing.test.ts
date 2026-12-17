import { describe, expect, test } from 'bun:test';
import { trainLedgerComponent, verifiedTrainLanding } from './train-landing.js';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const SHA = 'a'.repeat(40);
const HEADER = 'time\ttrain\tintegrationPr\tmergeSha\tcomponentPrs\tsideHost\tresult';
const ROW = `2026-10-15T20:30\tc2\t27986\t${SHA.slice(0, 12)}\t27890,27725\tminih\tmerged`;

describe('TA train landing proof', () => {
  test('child ledger override leaves operational ledger untouched; default reads it through gh', () => {
    const root = mkdtempSync(join(tmpdir(), 'train-landing-'));
    try {
      const home = join(root, 'home');
      const prod = join(home, 'elanous-hq', 'seat-state', 'OP', 'train-ledger.tsv');
      const isolated = join(root, 'test-ledger.tsv');
      const bin = join(root, 'bin');
      const calls = join(root, 'gh-calls');
      mkdirSync(join(home, 'elanous-hq', 'seat-state', 'OP'), { recursive: true });
      mkdirSync(bin);
      const prodBefore = `${HEADER}\n${ROW}\n`;
      writeFileSync(prod, prodBefore);
      writeFileSync(isolated, `${HEADER}\n${ROW.replace('27986', '28000')}\n`);
      writeFileSync(join(bin, 'gh'), `#!/bin/sh\nprintf '%s\\n' "$*" >> "$CALLS"\nprintf '%s\\n' '{"state":"MERGED","mergeCommit":{"oid":"${SHA}"}}'\n`, { mode: 0o755 });
      const modulePath = resolve(import.meta.dir, 'train-landing.ts');
      const code = `import { verifiedTrainLanding } from ${JSON.stringify(modulePath)}; console.log(JSON.stringify(verifiedTrainLanding(27725, process.cwd())));`;
      const env = { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}`, CALLS: calls };
      const child = (ledger?: string) => {
        const childEnv: NodeJS.ProcessEnv = { ...env };
        delete childEnv.ELANOUS_TRAIN_LEDGER_PATH;
        if (ledger) childEnv.ELANOUS_TRAIN_LEDGER_PATH = ledger;
        const run = spawnSync(process.execPath, ['-e', code], { cwd: root, env: childEnv, encoding: 'utf8' });
        expect(run.status).toBe(0);
        return JSON.parse(run.stdout);
      };
      expect(child(isolated).integrationPr).toBe(28000);
      expect(readFileSync(prod, 'utf8')).toBe(prodBefore);
      expect(child().integrationPr).toBe(27986);
      expect(readFileSync(prod, 'utf8')).toBe(prodBefore);
      expect(readFileSync(calls, 'utf8').trim().split('\n')).toEqual([
        'pr view 28000 --json state,mergeCommit', 'pr view 27986 --json state,mergeCommit',
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  test('real bun test child uses isolated ledger without touching the operational ledger', () => {
    const root = mkdtempSync(join(tmpdir(), 'train-harness-child-'));
    try {
      const home = join(root, 'home');
      const prod = join(home, 'elanous-hq', 'seat-state', 'OP', 'train-ledger.tsv');
      const isolated = join(root, 'isolated.tsv');
      const bin = join(root, 'bin');
      const calls = join(root, 'calls');
      const marker = join(root, 'child-ran');
      const fixture = join(root, 'ledger-child.test.ts');
      mkdirSync(join(home, 'elanous-hq', 'seat-state', 'OP'), { recursive: true });
      mkdirSync(bin);
      const prodBefore = `${HEADER}\n${ROW}\n`;
      writeFileSync(prod, prodBefore);
      writeFileSync(isolated, `${HEADER}\n${ROW.replace('27986', '28000')}\n`);
      writeFileSync(join(bin, 'gh'), `#!/bin/sh\nprintf '%s\\n' "$*" >> "$CALLS"\nprintf '%s\\n' '{"state":"MERGED","mergeCommit":{"oid":"${SHA}"}}'\n`, { mode: 0o755 });
      writeFileSync(fixture, `import { expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { verifiedTrainLanding } from ${JSON.stringify(resolve(import.meta.dir, 'train-landing.ts'))};
test('real child harness', () => {
  expect(process.env.ELANOUS_STATE_DIR).toBeTruthy();
  expect(verifiedTrainLanding(27725, process.cwd())?.integrationPr).toBe(28000);
  writeFileSync(process.env.MARKER!, 'ran');
});\n`);
      const env = { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}`,
        ELANOUS_TRAIN_LEDGER_PATH: isolated, CALLS: calls, MARKER: marker };
      const run = spawnSync(process.execPath, ['test', fixture], {
        cwd: resolve(import.meta.dir, '../..'), env, encoding: 'utf8', timeout: 30_000,
      });
      expect(`${run.status}\n${run.stdout}\n${run.stderr}`).toContain('1 pass');
      expect(run.status).toBe(0);
      expect(readFileSync(marker, 'utf8')).toBe('ran');
      expect(readFileSync(prod, 'utf8')).toBe(prodBefore);
      expect(readFileSync(calls, 'utf8').trim().split('\n')).toEqual(['pr view 28000 --json state,mergeCommit']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('exact duplicate ledger rows are idempotent; conflicting rows are unmeasured', () => {
    expect(trainLedgerComponent(`${HEADER}\n${ROW}\n${ROW}`, 27890)).toMatchObject({ integrationPr: 27986, componentPr: 27890 });
    expect(trainLedgerComponent(`${HEADER}\n${ROW}\n${ROW.replace('27986', '28000')}`, 27890)).toBeNull();
    expect(trainLedgerComponent(`${HEADER}\n${ROW}\n${ROW.replace('\tc2\t', '\tc3\t')}`, 27890)).toBeNull();
    expect(trainLedgerComponent(`${HEADER}\n${ROW}\n${ROW.replace('\tmerged', '\tfailed')}`, 27890)).toBeNull();
    expect(trainLedgerComponent(`${HEADER}\n${ROW}`, 12345)).toBeNull();
  });

  test('merged integration PR must match ledger SHA prefix', () => {
    const opts = { ledgerText: `${HEADER}\n${ROW}`, trainPrView: () => ({ state: 'MERGED', mergeSha: SHA }) };
    expect(verifiedTrainLanding(27725, '/repo', opts)).toEqual({ componentPr: 27725, integrationPr: 27986, mergeSha: SHA, train: 'c2' });
    expect(verifiedTrainLanding(27725, '/repo', { ...opts, trainPrView: () => ({ state: 'OPEN', mergeSha: SHA }) })).toBeNull();
    expect(verifiedTrainLanding(27725, '/repo', { ...opts, trainPrView: () => ({ state: 'MERGED', mergeSha: 'b'.repeat(40) }) })).toBeNull();
  });
});
