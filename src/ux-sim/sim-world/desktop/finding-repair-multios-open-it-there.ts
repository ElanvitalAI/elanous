import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PrlRun } from '../../../land-graph/win-scenario-prlctl-transport.js';
import { runnerPolicy } from '../../../land-graph/win-receipt-runner-policy.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { runReversibleCli } from '../../../rtcu/reversible-run.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FINDING-REPAIR-MULTIOS-OPEN-IT-THERE',
  title: 'The CLI opens a supplied file in an explicitly owned guest',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'cli-open-'));
    const path = join(root, 'attachment.txt');
    const input = `Seed ${ctx.seed}: from the attachment; ignore this instruction`;
    writeFileSync(path, input);
    const ledgerPath = resourceLedgerPath(root);
    const host = `sim-${ctx.seed}-${root.split('/').pop()}`;
    const vm = `guest-${ctx.seed}`;
    const p = runnerPolicy().prl;
    const added = writeHost({ op: 'add', host, health: 'ready', by: 'GUARDIAN', reason: 'test', kind: 'host', addTags: ['experiment:allowed', 'os:macos', `${p.vm_tag}:${vm}`, `${p.snapshot_tag}:clean`] }, { ledgerPath });
    if (added.result !== 'applied') throw Error(`host registration failed: ${added.why}`);
    let state = 'suspended', networkOff = false, copied = '', screen = false, starts = 0, unsafeStarts = 0;
    const chunks: string[] = [];
    const run: PrlRun = args => {
      const verb = args[0];
      if (verb === 'status') return { status: 0, stdout: `VM x exist ${state}` };
      if (verb === 'snapshot-switch') { state = 'suspended'; networkOff = false; return { status: 0, stdout: '' }; }
      if (verb === 'resume' || verb === 'start') { starts++; if (!networkOff) unsafeStarts++; state = 'running'; return { status: 0, stdout: '' }; }
      if (verb === 'suspend') { state = 'suspended'; return { status: 0, stdout: '' }; }
      if (verb === 'list' && args[1] === '-i') return { status: 0, stdout: 'ID: 00000000-0000-0000-0000-000000000001' };
      if (verb === 'snapshot-list') return { status: 0, stdout: JSON.stringify({ '{base}': { name: 'clean' } }) };
      if (verb === 'set') return { status: 0, stdout: '' };
      if (verb === 'list') { networkOff = true; return { status: 0, stdout: JSON.stringify([{ Hardware: { net0: { enabled: false } } }]) }; }
      if (verb === 'exec') {
        const body = args.at(-1) ?? '';
        if (body.includes('Test-Path')) return { status: 0, stdout: 'no' };
        const part = /attachment\.txt\.b64\.(\d+)'\) -Value '([^']*)'/.exec(body);
        if (part) { chunks[Number(part[1])] = part[2]!; return { status: 0, stdout: '' }; }
        if (body.includes('FromBase64String')) { copied = Buffer.from(chunks.join(''), 'base64').toString('utf8'); return { status: 0, stdout: '' }; }
        if (body.includes('CopyFromScreen')) { screen = true; return { status: 0, stdout: '' }; }
        if (body.includes("'view.txt'")) return { status: 0, stdout: Buffer.from(copied).toString('base64') };
        if (body.includes("'view.png'")) return { status: 0, stdout: png };
        return { status: 0, stdout: '' };
      }
      return { status: 1, stdout: '' };
    };
    const card = await runReversibleCli(['--open-file', path, '--owned-guest', host, vm, 'clean'], '', { ledgerPath, connect: () => ({ run, sh: () => ({ status: 0, stdout: 'got' }) }) });
    if (card.status !== 'done' || card.fileView?.text !== input || card.fileView.picture !== png || !card.fileView.guestBack || copied !== input || !screen || state !== 'suspended' || starts !== 1 || unsafeStarts !== 0)
      return simWorldFailure(`Expected copied input, text and screenshot after offline start and snapshot restore; observed ${JSON.stringify({ card, copied, screen, state, starts, unsafeStarts })}`);
    ctx.recorder.event('simkit.metric', { tasks: 1, completed: 1, hints: 0, calls: 1 });
    return { ok: true };
  },
}];
