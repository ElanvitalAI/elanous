import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PlaybookRunner, checkPlaybookSource } from '../../../kit/test-playbooks/index.js';
import { createAppDriver } from '../../../kit/test-playbooks/drivers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const recipe = `schema: recipe@1
kind: test
id: shortcut
title: { en: Shortcut, ko: 단축키 }
why: test
area: desktop
machines: [mac, windows]
steps:
  - id: launch
    do: app.open
    expect: { contains: closed }
  - id: open
    do: press
    keys: Mod+K
    expect: { visible: { text: Search } }
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PLAYBOOK-KEYS-FOR-EACH-SYSTEM', title: 'One shortcut on both systems',
  async run(ctx) {
    const root = ctx.universeRoot;
    const path = join(root, 'graphs/test-playbooks/shortcut.yaml');
    mkdirSync(join(root, 'graphs/test-playbooks'), { recursive: true });
    const plain = checkPlaybookSource(recipe.replace('Mod+K', 'Enter'));
    if (!plain.ok || plain.playbook?.steps[1]?.keys !== 'Enter') return simWorldFailure(`expected plain key Enter unchanged; observed ${JSON.stringify(plain)}`);
    const rejected = checkPlaybookSource(recipe.replace('Mod+K', 'Cmd+K'));
    const problem = rejected.issues.find(i => i.line === 14 && i.message === 'step open uses Cmd on both systems; use Mod instead');
    if (!problem) return simWorldFailure(`expected Cmd rejection at line 14; observed ${JSON.stringify(rejected.issues)}`);
    for (const key of ['Ctrl', 'Control', 'Option', 'Win', 'Windows', 'Super']) {
      const checkedKey = checkPlaybookSource(recipe.replace('Mod+K', `${key}+K`));
      if (checkedKey.ok || !checkedKey.issues.some(i => i.line === 14 && i.message.includes('mac/windows pair'))) return simWorldFailure(`expected ${key} rejection at line 14 with a mac/windows pair suggestion; observed ${JSON.stringify(checkedKey.issues)}`);
    }
    const multiline = checkPlaybookSource(recipe.replace('keys: Mod+K', 'keys:\n      - Enter\n      - Ctrl+K'));
    if (multiline.ok || !multiline.issues.some(i => i.line === 16 && i.message.includes('mac/windows pair'))) return simWorldFailure(`expected Ctrl rejection at line 16; observed ${JSON.stringify(multiline.issues)}`);
    const incomplete = checkPlaybookSource(recipe.replace('Mod+K', '{ mac: Cmd+K }'));
    if (incomplete.ok || !incomplete.issues.some(i => i.message.includes('press requires keys'))) return simWorldFailure(`expected missing windows key rejected; observed ${JSON.stringify(incomplete.issues)}`);
    const pair = recipe.replace('Mod+K', '{ mac: Cmd+K, windows: Ctrl+K }').replace('text: Search', 'text: { mac: Search Mac, windows: Search Windows }');
    const checked = checkPlaybookSource(pair);
    if (!checked.ok) return simWorldFailure(`expected complete system pairs accepted; observed ${JSON.stringify(checked.issues)}`);
    const invalidText = checkPlaybookSource(recipe.replace('text: Search', 'text: { mac: Search }'));
    if (invalidText.ok) return simWorldFailure(`expected incomplete text pair rejected; observed ${JSON.stringify(invalidText)}`);
    for (const [label, source] of [['shared', recipe], ['pair', pair], ['legacy', recipe.replace('Mod+K', 'Enter')]] as const) {
      writeFileSync(path, source);
      for (const kind of ['mac', 'windows'] as const) {
        const events: Array<{ type?: string; key?: string; modifiers?: number }> = [];
        let opened = false;
        const title = label !== 'pair' ? 'Search' : kind === 'mac' ? 'Search Mac' : 'Search Windows';
        class FakeSocket {
          onopen: (() => void) | null = null;
          onmessage: ((event: { data: string }) => void) | null = null;
          onerror: (() => void) | null = null;
          onclose: (() => void) | null = null;
          constructor(_url: string) { queueMicrotask(() => this.onopen?.()); }
          send(data: string) {
            const message = JSON.parse(data) as { id: number; method: string; params: { type?: string; key?: string; modifiers?: number } };
            if (message.method === 'Input.dispatchKeyEvent') {
              events.push(message.params);
              if (message.params.type === 'keyDown' && (label === 'legacy' ? message.params.key === 'Enter' && message.params.modifiers === 0 : message.params.key === 'K' && message.params.modifiers === (kind === 'mac' ? 4 : 2))) opened = true;
            }
            const text = opened ? title : 'closed';
            const result = message.method === 'Runtime.evaluate' ? { result: { value: { text, visible: { text } } } } : {};
            queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ id: message.id, result }) }));
          }
          close() {}
        }
        const fakeFetch: typeof fetch = Object.assign(async () => Response.json([{ type: 'page', url: 'http://127.0.0.1:1234/app', webSocketDebuggerUrl: 'ws://fake' }]), { preconnect: () => { throw new Error('unexpected preconnect'); } });
        const driver = createAppDriver({ port: 1234, fetch: fakeFetch, webSocket: FakeSocket as unknown as typeof WebSocket, timeoutMs: 500 });
        const runner = new PlaybookRunner({ root, stateRoot: join(root, `${label}-${kind}`), commit: 'abcdef0', runLimitMs: 3000,
          drivers: { app: driver }, acquireMachine: () => ({ row: { id: kind, kind, entry: {} } as never, reason: 'synthetic', lease: null }), releaseMachine: () => {} });
        const run = await runner.run('shortcut', { kind });
        const steps = runner.show(run.id).steps;
        const expected = label === 'legacy' ? 'Enter' : kind === 'mac' ? 'Cmd+K' : 'Ctrl+K';
        const modifier = kind === 'mac' ? 'Meta' : 'Control';
        const mask = kind === 'mac' ? 4 : 2;
        if (run.state !== 'ok' || steps[1]?.keys !== expected || (label === 'legacy' ? !events.some(e => e.type === 'keyDown' && e.key === 'Enter' && e.modifiers === 0) : !events.some(e => e.type === 'keyDown' && e.key === modifier && e.modifiers === mask) || !events.some(e => e.type === 'keyDown' && e.key === 'K' && e.modifiers === mask))) return simWorldFailure(`expected ${label} ${kind}: ${expected}, ${modifier}/${mask}, box ${title}, recorded ${expected}; observed ${JSON.stringify({ state: run.state, events, steps })}`);
        const recordedExpected = steps[1]?.expected as { visible?: { text?: unknown } } | undefined;
        if (recordedExpected?.visible?.text !== title) return simWorldFailure(`expected resolved text ${title}; observed ${JSON.stringify(recordedExpected)}`);
        ctx.recorder.event('shortcut', { label, kind, events, recorded: steps[1].keys });
      }
    }
    return { ok: true };
  },
}];
