import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listActions, readActions } from './list.js';

test('outbound calls and the built-in shared actions coexist without aliases or extra operations', () => {
  const root = mkdtempSync(join(tmpdir(), 'actions-merge-'));
  const ours = join(root, 'ours');
  mkdirSync(ours);
  const file = (id: string, kind: string, run: string) => `version: action@1\nid: ${id}\ntitle: { ko: 보기, en: View }\nkind: ${kind}\nrun: ${run}\n`;
  try {
    writeFileSync(join(ours, 'a.yaml'), file('send', 'send-out', '{ call: { address: "https://example.com/", method: POST, inputs: [] } }'));
    writeFileSync(join(ours, 'b.yaml'), file('texts.add', 'keep', '{ do: texts.add }'));
    writeFileSync(join(ours, 'c.yaml'), file('clipboard.put', 'own-device', '{ do: clipboard.put }'));
    writeFileSync(join(ours, 'd.yaml'), file('alias', 'keep', '{ do: texts.add }'));
    writeFileSync(join(ours, 'e.yaml'), file('extra', 'send-out', '{ call: { address: "https://example.com/", method: POST, inputs: [] }, extra: true }'));
    const result = readActions({ ours, mine: '' });
    expect(result.actions.map(action => action.id)).toEqual(['send', 'texts.add', 'clipboard.put']);
    expect(result.actions[0]?.run).toEqual({ call: { url: 'https://example.com/', method: 'POST', headers: {}, fixed: {}, inputs: [] } });
    expect(result.broken).toEqual(['d.yaml', 'e.yaml']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('both address formats list input names without exposing their addresses', () => {
  const root = mkdtempSync(join(tmpdir(), 'actions-list-merge-'));
  try {
    const file = (id: string, call: string) => `version: action@1\nid: ${id}\ntitle: { ko: 보기, en: View }\nkind: send-out\nrun: { call: ${call} }\n`;
    writeFileSync(join(root, 'a.yaml'), file('vault', '{ host: hooks.example.com, secretRef: own-call.1234, method: POST, values: {}, blanks: [] }'));
    writeFileSync(join(root, 'b.yaml'), file('direct', '{ address: "https://example.com/private", method: POST, inputs: [order] }'));
    expect(listActions({ ours: root, mine: '' })).toEqual({ actions: [
      { id: 'vault', title: { ko: '보기', en: 'View' }, kind: 'send-out', blanks: [] },
      { id: 'direct', title: { ko: '보기', en: 'View' }, kind: 'send-out', blanks: ['order'] },
    ], broken: [] });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
