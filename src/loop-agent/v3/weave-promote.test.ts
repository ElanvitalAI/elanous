/**
 * WEAVE-PROMOTE-TO-ELAN proof (0.4.13 P2 · ops-synthetic · WEAVE-DYNAMIC-ELAN §1 ⓔ · §9-4).
 * C1 — a weave run repeatedly with the same signature enables «make it an Elan»: agent.yaml draft from the weave · KPI ·
 *      memory, with a simulation receipt; personal space = the user alone, company space = admin approval.
 * E1 — a company member without admin approval → draft saved, not activated.
 * U1 — synthetic 3 runs of one weave → promote enabled → an agent.yaml draft that lints, with a sim receipt.
 * SIM — seeds × random run histories × spaces → gate / activation invariants hold.
 */
import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { lintAgentYaml } from './agent-yaml';
import { readElanTemplate } from './hire-checks';
import { loadWeavePromotePolicy, promoteGate, promoteWeave, weaveSignature, type PromoteSpace, type WeaveRunRecord } from './weave-promote';

const policy = loadWeavePromotePolicy();
const template = readElanTemplate(policy.baseTemplate);
const weave = `# daily digest weave
apiVersion: elanous.dev/graph/v2
graph: { id: digest, version: 1.0.0, layer: flow, purpose: digest }
entry: fetch
nodes:
  - { id: fetch, type: gate }
  - { id: publish, type: gate }
edges:
  - { from: fetch, to: publish }
  - { from: publish, to: done }
terminal: [done, failed]
`;
const sig = weaveSignature(weave) as { graphId: string; hash: string };
const run = (i: number, outcome: WeaveRunRecord['outcome'] = 'done', hash = sig.hash): WeaveRunRecord =>
  ({ runId: `run-${i}`, graphId: 'digest', versionHash: hash, outcome, endedAt: `2026-12-1${i % 10}T0${i % 10}:00:00.000Z` });
const elan = { id: 'digest-keeper', title: 'Digest keeper', soul: 'keeps the daily digest going' };

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function roots() {
  const root = mkdtempSync(join(tmpdir(), 'weave-promote-'));
  return { root, draftsRoot: join(root, 'drafts'), templatesRoot: join(root, 'templates') };
}

describe('gate — same signature runs light «엘란으로 만들기»', () => {
  test('policy numbers come from graphs/policies/weave-promote.yaml', () => {
    // The gate is real only when it asks for more than one run and some done share.
    expect(policy.minSameSignatureRuns === 1).toBe(false);
    expect(policy.minDoneRatio === 0).toBe(false);
  });
  test('fewer runs · other versions · cancelled runs · a low done ratio keep the button grey with a reason', () => {
    const need = policy.minSameSignatureRuns;
    const few = Array.from({ length: need - 1 }, (_, i) => run(i));
    expect(promoteGate(weave, few, policy)).toMatchObject({ enabled: false, finished: need - 1 });
    const otherVersion = [...few, run(9, 'done', 'f'.repeat(16))];
    expect(promoteGate(weave, otherVersion, policy).enabled).toBe(false);
    const cancelled = [...few, run(8, 'cancelled')];
    expect(promoteGate(weave, cancelled, policy).enabled).toBe(false);
    const failing = Array.from({ length: need + 2 }, (_, i) => run(i, i === 0 ? 'done' : 'failed'));
    expect(promoteGate(weave, failing, policy)).toMatchObject({ enabled: false });
    expect(promoteGate(weave, failing, policy).reason).toMatch(/done ratio/u);
    // One run repeated in the records counts once.
    const repeated = Array.from({ length: need + 2 }, () => run(1));
    expect(promoteGate(weave, repeated, policy)).toMatchObject({ enabled: false, finished: 1, evidenceRunIds: ['run-1'] });
    // A layout-only / formatting change keeps the signature (same semantic hash).
    expect((weaveSignature(weave.replace('# daily digest weave', '# moved cards')) as { hash: string }).hash).toBe(sig.hash);
  });
});

