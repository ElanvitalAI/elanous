import { deepStrictEqual, equal } from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { handleDesktopTerminalStatus, type DesktopTerminalStatusDeps } from '../../../nexus/api/desktop-terminal-launchers-route.js';
import type { SimWorldScenario } from '../types.js';

const packUrl = new URL('../../worlds/packs/nexus/hot-file-split-desktop-terminal-launche-1e0b4f.yaml', import.meta.url);
const repo = new URL('../../../../', import.meta.url);
const { scenarios: [{ id }], fixture } = parse(readFileSync(packUrl, 'utf8')) as {
  scenarios: Array<{ id: string }>;
  fixture: {
    launcherSuite: string;
    statusSuite: string;
    policySuite: string;
    agySuite: string;
    url: string;
    terminals: ReturnType<DesktopTerminalStatusDeps['list']>;
    expected: unknown;
    deniedStatus: number;
    wrongMethodStatus: number;
  };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Desktop terminal responsibilities have independent suites and preserve status responses',
  async run(ctx) {
    const list = () => fixture.terminals;
    const response = await handleDesktopTerminalStatus(new Request(fixture.url), { authorize: () => true, list });
    deepStrictEqual(await response.json(), fixture.expected);
    equal(response.headers.get('cache-control'), 'no-store');
    const denied = await handleDesktopTerminalStatus(new Request(fixture.url), { authorize: () => false, list });
    equal(denied.status, fixture.deniedStatus);
    const wrongMethod = await handleDesktopTerminalStatus(new Request(fixture.url, { method: 'POST' }), { authorize: () => true, list });
    equal(wrongMethod.status, fixture.wrongMethodStatus);
    ctx.recorder.event('desktop.terminal.status', { status: response.status, denied: denied.status, wrongMethod: wrongMethod.status });

    const launcherSuite = readFileSync(new URL(fixture.launcherSuite, repo), 'utf8');
    if (/handleDesktopTerminalStatus|parseDesktopTerminalLaunchers|handleDesktopOverviewPane/.test(launcherSuite)) {
      return { ok: false, diff: 'Launcher route suite still owns status, parser or Overview coverage.' };
    }
    for (const suite of [fixture.statusSuite, fixture.policySuite, fixture.agySuite]) {
      readFileSync(new URL(suite, repo), 'utf8');
    }
    ctx.recorder.event('done-when', { cell: id, pass: true, synthetic: true });
    return { ok: true };
  },
}];
