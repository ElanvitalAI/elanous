import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bodyNodeInput, createBodyHandler, loadBodyHandlerPolicy, nextBodies, parseBodyHandlerPolicy } from './body-handler.js';
import { loadHeteroBodyContract } from '../kit/hetero-body/contract.js';

const c = loadHeteroBodyContract();

test('the shipped body list has every door body and the inline line', () => {
  const p = loadBodyHandlerPolicy();
  for (const b of ['codex', 'claude', 'agy', 'elanous', 'claude-acp', 'child-harness']) expect(p.bodies[b]).toBeDefined();
  expect(Number.isSafeInteger(p.outputInlineMaxBytes)).toBe(true);
  expect(() => parseBodyHandlerPolicy('bodies: {}\ndrive: {}\n')).toThrow('output_inline_max_bytes');
});

test('the next bodies follow copilot fit for the kind, the pinned body first', () => {
  const p = parseBodyHandlerPolicy('bodies:\n  codex: { fit: { doc: 0.5 } }\n  claude: { fit: { doc: 0.9 } }\n  agy: { fit: { doc: 0.7 } }\n  ghost: { fit: { doc: 1 } }\ndrive: { part_timeout_ms: 1, output_inline_max_bytes: 1 }\n');
  expect(nextBodies(p, c, 'doc', 'codex')).toEqual(['codex', 'claude', 'agy']);
});

test('input refusals and an unknown body are named', async () => {
  expect(bodyNodeInput({ input: { ask: 'x', context: { workdir: '/nope' } } })).toEqual({ refused: 'body node: input.body is required' });
  const dir = mkdtempSync(join(tmpdir(), 'body-handler-'));
  try {
    const h = createBodyHandler({ doors: {}, installed: () => true });
    const r = await h({ graphId: 'g', runId: 'r', nodeId: 'n', input: { body: 'ghost', ask: 'x', context: { workdir: dir } }, outputs: {} });
    expect(r.outcome).toBe('failed');
    expect(r.error).toContain('ghost');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a body that answers ok hands its new files over with the receipt fields', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'body-handler-'));
  try {
    const h = createBodyHandler({ installed: () => true, doors: { mission: async (req) => { writeFileSync(join(req.workdir, 'a.md'), '# a'); return { ended: 'ok', text: 'done' }; } } });
    const r = await h({ graphId: 'g', runId: 'r', nodeId: 'n', input: { body: 'codex', ask: 'x', context: { workdir: dir } }, outputs: {} });
    expect(r.outcome).toBe('done');
    const res = r.result as Record<string, unknown>;
    for (const f of c.receiptFields) expect(res).toHaveProperty(f);
    expect(res.artifacts).toEqual(['a.md']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a signed-out body hands the node to the next body', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'body-handler-'));
  try {
    const h = createBodyHandler({ installed: () => true, doors: {
      acp: async () => ({ ended: 'error', text: 'Authentication required: Your Claude session has expired.' }),
      mission: async (req) => { writeFileSync(join(req.workdir, `${req.body}.md`), '# x'); return { ended: 'ok', text: 'ok' }; } } });
    const r = await h({ graphId: 'g', runId: 'r', nodeId: 'n', input: { body: 'claude-acp', ask: 'x', context: { workdir: dir } }, outputs: {} });
    expect(r.outcome).toBe('done');
    expect((r.evidence?.tried as { ended: string }[])[0]!.ended).toBe('unavailable');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
