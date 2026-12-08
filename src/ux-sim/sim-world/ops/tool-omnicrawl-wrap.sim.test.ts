import { expect, test } from 'bun:test';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('TOOL-OMNICRAWL-WRAP: the declared omni-crawl tool blocks denied invocations before probe or secrets', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'tool-omnicrawl-wrap-'));
  const worlds = resolve(import.meta.dir, '../../worlds');
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'ops', seed: 1, engine: 'graph', only: 'TOOL-OMNICRAWL-WRAP', runDir,
      packRoot: worlds,
      expectFile: join(worlds, 'expect', 'ops', 'tool-omnicrawl-wrap.json'),
      expectBaseFile: null,
    });
    expect(rows).toEqual([expect.objectContaining({ verdict: 'pass', scenario: 'TOOL-OMNICRAWL-WRAP' })]);
    const events = readFileSync(join(rows[0]!.dir, 'events.jsonl'), 'utf8')
      .trim().split('\n').map(line => JSON.parse(line) as { kind: string; data: Record<string, unknown> });
    const evidence = events.filter(({ kind }) => kind === 'skill-tool.omnicrawl')[0]!.data;
    expect(evidence).toEqual(expect.objectContaining({
      cell: 'TOOL-OMNICRAWL-WRAP',
      declared: 'omni-crawl',
      denied: 4,
      blockedBeforeProbeOrSecrets: true,
      probeRanForCleanInput: true,
      secretCalls: ['FIRECRAWL_API_KEY', 'TAVILY_API_KEY'],
      receiptSteps: [{ step: 'search', rc: 0 }],
      output: 'research/news.json',
    }));
    expect(evidence.refusalMessages).toEqual([
      'Input refused by privacy policy (company: email address)',
      'Input refused by privacy policy (company: phone-like number)',
      'Input refused by privacy policy (undeclared field: contact or person-name field)',
      'Input does not match tool schema',
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 30_000);
