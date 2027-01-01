// LLM-ACCOUNT-SELF-CHECK-LIVE-REST-E1 — Stale usage sample triggers one fresh measurement in live account self-check
// Done-when: 사용률 표본 낡음 = 재측정 한 번
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import {
  decideAccountSelfCheck,
  runLiveAccountSelfCheck,
} from '../../../kit/resource-facts/llm-account-self-check.js';
import {
  llmUsageCachePath,
  readLlmUsageSnapshot,
  writeLlmUsageSnapshot,
} from '../../../statusline/sources/llm-usage.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

/** A copy of the product inside the test world: links to the checkout, and one file with its own text. The checkout stays as it is. */
function copyWithOneFileChanged(copyRoot: string, file: string, text: string): string {
  const shipped = resolve(import.meta.dir, '../../../..');
  mkdirSync(copyRoot, { recursive: true });
  symlinkSync(join(shipped, 'node_modules'), join(copyRoot, 'node_modules'));
  symlinkSync(join(shipped, 'graphs'), join(copyRoot, 'graphs'));
  let from = shipped;
  let to = copyRoot;
  const parts = file.split('/');
  for (const [i, part] of parts.entries()) {
    if (i > 0) {
      for (const name of readdirSync(from)) if (name !== part) symlinkSync(join(from, name), join(to, name));
    }
    from = join(from, part);
    to = join(to, part);
    if (i < parts.length - 1) mkdirSync(to);
  }
  writeFileSync(to, text, { flag: 'wx' }); // a new file: never through a link into the checkout
  return to;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'LLM-ACCOUNT-SELF-CHECK-LIVE-REST-E1',
    title: 'Stale usage sample triggers one fresh measurement in live account self-check',
    async run(ctx) {
      const nowMs = Date.parse('2026-12-25T00:00:00.000Z');
      const staleTs = nowMs - 15 * 60_000;
      const cachePath = llmUsageCachePath(ctx.universeRoot);

      // 1) Stale usage sample (codex:default=20%, stale) -> triggers ONE fresh measurement (codex:default=100%, third=40%).
      writeLlmUsageSnapshot(cachePath, {
        ts: staleTs,
        accounts: [
          { provider: 'codex', account: 'default', usedPercent: 20, status: 'ok' },
          { provider: 'codex', account: 'third', usedPercent: 40, status: 'ok' },
        ],
      });

      let refreshCalls = 0;
      const refreshUsage = () => {
        refreshCalls += 1;
        writeLlmUsageSnapshot(cachePath, {
          ts: nowMs,
          accounts: [
            { provider: 'codex', account: 'default', usedPercent: 100, status: 'ok' },
            { provider: 'codex', account: 'third', usedPercent: 40, status: 'ok' },
          ],
        });
        return readLlmUsageSnapshot(cachePath);
      };

      const res = runLiveAccountSelfCheck(
        { host: 'minim5', provider: 'codex', account: 'default', leased: false },
        { stateRoot: ctx.universeRoot, now: () => nowMs, refreshUsage },
      );
      ctx.recorder.event('llm-account-self-check.live', {
        refreshed: res.refreshed,
        refreshCount: res.refreshCount,
        refreshCalls,
        stale: res.stale,
        usedPercent: res.reading.usedPercent,
        action: res.decision?.action ?? null,
      });

      if (!res.refreshed || res.refreshCount !== 1 || refreshCalls !== 1) {
        return simWorldFailure(
          `expected exactly 1 fresh measurement on stale sample, got refreshed=${res.refreshed} refreshCount=${res.refreshCount} refreshCalls=${refreshCalls}`,
        );
      }
      if (res.stale || res.reading.usedPercent !== 100) {
        return simWorldFailure(
          `expected refreshed reading usedPercent=100 and stale=false, got stale=${res.stale} usedPercent=${res.reading.usedPercent}`,
        );
      }
      const expectedAction = { kind: 'lease', provider: 'codex', to: 'third', usedPercent: 40 };
      if (!res.decision || !isDeepStrictEqual(res.decision.action, expectedAction)) {
        return simWorldFailure(
          `expected lease decision ${JSON.stringify(expectedAction)}, got ${JSON.stringify(res.decision)}`,
        );
      }

      // 2) Second check immediately after uses the fresh snapshot and does not remeasure.
      const res2 = runLiveAccountSelfCheck(
        { host: 'minim5', provider: 'codex', account: 'default', leased: false },
        { stateRoot: ctx.universeRoot, now: () => nowMs, refreshUsage },
      );
      if (res2.refreshed || res2.refreshCount !== 0 || refreshCalls !== 1) {
        return simWorldFailure(
          `expected 0 remeasurements on fresh sample, got refreshed=${res2.refreshed} refreshCount=${res2.refreshCount} refreshCalls=${refreshCalls}`,
        );
      }

      // 3) Stale sample where refresh fails -> still only 1 measurement attempt, fails closed (decision=null, usedPercent=null).
      const failRoot = join(ctx.universeRoot, 'fail-case');
      writeLlmUsageSnapshot(llmUsageCachePath(failRoot), {
        ts: staleTs,
        accounts: [
          { provider: 'codex', account: 'default', usedPercent: 100, status: 'ok' },
          { provider: 'codex', account: 'third', usedPercent: 40, status: 'ok' },
        ],
      });
      let failRefreshCalls = 0;
      const resFail = runLiveAccountSelfCheck(
        { host: 'minim5', provider: 'codex', account: 'default', leased: false },
        {
          stateRoot: failRoot,
          now: () => nowMs,
          refreshUsage: () => {
            failRefreshCalls += 1;
            return null;
          },
        },
      );
      if (!resFail.refreshed || resFail.refreshCount !== 1 || failRefreshCalls !== 1 || !resFail.stale || resFail.reading.usedPercent !== null || resFail.decision !== null) {
        return simWorldFailure(
          `expected fail-closed result with 1 refresh attempt, got ${JSON.stringify(resFail)} failRefreshCalls=${failRefreshCalls}`,
        );
      }

      // 4) E1: existing pure decideAccountSelfCheck remains pinned.
      const pinned = decideAccountSelfCheck(
        { host: 'minim5', provider: 'codex', account: 'default', usedPercent: 100, leased: false },
        [
          { account: 'default', status: { kind: 'subscription', weeklyUsedPercent: 100 } },
          { account: 'third', status: { kind: 'subscription', weeklyUsedPercent: 40 } },
        ],
      );
      if (!pinned || !isDeepStrictEqual(pinned.action, expectedAction)) {
        return simWorldFailure(`expected pinned decideAccountSelfCheck action, got ${JSON.stringify(pinned)}`);
      }

      // 5) Counterfactual: remove only the stale-sample branch, not its timeout export or imports.
      // The change goes into a copy inside the test world, run in a fresh process: the checkout is only read,
      // so a run that is cut off, or another test beside it, never sees the changed file.
      const productFile = 'src/kit/resource-facts/llm-account-self-check.ts';
      const productPath = join(import.meta.dir, '../../../..', productFile);
      const productSource = readFileSync(productPath, 'utf8');
      const branch = 'if (isUsageSampleStale(snap, nowMs, staleAfterMs)) {';
      const disabledBranch = 'if (false && isUsageSampleStale(snap, nowMs, staleAfterMs)) {';
      if (productSource.split(branch).length !== 3) {
        return simWorldFailure(`counterfactual anchor must occur twice (one live branch and one final stale guard), observed ${productSource.split(branch).length - 1}`);
      }
      const mutatedSource = productSource.replace(branch, disabledBranch);
      const copyRoot = join(ctx.universeRoot, 'product-copy');
      const copyPath = copyWithOneFileChanged(copyRoot, productFile, mutatedSource);
      const productUrl = pathToFileURL(copyPath).href;
      const usageUrl = pathToFileURL(join(copyRoot, 'src/statusline/sources/llm-usage.ts')).href;
      const mutationRoot = join(ctx.universeRoot, 'counterfactual');
      const childScript = `
        const { runLiveAccountSelfCheck } = await import(${JSON.stringify(productUrl)});
        const { llmUsageCachePath, readLlmUsageSnapshot, writeLlmUsageSnapshot } = await import(${JSON.stringify(usageUrl)});
        const nowMs = ${nowMs};
        const staleTs = nowMs - 15 * 60 * 1000;
        const cachePath = llmUsageCachePath(${JSON.stringify(mutationRoot)});
        writeLlmUsageSnapshot(cachePath, { ts: staleTs, accounts: [
          { provider: 'codex', account: 'default', usedPercent: 20, status: 'ok' },
          { provider: 'codex', account: 'third', usedPercent: 40, status: 'ok' },
        ] });
        let refreshCalls = 0;
        const refreshUsage = () => {
          refreshCalls += 1;
          writeLlmUsageSnapshot(cachePath, { ts: nowMs, accounts: [
            { provider: 'codex', account: 'default', usedPercent: 100, status: 'ok' },
            { provider: 'codex', account: 'third', usedPercent: 40, status: 'ok' },
          ] });
          return readLlmUsageSnapshot(cachePath);
        };
        const result = runLiveAccountSelfCheck(
          { host: 'minim5', provider: 'codex', account: 'default', leased: false },
          { stateRoot: ${JSON.stringify(mutationRoot)}, now: () => nowMs, refreshUsage },
        );
        console.log(JSON.stringify({ refreshed: result.refreshed, refreshCount: result.refreshCount, refreshCalls, stale: result.stale, usedPercent: result.reading.usedPercent }));
      `;
      const child = spawnSync(process.execPath, ['-e', childScript], {
        cwd: copyRoot,
        encoding: 'utf8',
        timeout: 60_000,
        env: { ...process.env, FORCE_COLOR: '0' },
      });
      if (child.error || child.status !== 0) {
        return simWorldFailure(`counterfactual child failed: ${child.error?.message ?? `exit ${child.status}: ${child.stderr ?? ''}`}`);
      }
      const childOutput = `${child.stdout ?? ''}`.trim().split('\n').at(-1) ?? '';
      let observed: unknown;
      try {
        observed = JSON.parse(childOutput);
      } catch {
        return simWorldFailure(`counterfactual child returned invalid JSON: ${childOutput}`);
      }
      if (!observed || typeof observed !== 'object' || Array.isArray(observed)
        || typeof (observed as Record<string, unknown>).refreshed !== 'boolean'
        || typeof (observed as Record<string, unknown>).refreshCount !== 'number'
        || typeof (observed as Record<string, unknown>).refreshCalls !== 'number') {
        return simWorldFailure(`counterfactual child returned an invalid result: ${childOutput}`);
      }
      const expected = { refreshed: true, refreshCount: 1, refreshCalls: 1 };
      const actual = observed && typeof observed === 'object' ? observed as Record<string, unknown> : null;
      const mutationDetected = !actual
        || actual.refreshed !== expected.refreshed
        || actual.refreshCount !== expected.refreshCount
        || actual.refreshCalls !== expected.refreshCalls;
      ctx.recorder.event('llm-account-self-check.counterfactual-red', { expected, observed });
      if (!mutationDetected) {
        return simWorldFailure(`counterfactual did not turn red: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
      }
      if (readFileSync(productPath, 'utf8') !== productSource) {
        return simWorldFailure('the scene must leave the product file in the checkout as it was');
      }

      ctx.recorder.event('simkit.metric', {
        tasks: 4,
        completed: 4,
        hints: 0,
        calls: refreshCalls + failRefreshCalls,
        costUsd: 0,
        timeMs: 1,
      });
      return { ok: true };
    },
  },
];
