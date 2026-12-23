import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isolationCatalog, isolationTags, resolveCapsuleIsolation } from './capsule-isolation.js';
import { simWorldScenarios } from '../ux-sim/sim-world/enterprise/subagent-verb-watch-l0.js';
import { runSimWorlds } from '../ux-sim/sim-world/kernel.js';
import type { SimWorldScenarioContext } from '../ux-sim/sim-world/types.js';

test('isolationTags derives verb:watch from params.verb and resolves L0', () => {
  const tags = isolationTags({ verb: 'watch' }, () => undefined);
  expect(tags).toEqual(['verb:watch']);
  expect(resolveCapsuleIsolation(tags, () => undefined)).toEqual({ level: 'L0', tag: 'verb:watch' });
});

test('L0 isolationCatalog keeps read-only ledger tools, strips write tools, and refuses unlisted calls in one line', async () => {
  const refused: string[] = [];
  const catalog = isolationCatalog(
    {
      definition: { name: 'watch', systemPrompt: '', tools: ['logs_query', 'Write', 'Bash'] },
      tools: [
        { name: 'logs_query', description: 'Read logs', parameters: { type: 'object', properties: {} } },
        { name: 'Write', description: 'Write file', parameters: { type: 'object', properties: {} } },
        { name: 'Bash', description: 'Run bash', parameters: { type: 'object', properties: {} } },
      ],
      dispatchTool: async (name) => ({ ok: name }),
    },
    { level: 'L0', tag: 'verb:watch' },
    '',
    { onRefusal: (info) => refused.push(info.line) },
  );
  expect(catalog.tools?.map(t => t.name)).toEqual(['logs_query']);
  expect(await catalog.dispatchTool!('logs_query', {})).toEqual({ ok: 'logs_query' });
  const writeRefusal = await catalog.onUnlistedTool!('Write', { file_path: 'x' });
  expect(writeRefusal).toBe('workspace-tool-refused: L0 disallows Write (over-reach)');
  expect(refused).toEqual(['workspace-tool-refused: L0 disallows Write (over-reach)']);
});

test('enterprise/SUBAGENT-VERB-WATCH-L0 runs green in both SimKit engines', async () => {
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'subagent-watch-l0-'));
  try {
    const events: string[] = [];
    const direct = await simWorldScenarios[0]!.run({
      universeRoot: root,
      engine: 'legacy',
      seed: 1,
      scenarioId: 'SUBAGENT-VERB-WATCH-L0',
      recorder: { event: (name: string) => events.push(name) },
    } as unknown as SimWorldScenarioContext);
    expect(direct).toEqual({ ok: true });
    expect(events).toContain('subagent.watch.l0');

    const result = await runSimWorlds({
      worldId: 'enterprise',
      seed: 1,
      engine: 'both',
      only: 'SUBAGENT-VERB-WATCH-L0',
      stateRoot: root,
      runId: 'watch-l0-unit',
      expectBaseFile: null,
      isolate: 'inline',
    });
    expect(result.scenarios.map(s => s.verdict)).toEqual(['pass', 'pass']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
