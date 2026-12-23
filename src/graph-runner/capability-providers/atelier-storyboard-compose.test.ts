import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { toEdl, type Shotlist } from '../../kit/atelier-storyboard/shotlist.js';
import { createStoryboardComposeRegistry } from './atelier-storyboard-compose.js';
import type { StoryboardEdl } from '../../video-pipeline/recipes/hyperframes.js';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { defaultCapabilityRegistryForGraph } from '../plugin-graph-providers.js';
import { lastJsonObject, runGraph } from '../runner.js';

test('storyboard graph loads its registered capability and refuses missing input', async () => {
  const root = mkdtempSync(join(tmpdir(), 'storyboard-graph-'));
  try {
    const graph = resolve(import.meta.dir, '../../../graphs/atelier-storyboard/graph.yaml');
    const capabilityProviders = await defaultCapabilityRegistryForGraph(graph);
    expect(capabilityProviders.providers[0]?.provides).toEqual(['atelier.storyboard-compose@1']);
    const state = await runGraph(graph, { input: {}, deps: { root, capabilityProviders }, quiet: true });
    expect(state.status).toBe('failed');
    expect(lastJsonObject(state.nodes.find(node => node.nodeId === 'compose')?.output)).toMatchObject({ outcome: 'fail', error: 'unbound graph input reference: $input.board' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('graph passes an exported EDL to the shared render boundary', async () => {
  const root = mkdtempSync(join(tmpdir(), 'storyboard-graph-ok-'));
  try {
    const board = { brief: { aspect: '16:9' }, scenes: [{ shots: [
      { id: 'a', dur_s: 2, action: 'First', capture: { kind: 'capture' } },
      { id: 'b', dur_s: 2, action: 'Second', capture: { kind: 'terminal' } },
      { id: 'c', dur_s: 2, action: 'Third' },
    ] }] } as Shotlist;
    writeFileSync(join(root, 'storyboard.edl'), toEdl(board));
    for (const name of ['01-a.mp4', '02-b.mp4', '03-c.mp4']) writeFileSync(join(root, name), 'clip');
    const command: NonNullable<StoryboardEdl['run']> = (bin, args) => {
      const result = { ok: true, code: 0, signal: null, out: '', err: '' };
      if (bin === 'hyperframes') writeFileSync(args[args.indexOf('-o') + 1], 'master');
      else if (bin === 'ffprobe') result.out = JSON.stringify({ streams: [{ width: 1280, height: 720 }], format: { duration: '6' } });
      else if (!args.includes('blackframe=amount=98:threshold=32')) result.err = 'mean_volume: -18 dB\nmax_volume: -2 dB';
      return result;
    };
    const graph = resolve(import.meta.dir, '../../../graphs/atelier-storyboard/graph.yaml');
    const state = await runGraph(graph, { input: { board, folder: root }, deps: { root: join(root, 'runs'), capabilityProviders: createStoryboardComposeRegistry(command) }, quiet: true });
    expect(state.status).toBe('done');
    expect(existsSync(join(root, 'master.mp4'))).toBe(true);
    expect(existsSync(join(root, 'subtitles.srt'))).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
