// GOAL-RTCU-REVERSIBLE-COMPUTER-PROOF (0.4.22 · RTCU-REVERSIBLE-COMPUTER).
//
// Drives the real entry point `runReversibly` with synthetic risky tasks against a fake Parallels (the guest keeps a
// dirty flag that only a snapshot switch clears) and a fake real PC whose state is hashed before and after.
//   C1/U1 — one task that works and one that fails: the first returns a result card + receipt, the second is rolled back
//           with a reason card; the guest is clean again after both; the real PC did not change.
//   C1    — applying to the real PC waits for the user's confirmation and never applies a rolled-back card.
//   E1    — VM unreachable (snapshot switch / resume fail) or rollback fails → needs-human, never the real PC; a void
//           restore carries no receipt.
//   stop  — no `experiment:allowed` host (an untagged personal host is never used) and an uncovered task kind.
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { runnerPolicy } from '../../../land-graph/win-receipt-runner-policy.js';
import { confirmReversibleScript, runReversibleScript } from '../../../rtcu/reversible-run.js';
import type { PrlRun } from '../../../land-graph/win-scenario-prlctl-transport.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { applyToRealPc, loadReversiblePolicy, runReversibly, type ReversibleCard, type ReversibleDeps, type RiskyTask } from '../../../rtcu/reversible-computer.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const SECRET = 'sk-proj-reversible9876543210SECRET';
type Mode = 'ok' | 'switch-fail' | 'resume-fail' | 'restore-fail';

