import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chatWatch } from '../../../domains/chat-watch.js';
import { clearNode, type Piece } from '../../../land-graph/train/clear-sweep.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CLEAR-TYPECHECK-D60E56CAFEFA-PROOF',
  title: 'Chat watch typecheck remains repaired across main sweeps',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const out = join(ctx.universeRoot, 'declarations');
    mkdirSync(out, { recursive: true });
    const compiler = spawnSync(join(repo, 'node_modules/.bin/tsgo'), [
      '--ignoreConfig', '--declaration', '--emitDeclarationOnly', '--skipLibCheck',
      '--target', 'es2022', '--module', 'esnext', '--moduleResolution', 'bundler',
      '--types', 'bun-types', '--outDir', out, join(repo, 'src/domains/chat-watch.ts'),
    ], { cwd: repo, encoding: 'utf8', timeout: 180000, maxBuffer: 8 * 1024 * 1024 });
    if (compiler.error || compiler.signal || (compiler.status !== 0 && compiler.status !== 1 && compiler.status !== 2)) {
      return { ok: false, diff: `compiler unavailable: ${compiler.error?.message ?? compiler.signal ?? compiler.status}` };
    }
    const diagnostics = `${compiler.stdout}\n${compiler.stderr}`.split('\n').filter(Boolean);
    if (compiler.status !== 0 && diagnostics.length === 0) return { ok: false, diff: 'compiler failed without diagnostics' };
    const target = diagnostics.filter(line => /src[\\/]domains[\\/]chat-watch\.ts\(.*error TS\d+/.test(line));
    assert.deepEqual(target, [], `chat-watch declaration errors: ${target.join(' | ')}`);
    const declaration = readFileSync(join(out, 'src/domains/chat-watch.d.ts'), 'utf8');
    assert.match(declaration, /export declare function chatWatch\(/);
    assert.match(declaration, /Observation/);
    assert.deepEqual(chatWatch({ verb: 'list' }, 'scene-chat', { stateDir: join(ctx.universeRoot, 'watches') }), { watches: [] });

    // The sweep pins a fake main and receives the real focused compiler result as its typecheck device.
    // Other remote checks and the judge are outside devices; none contact a host.
    const old = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    const seen: string[] = [];
    const main = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const ports = {
      pin: () => { seen.push('pin'); return main; },
      hosts: () => ['host-a', 'host-b', 'host-c', 'host-d'],
      launch: (p: Piece) => { if (p.check === 'typecheck') seen.push('typecheck'); return { state: 'running' as const }; },
      poll: (p: Piece) => ({ kind: 'ran' as const, rc: 0, commit: main, host: 'fake', ms: 1, stderr: Buffer.from(''),
        stdout: Buffer.from('__CLEAR_PIECE__=' + JSON.stringify({ ran: 1, failing: p.check === 'typecheck' ? target.map(() => 'src/domains/chat-watch.ts TS4058') : [] }) + '\n') }),
      collected() {}, alarm: () => { throw Error('unexpected alarm'); },
      judge: async () => ({ outcome: 'ok', signed: ['LANDED'], why: 'fake judge' }),
    };
    try {
      setElanousConfigDir(ctx.universeRoot, 'flag');
      const input = { vars: { stateRoot: ctx.universeRoot } };
      const start = new Date('2026-12-24T00:00:00.000Z');
      const sweep = async (now: Date) => {
        const batch = await clearNode('batch', { input, outputs: {} }, ports, now);
        assert.equal(batch.outcome, 'ok');
        let result = await clearNode('checks', { input, outputs: { batch } }, ports, now);
        for (let i = 0; result.outcome === 'pending' && i < 50; i++) result = await clearNode('checks', { input, outputs: { batch } }, ports, now);
        assert.equal(result.outcome, 'ok');
        const report = await clearNode('report', { input, outputs: { batch, review: { outcome: 'ok' }, judge: { outcome: 'ok' } } }, ports, now);
        assert.equal(report.outcome, 'ok');
        const rows = readFileSync(join(ctx.universeRoot, 'land-graph/clear.jsonl'), 'utf8').trim().split('\n');
        return JSON.parse(rows.at(-1)!);
      };
      const first = await sweep(start);
      assert.deepEqual(first.outputs.typecheck.failing, []);
      assert.equal(first.outputs.typecheck.outcome, 'ok');
      assert.equal((await clearNode('batch', { input, outputs: {} }, ports, new Date(+start + 4 * 3600_000 - 1))).outcome, 'idle');
      const second = await sweep(new Date(+start + 4 * 3600_000));
      assert.equal(second.main, main);
      assert.equal(second.outputs.typecheck.outcome, 'ok');
      assert.deepEqual(second.outputs.typecheck.fresh, []);
      assert.deepEqual(seen, ['pin', 'typecheck', 'pin', 'typecheck']);
      ctx.recorder.event('chat-watch.sweep', { targetDiagnostics: target, otherDiagnostics: diagnostics, sweeps: 2 });
      return { ok: true };
    } finally {
      if (old) setElanousConfigDir(old, source); else resetElanousConfigDir();
    }
  },
}];
