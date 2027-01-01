import { expect, test } from 'bun:test';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { DaemonContext } from '../providers/DaemonProvider';
import { HeadquartersPage } from '../hq/HeadquartersPage';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createPlaybookRoute, PlaybookRunner } from '../../../../../src/kit/test-playbooks/index';
import { machinesOf } from './PlaybooksPanel';
import { saysText } from '../../lib/playbooks-api';
import { createMadePlaybooksServer } from '../../../../../src/ux-sim/sim-world/desktop/TEST-PLAYBOOKS-PAGE';

test('the scene enters the real headquarters page and reveals the hidden Tests tab only after its door answers', async () => {
  const calls: string[] = [];
  const client = createMadePlaybooksServer(false, calls);
  const daemon = { client, config: { baseUrl: '', token: '', provider: '' }, sessionId: 'scene', setSessionId: () => {}, setConfig: () => {} };
  let tree: ReactTestRenderer | undefined;
  try {
    await act(async () => { tree = create(createElement(DaemonContext.Provider, { value: daemon as never }, createElement(HeadquartersPage))); });
    expect(tree!.root.findAllByProps({ role: 'tab' }).map((node) => node.children.join(''))).toContain('Tests');
    expect(calls).toContain('GET /v1/playbooks');
    const tab = tree!.root.findAllByProps({ role: 'tab' }).find((node) => node.children.join('') === 'Tests');
    await act(async () => { tab!.props.onClick(); });
    expect(tree!.root.findByProps({ 'data-playbooks-panel': '' })).toBeTruthy();
    expect(tree!.root.findAllByProps({ 'data-playbook-state': 'wrong' })).toHaveLength(0);
  } finally { if (tree) await act(async () => tree!.unmount()); }
});

test('a run read twice shows each line of its log once', async () => {
  const calls: string[] = [];
  const client = createMadePlaybooksServer(true, calls);
  const daemon = { client, config: { baseUrl: '', token: '', provider: '' }, sessionId: 'scene', setSessionId: () => {}, setConfig: () => {} };
  let tree: ReactTestRenderer | undefined;
  const lines = () => tree!.root.findAllByProps({ role: 'log' }).flatMap((log) => log.findAll((node) => typeof node.props.className === 'string' && node.props.className.includes('whitespace-pre')).map((node) => node.children.join('')));
  try {
    await act(async () => { tree = create(createElement(DaemonContext.Provider, { value: daemon as never }, createElement(HeadquartersPage))); });
    const tab = (name: string) => tree!.root.findAllByProps({ role: 'tab' }).find((node) => node.children.join('') === name)!;
    await act(async () => { tab('Tests').props.onClick(); });
    const first = lines();
    expect(first.length).toBeGreaterThan(0); // 출처: #59622 a log that shows nothing proves nothing
    await act(async () => { tab('Waiting approvals').props.onClick(); });
    await act(async () => { tab('Tests').props.onClick(); });
    expect(calls.filter((call) => /runs\/[^/]+$/.test(call.split('?')[0]!)).length).toBeGreaterThan(1); // 출처: #59622 the run was read a second time
    expect(lines()).toEqual(first);
  } finally { if (tree) await act(async () => tree!.unmount()); }
});

