// FAIL-CLOSE-BULK-REVERIFIES-GREEN — Bulk and single-item failure close reverify test green receipts
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerFailureCommands } from '../../../cli/fail-cli.js';
import { gitAt } from '../../../git-fs/smart-run.js';
import { conductorDir, type CloseDeps } from '../../../kit/failure-inbox/close-evidence.js';
import { bulkCloseFailures, closeFailure, failures, recordFailure } from '../../../kit/failure-inbox/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FAIL-CLOSE-BULK-REVERIFIES-GREEN',
    title: 'Bulk and single-item failure close reverify test green receipts',
    async run(ctx) {
      const root = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), 'fail-close-bulk-'));
      const now = Date.parse('2026-12-26T00:00:00Z');
      const inboxPath = join(root, 'failure-inbox.jsonl');
      const dir = conductorDir(root);
      mkdirSync(dir, { recursive: true });
      const repo = join(root, 'repo');
      mkdirSync(repo, { recursive: true });
      const git = (...args: string[]) =>
        execFileSync('git', ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', ...args], {
          cwd: repo,
          encoding: 'utf8',
        }).trim();
      git('init', '-q', '-b', 'main');
      writeFileSync(join(repo, 'a.test.ts'), 'x');
      git('add', 'a.test.ts');
      git('commit', '-qm', 'main');
      const mainSha = git('rev-parse', 'HEAD');
      git('update-ref', 'refs/remotes/origin/main', mainSha);
      writeFileSync(join(repo, 'side.txt'), 'y');
      git('add', 'side.txt');
      git('commit', '-qm', 'side');
      const sideSha = git('rev-parse', 'HEAD');
      const deps: CloseDeps = { git: gitAt(repo) };

      const ledgerGoals: Record<string, unknown> = {};
      const addTest = (ref: string, kind: 'test' | 'main-red' | 'other' = 'test') => {
        const id = recordFailure('Failure ' + ref, { kind, ref, head: mainSha }, root, now);
        const goalId = 'FU-RECOVERY-' + id;
        ledgerGoals[goalId] = { id: goalId, status: 'verified', why: 'failure-inbox ' + id, at: new Date(now).toISOString() };
        return id;
      };
      const check = (ok: boolean, label: string) => {
        if (!ok) throw Error(label);
      };
      const mustReject = async (fn: () => Promise<unknown>, pattern: RegExp, label: string) => {
        let msg = '';
        try { await fn(); } catch (err) { msg = err instanceof Error ? err.message : String(err); }
        check(pattern.test(msg), `${label} (observed: ${msg || 'resolved'})`);
      };

      try {
        const passA = addTest('src/a.test.ts > suite > pass A');
        const passB = addTest('src/b.test.ts > pass B', 'main-red');
        const passSingle = addTest('src/a.test.ts > suite > pass single');
        const failCase = addTest('src/a.test.ts > suite > fails');
        const skipCase = addTest('src/a.test.ts > suite > skips');
        const missingInReceipt = addTest('src/a.test.ts > suite > not in receipt');
        const missingNameOnRow = addTest('src/a.test.ts', 'test');
        const nonTestRow = addTest('worker:hand-1', 'other');
        const offMainRow = addTest('src/side.test.ts > off main');
        const mixedPass = addTest('src/b.test.ts > mixed pass');
        writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: ledgerGoals, batches: {}, pregates: {} }));

        const goodReceipt = join(root, 'good-readings.jsonl');
        writeFileSync(
          goodReceipt,
          [
            JSON.stringify({
              file: 'src/a.test.ts',
              main: mainSha,
              host: 'runner-1',
              cases: {
                'src/a.test.ts > suite > pass A': 'pass',
                'src/a.test.ts > suite > pass single': 'pass',
                'src/a.test.ts > suite > fails': 'fail',
                'src/a.test.ts > suite > skips': 'skip',
              },
            }),
            JSON.stringify({
              file: 'src/b.test.ts',
              main: mainSha,
              host: 'runner-2',
              cases: {
                'src/b.test.ts > pass B': 'pass',
                'src/b.test.ts > mixed pass': 'pass',
              },
            }),
            JSON.stringify({
              file: 'src/side.test.ts',
              main: sideSha,
              host: 'runner-1',
              cases: { 'src/side.test.ts > off main': 'pass' },
            }),
          ].join('\n'),
        );

        // 1. Dry-run bulk close on passing tests leaves inbox untouched
        const beforeDry = readFileSync(inboxPath, 'utf8');
        const dryRes = await bulkCloseFailures([passA, passB], 'test green ' + goodReceipt, true, root, now, deps);
        check(dryRes.map(r => r.status).join(',') === 'eligible,eligible', 'Dry-run must report eligible for passing tests');
        check(readFileSync(inboxPath, 'utf8') === beforeDry, 'Dry-run must not mutate inbox');

        // 2. Apply bulk close on passing tests closes them and retires their recovery goals
        const applyRes = await bulkCloseFailures([passA, passB], 'test green ' + goodReceipt, false, root, now, deps);
        check(applyRes.map(r => r.status).join(',') === 'closed,closed', 'Bulk apply must close passing tests');
        const ledgerAfterBulk = JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8'));
        check(ledgerAfterBulk.goals['FU-RECOVERY-' + passA].status === 'done', 'Bulk close must retire passA goal');
        check(ledgerAfterBulk.goals['FU-RECOVERY-' + passB].status === 'done', 'Bulk close must retire passB goal');

        // 3. The same close again finishes one that stopped half way: it says closed and writes nothing more
        const closedOnce = readFileSync(inboxPath, 'utf8');
        const repeatRes = await bulkCloseFailures([passA], 'test green ' + goodReceipt, false, root, now, deps);
        check(repeatRes[0]!.status === 'closed' && readFileSync(inboxPath, 'utf8') === closedOnce, `Repeat bulk close must change nothing (observed: ${repeatRes[0]!.status})`);
        const otherProof = await bulkCloseFailures([passA], 'test green ' + join(root, 'another.json'), false, root, now, deps);
        check(otherProof[0]!.status === 'refused' && /already closed/i.test(otherProof[0]!.error ?? ''), 'A closed row takes no other proof');

        // 4. Single-item closeFailure uses the same verification and rejects arbitrary text
        await mustReject(
          () => closeFailure(passSingle, 'test green arbitrary text', root, now, deps),
          /Unreadable test receipt/i,
          'Single-item close must reject arbitrary test green text',
        );
        const closedSingle = await closeFailure(passSingle, 'test green ' + goodReceipt, root, now, deps);
        check(closedSingle.status === 'closed' && closedSingle.proof === 'test green ' + goodReceipt, 'Single-item close must accept verified receipt');

        // 5. Mixed batch: passing closes, failed/skipped/missing-name/off-main are refused with recorded reasons
        const mixedRes = await bulkCloseFailures(
          [mixedPass, failCase, skipCase, missingInReceipt, missingNameOnRow, nonTestRow, offMainRow],
          'test green ' + goodReceipt,
          false,
          root,
          now,
          deps,
        );
        check(mixedRes[0]!.status === 'closed', 'Mixed batch must close passing entry');
        check(mixedRes[1]!.status === 'refused' && /Test failed on runner-1/i.test(mixedRes[1]!.error ?? ''), 'Failed test must be refused with reason');
        check(mixedRes[2]!.status === 'refused' && /Test skipped on runner-1/i.test(mixedRes[2]!.error ?? ''), 'Skipped test must be refused with reason');
        check(mixedRes[3]!.status === 'refused' && /Missing test name in receipt/i.test(mixedRes[3]!.error ?? ''), 'Missing test name in receipt must be refused with reason');
        check(mixedRes[4]!.status === 'refused' && /Missing test name on failure/i.test(mixedRes[4]!.error ?? ''), 'Row without test name must be refused with reason');
        check(mixedRes[5]!.status === 'refused' && /Missing test name on failure/i.test(mixedRes[5]!.error ?? ''), 'Non-test row must be refused with reason');
        check(mixedRes[6]!.status === 'refused' && /not on origin\/main/i.test(mixedRes[6]!.error ?? ''), 'Off-main commit must be refused with reason');

        // 6. Unreadable receipts (missing file, malformed JSON, missing fields, arbitrary text)
        const badJson = join(root, 'bad.json');
        writeFileSync(badJson, '{not-json');
        const missingHost = join(root, 'no-host.json');
        writeFileSync(missingHost, JSON.stringify({ file: 'src/a.test.ts', main: mainSha, cases: { 'src/a.test.ts > suite > fails': 'pass' } }));
        for (const badEvidence of ['test green ' + join(root, 'nope.json'), 'test green ' + badJson, 'test green ' + missingHost, 'test green']) {
          const r = await bulkCloseFailures([failCase], badEvidence, false, root, now, deps);
          check(r[0]!.status === 'refused' && /Unreadable test receipt/i.test(r[0]!.error ?? ''), `Unreadable receipt must be refused: ${badEvidence}`);
        }
        await mustReject(() => closeFailure(failCase, 'test green ' + badJson, root, now, deps), /Unreadable test receipt/i, 'Single-item close must reject unreadable receipt');

        // 7. Refused rows remain open in inbox
        const openIds = new Set(failures(root).filter(r => r.closed === undefined).map(r => r.id));
        for (const id of [failCase, skipCase, missingInReceipt, missingNameOnRow, nonTestRow, offMainRow]) {
          check(openIds.has(id), `Refused row ${id} must remain open`);
        }

        // 7b. A name its file no longer has: only the whole file green on two servers on one main ends it
        const whole = (host: string, over: object = {}) => ({ file: 'src/a.test.ts', main: mainSha, host, rc: 0, cases: { 'src/a.test.ts > other': 'pass', 'src/a.test.ts > off': 'skip' }, ...over });
        const wholeReceipt = join(root, 'whole.json');
        const tryWhole = async (...rows: object[]) => {
          writeFileSync(wholeReceipt, JSON.stringify(rows));
          return (await bulkCloseFailures([missingInReceipt], 'test green ' + wholeReceipt, false, root, now, deps))[0]!.status;
        };
        for (const [label, ...rows] of [
          ['one server', whole('runner-1'), whole('runner-1')],
          ['a red run', whole('runner-1'), whole('runner-2', { rc: 1 })],
          ['no word how the run ended', whole('runner-1'), whole('runner-2', { rc: undefined })],
          ['a red case', whole('runner-1'), whole('runner-2', { cases: { 'src/a.test.ts > other': 'fail' } })],
          ['two mains', whole('runner-1'), whole('runner-2', { main: sideSha })],
        ] as const) check(await tryWhole(...rows) === 'refused', `A name that is gone must stay open: ${label}`);
        check(await tryWhole(whole('runner-1'), whole('runner-2')) === 'closed', 'A name that is gone must close when its whole file is green on two servers');

        // 7c. A name a worker wrote in backticks, with a remark behind it, is still that test; without its folder it names no file
        const marked = ['src/a.test.ts` > `suite > other` — red on main too', 'src/a.test.ts` > suite > other', 'src/a.test.ts > suite > other` — not mine', 'src/a.test.ts` > `suite > red` — x', 'a.test.ts` > suite > other'].map(ref => addTest(ref));
        writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: ledgerGoals, batches: {}, pregates: {} }));
        writeFileSync(wholeReceipt, JSON.stringify(['runner-1', 'runner-2'].map(host => whole(host, { rc: 1, cases: { 'src/a.test.ts > suite > other': 'pass', 'src/a.test.ts > suite > red': 'fail' } }))));
        const ended = (await bulkCloseFailures(marked, 'test green ' + wholeReceipt, false, root, now, deps)).map(r => r.status).join(',');
        check(ended === 'closed,closed,closed,refused,refused', `A marked test name must end by its own test (observed: ${ended})`);

        // 8. CLI close-bulk documents test green <receipt>
        const program = new Command();
        registerFailureCommands(program);
        const failCmd = program.commands.find(c => c.name() === 'fail');
        const bulkCmd = failCmd?.commands.find(c => c.name() === 'close-bulk');
        const evOpt = bulkCmd?.options.find(o => o.long === '--evidence');
        check(Boolean(evOpt?.description.includes('test green <receipt>')), 'CLI close-bulk --evidence must document test green <receipt>');

        ctx.recorder.event('bulk-reverify', {
          closed: [passA, passB, passSingle, mixedPass].length,
          refused: [failCase, skipCase, missingInReceipt, missingNameOnRow, nonTestRow, offMainRow].length,
        });
        return { ok: true };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return simWorldFailure(msg, msg);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
