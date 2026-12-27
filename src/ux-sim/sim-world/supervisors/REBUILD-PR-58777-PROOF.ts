import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { simWorldScenarios as landScenarios } from '../land/desktop-types-clean-1226-rest-u1.js';
import type { SimWorldScenario } from '../types.js';

const files = ['apps/desktop/src/member-preload.ts', 'apps/desktop/src/credit-redeem/preload.ts'] as const;

function isModule(source: string): boolean {
  return ts.isExternalModule(ts.createSourceFile('preload.ts', source, ts.ScriptTarget.Latest, true));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-58777-PROOF',
  title: 'Desktop preload isolation and synthetic bridge boundaries',
  async run(ctx) {
    // Exercise the actual land scenario, including its joint TS2451 check and IPC calls.
    const original = landScenarios.find(s => s.id === 'DESKTOP-TYPES-CLEAN-1226-REST-U1');
    assert.ok(original, 'land scenario must remain registered in its module');
    assert.deepEqual(await original.run(ctx), { ok: true });

    const sources = files.map(path => readFileSync(path, 'utf8'));
    assert.deepEqual(sources.map(isModule), [true, true]);
    // A script with both module markers removed is not isolated: guard the guard.
    assert.equal(isModule(sources[0].replace(/export\s*\{\s*\}\s*;?/g, '')), false);

    const bridges: Record<string, any> = {};
    const calls: unknown[][] = [];
    const listeners: Record<string, (event: unknown, value: unknown) => void> = {};
    const electron = {
      contextBridge: { exposeInMainWorld: (name: string, api: unknown) => { bridges[name] = api; } },
      ipcRenderer: {
        invoke: (...args: unknown[]) => { calls.push(args); return Promise.resolve('synthetic-result'); },
        on: (channel: string, listener: (event: unknown, value: unknown) => void) => { listeners[channel] = listener; },
      },
    };
    for (const source of sources) {
      const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
      runInNewContext(js, { exports: {}, require: (name: string) => { assert.equal(name, 'electron'); return electron; } });
    }
    assert.deepEqual(Object.keys(bridges).sort(), ['elanousGrant', 'elanousMember']);
    assert.ok(Object.isFrozen(bridges.elanousMember));
    assert.ok(Object.isFrozen(bridges.elanousGrant));
    assert.equal(await bridges.elanousMember.action('member'), 'synthetic-result');
    assert.equal(await bridges.elanousGrant.preview('code', null), 'synthetic-result');
    assert.equal(await bridges.elanousGrant.accept('code', 'relay'), 'synthetic-result');
    await bridges.elanousGrant.listCodes();
    await bridges.elanousGrant.removeCode('grant');
    await bridges.elanousGrant.practiceStatus('code');
    await bridges.elanousGrant.disconnectPractice('code');
    await bridges.elanousGrant.codexInstalled();
    await bridges.elanousGrant.openCodex();
    assert.deepEqual(calls, [
      ['elanous:member:action', 'member'], ['elanous:grant:preview', 'code', null],
      ['elanous:grant:accept', 'code', 'relay'], ['elanous:codes:list'], ['elanous:codes:remove', 'grant'],
      ['elanous:practice:status', 'code'], ['elanous:practice:disconnect', 'code'],
      ['elanous:practice:codex-installed'], ['elanous:practice:open-codex'],
    ]);
    let link: unknown;
    bridges.elanousGrant.onGrantLink((value: unknown) => { link = value; });
    assert.deepEqual(Object.keys(listeners), ['elanous:grant:link']);
    const payload = { code: 'code', relay: null };
    listeners['elanous:grant:link']({ ignored: true }, payload);
    assert.equal(link, payload);
    ctx.recorder.event('rebuild-pr-58777', { modules: 2, bridgeCalls: calls.length, linkDelivered: true });
    return { ok: true };
  },
}];
