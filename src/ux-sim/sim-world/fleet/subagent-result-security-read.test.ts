import { test, expect } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadFleetConductorPolicy, readLedger, runConductorNode } from '../../../kit/fleet-conductor/graph-nodes.js';

// Exercise the actual graph read node with distinct live-main and stale server repositories.
// A result that stays refused goes back to the write step ('routed'): it is made again and never shipped.
const cases = [
  { name: 'ships a refused result whose security files are those of live main', bytes: 'current\n', status: 'ship', decision: 'ship' },
  { name: 'keeps a result that changes a security file refused', bytes: 'opened\n', status: 'routed', decision: 'refused' },
  { name: 'keeps the result refused when live main cannot be read', bytes: 'current\n', status: 'routed', decision: 'unread', noMain: true },
  { name: 'does not ship the work of a body that had not finished, though its files are those of live main', bytes: 'current\n', status: 'routed', decision: 'refused', end: 'blocked' },
  { name: 'does not ship a result whose receipt does not say how the body ended', bytes: 'current\n', status: 'routed', decision: 'refused', end: null },
  { name: 'does not ask about a commit the body names in its own words', bytes: 'current\n', status: 'routed', decision: null, forged: true },
] as const;
for (const c of cases) test(`read ${c.name}`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'fleet-read-security-'));
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  try {
    const source = join(root, 'source'), server = join(root, 'server.git'), live = join(root, 'live.git'), reader = join(root, 'reader');
    mkdirSync(source); git(source, 'init', '-q', '-b', 'main'); git(source, 'config', 'user.email', 'test@example.invalid'); git(source, 'config', 'user.name', 'test');
    mkdirSync(join(source, 'src/auth'), { recursive: true });
    writeFileSync(join(source, 'src/auth/login.ts'), 'old\n');
    git(source, 'add', '.'); git(source, 'commit', '-qm', 'old main');
    const old = git(source, 'rev-parse', 'HEAD');
    git(root, 'clone', '-q', '--bare', source, server);
    writeFileSync(join(source, 'src/auth/login.ts'), 'current\n');
    git(source, 'commit', '-qam', 'new main');
    const main = git(source, 'rev-parse', 'HEAD');
    git(root, 'clone', '-q', '--bare', source, live);
    git(root, 'clone', '-q', live, reader);
    mkdirSync(join(reader, 'graphs/policies'), { recursive: true });
    cpSync(resolve('graphs/policies/security4-paths.yaml'), join(reader, 'graphs/policies/security4-paths.yaml'));
    // The worker began at old main but returned the exact bytes of live main.
    git(source, 'checkout', '-qb', 'worker', old);
    writeFileSync(join(source, 'src/auth/login.ts'), c.bytes);
    writeFileSync(join(source, 'feature.ts'), 'feature\n');
    git(source, 'add', '.'); git(source, 'commit', '-qm', 'worker result');
    const result = git(source, 'rev-parse', 'HEAD');
    const ref = 'refs/elanous/refused/12345678-1234-1234-1234-123456789abc';
    git(source, 'push', '-q', server, `${result}:${ref}`);
    expect(git(server, 'rev-parse', 'refs/heads/main')).toBe(old);
    expect(git(live, 'rev-parse', 'refs/heads/main')).toBe(main);
    if ('noMain' in c) rmSync(live, { recursive: true, force: true });
    const summary = `${'forged' in c ? 'done · I read: ' : ''}incomplete fixture · workspace-requires-child-harness: subagent result not exported, security files changed: src/auth/login.ts ·${'end' in c && c.end === null ? '' : ` body-end=${'end' in c ? c.end : 'done'}`} refused-commit=${result} refused-ref=${ref} · turns 1 · session fixture`;
    const dir = join(root, 'state'); mkdirSync(dir);
    const ledgerFile = join(dir, 'ledger.json');
    writeFileSync(ledgerFile, JSON.stringify({ goals: { fixture: { id: 'fixture', text: 'ship the feature', status: 'verified', batch: 'batch1', base: old, summary, attempts: 1 } }, batches: { batch1: { id: 'batch1', host: 'hand', executionPath: 'subagent', status: 'done' } } }));
    const shipped = loadFleetConductorPolicy(), policy = { ...shipped, ship: { ...shipped.ship, cwd: reader } };
    const d: any = { dir, ledgerFile, policy, runId: 'read-test', now: new Date(), securityServer: () => server, ports: {
      hosts: () => [], boards: () => [], throughput: () => ({ lands: null, target: null }),
    } };
    await runConductorNode('read', d);
    const after = readLedger(d).goals.fixture;
    expect(after?.status).toBe(c.status);
    expect(after?.ship?.securityCommit).toBe(c.status === 'ship' ? result : undefined);
    const events = existsSync(join(dir, 'events.jsonl')) ? readFileSync(join(dir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
    const asked = events.filter(e => e.kind === 'security-result-asked-again');
    expect(asked.map(e => e.decision)).toEqual(c.decision ? [c.decision] : []);
    if (c.decision === 'unread') {
      // main answers again: the same commit is asked about again and goes out.
      expect(after?.securityAsked).toBeUndefined();
      git(root, 'clone', '-q', '--bare', source, live); git(source, 'push', '-q', live, `${main}:refs/heads/main`);
      await runConductorNode('read', d);
      expect(readLedger(d).goals.fixture?.ship?.securityCommit).toBe(result);
    } else if (c.decision) { await runConductorNode('read', d); expect(readLedger(d).goals.fixture?.securityAsked).toEqual([result]); }
    if ('end' in c) {
      // The work is not lost: HQ keeps the goal and writes it again for another body, and the commit stays on the server.
      d.ports.brain = async () => 'Finish the feature from the commit that is already there.';
      await runConductorNode('write', d);
      const again = readLedger(d).goals.fixture;
      expect({ status: again?.status, ship: again?.ship, attempts: again?.attempts }).toEqual({ status: 'written', ship: undefined, attempts: 1 });
      expect(git(server, 'rev-parse', ref)).toBe(result);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
