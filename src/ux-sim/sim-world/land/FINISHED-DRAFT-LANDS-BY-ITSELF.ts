import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { triageRunOnce } from '../../../cli/land-graph-cli.js';
import { parseFleetTriagePolicy } from '../../../kit/pr-aging/fleet-triage.js';
import { livePrTriagePolicy, prAgingPolicyPath } from '../../../kit/pr-aging/index.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

function makeHead(seed: number, n: number): string {
  return `${seed.toString(16)}${n.toString(16)}`.padStart(40, 'a');
}

function makeReceipt(root: string, pr: number, head: string, status = 'LIGHT_PASS_NOT_FULL_GATE') {
  const dir = join(root, 'RES', 'evidence', 'PREGATE-GREEN', `${pr}-${head.slice(0, 12)}-sim`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'receipt.json'), JSON.stringify({ pr, head }));
  writeFileSync(join(dir, 'SUMMARY.json'), JSON.stringify({ status }));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FINISHED-DRAFT-LANDS-BY-ITSELF',
  title: 'A finished fleet draft goes to the landing line by itself',
  async run(ctx) {
    const seed = ctx.seed ?? 1;
    const now = new Date('2026-12-27T09:00:00Z');
    const policy = livePrTriagePolicy()!;
    const fleet = parseFleetTriagePolicy(readFileSync(prAgingPolicyPath(), 'utf8'));
    const basePr = seed * 1000;

    // ── C1 & C2 & E2: 20 finished drafts + unreadable room ──────────────────
    {
      const root = join(ctx.universeRoot, 'c1-c2-e2');
      const home = join(root, 'land-graph');
      mkdirSync(home, { recursive: true });
      mkdirSync(join(root, 'gate-desk'), { recursive: true });
      // Unreadable room: corrupt last-scale.json and no prior pr-triage.json
      writeFileSync(join(root, 'gate-desk', 'last-scale.json'), '{unreadable');

      const prs: PrInfo[] = [];
      const times = new Map<string, number>();

      // 1..12: 12 unchecked finished fleet drafts (never checked -> ordered first)
      for (let i = 1; i <= 12; i++) {
        const number = basePr + i;
        const head = makeHead(seed, i);
        prs.push({
          number, head, base: 'main', draft: true, state: 'OPEN',
          title: `feat: fleet task ${i}`,
          labels: ['elanous:fleet'],
          files: [`src/fleet/task-${i}.ts`],
          headRef: `${fleet.agentBranchPrefixes[0]}task-${i}`,
          author: fleet.agentAuthors[0]!,
          body: '',
        });
        times.set(head, now.getTime() - i * 60_000);
      }

      // 13..15: 3 clear finished fleet drafts with light check passed -> marked ready
      for (let i = 13; i <= 15; i++) {
        const number = basePr + i;
        const head = makeHead(seed, i);
        makeReceipt(root, number, head);
        prs.push({
          number, head, base: 'main', draft: true, state: 'OPEN',
          title: `feat: clear fleet draft ${i}`,
          labels: ['elanous:fleet'],
          files: [`src/fleet/clear-${i}.ts`],
          headRef: `${fleet.agentBranchPrefixes[0]}clear-${i}`,
          author: fleet.agentAuthors[0]!,
          body: '',
        });
        times.set(head, now.getTime() - i * 60_000);
      }

      // 16: C2 — held draft (with light check passed) -> stays draft, ledger names reason
      {
        const number = basePr + 16;
        const head = makeHead(seed, 16);
        makeReceipt(root, number, head);
        prs.push({
          number, head, base: 'main', draft: true, state: 'OPEN',
          title: 'feat: held fleet draft',
          labels: ['elanous:fleet', 'hold:review'],
          files: ['src/fleet/held.ts'],
          headRef: `${fleet.agentBranchPrefixes[0]}held`,
          author: fleet.agentAuthors[0]!,
          body: '',
        });
        times.set(head, now.getTime() - 16 * 60_000);
      }

      // 17: C2 — draft touching permissions (with light check passed) -> stays draft, ledger names reason
      {
        const number = basePr + 17;
        const head = makeHead(seed, 17);
        makeReceipt(root, number, head);
        prs.push({
          number, head, base: 'main', draft: true, state: 'OPEN',
          title: 'feat: permission change',
          labels: ['elanous:fleet'],
          files: ['src/auth/permissions.ts'],
          headRef: `${fleet.agentBranchPrefixes[0]}perms`,
          author: fleet.agentAuthors[0]!,
          body: '',
        });
        times.set(head, now.getTime() - 17 * 60_000);
      }

      // 18: draft whose cell a hand owns with another open PR (#19) -> stays draft, ledger names reason
      {
        const n18 = basePr + 18;
        const h18 = makeHead(seed, 18);
        makeReceipt(root, n18, h18);
        prs.push({
          number: n18, head: h18, base: 'main', draft: true, state: 'OPEN',
          title: 'feat: hand-owned cell draft',
          labels: ['elanous:fleet'],
          files: ['src/fleet/cell-owned.ts'],
          headRef: `${fleet.agentBranchPrefixes[0]}cell-a`,
          author: fleet.agentAuthors[0]!,
          body: '칸: HAND-OWNED-CELL\n',
        });
        times.set(h18, now.getTime() - 18 * 60_000);

        const n19 = basePr + 19;
        const h19 = makeHead(seed, 19);
        prs.push({
          number: n19, head: h19, base: 'main', draft: false, state: 'OPEN',
          title: 'feat: hand own open PR',
          labels: [],
          files: ['src/fleet/hand-pr.ts'],
          headRef: 'hand/cell-work',
          author: fleet.agentAuthors[0]!,
          body: '칸: HAND-OWNED-CELL\n',
        });
        times.set(h19, now.getTime() - 19 * 60_000);
      }

      // 20: E2 — clear draft that gets a new commit during the round -> NOT marked ready on old reading
      const movedPr = basePr + 20;
      const oldHead20 = makeHead(seed, 20);
      const newHead20 = makeHead(seed, 999);
      makeReceipt(root, movedPr, oldHead20);
      prs.push({
        number: movedPr, head: oldHead20, base: 'main', draft: true, state: 'OPEN',
        title: 'feat: draft gets new commit mid-round',
        labels: ['elanous:fleet'],
        files: ['src/fleet/mid-round.ts'],
        headRef: `${fleet.agentBranchPrefixes[0]}mid-round`,
        author: fleet.agentAuthors[0]!,
        body: '',
      });
      times.set(oldHead20, now.getTime() - 20 * 60_000);

      const readied: number[] = [];
      const result = await triageRunOnce(
        { stateRoot: root, listPrs: async () => prs, headTimes: () => times },
        policy,
        now,
        { enabled: true, force: true, started: Date.now() },
        () => ({
          ready: (pr) => {
            if (pr === movedPr) return { ok: false, why: 'PR changed since triage' };
            readied.push(pr);
            return { ok: true };
          },
          close: () => assert.fail('Unexpected close'),
          alive: () => false,
          incidents: () => ({ opened: [], open: 0 }),
          currentHead: (pr) => (pr === movedPr ? newHead20 : null),
        }),
        {
          board: [{
            id: 'HAND-OWNED-CELL',
            title: 'Hand owned cell',
            updatedBy: 'HAND-A',
            status: 'yellow',
            updatedAt: now.toISOString(),
            writer: { seat: 'HAND-A', by: 'HAND-A', at: now.toISOString() },
          }],
          queue: join(home, 'queue'),
          facts: new Map(),
          decide: async () => assert.fail('Unexpected overlap decision'),
          jobPorts: { repairHosts: () => [], door: () => ({ ok: true, stdout: '{}' }) },
        },
        {
          seatRoot: root,
          cellOf: (p) => (p.number === basePr + 18 || p.number === basePr + 19)
            ? { id: 'HAND-OWNED-CELL', status: 'yellow' }
            : null,
        },
      );

      const launched = result.r.ledger.filter(r => r.cls === 'pregate' && r.state === 'launched');
      ctx.recorder.event('c1.c2.e2', { launched: launched.length, readied });

      // C1: more than 3 checks ordered when room is unreadable
      assert.ok(launched.length > 3, `expected > 3 checks ordered on unreadable room, got ${launched.length}`);
      // C1: clear drafts marked ready
      assert.deepEqual(readied.sort((a, b) => a - b), [basePr + 13, basePr + 14, basePr + 15]);

      // C2: held draft stays draft with reason
      const heldRow = result.r.ledger.find(r => r.pr === basePr + 16);
      assert.ok(heldRow, 'missing held row');
      assert.equal(heldRow.cls, 'keep');
      assert.equal(heldRow.state, 'kept');
      assert.ok(/hold/i.test(heldRow.why), `held row why should name hold: ${heldRow.why}`);

      // C2: permission-touching draft stays draft with reason
      const permRow = result.r.ledger.find(r => r.pr === basePr + 17);
      assert.ok(permRow, 'missing permission row');
      assert.equal(permRow.cls, 'keep');
      assert.equal(permRow.state, 'kept');
      assert.ok(/sensitive|director|authz|permission/i.test(permRow.why), `perm row why should name reason: ${permRow.why}`);

      // Change 3: hand-owned cell with another open PR stays draft with reason
      const cellRow = result.r.ledger.find(r => r.pr === basePr + 18);
      assert.ok(cellRow, 'missing hand-owned cell row');
      assert.equal(cellRow.cls, 'keep');
      assert.equal(cellRow.state, 'kept');
      assert.ok(/HAND-OWNED-CELL|HAND-A/i.test(cellRow.why), `cell row why should name cell/hand: ${cellRow.why}`);

      // E2: draft that got a new commit during the round is NOT marked ready
      assert.ok(!readied.includes(movedPr), 'moved-head draft must not be marked ready');
      const movedRow = result.r.ledger.find(r => r.pr === movedPr);
      assert.ok(movedRow && movedRow.state !== 'queued', `moved-head draft should not be queued: ${JSON.stringify(movedRow)}`);
    }

    // ── E1: room read 10 minutes ago, unreadable now -> uses last value ──────
    {
      const root = join(ctx.universeRoot, 'e1-last-hour');
      const home = join(root, 'land-graph');
      mkdirSync(home, { recursive: true });
      mkdirSync(join(root, 'gate-desk'), { recursive: true });

      const t0 = new Date(now.getTime() - 10 * 60_000);
      // Round 1 at t0: room=14, queued=2 -> measured free room = 12
      writeFileSync(join(root, 'gate-desk', 'last-scale.json'), JSON.stringify({
        at: t0.toISOString(),
        lanes: [{ lane: 'pregate', room: 14, queued: 2 }],
      }));
      const r1Prs: PrInfo[] = [{
        number: basePr + 100, head: makeHead(seed, 100), base: 'main', draft: true, state: 'OPEN',
        title: 'feat: warmup', labels: ['elanous:fleet'], files: ['src/fleet/w.ts'],
        headRef: `${fleet.agentBranchPrefixes[0]}w`, author: fleet.agentAuthors[0]!, body: '',
      }];
      const r1Times = new Map([[r1Prs[0]!.head, t0.getTime() - 60_000]]);
      await triageRunOnce(
        { stateRoot: root, listPrs: async () => r1Prs, headTimes: () => new Map([[r1Prs[0]!.head, t0.getTime() - 60_000]]) },
        policy, t0, { enabled: true, force: true, started: Date.now() },
        () => ({ ready: () => ({ ok: true }), close: () => ({ ok: true }), alive: () => false, incidents: () => ({ opened: [], open: 0 }) }),
        { board: [], queue: join(home, 'queue'), facts: new Map(), decide: async () => { throw new Error('Unexpected overlap decision'); }, jobPorts: { repairHosts: () => [], door: () => ({ ok: true, stdout: '{}' }) } },
        { seatRoot: root, cellOf: () => null },
      );

      // Round 2 at now (10 min later): last-scale.json is unreadable now
      writeFileSync(join(root, 'gate-desk', 'last-scale.json'), '{broken');
      const r2Prs: PrInfo[] = Array.from({ length: 20 }, (_, idx) => {
        const number = basePr + 200 + idx;
        const head = makeHead(seed, 200 + idx);
        return {
          number, head, base: 'main', draft: true, state: 'OPEN',
          title: `feat: e1 draft ${idx}`, labels: ['elanous:fleet'], files: [`src/fleet/e1-${idx}.ts`],
          headRef: `${fleet.agentBranchPrefixes[0]}e1-${idx}`, author: fleet.agentAuthors[0]!, body: '',
        };
      });
      const r2Times = new Map(r2Prs.map((p, idx) => [p.head, now.getTime() - (idx + 1) * 60_000]));
      const r2 = await triageRunOnce(
        { stateRoot: root, listPrs: async () => r2Prs, headTimes: () => r2Times },
        policy, now, { enabled: true, force: true, started: Date.now() },
        () => ({ ready: () => ({ ok: true }), close: () => ({ ok: true }), alive: () => false, incidents: () => ({ opened: [], open: 0 }) }),
        { board: [], queue: join(home, 'queue'), facts: new Map(), decide: async () => { throw new Error('Unexpected overlap decision'); }, jobPorts: { repairHosts: () => [], door: () => ({ ok: true, stdout: '{}' }) } },
        { seatRoot: root, cellOf: () => null },
      );
      const launched2 = r2.r.ledger.filter(r => r.cls === 'pregate' && r.state === 'launched');
      ctx.recorder.event('e1.last-hour', { launched: launched2.length, sampleWhy: launched2[0]?.why });
      assert.equal(launched2.length, 12, `expected last measured room 12 to be used, got ${launched2.length}`);
      assert.ok(launched2.some(r => /last measured/i.test(r.why)), `ledger should say last measured value was used: ${launched2[0]?.why}`);
    }

    return { ok: true };
  },
}];
