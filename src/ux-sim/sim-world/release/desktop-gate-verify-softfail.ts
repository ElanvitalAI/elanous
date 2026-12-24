import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { createRun, loadRun, markDone, readLedger, resumeFrom, runDir, saveRun, tickRelease, type ExecDeps } from '../../../release-loop/release-graph-exec.js';
import { desktopReleasePolicy } from '../../../../scripts/release-loop/desktop-build-node.js';
import { runDailyDesktop } from '../../../../scripts/release-loop/desktop-daily.js';
import { loadFeedPolicy } from '../../../../scripts/release-loop/desktop-feed-publish.js';
import { DESKTOP_GATE_FILE, VERIFY_RECEIPT_FILE, desktopVerifyGate, verifyFailureCauses, verifyPassedForDesktop, type DesktopVerifyGatePolicy } from '../../../kit/release-desktop-gate/index.js';
import type { SimWorldScenario } from '../types.js';

// DESKTOP-GATE-RESPECT-VERIFY-SOFTFAIL (0.4.19 · 12-18): a verify flake (nexus SIGINT cleanup > 8 s) was waived as advisory,
// yet the desktop tail required verify exit 0 → every installer and the Windows feed were skipped without a card, and an OP
// mark could not lift it. Chain and gate policy come from the policy file (no step-id literals · PLUGIN-ONLY-RATCHET).
const plan = parse(readFileSync(join(import.meta.dir, '../../../../graphs/policies/release-desktop-steps.yaml'), 'utf8')) as {
  steps_before: Array<{ id: string; needs: string[] }>; verify_gate: DesktopVerifyGatePolicy;
};
const chain = plan.steps_before.map(s => s.id);
const [BUILD] = chain as [string];
const VERIFY = plan.steps_before[0]!.needs[0]!;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-GATE-VERIFY-SOFTFAIL',
  title: 'Desktop tail runs after a waived verify flake or an OP mark, and blocks loudly on a desktop hard verify failure',
  async run(ctx) {
    const feed = loadFeedPolicy();
    const version = feed.windows_first_stable;
    const now = new Date('2026-12-18T22:04:00Z');
    const clock = { rehearsalAt: '2026-12-17T23:00Z', cutAt: '2026-12-18T19:00Z', publishAt: '2026-12-18T21:00Z' };

    // One isolated release run per case. Everything before the desktop tail is done; verify carries the case's state.
    const world = (name: string, verify: { exit: number; by: string; ref?: string }, receipt: object | null) => {
      const root = join(ctx.universeRoot, name);
      mkdirSync(root, { recursive: true });
      const planOptions = { railHqHost: null, pregateHosts: [], instanceRoot: root };
      const state = createRun(root, { version, quick: true, clock, prepDir: join(root, 'prepared') }, now, planOptions);
      for (const [id, step] of Object.entries(state.steps)) if (!chain.includes(id)) step.status = 'done';
      state.steps[VERIFY] = { ...state.steps[VERIFY]!, status: 'done', exit: verify.exit, by: verify.by, ...(verify.ref ? { ref: verify.ref } : {}) };
      saveRun(root, state);
      const logs = join(runDir(root, version), 'logs');
      mkdirSync(logs, { recursive: true });
      writeFileSync(join(logs, `${VERIFY}.rc`), String(verify.exit));
      if (receipt) writeFileSync(join(logs, VERIFY_RECEIPT_FILE), JSON.stringify(receipt));
      const started: string[] = [];
      const cards: string[] = [];
      const executor: ExecDeps = {
        now: () => now, stateRoot: root, mode: () => 'live', planOptions, probes: {} as ExecDeps['probes'],
        detect: async () => null, alive: () => true,
        post: (to, _kind, body) => { assert.equal(to, 'OP'); cards.push(body); return `card-${cards.length}`; },
        start(step) { started.push(step.id); return process.pid; },
      };
      return { root, logs, started, cards, executor, planOptions };
    };

    // The verify flake's own receipt: SIGINT cleanup overran → daemon not stopped (advisory), nothing desktop-relevant.
    const flake = { ok: false, causes: verifyFailureCauses({ ok: false, expectedVersion: version, installedVersion: version,
      steps: { install: 0, selfUpdate: 0 }, state: { memory: true, logs: 'ok' }, notesPage: 'ok', daemonStopped: false, nexusFirstRun: { ok: true } }) };
    assert.deepEqual(flake.causes, ['nexus-stop']);

    // ① soft-fail waiver → desktop-build starts · the gate verdict is recorded for the daily process.
    const soft = world('soft-fail', { exit: 1, by: 'graph(soft-fail)' }, flake);
    await tickRelease(version, soft.executor);
    assert.deepEqual(soft.started, [BUILD], 'a waived verify flake must not skip the desktop tail');
    const softGate = JSON.parse(readFileSync(join(soft.logs, DESKTOP_GATE_FILE), 'utf8')) as { pass: boolean; basis: string };
    assert.deepEqual([softGate.pass, softGate.basis], [true, 'soft-fail']);
    assert.ok(verifyPassedForDesktop(soft.logs, version), 'daily desktop honours the recorded gate');
    assert.ok(readLedger(soft.root, version).some(r => r.kind === 'desktop-gate-pass' && r.basis === 'soft-fail'));
    assert.deepEqual(soft.cards, []);
    // A new verify attempt voids the old receipt and verdict (no stale pass or cause survives into the retry).
    resumeFrom(soft.root, version, VERIFY, 'OP', now, soft.planOptions, { alive: () => false });
    await tickRelease(version, soft.executor);
    assert.ok(soft.started.includes(VERIFY));
    assert.ok(!existsSync(join(soft.logs, DESKTOP_GATE_FILE)) && !existsSync(join(soft.logs, VERIFY_RECEIPT_FILE)));
    ctx.recorder.step('soft-fail-proceeds');

    // ② an OP mark (exit stays 1, the 0.4.19 trap) → desktop-build starts.
    const marked = world('mark', { exit: 1, by: 'graph' }, null);
    markDone(marked.root, version, VERIFY, 'OP', 'evidence/20261219/verify-0419', now, marked.planOptions);
    await tickRelease(version, marked.executor);
    assert.deepEqual(marked.started, [BUILD], 'an OP mark must lift the desktop tail');
    assert.ok(readLedger(marked.root, version).some(r => r.kind === 'desktop-gate-pass' && r.basis === 'mark'));
    ctx.recorder.step('mark-proceeds');

    // The 0.4.19 graph rerun (install rc 1 in the graph env, hand rerun passed): advisory, not an identity failure.
    assert.deepEqual(verifyFailureCauses({ ok: false, expectedVersion: version, installedVersion: null, steps: { install: 1, selfUpdate: null } }),
      ['cli-install', 'self-update']);
    // ③ desktop hard failure (the public release installs another version than this cut) → blocked · ledger row · one OP card.
    const wrong = verifyFailureCauses({ ok: false, expectedVersion: version, installedVersion: '0.0.1', steps: { install: 0, selfUpdate: 0 } });
    assert.deepEqual(wrong, ['cli-version']);
    const hard = world('hard', { exit: 1, by: 'graph(soft-fail)' }, { ok: false, causes: [...wrong, 'nexus-stop'] });
    writeFileSync(join(hard.logs, DESKTOP_GATE_FILE), JSON.stringify({ version, pass: true, basis: 'soft-fail', reason: 'stale' }));
    for (let i = 0; i < 3; i++) await tickRelease(version, hard.executor);
    assert.ok(!existsSync(join(hard.logs, DESKTOP_GATE_FILE)), 'a blocked verdict removes an old pass');
    assert.deepEqual(hard.started, [], 'a desktop hard verify failure still blocks');
    const after = loadRun(hard.root, version)!;
    for (const id of chain) assert.equal(after.steps[id]!.status, 'skipped');
    const rows = readLedger(hard.root, version);
    assert.ok(rows.some(r => r.kind === 'desktop-blocked' && r.step === BUILD && String(r.reason).includes('cli-version')));
    assert.equal(hard.cards.length, 1, 'one OP card at the root of the block, never silent, never a flood');
    assert.match(hard.cards[0]!, /desktop tail blocked/);
    assert.match(hard.cards[0]!, /--resume/);
    assert.ok(!verifyPassedForDesktop(hard.logs, version));
    const hardCut = join(ctx.universeRoot, 'hard-cut.sha');
    writeFileSync(hardCut, createHash('sha1').update(version).digest('hex'));
    await assert.rejects(runDailyDesktop([BUILD, version, join(hard.root, 'prepared'), hardCut], join(hard.logs, `${BUILD}.receipt.json`)),
      /Failed prerequisite: verify/, 'the real daily entry refuses the blocked verdict');
    ctx.recorder.step('hard-fail-blocks-with-card');

    // ④ repair off (the old exit-0-only rule) → the same waived flake is blocked: the policy accept list is what carries it.
    const off: DesktopVerifyGatePolicy = { ...plan.verify_gate, accept: [] };
    assert.equal(desktopVerifyGate({ status: 'done', exit: 1, by: 'graph(soft-fail)' }, flake, off).pass, false);
    assert.equal(desktopVerifyGate({ status: 'done', exit: 1, by: 'OP', ref: 'x' }, null, off).pass, false);
    // … and the daily desktop process without a recorded gate refuses on verify rc 1.
    const policy = desktopReleasePolicy();
    const bare = join(ctx.universeRoot, 'bare');
    mkdirSync(bare, { recursive: true });
    writeFileSync(join(bare, `${VERIFY}.rc`), '1');
    const cut = join(ctx.universeRoot, 'cut.sha');
    writeFileSync(cut, createHash('sha1').update(version).digest('hex'));
    await assert.rejects(runDailyDesktop([BUILD, version, join(ctx.universeRoot, 'prepared', policy.cli_dir), cut], join(bare, `${BUILD}.receipt.json`)),
      /Failed prerequisite: verify/);
    ctx.recorder.step('repair-off-blocks');
    return { ok: true };
  },
}];
