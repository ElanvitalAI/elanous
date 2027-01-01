// FU-EDGE-BROWSER-LOCALE-KR-SITES — test the test through its real Bun entry point.
// The finding concerns the worker test itself, not only the underlying bridge.
// Changes: tests only — the existing bridge already implements the certificate handoff; this PR strengthens behavioral coverage and its simulator proof.
// The landing gate reads the PR body, so this rationale must also be added there by HQ.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { krSiteBridge } from '../browser-world/kr-site-friction.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-EDGE-BROWSER-LOCALE-KR-SITES',
  title: 'Certificate handoff test requires real report and decision; certificate report and manual handoff are behaviorally verified',
  async run(ctx) {
    const testFile = 'src/nexus/worker-registry/browser-worker.test.ts';
    const source = readFileSync(testFile, 'utf8');
    if (!source.includes("expect(bridge.ledger.get(decision.receipt.id)).toMatchObject({ status: 'ok', action: 'kr-site-handoff', card: report.card.id });")) return simWorldFailure('worker-test-missing-decision-ledger-check');
    const test = spawnSync(process.execPath, ['test', testFile, '--test-name-pattern', 'records existing browser coverage for Korean-document and certificate-handoff scene'], { encoding: 'utf8', timeout: 30000 });
    if (test.status !== 0 || !test.stderr.includes('1 pass')) return simWorldFailure('worker-handoff-test-failed');

    const bridge = krSiteBridge(ctx.universeRoot);
    const report = await bridge.run({ verb: 'kr-site-handoff', ctx: { url: 'https://site.example/application?token=private', title: 'private', input: 'certificate' } });
    if (report.status !== 'waiting' || report.receipt.code !== 'kr-site-certificate'
      || report.card.manualBrowserAction !== true || report.card.browserTarget !== 'person-browser'
      || report.card.url !== 'https://site.example/application' || bridge.ledger.get(report.receipt.id)?.card !== report.card.id)
      return simWorldFailure('certificate report did not persist a manual card');
    const decision = await bridge.decide(report.card.id, 'approve', 'companion');
    if (decision.status !== 'ok' || decision.text !== 'Approved. Complete this action in the browser tab.'
      || bridge.ledger.card(report.card.id)?.status !== 'approved' || !('receipt' in decision)
      || bridge.ledger.get(decision.receipt.id)?.status !== 'ok' || bridge.ledger.list().length !== 2
      || JSON.stringify({ rows: bridge.ledger.list(), cards: bridge.ledger.cards() }).includes('private'))
      return simWorldFailure('certificate decision did not persist manual handoff');
    ctx.recorder.event('certificate.handoff', { status: decision.status });

    {
      const report = await bridge.run({ verb: 'kr-site-handoff', ctx: { url: 'https://site.example/application?secret=1', title: 'Application', input: 'certificate' } });
      if (report.status !== 'waiting' || report.receipt.code !== 'kr-site-certificate' || report.card.browserTarget !== 'person-browser' || !report.card.manualBrowserAction || bridge.ledger.get(report.receipt.id)?.card !== report.card.id) return simWorldFailure('certificate-report-not-recorded');
      const decision = await bridge.decide(report.card.id, 'approve', 'companion');
      if (decision.status !== 'ok' || decision.text !== 'Approved. Complete this action in the browser tab.' || bridge.ledger.card(report.card.id)?.status !== 'approved' || !('receipt' in decision) || bridge.ledger.get(decision.receipt.id)?.status !== 'ok') return simWorldFailure('manual-decision-not-recorded');
      ctx.recorder.event('certificate.report-and-decision', { status: decision.status });
    }

    // Mutate the actual bridge at the outside of the focused test: if either path is broken,
    // that exact test must fail even while the unmodified menu still advertises certificates.
    const modulePath = resolve(import.meta.dir, '../../../browser-world/bridge.ts');
    const policyPath = resolve(import.meta.dir, '../../../browser-world/policy.ts');
    const testPath = resolve(import.meta.dir, '../../../nexus/worker-registry/browser-worker.test.ts');
    for (const mode of ['normal', 'no-help', 'bad-report', 'bad-decision'] as const) {
      const preload = join(ctx.universeRoot, `${mode}.ts`);
      writeFileSync(preload, `import { mock } from 'bun:test';\n` + (mode === 'no-help'
        ? `import * as actual from ${JSON.stringify(policyPath)};\nconst original = actual.parseWorldPolicy;\nmock.module(${JSON.stringify(policyPath)}, () => ({ ...actual, parseWorldPolicy: (...args) => { const p = original(...args); return { ...p, verbs: p.verbs.map(v => ({ ...v, help: '', label: v.id })) }; } }));\n`
        : mode === 'normal' ? ''
        : `import * as actual from ${JSON.stringify(modulePath)};\nclass BrokenBridge extends actual.WorldBridge { async ${mode === 'bad-report' ? 'run' : 'decide'}() { return { status: 'refused', text: 'injected failure' }; } }\nmock.module(${JSON.stringify(modulePath)}, () => ({ ...actual, WorldBridge: BrokenBridge }));\n`));
      const child = spawnSync(process.execPath, ['test', '--preload', preload, testPath, '-t', 'records existing browser coverage for Korean-document and certificate-handoff scene'], {
        encoding: 'utf8', timeout: 30000, env: { ...process.env, HOME: ctx.universeRoot, TMPDIR: ctx.universeRoot },
      });
      const expectedSuccess = mode === 'normal' || mode === 'no-help';
      const output = `${child.stdout}\n${child.stderr}`;
      if (child.status === null || (child.status === 0) !== expectedSuccess
        || !output.includes(expectedSuccess ? '1 pass' : '1 fail'))
        return simWorldFailure(`focused test did not detect ${mode}: exit ${child.status}`);
      ctx.recorder.event('certificate.test', { mode, exit: child.status });
    }
    return { ok: true };
  },
}];
