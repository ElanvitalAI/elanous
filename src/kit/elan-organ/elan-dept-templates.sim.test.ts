// S: department Elans exchange artifacts. C: template syntax alone cannot prove the shared life reaches its judge.
// Q: can each CLI-loaded template complete through fake organs and retain artifact evidence? A: exercise the real life offline.
import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { WorkerRegistryStore } from '../../nexus/worker-registry/store.js';
import { createWorkerFleet, loadWorkerFleetPolicy, type FleetDriver } from '../../worker/fleet.js';
import { lintAgentDir } from '../../loop-agent/v3/agent-yaml.js';
import { elanDryRun } from '../../loop-agent/v5/elan-cli.js';
import { parseElanPack, parseElanWorkflow } from '../../loop-agent/v5/elan-pack.js';
import { resetElanWorldCache, startElan, type ElanDeps } from '../../loop-agent/v5/elan-life.js';
import { minimalWorld } from '../../loop-agent/v5/world.js';
import { artifactFact, parseArtifactEnvelope, readArtifactEnvelopes } from './artifact.js';

const repo = resolve(import.meta.dir, '../../..');
const templates = [
  ['mice-analyst', 'brain-high', 'mice.requirements', 'doc'],
  ['booth-designer', 'claude-acp', 'design.booth-3d', '3d'],
  ['admin-sheet', 'brain-base', 'admin.budget', 'sheet'],
  ['promo-video', 'gemini-acp', 'promo.teaser', 'video'],
] as const;
const literal = '{"apiVersion":"elanous/elan-artifact@1","id":"mice.requirements","kind":"doc","title":"요구사항","path":"/tmp/requirements.md","producedBy":{"elan":"e1","template":"mice-analyst","role":"analyst"},"version":1,"facts":{"booth_area_m2":36,"approved":false,"note":"ok","a.b":5}}';

test('artifact contract accepts and refuses literal cases and reports unreadable files', () => {
  const parsed = parseArtifactEnvelope(literal);
  if ('errors' in parsed) throw new Error(parsed.errors.join());
  expect(artifactFact([parsed.envelope], 'mice.requirements.booth_area_m2')).toBe(36);
  expect(artifactFact([parsed.envelope], 'mice.requirements.approved')).toBe(false);
  expect(artifactFact([parsed.envelope], 'mice.requirements.a.b')).toBe(5);
  expect(artifactFact([parsed.envelope], 'mice.proposal.booth_area_m2')).toBeUndefined();
  for (const text of ['{', 'null', literal.replace('elanous/elan-artifact@1', 'bad'), literal.replace('mice.requirements', 'bad.id.extra'), literal.replace('"kind":"doc"', '"kind":"other"'), literal.replace('"approved":false', '"approved":null'), literal.replace('"version":1', '"version":0'), literal.replace('"role":"analyst"', '"role":""')]) {
    expect('errors' in parseArtifactEnvelope(text)).toBe(true);
  }
  const dir = mkdtempSync(join(tmpdir(), 'artifact-contract-'));
  try {
    expect(readArtifactEnvelopes(join(dir, 'missing'))).toEqual({ envelopes: [], refused: [] });
    writeFileSync(join(dir, 'good.artifact.json'), literal);
    writeFileSync(join(dir, 'bad.artifact.json'), '{');
    mkdirSync(join(dir, 'unreadable.artifact.json'));
    writeFileSync(join(dir, 'ignore.json'), '{');
    const r = readArtifactEnvelopes(dir);
    expect(r.envelopes).toHaveLength(1);
    expect(r.refused.map(x => x.file)).toEqual([join(dir, 'bad.artifact.json'), join(dir, 'unreadable.artifact.json')]);
    expect(r.refused.every(x => x.errors.length !== 0)).toBe(true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

for (const [name, brain, id, kind] of templates) {
  test(`${name}: CLI loader, pack, workflow and fake-fleet life`, async () => {
    resetElanWorldCache();
    const dir = mkdtempSync(join(tmpdir(), 'dept-elan-'));
    let clock = Date.parse('2026-12-03T05:00:00.000Z');
    const now = () => new Date(clock);
    const store = new WorkerRegistryStore(join(dir, 'registry.sqlite'), now);
    try {
      const t = lintAgentDir(join(repo, 'graphs/loop-agents/_templates', name), { triggersDir: join(repo, 'graphs/triggers') });
      expect(t.errors).toEqual([]);
      expect(t.compiled?.mode).toBe('task');
      expect(t.compiled?.brain).toBe(brain);
      expect(t.compiled?.task?.doneWhen).toEqual(['probe:artifact']);
      expect(parseElanPack(t.compiled?.domainPackText ?? '', name).errors).toEqual([]);
      expect(parseElanWorkflow(t.compiled?.workflowText ?? '').errors).toEqual([]);
      expect((await elanDryRun(name, { goal: '행사 준비', doneWhen: [], item: [] })).ok).toBe(true);
      const artifacts = join(dir, 'artifacts'); mkdirSync(artifacts);
      const file = join(artifacts, `${id}.artifact.json`);
      const make = (driverId: string): FleetDriver => ({
        id: driverId,
        async spawn(_input, _p, emit) {
          writeFileSync(file, JSON.stringify({ apiVersion: 'elanous/elan-artifact@1', id, kind, title: '산출물', path: '/tmp/output', producedBy: { elan: 'test-elan', template: name, role: 'department' }, version: 1, facts: { example: 36 } }));
          setTimeout(() => emit({ kind: 'result', ok: true, summary: `완료 elan-artifact@1 ${file}` }), 0);
          return { ref: `${driverId}-1`, registryId: `organ:${driverId}-1`, adopt: false };
        },
        async collect() { return {}; },
        async stop(ref) { return `stopped ${ref}`; },
      });
      const fleet = createWorkerFleet({ store, policy: loadWorkerFleetPolicy(), drivers: ['subagent', 'child-harness', 'hand'].map(make) });
      const deps: ElanDeps = {
        template: t.compiled!, fleet, worldGuide: null,
        // the host is a world boundary: a synthetic idle host, never this machine's load (loaded hosts refused: «cpu: 0 slots»)
        minimalWorld: () => ({ ...minimalWorld({ stateRoot: join(dir, 'state'), localOrgan: 'subagent', cwd: dir, universe: 'sim', envKeep: ['PATH'] }),
          host: { hostname: 'sim-host', totalRamMb: 65_536, freeRamMb: 65_536, cpus: 16, load1: 0 } }),
        memoryPort: () => null, secrets: () => null, skills: () => null, env: { PATH: '/bin' }, now,
        sleep: async ms => { clock += ms; await new Promise(r => setTimeout(r, 1)); }, log: () => undefined, holder: 'test',
      };
      const h = await startElan({ goal: '행사 준비', owner: 'test' }, deps);
      if ('refused' in h) throw new Error(h.refused);
      const result = await h.done;
      expect(result.verdict).toBe('done');
      expect(result.units[0]?.evidence).toContain('elan-artifact@1');
      expect(readArtifactEnvelopes(artifacts).envelopes[0]?.id).toBe(id);
    } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
  });
}
