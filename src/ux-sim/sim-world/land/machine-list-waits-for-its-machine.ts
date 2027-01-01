// WAITS-FOR-ITS-MACHINE (12-30: 1,366 letters nobody could answer, and up to 35 long runs a day that measured nothing): a check whose
// kind of machine is not there stays on the list, is not started, and asks nobody. It is measured as soon as the machine or a receipt is there.
import { strict as assert } from 'node:assert';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { bundleBody, bundlesCanMove, machineDoors } from '../../../land-graph/machine-live.js';
import { collectMachines, policy, runBundles, type BundleDoors } from '../../../land-graph/machine-bundles.js';
import { adapterJournal } from '../../../land-graph/machine-adapter-retry.js';
import { runnerJournal, runnerPolicy, type measureWindows } from '../../../land-graph/win-receipt-runner.js';
import { winPolicy } from '../../../land-graph/win-real-machine-policy.js';
import { runTick } from '../../../judge-butler/body.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import type { SimWorldScenario } from '../types.js';

type Input = Parameters<typeof measureWindows>[0];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MACHINE-LIST-WAITS-FOR-ITS-MACHINE',
  title: 'A real-machine check without its machine waits on the list and asks nobody',
  async run(ctx) {
    const root = ctx.universeRoot, head = 'a'.repeat(40);
    const pr = (number: number, file: string) => ({ number, head, title: 'change', files: [file] });
    assert.deepEqual(collectMachines(root, pr(1, 'src/platform/win-a.ts'), true), ['needs a real Windows']);
    assert.deepEqual(collectMachines(root, pr(2, 'src/platform/win-b.ts'), true), ['needs a real Windows']);
    assert.deepEqual(collectMachines(root, pr(3, 'scripts/mac/a.sh'), false), ['needs a real Mac']);
    const receipts = new Map<number, string>(), bodies = new Map<string, string>();
    let asked = 0;
    let hosts: ReturnType<NonNullable<Input['hosts']>> = [];
    const input = { root, repo: root, now: () => Date.parse('2026-12-30T08:00:00Z'), open: () => [], hosts: () => hosts,
      store: { inspect: (p: { number: number }) => { asked += 1; return receipts.get(p.number) ?? 'missing'; } } } as unknown as Input;
    const doors: BundleDoors = { ...machineDoors(input), publish: (topic, items) => { bodies.set(topic, bundleBody(topic, items)); }, followUp() {} };

    // New checks are put on the list once; after that there is nothing to start a run for.
    assert.equal(bundlesCanMove(input), true);
    assert.equal(await runBundles(root, doors), 'done');
    assert.equal(bundlesCanMove(input), false);
    assert.equal(await runBundles(root, doors), 'done');
    assert.equal(bodies.get('windows'), `Needs a real Windows (2)\n- #1 @ ${head}\n- #2 @ ${head}`);
    assert.equal(bodies.get('mac'), `Needs a real Mac (1)\n- #3 @ ${head}`);
    // Two rounds without a machine: no attempt spent, no letter written.
    assert.deepEqual([runnerJournal(root), adapterJournal(root), join(root, 'msg', 'messages.db')].map(existsSync), [false, false, false]);
    ctx.recorder.event('machine-list.waits', { bodies: Object.fromEntries(bodies), attempts: 0, letters: 0 });

    // A receipt that came by another road is taken in without any machine.
    receipts.set(1, 'receipt-pass');
    assert.equal(bundlesCanMove(input), true);
    assert.equal(await runBundles(root, doors), 'done');
    assert.equal(bodies.get('windows'), `Needs a real Windows (1)\n- #2 @ ${head}\n\nMeasured (1)\n- #1 @ ${head} — pass`);
    assert.deepEqual(collectMachines(root, pr(1, 'src/platform/win-a.ts'), true), []);
    assert.equal(bundlesCanMove(input), false);

    // A receipt that answers nothing for this change is read once, and not at every round.
    const receiptFile = join(root, winPolicy().receipt_dir, '2.jsonl');
    mkdirSync(dirname(receiptFile), { recursive: true });
    writeFileSync(receiptFile, 'one\n');
    asked = 0;
    for (const round of [1, 2, 3]) {
      assert.equal(bundlesCanMove(input), round === 1);
      assert.equal(await runBundles(root, doors), 'done');
      assert.equal(asked, 1);
    }
    writeFileSync(receiptFile, 'one\ntwo\n');
    assert.equal(bundlesCanMove(input), true);
    assert.equal(await runBundles(root, doors), 'done');
    assert.equal(asked, 2);
    ctx.recorder.event('machine-list.receipt-read-once', { rounds: 4, receipts: 2, asked });

    // A Windows machine is there: the waiting check may start again.
    const p = runnerPolicy();
    hosts = [{ host: 'win-sim', tags: [p.host_tag, 'role:' + p.host_role], roles: [], hq: false, paid: false, paidApproved: false, health: 'healthy' }];
    assert.equal(bundlesCanMove(input), true);
    hosts = [];
    assert.equal(bundlesCanMove(input), false);

    // The program for the other machines arrives: the Mac check is measured at its first attempt.
    const adapter = join(root, policy.adapter);
    writeFileSync(adapter, `#!/bin/sh\nread input\ncase "$input" in *mac/3/*) echo '{"mac/3/${head}":"pass"}';; *) echo '{}';; esac\n`);
    chmodSync(adapter, 0o755);
    assert.equal(await runBundles(root, doors), 'done');
    assert.equal(bodies.get('mac'), `Measured (1)\n- #3 @ ${head} — pass`);
    const tries = readFileSync(adapterJournal(root), 'utf8').trim().split('\n').map(line => JSON.parse(line) as { key: string; attempt: number });
    assert.deepEqual([...new Set(tries.filter(r => r.key.startsWith('mac/')).map(r => r.attempt))], [1]);
    // That program is there for the Mac only. The Windows check beside it was open in the same round, and was neither sent to it nor counted.
    assert.equal(bodies.get('windows')!.startsWith(`Needs a real Windows (1)\n- #2 @ ${head}`), true);
    assert.deepEqual([tries.filter(r => r.key.startsWith('windows/')), existsSync(runnerJournal(root)), existsSync(join(root, 'msg', 'messages.db'))], [[], false, false]);
    assert.equal(bundlesCanMove(input), false);
    // One round compares an answering receipt once.
    receipts.set(2, 'receipt-pass'); writeFileSync(receiptFile, 'one\ntwo\nthree\n'); asked = 0;
    assert.equal(await runBundles(root, doors), 'done');
    assert.equal(asked, 1);

    // The judge says it in the signature, and signs all the same.
    const id = 'WINDOWS-CHECK', now = new Date('2026-12-30T08:00:00Z');
    const cell = { id, title: id, owner: 'OP', status: 'yellow', doneCriterion: 'SimKit sim scene on Windows',
      evidence: `E4 sim 층 — runId scene-${ctx.seed} · 칸 ${id} · 명령: eln sim run supervisors/INSTALL · rc 0` };
    const tick = await runTick({ now, cells: [cell], version: '0.4.33', prFacts: new Map(), holds: [], hands: [], blocks: [] }, {
      memory: fileMemory(root), merged: new Set(), readCell: () => cell, freshFacts: () => new Map(),
      machineRequirements: c => collectMachines(root, { number: 0, head: c.id, title: c.title ?? c.id, files: [] }, false, c.doneCriterion),
      sign(_, evidence, __, by, commit) { commit(() => Object.assign(cell, { status: 'green', evidence, updatedBy: by.decidedBy })); },
      expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
    });
    assert.deepEqual(tick.signed, [id]);
    assert.match(cell.evidence, /Not checked on a real machine: needs a real Windows/);
    ctx.recorder.event('machine-list.said', { status: cell.status, evidence: cell.evidence });
    return { ok: true };
  },
}];
