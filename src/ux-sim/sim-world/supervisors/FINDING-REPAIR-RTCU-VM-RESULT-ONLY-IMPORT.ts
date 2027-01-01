import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runnerPolicy } from '../../../land-graph/win-receipt-runner-policy.js';
import type { PrlRun } from '../../../land-graph/win-scenario-prlctl-transport.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { importReversibleResult, runReversibleScript } from '../../../rtcu/reversible-run.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FINDING-REPAIR-RTCU-VM-RESULT-ONLY-IMPORT',
  title: 'Script export, malformed text and permission preservation through result import',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'finding-import-'));
    try {
      const ledgerPath = resourceLedgerPath(root), p = runnerPolicy().prl;
      assert.equal(writeHost({ op: 'add', host: `carrier-${ctx.seed}`, health: 'ready', by: 'GUARDIAN', reason: 'proof', kind: 'host',
        addTags: ['experiment:allowed', p.vm_tag + ':guest', p.snapshot_tag + ':clean'] }, { ledgerPath }).result, 'applied');
      const diffs = [
        { id: 'one', kind: 'file', target: 'one', before: 'old', after: 'new' },
        { id: 'two', kind: 'config', target: 'two', before: '\ufffd', after: 'replaced' },
      ];
      let state = 'suspended';
      const run: PrlRun = args => {
        const verb = args[0], body = args.at(-1)!;
        if (verb === 'list') return { status: 0, stdout: 'ID: 00000000-0000-0000-0000-000000000001' };
        if (verb === 'snapshot-list') return { status: 0, stdout: '{"{base}":{"name":"clean"}}' };
        if (verb === 'status') return { status: 0, stdout: `VM x exist ${state}\n` };
        if (verb === 'resume') state = 'running';
        if (verb === 'suspend' || verb === 'snapshot-switch') state = 'suspended';
        if (verb === 'exec') {
          if (body.includes('result-diffs.json')) return { status: 0, stdout: Buffer.from('\uFEFF' + JSON.stringify(diffs)).toString('base64') };
          if (body.includes('Test-Path')) return { status: 0, stdout: 'isolated' };
          if (body.includes(':ok')) return { status: 0, stdout: /'([\da-f-]+):ok'/u.exec(body)![1] + ':ok' };
        }
        return { status: 0, stdout: '' };
      };
      // The external guest supplies the export; the card itself comes from the shipped script runner.
      const script = `$diffs = @(@{id='one';kind='file';target='one';before='old';after='new'}, ` +
        `@{id='two';kind='config';target='two';before=[string][char]0xfffd;after='replaced'}); ` +
        `ConvertTo-Json -InputObject $diffs -Compress | Set-Content -Encoding UTF8 result-diffs.json`;
      const card = await runReversibleScript('config-change', script, { ledgerPath, connect: () => ({ run, sh: () => ({ status: 0, stdout: 'got' }) }) });
      assert.equal(card.receipt?.diffs?.length, 2, `expected 2 script receipt diffs, observed ${card.receipt?.diffs?.length}`);
      const one = join(root, 'one'), two = join(root, 'two'), bindings = join(root, 'bindings.json');
      writeFileSync(one, 'old'); writeFileSync(two, Buffer.from([0xff]));
      writeFileSync(bindings, JSON.stringify([{ id: 'one', kind: 'file', path: one }, { id: 'two', kind: 'config', path: two }]));
      const invalid = await importReversibleResult(JSON.stringify(card), bindings, 'two', true);
      assert.equal(invalid.applied, false, `expected malformed UTF-8 rejected, observed applied=${invalid.applied}`);
      assert.match(invalid.why, /regenerate the diff/, `expected the person to be sent to a new diff, observed ${invalid.why}`);
      assert.deepEqual(readFileSync(two), Buffer.from([0xff]), 'expected original malformed bytes unchanged');
      chmodSync(one, 0o666);
      const beforeMode = statSync(one).mode & 0o7777;
      const previousUmask = process.umask(0o022);
      let applied;
      try { applied = await importReversibleResult(JSON.stringify(card), bindings, 'one', true); }
      finally { process.umask(previousUmask); }
      assert.equal(applied.applied, true, `expected selected diff applied, observed ${JSON.stringify(applied)}`);
      assert.equal(readFileSync(one, 'utf8'), 'new');
      assert.deepEqual(readFileSync(two), Buffer.from([0xff]));
      const afterMode = statSync(one).mode & 0o7777;
      assert.equal(afterMode, beforeMode, `expected mode ${beforeMode.toString(8)}, observed ${afterMode.toString(8)}`);
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
