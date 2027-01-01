import { afterAll, expect, mock, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createSimWorldRecorder } from '../src/ux-sim/sim-world/recorder.js';
import { handleDesktopElanCards } from '../src/nexus/api/desktop-elan-cards.js';
import { simWorldScenarios } from '../src/ux-sim/sim-world/ops/weave-palette-no-hq-kits-1213.js';

const root = mkdtempSync(join(tmpdir(), 'palette-62466-'));
afterAll(() => { mock.restore(); rmSync(root, { recursive: true, force: true }); });
async function run(name: string) {
  const universeRoot = join(root, name);
  const recorder = createSimWorldRecorder({ dir: join(universeRoot, 'record'), world: 'ops', scenario: 'WEAVE-PALETTE-NO-HQ-KITS-1213-OPS', engine: 'graph', seed: 1 });
  return simWorldScenarios[0]!.run({ world: 'ops', universeRoot, seed: 1, engine: 'graph', scenarioId: 'WEAVE-PALETTE-NO-HQ-KITS-1213-OPS', recorder, readProduct: (path: string) => readFileSync(path, 'utf8'), random: () => 0.5, device: <T>(id: string): T => { throw new Error(id); } });
}

test('unmodified API keeps the real scene green', async () => {
  expect(await run('normal')).toEqual({ ok: true });
}, 30000);

test('repeated, concurrent and interrupted readers preserve the same palette', async () => {
  const shared = join(root, 'shared');
  const reader = resolve(import.meta.dir, '../src/ux-sim/sim-world/ops/weave-palette-restart-child.ts');
  const launch = () => Bun.spawn([process.execPath, reader, shared], { stdout: 'pipe', stderr: 'pipe' });
  const collect = async (child: ReturnType<typeof launch>) => {
    const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    if (code !== 0) throw new Error(`palette reader exited ${code}: ${err}`);
    expect(code).toBe(0);
    return JSON.parse(out);
  };
  const first = await collect(launch());
  const second = await collect(launch());
  expect(second).toEqual(first);
  expect(first.fresh.hqCards).toEqual([]);
  expect(first.hq.hqCards).toContain('dsp');
  const [a, b] = await Promise.all([collect(launch()), collect(launch())]);
  expect(a).toEqual(first);
  expect(b).toEqual(first);

  const module = resolve(import.meta.dir, '../src/ux-sim/sim-world/ops/weave-palette-no-hq-kits-1213.ts');
  const code = `import { readPalette } from ${JSON.stringify(module)}; await readPalette(${JSON.stringify(join(shared, 'fresh'))}, false); console.log('fresh-read-complete'); await new Promise(() => setInterval(() => {}, 1000));`;
  const interrupted = Bun.spawn([process.execPath, '-e', code], { stdout: 'pipe', stderr: 'pipe' });
  const stream = interrupted.stdout.getReader();
  const signal = await stream.read();
  expect(new TextDecoder().decode(signal.value)).toContain('fresh-read-complete');
  interrupted.kill();
  await interrupted.exited;
  stream.releaseLock();
  expect(await collect(launch())).toEqual(first);
}, 90000);

test('real scene rejects API misclassifying YAML HQ dsp as product', async () => {
  const realHandler = handleDesktopElanCards;
  mock.module('../src/nexus/api/desktop-elan-cards.js', () => ({
    handleDesktopElanCards: (...args: Parameters<typeof handleDesktopElanCards>) => {
      const response = realHandler(...args);
      return { ok: response.ok, status: response.status, async json() {
        const body = await response.json() as { cards: { id: string; audience: string }[] };
        const dsp = body.cards.find(card => card.id === 'dsp');
        if (!dsp || dsp.audience !== 'hq') throw new Error('Missing HQ dsp in API response');
        dsp.audience = 'product';
        return body;
      } };
    },
  }));
  const verdict = await run('misclassified');
  expect(verdict.ok).toBe(false);
  if (verdict.ok) throw new Error('Expected failure verdict');
  expect(verdict.reason).toBe('Weave palette audience differs from the fresh and HQ expectations');
  const match = /^Expected (.*); observed (.*); failure /.exec(verdict.diff ?? '');
  expect(match).not.toBeNull();
  const expected = JSON.parse(match![1]!);
  const observed = JSON.parse(match![2]!);
  expect(expected.hq.hqCards).toContain('dsp');
  expect(observed.hq.hqCards).not.toContain('dsp');
  expect(observed.fresh.hqCards).toEqual([]);
}, 30000);
