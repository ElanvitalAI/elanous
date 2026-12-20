import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { runStateConverge } from '../../../loop-agent/v3/state-converge.js';
import { installRelayAgent, relayAgentSpec, relayBaseline, renderRelayAgentPlist, type InstallPorts } from '../../../llm/brain-relay/install.js';
import { draining, relayBuild, residentPolicy } from '../../../llm/brain-relay/resident.js';

const full = lintAgentDir(join(import.meta.dir, '../../../../graphs/loop-agents/guardian')).compiled!.subs
  .find(s => s.id === 'host-baseline')!.stateConverge!;
const spec = { ...full, items: full.items.filter(i => i.id === 'brain-relay-resident') };
const policy = residentPolicy();

function tick(eios: number, busy = false, age = 0, silent = false) {
  const home = mkdtempSync(join(tmpdir(), 'relay-world-'));
  const options = { home, stateDir: home, execPath: process.execPath, cliPath: 'sim' };
  const plist = renderRelayAgentPlist(relayAgentSpec(options));
  const breaches: string[] = [];
  let now = Date.now(), boots = 0, verified = 0, loaded = true;
  let waited: number | undefined;
  const start = now;
  const ports: InstallPorts = {
    platform: 'darwin', read: () => plist, write: () => {}, now: () => now, sleep: ms => { now += ms; },
    breach: detail => breaches.push(detail),
    probe: () => {
      if (!loaded) return null;
      if (!boots) return { ...relayBuild(), buildId: 'previous', startedAt: new Date(start - age).toISOString(), busy, pid: 1 };
      verified++;
      return silent ? null : { ...relayBuild(), startedAt: new Date(now).toISOString(), busy: false, pid: 2 };
    },
    launchctl: ([op]) => {
      if (op === 'print') return { status: loaded ? 0 : 113, stderr: '', stdout: `environment = {\n ELANOUS_STATE_DIR => ${home}\n}` };
      if (op === 'bootout') {
        loaded = false;
        if (draining(join(home, 'brain-relay'), 1, start)) waited = now - start;
      }
      if (op === 'bootstrap' && !(loaded = ++boots > eios)) return { status: 5, stderr: 'Input/output error' };
      return { status: 0, stderr: '' };
    },
  };
  try {
    const report = runStateConverge(spec, {
      at: new Date(now).toISOString(), nowMs: now, stateRoot: home, sent: {}, mark: () => {}, post: () => 1,
      exec: (_, program) => {
        const a = JSON.parse(Buffer.from(program.split("'")[1]!, 'base64').toString());
        if (a.op === 'fix') {
          if (a.fix.argv.slice(1).join(' ') !== 'brain relay install --hq --drain') return null;
          const r = installRelayAgent({ ...options, drain: true }, ports);
          return JSON.stringify(r.ok ? { line: r.detail } : { error: r.detail });
        }
        const sense = (s: { argv: string[]; count: string }) => {
          if (s.argv.slice(1).join(' ') !== 'brain relay resident --hq') return null;
          const r = relayBaseline(ports, home, home);
          return Number(new RegExp(s.count).test(`resident=${r.resident ? 'yes' : 'no'}`));
        };
        return JSON.stringify(a.senses ? { values: a.senses.map(sense) } : { value: sense(a.sense) });
      },
    });
    const facts = boots ? readFileSync(join(home, 'brain-relay/resident.jsonl'), 'utf8') : '';
    return { status: report.results[0]?.status, boots, verified, breaches, waited, facts };
  } finally { rmSync(home, { recursive: true, force: true }); }
}

test('idle stale build drains before bootout, retries one EIO and verifies before guardian re-senses', () => {
  expect(tick(1)).toMatchObject({ status: 'converged', waited: 0, boots: 2, verified: 2, breaches: [] });
});
test('busy stale relay defers until max age, then waits the bounded drain', () => {
  expect(tick(0, true)).toMatchObject({ status: 'ok', boots: 0 });
  expect(tick(0, true, policy.age)).toMatchObject({ status: 'converged', waited: policy.drain });
});
test('persistent EIO and loaded-but-silent both leave a fact and GUARDIAN breach', () => {
  for (const r of [tick(Infinity), tick(0, false, 0, true)]) {
    expect(r.status).toBe('fix-failed');
    expect(r.boots).toBe(r.verified ? 1 : policy.attempts);
    expect(r.facts).toContain('install-failed');
    expect(r.breaches).toHaveLength(1);
  }
});