// On 27 December the installed headquarters page fell over as a whole: the made server above answers with texts, the real door with objects.
test('the page draws what the real door says about the real recipes and a kept run', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'playbooks-page-'));
  const id = '20261227101540-3daaa715', run = join(stateRoot, 'test-playbooks', 'runs', id);
  mkdirSync(run, { recursive: true });
  writeFileSync(join(run, 'run.json'), JSON.stringify({ id, playbook: 'browser-open-and-back', state: 'ok', commit: 'b4a4dd46b6eb1eca00e968170b97ad19f492a5b4', machine: 'mba', by: 'OP', started_at: '2026-12-27T10:15:40.465Z', seconds: 16, first_wrong: null, ended_at: '2026-12-27T10:15:56.514Z' }));
  writeFileSync(join(run, 'steps.jsonl'), JSON.stringify({ step: 'open', state: 'ok', seconds: 0.1, expected: { visible: { mark: 'desktop.view.more' } }, seen: { text: 'x' } }) + '\n');
  writeFileSync(join(run, 'log.txt'), 'started\n');
  const nightly = join(stateRoot, 'test-playbooks', 'nightly');
  mkdirSync(nightly, { recursive: true });
  writeFileSync(join(nightly, '2026-12-27.json'), JSON.stringify({ night: '2026-12-27', state: 'measured', changes: [{ recipe: 'browser-open-and-back', system: 'windows', before: 'ok', after: 'wrong' }], table: { rows: [{ recipe: 'another-recipe', windows: { state: 'not-measured', reason: 'driver unavailable' }, mac: { state: 'ok' } }] } }));
  const made = createMadePlaybooksServer(false, []);
  const door = createPlaybookRoute({ runner: new PlaybookRunner({ root: resolve(import.meta.dir, '../../../../..'), stateRoot }), authorize: () => true });
  const client = { ...made, fetchResponse: async (path: string, init?: RequestInit) => path.startsWith('/v1/playbooks') ? await door(new Request(`http://door${path}`, init)) : await made.fetchResponse(path, init) };
  const daemon = { client, config: { baseUrl: '', token: '', provider: '' }, sessionId: 'scene', setSessionId: () => {}, setConfig: () => {} };
  let tree: ReactTestRenderer | undefined;
  try {
    await act(async () => { tree = create(createElement(DaemonContext.Provider, { value: daemon as never }, createElement(HeadquartersPage))); });
    await act(async () => { await new Promise((done) => setTimeout(done, 50)); }); // wait-reason: the real door reads files
    const tab = tree!.root.findAllByProps({ role: 'tab' }).find((node) => node.children.join('') === 'Tests');
    expect(tab).toBeTruthy();
    await act(async () => { tab!.props.onClick(); });
    const browserRecipe = tree!.root.findAllByType('button').find((button) => button.findAllByType('span').some((span) => span.children.join('') === 'Open a browser page and go back'));
    expect(browserRecipe).toBeTruthy();
    await act(async () => { browserRecipe!.props.onClick(); });
    await act(async () => { await new Promise((done) => setTimeout(done, 100)); }); // wait-reason: the real door reads the kept run
    const drawn = JSON.stringify(tree!.toJSON());
    expect(drawn).toContain('visible: desktop.view.more');
    expect(drawn).toContain('Nightly changes');
    expect(drawn).toContain('browser-open-and-back');
    expect(drawn).toContain('Windows');
    expect(drawn).toContain('wrong');
    expect(drawn).toContain('another-recipe');
    expect(drawn).toContain('driver unavailable');
    expect(drawn).toContain('ok');
    writeFileSync(join(nightly, '2026-12-28.json'), JSON.stringify({ night: '2026-12-28', state: 'not-measured', reason: 'Windows machine unavailable' }));
    const approvals = tree!.root.findAllByProps({ role: 'tab' }).find(node => node.children.join('') === 'Waiting approvals');
    await act(async () => { approvals!.props.onClick(); });
    await act(async () => { tab!.props.onClick(); });
    await act(async () => { await new Promise(done => setTimeout(done, 50)); });
    const next = JSON.stringify(tree!.toJSON());
    expect(next).toContain('Not measured: ');
    expect(next).toContain('Windows machine unavailable');
    expect(tree!.root.findAllByProps({ 'data-playbook-state': 'ok' }).length).toBeGreaterThan(1);
  } finally { if (tree) await act(async () => tree!.unmount()); rmSync(stateRoot, { recursive: true, force: true }); }
});

test('a recipe offers the machines of its kinds, and an expectation is one line', () => {
  const machines = [{ id: 'office', kind: 'windows', free: true }, { id: 'air', kind: 'mac', free: true }, { id: 'pro', kind: 'mac', free: false }];
  expect(machinesOf({ machines: ['mac'] }, machines).map((item) => item.id)).toEqual(['air', 'pro']);
  expect(machinesOf({ machines: ['mac', 'windows'] }, machines)[0]!.id).toBe('air');
  expect(saysText({ visible: { role: 'button', name: 'New' }, not_empty: true })).toBe('visible: «New» · not_empty');
});
