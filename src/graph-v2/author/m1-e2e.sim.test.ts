import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getActiveGraphVersion, loadGraphPublishPolicy } from '../../graph-runner/graph-publish.js';
import { dispatchDeclaredGraphExternalEvent } from '../../graph-runner/graph-events.js';
import { emptyGraphCapabilityRegistry, registerGraphCapabilityContract, registerGraphCapabilityProviderDeclaration } from '../../graph-runner/capabilities.js';
import { createNotifyCapabilityProvider, NOTIFY_CHANNEL_CONTRACT } from '../../graph-runner/capability-providers/notify.js';
import { defaultProductionInProcessHandlers } from '../../graph-runner/in-process-registry.js';
import { decideGraphApproval, runGraph } from '../../graph-runner/runner.js';
import { createTaMakeHandler } from '../../graph-runner/ta-decide-make-handlers.js';
import { applyCanvasEdit, pinActiveGraph, readCanvasApplyHistory } from './apply-history.js';
import { authorGraph } from './author.js';
import { readFixture } from './scenarios.js';

test('chat draft passes all five checks and applies a new pinned version', async () => {
  const root = mkdtempSync(join(tmpdir(), 'canvas-m1-'));
  try {
    const fixture = readFixture('telegram-link-to-slack.yaml');
    const base = fixture.replace('Summarize Telegram links and post them to Slack', 'Earlier workflow');
    const draft = await authorGraph({ request: '텔레그램 링크 요약 → 슬랙', currentYaml: base }, {
      callLLM: async () => fixture, existingIds: () => new Set<string>(), maxAttempts: 1, // 출처: .rules/30-harness/testing-gates.md — the deterministic fixture is identical on every retry.
    });
    expect(draft.applicable).toBe(true);
    expect(draft.checks).toEqual({ schema: { pass: true }, lint: { pass: true }, cap: { pass: true }, scope: { pass: true }, dryRun: { pass: true } });
    const policy = loadGraphPublishPolicy();
    const applied = applyCanvasEdit({ baseYaml: base, nextYaml: draft.draftYaml, by: 'person:owner', why: 'Apply chat draft' }, { root, policy });
    expect(applied.ok && applied.changed).toBe(true);
    if (!applied.ok || !applied.changed) throw new Error('draft was not applied');
    expect(getActiveGraphVersion('telegram-link-to-slack', root, policy)?.activeVersion).toBe(applied.hash);
    expect(pinActiveGraph('telegram-link-to-slack', { root, policy })?.hash).toBe(applied.hash);
    expect(readCanvasApplyHistory('telegram-link-to-slack', { root, policy })).toHaveLength(1);

    const snapshot = pinActiveGraph('telegram-link-to-slack', { root, policy });
    if (!snapshot) throw new Error('missing applied snapshot');
    const slack: string[] = [];
    let registry = registerGraphCapabilityContract(emptyGraphCapabilityRegistry(), NOTIFY_CHANNEL_CONTRACT);
    registry = registerGraphCapabilityContract(registry, { id: 'extract.item@1', input: { type: 'object' }, output: { type: 'object' } });
    registry = registerGraphCapabilityProviderDeclaration(registry, { id: 'fake-web', provides: ['extract.item@1'], tier: 'free',
      invoke: async () => ({ ok: true, outcome: 'ok', result: { text: 'A page to summarize' } }) });
    registry = registerGraphCapabilityProviderDeclaration(registry, { id: 'fake-slack', provides: ['notify.channel@1'], tier: 'free',
      invoke: createNotifyCapabilityProvider(async message => { slack.push(message.text); return true; }) });
    const summaryMaker = async (req: { doneWhen: readonly string[] }) => ({ ok: true, ref: 'A fixed summary',
      checks: Object.fromEntries(req.doneWhen.map(check => [check, true])) });
    const deps = { root, capabilityProviders: registry, inProcessHandlers: { ...defaultProductionInProcessHandlers(),
      'ta-make': createTaMakeHandler({ makers: { summary: summaryMaker } }) } };
    const event = { eventId: 'telegram-1', type: 'telegram.message.link', dedupeKey: 'telegram-1', at: '2026-12-01T00:00:00Z',
      payload: { text: 'Summarize this page', url: 'https://example.test/page' } };
    const options = { registryRoot: root, stateRoot: root, weaveSignalDirs: false as const, graphRunOptions: { quiet: true, deps } };
    const first = await dispatchDeclaredGraphExternalEvent(snapshot.snapshotPath, event, options);
    expect(first.disposition).toBe('started');
    if (first.disposition !== 'started') throw new Error('event did not start');
    expect(first.state?.status).toBe('awaiting-approval');
    expect(slack).toEqual([]);
    const duplicate = await dispatchDeclaredGraphExternalEvent(snapshot.snapshotPath, event, options);
    expect(duplicate.disposition).toBe('duplicate');
    expect(slack).toEqual([]);
    decideGraphApproval(first.graphId, first.runId, 'approved', 'person:owner', root);
    const finished = await runGraph(snapshot.snapshotPath, { resumeRunId: first.runId, quiet: true, deps });
    expect(finished.status).toBe('done');
    expect(finished.path).toEqual(['fetch', 'summarize', 'worth-posting', 'approve-post', 'notify', 'done']);
    expect(slack).toEqual(['A fixed summary']);
    expect((await dispatchDeclaredGraphExternalEvent(snapshot.snapshotPath, event, options)).disposition).toBe('duplicate');
    expect(slack).toEqual(['A fixed summary']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);
