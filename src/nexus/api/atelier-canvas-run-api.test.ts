import { expect, spyOn, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import canvas from '../../../graphs/policies/atelier-canvas.yaml';
import { isAlias, parse, parseDocument, stringify } from 'yaml';
import { createCanvas, input } from '../../../apps/desktop/src/atelier-canvas/canvas-model.js';
import { canvasRunDocument, canvasToWeave } from '../../../apps/desktop/src/atelier-canvas/canvas-weave.js';
import { debug } from '../../debug/log.js';
import { canvasFixture, exerciseDoor } from '../../ux-sim/sim-world/desktop/atelier-canvas-run-daemon-door.js';

const doc = canvasToWeave(createCanvas(), { id: 'nurion', purpose: 'fixture' });
if (!('yaml' in doc)) throw Error('fixture');
const yaml = doc.yaml;
const path = '/v1/atelier/canvas/runs';
test('operator gate, graph identity, version and command contracts', async () => {
  const f = canvasFixture();
  try {
    expect((await f.send(path, 'POST', yaml, false)).status).toBe(403);
    expect((await f.send(path + '/different', 'POST', yaml)).status).toBe(400);
    const graph = parse(yaml);
    expect((await f.send(path, 'POST', stringify({ ...graph, apiVersion: 'unknown' }))).status).toBe(400);
    graph.nodes[0].requires = 'invalid';
    expect((await f.send(path, 'POST', stringify(graph))).status).toBe(400);
  } finally { f.close(); }
});
test('a missing provider fails its own card', async () => {
  const f = canvasFixture();
  try {
    const graph = parse(yaml);
    graph.nodes[0].requires = 'missing.generate@1';
    const started = await f.send(path, 'POST', stringify(graph));
    expect(started.status).toBe(201);
    const id = (await started.json() as { runId: string }).runId;
    for (;;) {
      const state = await (await f.send(path + '/' + id, 'GET')).json() as { done: boolean; cards: unknown[] };
      if (state.done) {
        expect(state.cards).toEqual([{ id: 'image', state: 'failed', reason: 'provider-missing' }]);
        break;
      }
      await Bun.sleep(10);
    }
  } finally { f.close(); }
});

test('runGraph, app command, ordered polling and DELETE freeze', async () => {
  const failures: string[] = [];
  await exerciseDoor(false, (name, actual, expected) => {
    if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(name + '=' + JSON.stringify(actual));
  });
  expect(failures).toEqual([]);
});

test('the daemon scene reports terminal provider reasons and unaffected card outcomes', async () => {
  for (const withProvider of [false, true]) {
    const checks = new Map<string, { actual: unknown; expected: unknown }>();
    await exerciseDoor(withProvider, (name, actual, expected) => {
      if (name === 'foreign provider reason' || name === 'other card outcomes') checks.set(name, { actual, expected });
    });
    expect(checks.get('foreign provider reason')).toEqual({
      actual: withProvider ? undefined : 'provider-missing',
      expected: withProvider ? undefined : 'provider-missing',
    });
    expect(checks.get('other card outcomes')).toEqual({
      actual: withProvider
        ? [['image', 'done'], ['gen3d', 'done'], ['placement', 'done'], ['panel', 'done'], ['video', 'failed']]
        : [['image', 'done'], ['gen3d', 'done'], ['placement', 'done'], ['panel', 'done']],
      expected: withProvider
        ? [['image', 'done'], ['gen3d', 'done'], ['placement', 'done'], ['panel', 'done'], ['video', 'failed']]
        : [['image', 'done'], ['gen3d', 'done'], ['placement', 'done'], ['panel', 'done']],
    });
  }
});

test('restart keeps completed cards and marks an orphaned run interrupted', async () => {
  const f = canvasFixture();
  try {
    const id = crypto.randomUUID();
    const dir = join(f.dir, canvas.elanous_run.folder, id);
    mkdirSync(dir, { recursive: true });
    const first = { id: 'image', state: 'done', output: { png_path: 'fixture.png' } };
    writeFileSync(join(dir, 'status.json'), JSON.stringify({ done: false, cards: [first, { id: 'gen3d', state: 'running' }] }));
    for (const method of ['GET', 'DELETE', 'GET']) {
      expect(await (await f.send(path + '/' + id, method)).json()).toEqual({
        done: true, interrupted: true, cards: [first, { id: 'gen3d', state: 'interrupted' }],
      });
    }
  } finally { f.close(); }
});

test('refusal logs atelier.canvas.run tag and malformed YAML with id returns 400 weaveBad', async () => {
  const f = canvasFixture();
  const logSpy = spyOn(debug, 'log');
  try {
    expect((await f.send(path, 'POST', yaml, false)).status).toBe(403);
    const refusalCall = logSpy.mock.calls.find(args => args[1] === 'refused' && (args[2] as { path?: string })?.path === path);
    expect(refusalCall?.[0]).toBe('atelier.canvas.run');
    const play = '/v1/graphs/nurion/play';
    expect((await f.send(play, 'POST', yaml, false)).status).toBe(403);
    expect(logSpy.mock.calls.some(([tag, event, data]) =>
      tag === 'weave.play' && event === 'refused' && (data as { path?: string })?.path === play)).toBe(true);
    const badAliasYaml = yaml.replace('id: nurion', 'id: &name nurion').replace('purpose: fixture', 'purpose: *name');
    expect(parse(badAliasYaml).graph.purpose).toBe('nurion');
    expect(isAlias(parseDocument(badAliasYaml).getIn(['graph', 'purpose']))).toBe(true);
    const res = await f.send(path + '/nurion', 'POST', badAliasYaml);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'weaveBad' });
  } finally {
    logSpy.mockRestore();
    f.close();
  }
});

test('POST accepts photo-start canvasRunDocument ($input.image.png_path) and rejects tampered photo binding', async () => {
  const f = canvasFixture();
  try {
    const model = createCanvas();
    input(model, '', { path: join(f.dir, 'photo.png') });
    const photoDoc = canvasRunDocument(model);
    const started = await f.send(path, 'POST', photoDoc.yaml);
    expect(started.status).toBe(201);
    const { runId } = await started.json() as { runId: string };
    await f.send(path + '/' + runId, 'DELETE');
    // Tampered literal image_path in photo-start graph must still be rejected.
    const tampered = photoDoc.yaml.replace('$input.image.png_path', '/etc/passwd');
    expect((await f.send(path, 'POST', tampered)).status).toBe(400);
  } finally { f.close(); }
});
