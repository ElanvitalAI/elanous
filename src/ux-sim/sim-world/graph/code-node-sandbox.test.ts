// GRAPH-CODE-NODE-SANDBOX (D6 · D6a) — bun test harness covering seeds 1..5 × legacy+graph
// (file-ref only · inline refused · isolated container · network blocked by default · Ed25519 signature check · Dify/n8n import · empty/oversized FU edges).
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './code-node-sandbox.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function makeDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

for (const engine of ['legacy', 'graph'] as const) {
  for (const seed of [1, 2, 3, 4, 5]) {
    test(`code_node_sandbox (engine=${engine}, seed=${seed}): dify+n8n tool run.code · container isolation · network block · signature refusal · empty/large FU edges`, async () => {
      const events: Array<{ kind: string; data: unknown }> = [];
      const ctx: SimWorldScenarioContext = {
        world: 'graph',
        scenarioId: 'GRAPH-CODE-NODE-SANDBOX',
        seed,
        engine,
        universeRoot: makeDir(`sim-code-sandbox-${engine}-s${seed}-`),
        recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
        random: () => 0.5,
        device: () => { throw new Error('no device'); },
      } as unknown as SimWorldScenarioContext;

      const outcome = await simWorldScenarios[0]!.run(ctx);
      expect(outcome).toEqual({ ok: true });
      const rec = events.find((e) => e.kind === 'graph:code-node-sandbox')?.data as Record<string, unknown>;
      expect(rec).toMatchObject({
        difyOutcome: 'ok',
        n8nOutcome: 'ok',
        inlineRefused: 'refused-inline',
        fileReadFailed: 'refused-file-read',
        signatureMismatch: 'refused-signature',
        networkBlocked: 'network-blocked',
        emptyFile: 'refused-empty-file',
        oversizedFile: 'refused-file-too-large',
        profileDisabled: 'refused-profile',
        addedNewKinds: 0,
      });
    });
  }
}
