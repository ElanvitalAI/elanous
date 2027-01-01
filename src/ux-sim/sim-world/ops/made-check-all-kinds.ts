// MADE-CHECK-ALL-KINDS — the real last-line wrapper checks each artifact before the chat keeps a creation claim.
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { withMadeNotice } from '../../../acp/made-notice.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

type Turn = Parameters<ReturnType<typeof withMadeNotice>>[0];
type Entry = { name: string; bytes: string | Buffer; mode?: number; missing?: boolean };
const CLAIM = 'I made all four files.';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');

async function say(root: string, entries: readonly Entry[]): Promise<{ text: string; kept: readonly string[] }> {
  const said: string[] = [], kept: string[] = [];
  const turn: Turn = {
    sessionId: 'sim-made-check', cwd: root, userText: 'Make an image, a model, a script, and an executable', isAborted: () => false,
    push: async (chunk) => { said.push(chunk); }, pushToolCall: async () => {}, pushToolResult: async () => {},
  };
  await withMadeNotice<Turn>(async (watched) => {
    for (const entry of entries) {
      const path = join(root, entry.name);
      await watched.pushToolCall({ id: entry.name, name: 'Write', args: { file_path: entry.name } });
      if (!entry.missing) { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, entry.bytes); if (entry.mode) chmodSync(path, entry.mode); }
      await watched.pushToolResult({ id: entry.name, name: 'Write', result: 'ok' });
    }
    await watched.push(CLAIM);
  }, { machineLocale: () => 'en-US', keep: (_id, text) => kept.push(text) })(turn);
  return { text: said.join(''), kept };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MADE-CHECK-ALL-KINDS',
  title: '그림, 3D, 실행 파일도 «만들었습니다» 앞에 실제로 있는지 본다',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'made-check');
    const valid = await say(join(root, 'valid'), [
      { name: 'picture.png', bytes: PNG },
      { name: 'model.gltf', bytes: JSON.stringify({ asset: { version: '2.0' }, meshes: [] }) },
      { name: 'script.js', bytes: 'const answer = 42;' },
      { name: 'tool', bytes: '#!/bin/sh\nprintf ok', mode: 0o755 },
    ]);
    for (const kind of ['picture.png', 'model.gltf', 'script.js', 'tool']) {
      if (valid.text !== CLAIM) return simWorldFailure(`${kind} was rejected although it opened`, valid.text);
    }
    if (valid.kept.length !== 0) return simWorldFailure('an opened artifact was rewritten as a warning', String(valid.kept.length));

    const invalid = await say(join(root, 'invalid'), [
      { name: 'broken.png', bytes: 'not an image' },
      { name: 'broken.gltf', bytes: JSON.stringify({ broken: true }) },
      { name: 'broken.js', bytes: 'const = broken' },
      { name: 'missing.exe', bytes: '', missing: true },
    ]);
    if (!invalid.text.includes('I could not open these files')) return simWorldFailure('unopenable artifacts were accepted', invalid.text);
    for (const kind of ['broken.png', 'broken.gltf', 'broken.js', 'missing.exe']) {
      if (!invalid.text.includes(kind)) return simWorldFailure(`${kind} was not named as unopenable`, invalid.text);
    }

    const empty = await say(join(root, 'empty'), [{ name: 'empty.png', bytes: Buffer.alloc(0) }]);
    if (!empty.text.includes('empty.png')) return simWorldFailure('an empty artifact was claimed', empty.text);
    if (empty.kept.length !== 1) return simWorldFailure('the empty artifact warning was not kept', String(empty.kept.length));
    ctx.recorder.event('ops.made-check-all-kinds', { valid: 'four literal kinds opened', invalid: 'four literal kinds refused', empty: 'one literal empty file refused' });
    return { ok: true };
  },
}];
