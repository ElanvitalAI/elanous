// REFUSED-IMPORT-SAYS-WHY — A refused import says which fault it was
// Drives runReversibly + importVmResult against fake devices in ctx.universeRoot.
import assert from 'node:assert/strict';
import { chmodSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { runReversibly } from '../../../rtcu/reversible-computer.js';
import { importVmResult, type LocalResultTarget, type VmResultDiff } from '../../../rtcu/vm-result-import.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const CANARY_BEFORE = 'CANARY_BEFORE_SECRET_9182';
const CANARY_AFTER = 'CANARY_AFTER_SECRET_7364';
const CANARY_LOCAL = 'CANARY_LOCAL_SECRET_5541';
const CANARY_LINKED = 'CANARY_LINKED_SECRET_3329';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'REFUSED-IMPORT-SAYS-WHY',
    title: 'A refused import says which fault it was',
    async run(ctx) {
      const root = mkdtempSync(join(ctx.universeRoot, 'refused-import-'));
      const readonlyDir = join(root, 'readonly-dir');
      try {
        const ledgerPath = resourceLedgerPath(root);
        const registered = writeHost({
          op: 'add',
          host: `sim-vm-${ctx.seed}`,
          health: 'ready',
          by: 'GUARDIAN',
          reason: 'refused import fault proof',
          kind: 'host',
          addTags: ['experiment:allowed'],
        }, { ledgerPath });
        if (registered.result !== 'applied') return simWorldFailure(registered.why, 'VM registration failed');

        const diffs: VmResultDiff[] = [
          { id: 'ok-diff', kind: 'file', target: 'ok-file', before: CANARY_BEFORE, after: CANARY_AFTER },
          { id: 'changed-diff', kind: 'file', target: 'changed-file', before: CANARY_BEFORE, after: CANARY_AFTER },
          { id: 'readonly-diff', kind: 'file', target: 'readonly-file', before: CANARY_BEFORE, after: CANARY_AFTER },
          { id: 'symlink-diff', kind: 'file', target: 'symlink-file', before: CANARY_BEFORE, after: CANARY_AFTER },
          { id: 'hardlink-diff', kind: 'file', target: 'hardlink-file', before: CANARY_BEFORE, after: CANARY_AFTER },
        ];

        const makeCard = async (tag: string) => {
          let state = 'suspended';
          return runReversibly(
            { kind: 'config-change', say: `Prepare ${tag}` },
            { graph: 'refused-import', run: `seed-${ctx.seed}-${tag}`, node: 'vm' },
            {
              ledgerPath,
              vmTargetFor: () => ({ vm: 'synthetic-guest', snapshot: 'clean' }),
              prlRun: args => {
                if (args[0] === 'resume') state = 'running';
                if (args[0] === 'suspend' || args[0] === 'snapshot-switch') state = 'suspended';
                return { status: 0, stdout: args[0] === 'status' ? `VM x exist ${state}\n` : '' };
              },
              runInVm: async () => ({ ok: true, reason: 'Prepared diffs', receipt: { what: 'VM result', diffs } }),
            },
          );
        };

        const okFile = join(root, 'ok-file');
        const changedFile = join(root, 'changed-file');
        mkdirSync(readonlyDir, { recursive: true });
        const readonlyFile = join(readonlyDir, 'readonly-file');
        const secretTarget = join(root, 'secret-target');
        const symlinkFile = join(root, 'symlink-file');
        const hardlinkFile = join(root, 'hardlink-file');

        writeFileSync(okFile, CANARY_BEFORE);
        writeFileSync(changedFile, CANARY_LOCAL);
        writeFileSync(readonlyFile, CANARY_BEFORE);
        writeFileSync(secretTarget, CANARY_LINKED);
        symlinkSync(secretTarget, symlinkFile);
        linkSync(secretTarget, hardlinkFile);

        const targets: LocalResultTarget[] = [
          { id: 'ok-file', kind: 'file', path: okFile },
          { id: 'changed-file', kind: 'file', path: changedFile },
          { id: 'readonly-file', kind: 'file', path: readonlyFile },
          { id: 'symlink-file', kind: 'file', path: symlinkFile },
          { id: 'hardlink-file', kind: 'file', path: hardlinkFile },
        ];

        // E1: A successful import says what it says today.
        const okRes = await importVmResult(await makeCard('ok'), { confirmed: true, diffId: 'ok-diff' }, targets);
        assert.equal(okRes.applied, true, `expected ok import to succeed, got ${JSON.stringify(okRes)}`);
        assert.equal(okRes.diffId, 'ok-diff');
        assert.equal(okRes.why, 'applied after the user confirmed');
        assert.equal(readFileSync(okFile, 'utf8'), CANARY_AFTER);

        // C1 (target changed): names the fault and says "make the diff again".
        const changedRes = await importVmResult(await makeCard('changed'), { confirmed: true, diffId: 'changed-diff' }, targets);
        assert.equal(changedRes.applied, false);
        assert.match(changedRes.why, /target changed/i, `expected target changed fault, got: ${changedRes.why}`);
        assert.match(changedRes.why, /make the diff again/i, `expected make the diff again, got: ${changedRes.why}`);
        assert.equal(readFileSync(changedFile, 'utf8'), CANARY_LOCAL);

        // C1 + U1 (folder not writable): names the fault and does NOT say "make the diff again".
        chmodSync(readonlyDir, 0o555);
        const readonlyRes = await importVmResult(await makeCard('readonly'), { confirmed: true, diffId: 'readonly-diff' }, targets);
        assert.equal(readonlyRes.applied, false);
        assert.match(readonlyRes.why, /not writable/i, `expected not writable fault, got: ${readonlyRes.why}`);
        assert.doesNotMatch(readonlyRes.why, /make the diff again|regenerate the diff/i, `unexpected diff-again advice for non-writable folder: ${readonlyRes.why}`);
        assert.equal(readFileSync(readonlyFile, 'utf8'), CANARY_BEFORE);

        // C1 (symlink): names the fault ("target is a link") and does NOT say "make the diff again".
        const symlinkRes = await importVmResult(await makeCard('symlink'), { confirmed: true, diffId: 'symlink-diff' }, targets);
        assert.equal(symlinkRes.applied, false);
        assert.match(symlinkRes.why, /target is a link/i, `expected link fault for symlink, got: ${symlinkRes.why}`);
        assert.doesNotMatch(symlinkRes.why, /make the diff again|regenerate the diff/i, `unexpected diff-again advice for symlink: ${symlinkRes.why}`);
        assert.equal(readFileSync(secretTarget, 'utf8'), CANARY_LINKED);

        // C1 (hard link): names the fault ("target is a link") and does NOT say "make the diff again".
        const hardlinkRes = await importVmResult(await makeCard('hardlink'), { confirmed: true, diffId: 'hardlink-diff' }, targets);
        assert.equal(hardlinkRes.applied, false);
        assert.match(hardlinkRes.why, /target is a link/i, `expected link fault for hard link, got: ${hardlinkRes.why}`);
        assert.doesNotMatch(hardlinkRes.why, /make the diff again|regenerate the diff/i, `unexpected diff-again advice for hard link: ${hardlinkRes.why}`);
        assert.equal(readFileSync(secretTarget, 'utf8'), CANARY_LINKED);
        assert.ok(/target changed/i.test(changedRes.why) && /make the diff again/i.test(changedRes.why) && /not writable/i.test(readonlyRes.why) && !/make the diff again|regenerate the diff/i.test(readonlyRes.why) && /target is a link/i.test(symlinkRes.why) && !/make the diff again|regenerate the diff/i.test(symlinkRes.why) && /target is a link/i.test(hardlinkRes.why) && !/make the diff again|regenerate the diff/i.test(hardlinkRes.why));

        // E2: The answer never holds the content of the file.
        for (const res of [okRes, changedRes, readonlyRes, symlinkRes, hardlinkRes]) {
          for (const secret of [CANARY_BEFORE, CANARY_AFTER, CANARY_LOCAL, CANARY_LINKED, 'BEFORE_SECRET_9182', 'AFTER_SECRET_7364', 'LOCAL_SECRET_5541', 'LINKED_SECRET_3329']) {
            assert.equal(JSON.stringify(res).includes(secret), false, 'answer leaked file content or an excerpt');
          }
        }

        ctx.recorder.event('rtcu.vm-result.refused-says-why', {
          changedWhy: changedRes.why,
          readonlyWhy: readonlyRes.why,
          symlinkWhy: symlinkRes.why,
          hardlinkWhy: hardlinkRes.why,
        });
        return { ok: true };
      } finally {
        try { chmodSync(readonlyDir, 0o755); } catch { /* ignore cleanup chmod error */ }
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
