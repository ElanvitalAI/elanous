import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { parse } from 'yaml';
import { formatReleaseClaim, loadHandReleasePolicy, releaseHand, type HandClaim, type HandReleaseDeps } from '../../../kit/hand-release/index.js';
import type { SimWorldScenario } from '../types.js';

const id = 'GOAL-WORK-RELEASE-OWNER-RESET-PROOF';
const { fixtures: f } = parse(readFileSync(new URL('../../worlds/packs/supervisors/GOAL-WORK-RELEASE-OWNER-RESET-PROOF.yaml', import.meta.url), 'utf8')) as { fixtures: { seat: string; coordinator: string; other: string; cell: string; previous_hand: string; previous_seat: string; previous_person: string } };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'Release hand ownership without assigning the coordinator',
  async run({ recorder }) {
    const outcomes = [false, true].map(race => {
      let row: HandClaim = { cell: f.cell, status: 'yellow', owner: f.seat, writer: f.seat };
      const deps: HandReleaseDeps = {
        now: () => new Date(0), claim: () => row,
        clearWriter: () => { row = { ...row, writer: null }; return 'swapped'; },
        returnOwner: (claim, to) => {
          if (race) row = { ...row, owner: f.other };
          if (row.owner !== claim.owner) return 'lost';
          row = { ...row, owner: to }; return 'swapped';
        },
        coordinatorOf: () => f.coordinator, heldCells: () => [], seatDir: () => '', worktrees: () => [],
        archive: () => '', removeWorktree: () => {}, processesUnder: () => [], stop: () => true,
        unreadMail: () => [{ id: 1, from: f.other, body: f.cell }], forwardMail: () => 2, runtimeOf: () => undefined, requestReset: () => true,
        listDir: () => [], record: () => {},
      };
      const report = releaseHand({ seat: f.seat, cell: f.cell, event: 'released' }, loadHandReleasePolicy(), deps);
      const line = formatReleaseClaim(report);
      const pass = row.owner === (race ? f.other : null) && row.writer === null
        && report.claim?.owner === (race ? 'lost' : 'swapped')
        && line.includes(race ? 'owner=lost ·' : 'owner=cleared ·')
        && !line.includes(f.coordinator) && report.mailForwarded?.[0]?.to === f.coordinator;
      return { row, report, line, pass };
    });
    // Each invocation has a real checklist ledger and goes through the shipped CLI report door.
    // The child has its own HOME as well as an explicit state/config root: no live seats can be touched.
    const event = (previousOwner: string | null) => {
      const home = mkdtempSync(join(tmpdir(), 'release-owner-scene-'));
      try {
        const script = `
          import { mkdirSync, writeFileSync } from 'node:fs';
          import { join } from 'node:path';
          import { setElanousConfigDir } from './src/elanous-config-dir.ts';
          import { listChecklist } from './src/release-loop/checklist.ts';
          import { runWorkReleaseWithReport } from './src/kit/hand-release/live.ts';
          const root = process.env.ELANOUS_STATE_DIR, version = '0.4.27';
          const { cell, seat, previousOwner } = JSON.parse(process.env.SCENE_INPUT);
          const at = '2026-01-01T00:00:00.000Z';
          setElanousConfigDir(root);
          mkdirSync(join(root, 'release', version), { recursive: true });
          mkdirSync(join(root, 'seats', seat), { recursive: true });
          writeFileSync(join(root, 'release', version, 'checklist.json'), JSON.stringify({
            version, released: '0.4.26', dev: version,
            items: [{ id: cell, title: cell, status: 'yellow', owner: seat, updatedAt: at, updatedBy: 'OP' }],
            history: [
              { at, by: 'OP', id: cell, field: 'claim', from: 'OLDER', to: seat, released: '0.4.26', dev: version },
              { at, by: 'OP', id: cell, field: 'claim', from: previousOwner, to: seat, released: '0.4.26', dev: version },
              { at, by: 'OP', id: cell, field: 'claim', from: 'OTHER', to: 'OTHER-HAND', released: '0.4.26', dev: version },
            ],
          }));
          const output = [];
          const log = console.log;
          console.log = (...args) => output.push(args.join(' '));
          const result = await runWorkReleaseWithReport(cell, { seat, version });
          console.log = log;
          const item = listChecklist(version).items.find(i => i.id === cell);
          console.log(JSON.stringify({ owner: item?.owner ?? null, output, result }));
        `;
        const child = spawnSync(process.execPath, ['-e', script], {
          cwd: process.cwd(), encoding: 'utf8', timeout: 30000,
          env: { ...process.env, HOME: home, NODE_ENV: 'production', ELANOUS_STATE_DIR: join(home, 'state'),
            ELANOUS_STATE_DIR_SOURCE: 'explicit', SCENE_INPUT: JSON.stringify({ cell: f.cell, seat: f.seat, previousOwner }) },
        });
        if (child.status !== 0) throw new Error(`live release child exited ${child.status}: ${child.stderr}`);
        return JSON.parse(child.stdout.trim()) as { owner: string | null; output: string[]; result: { exitCode: number; report?: { coordinator?: string; claim?: { owner?: string } } } };
      } finally { rmSync(home, { recursive: true, force: true }); }
    };
    const ownerExpected = { owner: null, cas: 'swapped', coordinator: f.coordinator };
    const ownerObserved = (x: ReturnType<typeof event>) => ({ owner: x.owner, cas: x.result.report?.claim?.owner, coordinator: x.result.report?.coordinator });
    const cases = [
      { part: 'C1.1', event: () => event(null), expect: ownerExpected, observe: ownerObserved },
      { part: 'E1.1', event: () => event(null), expect: ownerExpected, observe: ownerObserved },
      { part: 'E1.2', event: () => event('UX'), expect: { owner: 'UX', cas: 'swapped', coordinator: f.coordinator }, observe: ownerObserved },
      { part: 'E1.3', event: () => event(f.coordinator), expect: ownerExpected, observe: ownerObserved },
      { part: 'E1.4', event: () => event('UX'), expect: '  ① claim writer=not-held owner=UX · tags dropped 0',
        observe: (x: ReturnType<typeof event>) => x.output.find(s => s.includes('① claim')) },
      { part: 'previous hand owner and claim line', event: () => event(f.previous_hand),
        expect: { owner: null, line: '  ① claim writer=not-held owner=cleared · tags dropped 0' },
        observe: (x: ReturnType<typeof event>) => ({ owner: x.owner, line: x.output.find(s => s.includes('① claim')) }) },
      { part: 'previous seat owner and claim line', event: () => event(f.previous_seat),
        expect: { owner: f.previous_seat, line: `  ① claim writer=not-held owner=${f.previous_seat} · tags dropped 0` },
        observe: (x: ReturnType<typeof event>) => ({ owner: x.owner, line: x.output.find(s => s.includes('① claim')) }) },
      { part: 'previous person owner and claim line', event: () => event(f.previous_person),
        expect: { owner: f.previous_person, line: `  ① claim writer=not-held owner=${f.previous_person} · tags dropped 0` },
        observe: (x: ReturnType<typeof event>) => ({ owner: x.owner, line: x.output.find(s => s.includes('① claim')) }) },
      { part: 'U1.1', event: () => event(null), expect: ownerExpected, observe: ownerObserved },
      { part: 'F1', event: () => event(null),
        expect: { claim: '  ① claim writer=not-held owner=cleared · tags dropped 0', coordinator: '  ⑤ secret files none · ⑥ mail forwarded 0 · coordinator=OP' },
        observe: (x: ReturnType<typeof event>) => ({ claim: x.output.find(s => s.includes('① claim')), coordinator: x.output.find(s => s.includes('⑤ secret files')) }) },
    ];
    const failures: string[] = [];
    for (const c of cases) {
      try {
        const observed = c.observe(c.event());
        if (JSON.stringify(observed) !== JSON.stringify(c.expect)) failures.push(`${c.part} ${c.part === 'E1.2' ? 'the owner before the claim was not restored' : c.part === 'E1.3' ? 'the coordinator was not cleared' : c.part === 'E1.4' ? 'the returned owner was not printed' : 'release result is wrong'}: expected ${JSON.stringify(c.expect)}, observed ${JSON.stringify(observed)}`);
      } catch (e) { failures.push(`${c.part} release could not be observed: expected ${JSON.stringify(c.expect)}, observed ${String(e)}`); }
    }
    if (!outcomes.every(x => x.pass)) failures.push(`legacy race and mail checks failed: expected both cases to pass, observed ${JSON.stringify(outcomes)}`);
    const pass = failures.length === 0;
    recorder.event('done-when', { cell: id, pass, outcomes, failures });
    return pass ? { ok: true } : { ok: false, diff: failures.join('\u2028') };
  },
}];
