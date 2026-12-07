import { expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../ux-sim/simkit/run.js';
import { learnBrowserPlaybook } from './playbook-learn-cli.js';
import { parseWorldPolicy } from './policy.js';

test('CLI rejects an unregistered site and publishes its actor autopsy', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'browser-playbook-test-'));
  const url = new URL('https://unregistered.example.test');
  const reason = 'This site has no registered SimKit replay actor.';
  try {
    await expect(learnBrowserPlaybook(parent, 'test-tab', 'test-run', url.href)).rejects.toThrow(reason);
    const dir = join(parent, parseWorldPolicy().playbooks!.dir);
    const events = (await readFile(join(dir, 'actor-events.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    expect(events).toEqual([expect.objectContaining({
      type: 'browser.playbook.autopsy', actorId: 'test-tab', runId: 'test-run', site: url.host, stage: 'verify', reason,
    })]);
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});

test('SimKit learns, reuses, revises, and rejects browser playbooks', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'browser-playbook-test-'));
  try {
    const result = await runSimKit({
      ref: 'browser-world/playbook-coevolve', seeds: [1], engine: 'graph', isolate: 'inline', parent,
      publish: () => null, sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect(result.receipt.scenes).toEqual(['BROWSER-PLAYBOOK-COEVOLVE']);
    expect({ verdict: result.receipt.verdict, why: result.receipt.why }).toEqual({ verdict: 'green', why: [] });
    expect(result.receipt.totals.metrics).toMatchObject({ discoverySteps: 8, reusedSteps: 4 });
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
}, 15_000);
