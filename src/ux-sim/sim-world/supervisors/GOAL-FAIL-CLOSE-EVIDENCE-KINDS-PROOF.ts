import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { bulkCloseFailures, closeFailure, failures, recordFailure } from '../../../kit/failure-inbox/index.js';
import { closePolicy, conductorDir, type CloseDeps } from '../../../kit/failure-inbox/close-evidence.js';
import { gitAt } from '../../../git-fs/smart-run.js';
import { mainRedStatePath } from '../../../kit/silence-sources/index.js';
import { recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const base = 'GOAL-FAIL-CLOSE-EVIDENCE-KINDS-PROOF';
export const simWorldScenarios: readonly SimWorldScenario[] = ['verified', 'fake-evidence', 'stale-and-bulk'].map((scene, i) => ({
  id: i ? base + '-' + scene : base,
  title: 'Failure close: ' + scene,
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), 'failure-close-'));
    const now = Date.parse('2026-12-22T00:00:00Z'), old = now - closePolicy().ageMs - 1;
    const inbox = join(root, 'failure-inbox.jsonl'), dir = conductorDir(root);
    mkdirSync(dir, { recursive: true });
    const ledger = { goals: {} as Record<string, unknown>, batches: { old: { id: 'old', at: new Date(old).toISOString(), state: 'refused' } } };
    const save = () => writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
    const add = (ref: string, kind: 'pr' | 'host' | 'loop' | 'test' = 'loop', at = now) => recordFailure('Failure ' + ref, { kind, ref }, root, at);
    const check = (ok: boolean, label: string) => { if (!ok) throw Error(label); };
    const refused = async (fn: () => Promise<unknown>) => { let no = false; try { await fn(); } catch { no = true; } check(no, 'Fake evidence accepted'); };
    const deps: CloseDeps = { pr: n => ({ number: n, state: 'CLOSED', mergedAt: null, body: '' }) };
    const retire = (state: 'live' | 'off') => recordWorldEvents([{ event: 'world-actor', at: new Date(now).toISOString(), by: 'OP',
      actor: { id: 'seat:fixture-hand', kind: 'seat', mode: 'owner', registered: true, declaredState: state } }], resourceLedgerPath(root));
    const close = (id: string, evidence: string, port = deps) => closeFailure(id, evidence, root, now, port);
    // main: the first commit has neither test, the second brings `here.test.ts`; a third commit is no part of main
    const repo = join(root, 'repo'); mkdirSync(repo);
    const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', ...a], { cwd: repo, encoding: 'utf8' }).trim();
    const commit = (file: string) => { writeFileSync(join(repo, file), 'x'); git('add', file); git('commit', '-qm', file); return git('rev-parse', 'HEAD'); };
    git('init', '-q'); commit('one.txt'); commit('gone.test.ts'); git('rm', '-q', 'gone.test.ts'); git('commit', '-qm', 'remove test');
    const without = git('rev-parse', 'HEAD'), main = commit('here.test.ts'); git('update-ref', 'refs/remotes/origin/main', main); const beside = commit('two.txt');
    const inRepo: CloseDeps = { ...deps, git: gitAt(repo) };
    try {
      save();
      const gone = add('worker:fixture-hand'); retire('off');
      if (scene === 'verified') {
        const pr = add('42', 'pr'); await close(pr, 'pr-closed #42');
        const superseded = add('repeat', 'loop', now - 2);
        appendFileSync(inbox, JSON.stringify({ ...failures(root).find(r => r.id === superseded), id: 'replacement', submitted: now - 1 }) + '\n');
        await close(superseded, 'superseded-by replacement');
        const byPr = add('replacement-pr');
        await close(byPr, 'superseded-by #43', { pr: n => ({ number: n, state: 'OPEN', mergedAt: null, body: 'failure:' + byPr }) });
        const goalId = 'FU-RECOVERY-' + gone;
        ledger.goals[goalId] = { id: goalId, status: 'verified', why: 'failure-inbox ' + gone };
        save(); appendFileSync(inbox, JSON.stringify({ ...failures(root).find(r => r.id === gone), goalId }) + '\n');
        await close(gone, 'subject-gone'); await close(add('batch:old'), 'obsolete-backfill');
        check(JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8')).goals[goalId].status === 'done', 'Goal still pickable');
        const host = add('fixture-host', 'host');
        recordWorldEvents([{ event: 'world-actor', at: new Date(now).toISOString(), by: 'OP', actor: {
          id: 'host:fixture-host', kind: 'host', host: 'fixture-host', mode: 'owner', registered: true, declaredState: 'off', meta: { registryState: 'retired' },
        } }], resourceLedgerPath(root));
        await close(host, 'subject-gone');
        const measured = recordFailure('Main gate unavailable', { kind: 'host', ref: 'fleet-capacity', by: 'TRAIN-MANAGER' }, root, now - 1);
        const state = mainRedStatePath(root), head = 'a'.repeat(40); mkdirSync(dirname(state), { recursive: true });
        writeFileSync(state, JSON.stringify({ head, checkedAt: new Date(now).toISOString(), status: 'green' }));
        await close(measured, 'host ready ' + head);
        await close(add('gone.test.ts > a case', 'test'), 'test-gone ' + without, inRepo);
        check(failures(root).filter(r => r.closed !== undefined).length === 8, 'Missing closure');
      } else if (scene === 'fake-evidence') {
        const pr = add('42', 'pr');
        for (const state of ['OPEN', 'MERGED']) await refused(() => close(pr, 'pr-closed #42', { pr: n => ({ number: n, state, mergedAt: state === 'MERGED' ? new Date(now).toISOString() : null, body: '' }) }));
        await refused(() => close(pr, 'pr-closed #99'));
        await refused(() => close(pr, 'pr-closed #42', { pr: () => { throw Error('PR lookup unavailable'); } }));
        await refused(() => close(pr, 'pr-closed #42', { pr: n => ({ number: n, state: 'CLOSED', mergedAt: new Date(now).toISOString(), body: '' }) }));
        await refused(() => close(pr, 'superseded-by #43'));
        await refused(() => close(pr, 'superseded-by ' + pr));
        await refused(() => close(add('batch:missing'), 'obsolete-backfill'));
        await refused(() => close(add('missing', 'host'), 'subject-gone'));
        await refused(() => close(gone, 'host ready n/a — stale-close'));
        const here = add('here.test.ts > a case', 'test'), lost = add('gone.test.ts > a case', 'test');
        for (const [id, proof] of [[here, main], [here, without], [lost, beside], [lost, main.slice(0, 12)], [gone, main]] as const) await refused(() => close(id, 'test-gone ' + proof, inRepo));
        await refused(() => close(lost, 'test-gone ' + main, { ...deps, git: gitAt(root) }));
        retire('live'); await refused(() => close(gone, 'subject-gone'));
        check(failures(root).every(r => r.closed === undefined), 'Refusal mutated inbox');
        retire('off'); await close(gone, 'subject-gone'); // Turning the fix off must fail this edge too.
      } else {
        const stale = add('batch:old'), ids = [gone, stale];
        const before = readFileSync(inbox, 'utf8');
        check((await bulkCloseFailures(ids, 'subject-gone', true, root, now)).map(r => r.status).join() === 'eligible,refused', 'Dry-run list');
        check(readFileSync(inbox, 'utf8') === before, 'Dry run wrote inbox');
        retire('live');
        check((await bulkCloseFailures([gone], 'subject-gone', false, root, now))[0]!.status === 'refused', 'Stale dry-run applied');
        ledger.batches.old.at = new Date(now).toISOString(); save();
        await refused(() => close(stale, 'obsolete-backfill'));
        ledger.batches.old.at = new Date(now - closePolicy().ageMs).toISOString(); save();
        await refused(() => close(stale, 'obsolete-backfill'));
        retire('off');
        writeFileSync(join(dir, 'conductor.lock'), JSON.stringify({ run: 'other-writer', at: new Date(now).toISOString() }));
        await refused(() => close(gone, 'subject-gone'));
        rmSync(join(dir, 'conductor.lock'));
        const count = readFileSync(inbox, 'utf8').trim().split('\n').length;
        check((await bulkCloseFailures([gone], 'subject-gone', false, root, now))[0]!.status === 'closed', 'Bulk close failed');
        await bulkCloseFailures([gone], 'subject-gone', false, root, now);
        check(readFileSync(inbox, 'utf8').trim().split('\n').length === count + 1, 'Close revision duplicated');
        await refused(() => bulkCloseFailures([], 'subject-gone', false, root, now));
        await refused(() => bulkCloseFailures([stale, stale], 'subject-gone', false, root, now));
        await refused(() => bulkCloseFailures(Array.from({ length: closePolicy().bulkMax + 1 }, (_, n) => String(n)), 'subject-gone', false, root, now));
      }
      ctx.recorder.event('failure.close-evidence', { scene, rows: failures(root).map(r => ({ id: r.id, status: r.status, proof: r.proof })) });
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
    finally { rmSync(root, { recursive: true, force: true }); }
  },
}));
