import { expect, test } from 'bun:test';
import { simWorldScenarios } from './goal-case-repair-48e0f7cd-19482-1-proof.js';
import type { SimWorldScenarioContext } from '../types.js';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

test('the scoped relay SimKit scene returns a passing verdict', async () => {
  const events: unknown[] = [];
  const ctx = { recorder: { event: (_name: string, value: unknown) => events.push(value) } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events).toEqual([{ status: 403, calls: 1, code: 'spot-scope', problems: [] }]);
});

test('the real relay scene is green, red without the repair, and green again', () => {
  const scene = fileURLToPath(new URL('./goal-case-repair-48e0f7cd-19482-1-proof.ts', import.meta.url));
  const server = fileURLToPath(new URL('../../../llm/brain-relay/server.ts', import.meta.url));
  const childCode = `
    import { plugin } from 'bun';
    import { readFileSync } from 'node:fs';
    const server = ${JSON.stringify(server)};
    const was = "return refuse('spot-scope', 403, capsule, { detail: \`requested backend: \${requested}; allowed backends: \${spot.backends.join(', ')}\` }, requested);";
    const without = "return refuse('spot-scope', 403, capsule, {}, requested);";
    plugin({ name: 'scope-cut', setup(build) {
      build.onResolve({ filter: /brain-relay\\/server\\.js$/ }, () => ({ path: server }));
      build.onLoad({ filter: /brain-relay\\/server\\.ts$/ }, () => {
        const source = readFileSync(server, 'utf8');
        if (source.split(was).length !== 2) throw new Error('expected exactly one repair to cut');
        return { contents: process.env.SCOPE_CUT === 'yes' ? source.replace(was, without) : source, loader: 'ts' };
      });
    }});
    const { simWorldScenarios } = await import(${JSON.stringify(scene)});
    const result = await simWorldScenarios[0].run({ recorder: { event() {} } });
    console.log(JSON.stringify(result));
  `;
  const run = (cut: boolean) => {
    const child = spawnSync(process.execPath, ['-e', childCode], { encoding: 'utf8', env: { ...process.env, SCOPE_CUT: cut ? 'yes' : 'no' } });
    expect({ status: child.status, stderr: child.stderr }).toEqual({ status: 0, stderr: '' });
    return JSON.parse(child.stdout) as { ok: boolean; diff?: string };
  };
  const before = run(false), removed = run(true), restored = run(false);
  expect([before, removed, restored]).toEqual([{ ok: true }, { ok: false, diff: 'requested backend missing; allowed scope missing' }, { ok: true }]);
});