describe('C1 ⊕ U1 — personal space: the owner promotes alone', () => {
  test('3 synthetic runs → enabled → draft lints · supervises the weave · KPI · knowhow of the runs · receipt · weave back pointer', () => {
    const { root, draftsRoot, templatesRoot } = roots();
    try {
      const runs = [run(1), run(2), run(3)];
      const out = promoteWeave({ weaveYaml: weave, runs, space: { kind: 'personal', owner: 'u1', actor: 'u1' }, elan, template, policy, draftsRoot, templatesRoot, now: () => 'T' });
      expect(out.status).toBe('activated');
      if (out.status === 'refused') throw new Error(out.reason);
      const agent = parse(out.bundle.files['agent.yaml']!) as Record<string, any>;
      expect(agent.mode).toBe('task');
      expect(agent.identity.id).toBe('digest-keeper');
      expect(agent.supervises).toEqual([{ graph: 'digest', kpis: ['weave_done_ratio'] }]);
      expect(agent.kpis.some((k: { name: string }) => k.name === 'weave_done_ratio')).toBe(true);
      expect(agent.ports).toBeUndefined(); // promotion keeps Auto
      expect(out.bundle.files['knowhow.md']).toContain('run-3');
      expect(out.receipt).toMatchObject({ schema: 'weave-promote-receipt@1', evidenceRunIds: ['run-3', 'run-2', 'run-1'], agentChecks: { ok: true }, weaveChecks: { ok: true } });
      expect((parse(out.weave.nextYaml) as Record<string, any>).supervisors).toEqual([{ ref: 'loop:digest-keeper@1', role: 'primary', scope: 'run', authority: ['hitl'] }]);
      // Written: draft ⊕ receipt ⊕ status, and the activated template — which lints from disk.
      expect(JSON.parse(readFileSync(join(out.draftDir, 'status.json'), 'utf8'))).toMatchObject({ status: 'activated', by: 'u1', space: 'personal' });
      expect(existsSync(join(out.templateDir!, 'receipt.json'))).toBe(true);
      const lint = lintAgentYaml(readFileSync(join(out.templateDir!, 'agent.yaml'), 'utf8'), out.templateDir!, { overlayPath: false });
      expect(lint.errors).toEqual([]);
      expect(lint.compiled?.mode).toBe('task');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('a waiting draft of another weave version is not approved by a request for this one', () => {
    const { root, draftsRoot, templatesRoot } = roots();
    try {
      const runs = [run(1), run(2), run(3)];
      const member = promoteWeave({ weaveYaml: weave, runs, space: { kind: 'company', admins: ['boss'], actor: 'member' }, elan, template, policy, draftsRoot, templatesRoot });
      expect(member.status).toBe('draft');
      const edited = weave.replace('{ id: publish, type: gate }', '{ id: publish, type: gate, max_visits: 2 }');
      const sig2 = (weaveSignature(edited) as { hash: string }).hash;
      const runs2 = [1, 2, 3].map((i) => run(i + 10, 'done', sig2));
      const admin = promoteWeave({ weaveYaml: edited, runs: runs2, space: { kind: 'company', admins: ['boss'], actor: 'boss' }, elan, template, policy, draftsRoot, templatesRoot });
      expect(admin.status).toBe('refused');
      expect(existsSync(join(templatesRoot, elan.id))).toBe(false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('someone else cannot promote a personal weave', () => {
    const { root, draftsRoot, templatesRoot } = roots();
    try {
      const out = promoteWeave({ weaveYaml: weave, runs: [run(1), run(2), run(3)], space: { kind: 'personal', owner: 'u1', actor: 'u2' }, elan, template, policy, draftsRoot, templatesRoot });
      expect(out.status).toBe('refused');
      expect(existsSync(draftsRoot)).toBe(false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('E1 — company space needs a space admin', () => {
  test('member → draft saved (receipt attached) · not activated; admin → activated', () => {
    const { root, draftsRoot, templatesRoot } = roots();
    try {
      const runs = [run(1), run(2), run(3)];
      const member = promoteWeave({ weaveYaml: weave, runs, space: { kind: 'company', admins: ['boss'], actor: 'member' }, elan, template, policy, draftsRoot, templatesRoot });
      expect(member.status).toBe('draft');
      if (member.status === 'refused') throw new Error(member.reason);
      expect(member.templateDir).toBeNull();
      expect(existsSync(join(templatesRoot, elan.id))).toBe(false);
      expect(existsSync(join(member.draftDir, 'agent.yaml'))).toBe(true);
      expect(existsSync(join(member.draftDir, 'receipt.json'))).toBe(true);
      expect(JSON.parse(readFileSync(join(member.draftDir, 'status.json'), 'utf8'))).toMatchObject({ status: 'draft', by: 'member', space: 'company' });
      // A second member request does not overwrite the waiting draft.
      const before = readFileSync(join(member.draftDir, 'receipt.json'), 'utf8');
      const again = promoteWeave({ weaveYaml: weave, runs, space: { kind: 'company', admins: ['boss'], actor: 'other' }, elan, template, policy, draftsRoot, templatesRoot, now: () => 'later' });
      expect(again.status).toBe('refused');
      expect(readFileSync(join(member.draftDir, 'receipt.json'), 'utf8')).toBe(before);
      // The admin's activation approves THAT draft: its files and receipt are kept byte for byte, even when the admin's
      // own request carries different content (another title here).
      const draftAgent = readFileSync(join(member.draftDir, 'agent.yaml'), 'utf8');
      const admin = promoteWeave({ weaveYaml: weave, runs, space: { kind: 'company', admins: ['boss'], actor: 'boss' }, elan: { ...elan, title: 'Something else' }, template, policy, draftsRoot, templatesRoot, now: () => 'approval' });
      expect(admin.status).toBe('activated');
      expect(readFileSync(join(templatesRoot, elan.id, 'agent.yaml'), 'utf8')).toBe(draftAgent);
      expect(readFileSync(join(templatesRoot, elan.id, 'receipt.json'), 'utf8')).toBe(before);
      expect(readFileSync(join(member.draftDir, 'agent.yaml'), 'utf8')).toBe(draftAgent);
      expect(JSON.parse(readFileSync(join(member.draftDir, 'status.json'), 'utf8'))).toMatchObject({ status: 'activated', by: 'member', approvedBy: 'boss' });
      // Once active, nobody (member or admin) flips it back to a draft or overwrites it.
      for (const actor of ['member', 'boss']) {
        const late = promoteWeave({ weaveYaml: weave, runs, space: { kind: 'company', admins: ['boss'], actor }, elan, template, policy, draftsRoot, templatesRoot });
        expect(late.status).toBe('refused');
      }
      expect(JSON.parse(readFileSync(join(member.draftDir, 'status.json'), 'utf8'))).toMatchObject({ status: 'activated' });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('SIM — random histories × spaces keep the invariants', () => {
  test('seeds × histories: enabled ⇔ policy · activated ⇔ authorized · template dir ⇔ activated · every written draft lints', () => {
    const SEEDS = 30;
    let sims = 0; let passed = 0; let enabled = 0; let activated = 0; let drafts = 0;
    const failures: string[] = [];
    for (let seed = 1; seed <= SEEDS; seed++) {
      const r = rng(seed);
      const n = 1 + Math.floor(r() * 6);
      const runs: WeaveRunRecord[] = Array.from({ length: n }, (_, i) => run(i + 1,
        r() < 0.75 ? 'done' : r() < 0.5 ? 'failed' : 'cancelled', r() < 0.85 ? sig.hash : 'e'.repeat(16)));
      const spaces: PromoteSpace[] = [
        { kind: 'personal', owner: 'u', actor: 'u' },
        { kind: 'company', admins: ['a'], actor: r() < 0.5 ? 'a' : 'm' },
      ];
      for (const space of spaces) {
        sims++;
        const { root, draftsRoot, templatesRoot } = roots();
        try {
          const counted = runs.filter((x) => x.versionHash === sig.hash && x.outcome !== 'cancelled');
          const expectEnabled = counted.length >= policy.minSameSignatureRuns && counted.filter((x) => x.outcome === 'done').length / counted.length >= policy.minDoneRatio;
          const authorized = space.kind === 'personal' ? true : space.admins.includes(space.actor);
          const out = promoteWeave({ weaveYaml: weave, runs, space, elan: { ...elan, id: `elan-${seed}` }, template, policy, draftsRoot, templatesRoot });
          let ok = (out.status !== 'refused') === expectEnabled;
          if (out.status !== 'refused') {
            enabled++;
            if (out.status === 'activated') activated++; else drafts++;
            ok &&= (out.status === 'activated') === authorized;
            ok &&= existsSync(join(templatesRoot, `elan-${seed}`)) === authorized;
            const lint = lintAgentYaml(readFileSync(join(out.draftDir, 'agent.yaml'), 'utf8'), out.draftDir, { overlayPath: false });
            ok &&= lint.errors.length === 0 && out.receipt.agentChecks.ok && out.receipt.weaveChecks.ok;
          }
          if (ok) passed++; else failures.push(`seed ${seed} ${space.kind}: ${out.status} expectEnabled=${expectEnabled}`);
        } finally { rmSync(root, { recursive: true, force: true }); }
      }
    }
    console.log(`[WEAVE-PROMOTE-TO-ELAN SIM] seeds=${SEEDS} sims=${sims} passed=${passed} enabled=${enabled} activated=${activated} drafts=${drafts}`);
    expect(failures).toEqual([]);
    expect(passed).toBe(sims);
    // Both branches were exercised by the random histories (not a vacuous pass).
    expect(enabled === 0).toBe(false);
    expect(drafts === 0).toBe(false);
  }, 120_000);
});
