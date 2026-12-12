import { expect, test } from 'bun:test';
import { lintElsPeers } from './federation-cli.js';
import type { WorkspaceConfig } from '../els/workspace-config.js';

const config: WorkspaceConfig = {
  version: 1, root: '/tmp', seats: {}, spaces: {},
  hq: { authorityLocation: 'new-hq.sandbox.ts.net' },
  hosts: {
    current: { ssh: 'new-hq.sandbox.ts.net' },
    previous: { ssh: 'previous' },
    worker: { ssh: 'worker' },
  },
};
const peer = (name: string) => ({ name, baseUrl: `http://${name}.sandbox.ts.net:8790` });

test('ELS lint reports missing and unexpected peers and excludes the HQ SSH alias', () => {
  expect(lintElsPeers(config, { hosts: [peer('current'), peer('retired')], rejected: [] })).toEqual([{
    level: 'error', code: 'els-hosts-drift',
    message: 'els/hosts.json differs from federation.yaml remote hosts (missing peers: previous, worker | unexpected peers: current, retired)',
  }]);
  expect(lintElsPeers(config, { hosts: [peer('worker'), peer('previous')], rejected: [] })).toEqual([]);
});

test('ELS lint reports invalid registry rows even when peer membership agrees', () => {
  expect(lintElsPeers(config, { hosts: [peer('worker'), peer('previous')], rejected: ['worker: duplicate name'] })).toEqual([{
    level: 'error', code: 'els-hosts-drift',
    message: 'els/hosts.json differs from federation.yaml remote hosts (worker: duplicate name)',
  }]);
});

test('federation CLI entry delegates command actions to feature modules', async () => {
  const source = await Bun.file(new URL('./federation-cli.ts', import.meta.url)).text();
  expect(source.match(/\.action\(/g) ?? []).toHaveLength(0);
});