function fakeParallels(mode: Mode) {
  const guest = { dirty: false, state: 'suspended' };
  let switches = 0;
  const run: PrlRun = args => {
    const [verb] = args;
    if (verb === 'status') return { status: 0, stdout: `VM x exist ${guest.state}\n` };
    if (verb === 'snapshot-switch') {
      switches += 1;
      if (mode === 'switch-fail' || (mode === 'restore-fail' && switches > 1)) return { status: 1, stdout: '' };
      guest.dirty = false;
      guest.state = 'suspended';
      return { status: 0, stdout: '' };
    }
    if (verb === 'resume') {
      if (mode === 'resume-fail') return { status: 1, stdout: '' };
      guest.state = 'running';
      return { status: 0, stdout: '' };
    }
    if (verb === 'suspend') guest.state = 'suspended';
    return { status: 0, stdout: '' };
  };
  return { run, guest };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RTCU-REVERSIBLE-COMPUTER-PROOF',
  title: 'Risky work runs in a VM snapshot first · failure rolls back in seconds · real PC changes only after the user confirms',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'reversible-'));
    const ledgerPath = resourceLedgerPath(root);
    const vmHost = `sim-vm-host-${ctx.seed}`;
    for (const [host, tags] of [[`sim-personal-${ctx.seed}`, ['os:macos', 'role:hand']], [vmHost, ['experiment:allowed', 'os:macos']]] as const) {
      const wr = writeHost({ op: 'add', host, health: 'ready', by: 'GUARDIAN', reason: 'reversible sim', kind: 'host', addTags: [...tags] }, { ledgerPath });
      if (wr.result !== 'applied') return simWorldFailure(wr.why, 'world host registration failed');
    }
    const realPc = { files: ['Documents/plan.md'], settings: { theme: 'light' }, apps: ['Notes'] };
    const realPcBefore = JSON.stringify(realPc);
    const calls: string[] = [];
    const task = (kind: string, say: string): RiskyTask => ({ kind, say });
    const mk = (mode: Mode, body: (guest: { dirty: boolean }) => { ok: boolean; reason: string }): { deps: ReversibleDeps; guest: { dirty: boolean; state: string } } => {
      const prl = fakeParallels(mode);
      return {
        guest: prl.guest,
        deps: {
          prlRun: prl.run, ledgerPath,
          vmTargetFor: h => ({ vm: `vm-${h.host}`, snapshot: '{clean}' }),
          async runInVm({ target, task: t }) {
            calls.push(`${t.kind}@${target?.vm ?? 'REAL-PC'}`);
            if (!target?.vm) { realPc.apps.push('Installed-on-real-pc'); return { ok: true, reason: 'ran outside a VM' }; }
            prl.guest.dirty = true;
            const out = body(prl.guest);
            return out.ok ? { ...out, receipt: { what: 'tool-1.2 installed · version check passed', sha256: 'abc123' } } : out;
          },
        },
      };
    };
    const ref = (n: string) => ({ graph: 'rtcu-reversible', run: `seed${ctx.seed}-${n}`, node: 'reversible' });
    const leak = (c: ReversibleCard) => JSON.stringify(c).includes(SECRET);

    // 1. C1/U1 — one working task, one failing task.
    const okRun = mk('ok', () => ({ ok: true, reason: 'tool installed' }));
    const okCard = await runReversibly(task('install', 'Install the PDF tool'), ref('ok'), okRun.deps);
    const failRun = mk('ok', () => ({ ok: false, reason: `installer exited with code 1 (${SECRET})` }));
    const failCard = await runReversibly(task('config-change', 'Turn off the firewall'), ref('fail'), failRun.deps);
    ctx.recorder.event('rtcu.reversible.ok-and-fail', { ok: okCard.status, fail: failCard.status, failMs: failCard.restore?.ms });
    if (okCard.status !== 'done' || !okCard.receipt || okCard.realPc.apply !== 'awaiting-user-confirm' || okCard.restore?.ok !== true
      || failCard.status !== 'rolled-back' || failCard.receipt || failCard.realPc.apply !== 'not-offered' || failCard.restore?.ok !== true
      || !failCard.result.includes('installer exited') || leak(failCard) || okRun.guest.dirty || failRun.guest.dirty
      || okRun.guest.state !== 'suspended' || failRun.guest.state !== 'suspended' || JSON.stringify(realPc) !== realPcBefore) {
      return simWorldFailure(JSON.stringify({ okCard, failCard, realPc }), 'risky work was not contained in the VM');
    }

    const slow = mk('ok', () => ({ ok: true, reason: 'completed' }));
    const slowCard = await runReversibly(task('install', 'Install the PDF tool'), ref('slow'), {
      ...slow.deps, policy: { ...loadReversiblePolicy(), restoreTargetMs: -1 },
    });
    if (slowCard.status !== 'needs-human' || slowCard.receipt || slowCard.realPc.apply !== 'not-offered'
      || !failCard.restore?.withinTarget || failCard.restore.ms > 10_000) {
      return simWorldFailure(JSON.stringify({ slowCard, failCard }), 'rollback budget did not invalidate approval');
    }

    // 2. C1 — the real PC only after the user confirms; a rolled-back card is never applied.
    const applied: string[] = [];
    const apply = async (r: { what: string }) => { applied.push(r.what); };
    const waiting = await applyToRealPc(okCard, { confirmed: false }, apply);
    const refused = await applyToRealPc(failCard, { confirmed: true }, apply);
    const confirmed = await applyToRealPc(okCard, { confirmed: true }, apply);
    ctx.recorder.event('rtcu.reversible.apply-gate', { waiting: waiting.applied, refused: refused.applied, confirmed: confirmed.applied });
    if (waiting.applied || refused.applied || !confirmed.applied || applied.length !== 1) {
      return simWorldFailure(JSON.stringify({ waiting, refused, confirmed, applied }), 'real PC apply gate failed');
    }

    // 3. E1 — VM unreachable or rollback failed → needs-human; the task body never reaches the real PC.
    const steps: Record<string, string> = {};
    for (const [name, mode] of [['switch', 'switch-fail'], ['resume', 'resume-fail'], ['restore', 'restore-fail']] as const) {
      const r = mk(mode, () => ({ ok: true, reason: 'would have worked' }));
      const c = await runReversibly(task('unknown-app', 'Open the unknown app'), ref(name), r.deps);
      steps[name] = `${c.status}:${c.step}:${c.receipt ? 'receipt' : 'no-receipt'}:${c.realPc.apply}`;
    }
    ctx.recorder.event('rtcu.reversible.vm-down-or-void', steps);
    if (steps.switch !== 'needs-human:snapshot-switch:no-receipt:not-offered' || steps.resume !== 'needs-human:resume:no-receipt:not-offered'
      || steps.restore !== 'needs-human:snapshot-restore:no-receipt:not-offered' || calls.some(c => c.includes('REAL-PC'))
      || JSON.stringify(realPc) !== realPcBefore) {
      return simWorldFailure(JSON.stringify({ steps, calls, realPc }), 'VM failure fell through to the real PC or kept a void result');
    }

    // 4. stop rules — no experiment:allowed host (a personal host is never used) · uncovered task kind.
    const bareRoot = mkdtempSync(join(ctx.universeRoot, 'reversible-bare-'));
    const bareLedger = resourceLedgerPath(bareRoot);
    writeHost({ op: 'add', host: `sim-personal-${ctx.seed}`, health: 'ready', by: 'GUARDIAN', reason: 'personal only', kind: 'host', addTags: ['os:macos'] }, { ledgerPath: bareLedger });
    const bare = mk('ok', () => ({ ok: true, reason: 'no-op' }));
    const noHost = await runReversibly(task('install', 'Install the PDF tool'), ref('nohost'), { ...bare.deps, ledgerPath: bareLedger });
    const other = await runReversibly(task('delete-everything', 'Wipe the disk'), ref('kind'), bare.deps);
    ctx.recorder.event('rtcu.reversible.stop-rules', { noHost: noHost.step, other: other.step });
    if (noHost.status !== 'needs-human' || noHost.step !== 'vm-select' || other.status !== 'needs-human' || other.step !== 'policy'
      || calls.some(c => c.includes('REAL-PC')) || calls.length !== 4 || JSON.stringify(realPc) !== realPcBefore) {
      return simWorldFailure(JSON.stringify({ noHost, other, calls }), 'stop rules did not hold');
    }

    // Drive the live script entry point with only the carrier boundary replaced.
    const carrier = `sim-carrier-${ctx.seed}`;
    const p = runnerPolicy().prl;
    const add = writeHost({ op: 'add', host: carrier, health: 'ready', by: 'GUARDIAN', reason: 'script carrier', kind: 'host',
      addTags: ['experiment:allowed', p.vm_tag + ':guest', p.snapshot_tag + ':clean'] }, { ledgerPath });
    if (add.result !== 'applied') return simWorldFailure(add.why, 'carrier registration failed');
    for (const mode of ['ok', 'failed', 'lost', 'shared', 'restore', 'busy'] as const) {
      const prl = fakeParallels('ok');
      const trace: string[] = [];
      const run: PrlRun = (args, ms) => {
        const [verb, vm] = args;
        const body = args.at(-1)!;
        if (verb === 'list') return { status: 0, stdout: 'ID: 00000000-0000-0000-0000-000000000001' };
        if (vm !== 'guest') trace.push('wrong-vm');
        if (verb === 'snapshot-list') return { status: 0, stdout: '{"{base}":{"name":"clean"}}' };
        if (verb === 'snapshot-switch') {
          trace.push('switch:' + body);
          if (mode === 'restore' && prl.guest.dirty) throw Error(SECRET);
        }
        if (verb === 'exec') {
          if (prl.guest.state !== 'running') trace.push('not-running');
          if (body.includes("Test-Path -LiteralPath 'result-diffs.json'")) {
            trace.push('export');
            return { status: 0, stdout: '' };
          }
          if (body.includes('Test-Path')) {
            trace.push('probe');
            return { status: 0, stdout: mode === 'shared' ? 'shared' : 'isolated' };
          }
          if (body.includes('Set-Content')) trace.push('put');
          if (body.includes(':ok')) {
            trace.push('task');
            prl.guest.dirty = true;
            if (mode === 'lost') throw Error(SECRET);
            const marker = /'([\da-f-]+):ok'/u.exec(body)?.[1];
            return { status: 0, stdout: marker + (mode === 'failed' ? ':failed' : ':ok') };
          }
        }
        return prl.run(args, ms);
      };
      const c = await runReversibleScript('config-change', 'Set-Content $env:TEMP\\sample.txt value', {
        ledgerPath, connect(host) {
          trace.push(host);
          return { run, sh(cmd) {
            trace.push(cmd.includes('rm -rf') ? 'unlock' : 'lock');
            return { status: 0, stdout: mode === 'busy' ? 'busy' : 'got' };
          } };
        },
      });
      const script = 'Set-Content $env:TEMP\\sample.txt value';
      let prompts = 0;
      let pcCalls = 0;
      const ports = {
        async confirm() { prompts++; return true; },
        async execute(body: string) {
          if (body !== script) throw Error('script changed');
          pcCalls++;
        },
      };
      const changed = await confirmReversibleScript(c, script + '; changed', ports);
      const declined = await confirmReversibleScript(c, script, { ...ports, confirm: async () => false });
      const [first, duplicate] = await Promise.all([
        confirmReversibleScript(c, script, ports), confirmReversibleScript(c, script, ports),
      ]);
      if (changed.applied || declined.applied || pcCalls !== (mode === 'ok' ? 1 : 0)
        || Number(first.applied) + Number(duplicate.applied) !== (mode === 'ok' ? 1 : 0)
        || prompts !== (mode === 'ok' ? 2 : 0)) {
        return simWorldFailure(JSON.stringify({ mode, changed, declined, first, duplicate, pcCalls, prompts }),
          'confirmation did not bind exactly one PC attempt to the verified script');
      }
      const expected = [carrier, 'lock'];
      if (mode !== 'busy') expected.push('switch:{base}', 'probe', ...(mode === 'shared' ? [] : ['put', 'task']),
        ...(['ok', 'restore'].includes(mode) ? ['export'] : []), 'switch:{base}', 'unlock');
      const status = mode === 'ok' ? 'done' : mode === 'failed' ? 'rolled-back' : 'needs-human';
      if (trace.join() !== expected.join() || c.status !== status || leak(c) || !!c.receipt !== (mode === 'ok')
        || c.realPc.touched || (mode !== 'ok' && c.realPc.apply !== 'not-offered')
        || (mode === 'restore' ? c.step !== 'snapshot-restore' || c.restore?.withinTarget : prl.guest.dirty)) {
        return simWorldFailure(JSON.stringify({ mode, trace, status: c.status, step: c.step }), 'script isolation or rollback failed');
      }
    }
    return { ok: true };
  },
}];
