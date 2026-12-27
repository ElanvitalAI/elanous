import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { decidedMain, decisions, receipts } from '../../../loops/rail-landing.js';
import { runLanding } from '../../../loops/rail-landing-node.js';
import { intakeOrganMail, type OrganMailPort } from '../../../kit/elan-organ/coordinator-mail.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-494892',
  title: 'Urgent landing waits for measured main',
  async run(ctx) {
    const root = join(ctx.universeRoot, `landing-${ctx.seed}-${ctx.engine}`), repo = join(root, 'repo');
    mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) => {
      const r = Bun.spawnSync(['git', '-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, stdout: 'pipe', stderr: 'pipe' });
      if (r.exitCode !== 0) throw new Error(r.stderr.toString());
      return r.stdout.toString().trim();
    };
    git('init', '-q');
    writeFileSync(join(repo, 'base'), 'base'); git('add', '.'); git('commit', '-qm', 'base');
    const base = git('rev-parse', 'HEAD');
    writeFileSync(join(repo, 'operation'), 'operation'); git('add', '.'); git('commit', '-qm', 'operation');
    const head = git('rev-parse', 'HEAD');
    mkdirSync(join(root, 'loops'), { recursive: true });
    writeFileSync(decisions(root), JSON.stringify({ at: '2026-12-24T00:00:00Z', urgentMerge: head, pr: 1, why: 'synthetic request' }) + '\n');
    let refusal = '';
    try { decidedMain(root, repo, base, head, head); } catch (e) { refusal = String(e); }
    if (!refusal.includes('no GREEN main check')) return { ok: false, reason: 'urgent landing was not refused without GREEN', diff: refusal || 'landing accepted' };
    mkdirSync(join(root, 'land-rail'), { recursive: true });
    writeFileSync(join(root, 'land-rail/main-status.json'), JSON.stringify({ status: 'green', head, checkedAt: '2026-12-24T00:00:00Z', failingChecks: [] }));
    const landed = decidedMain(root, repo, base, head, head);
    const rows = readFileSync(decisions(root), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    if (landed !== head || !rows.some(row => row.pair === `${base}..${head}` && row.decision === 'auto')) return { ok: false, reason: 'measured recovery was not recorded', diff: JSON.stringify(rows) };
    const historicalBase = 'af6222b38e9a22d2553bc7483f3817a13731f000';
    const historicalHead = '052066af483da4109fd7664e002fbe4963c242d7';
    const historicalPair = `${historicalBase}..${historicalHead}`;
    const mailBody = `[기차 매니저 → L0 TC] GUARDIAN mail#491941: msg:494804·#494726: ${historicalPair} 구간 공식 main GREEN 부재로 착지 판정 거부 보고. rail-on-condition 및 rail-on-landing.jsonl 확인과 복구 판단 요청.`;
    const historicRoot = join(ctx.universeRoot, `historical-${ctx.seed}-${ctx.engine}`);
    const historicRepo = join(historicRoot, 'repo.git'), seatState = join(historicRoot, 'seat');
    mkdirSync(seatState, { recursive: true });
    const source = join(import.meta.dir, '../../../..');
    const clone = Bun.spawnSync(['git', 'clone', '-q', '--shared', '--no-checkout', source, historicRepo], { stdout: 'pipe', stderr: 'pipe' });
    if (clone.exitCode !== 0) throw new Error(clone.stderr.toString());
    const setRef = Bun.spawnSync(['git', 'update-ref', 'refs/remotes/origin/main', historicalHead], { cwd: historicRepo, stdout: 'pipe', stderr: 'pipe' });
    if (setRef.exitCode !== 0) throw new Error(setRef.stderr.toString());
    const spec = loadOrgans().find(o => o.name === 'tc')?.spec;
    if (!spec) return { ok: false, reason: 'TC organ not available', diff: 'missing tc spec' };
    let unread = true; const filed: { cell: string; body: string }[] = [];
    const port: OrganMailPort = {
      unread: () => unread ? [{ id: 494892, from: 'TRAIN-MANAGER', body: mailBody, kind: 'request' }] : [],
      reply: () => {}, ack: () => { unread = false; },
      fileGoal: (cell, _title, _owner, _id, body) => { filed.push({ cell, body }); return cell; },
    };
    const now = new Date('2026-12-24T12:00:00Z');
    intakeOrganMail(spec, 'tc-super-agent', historicRoot, now, port, undefined, undefined, () => new Set());
    if (unread || filed.length !== 1 || filed[0]?.cell !== 'TC-MAIL-494892' || filed[0]?.body !== mailBody) return { ok: false, reason: 'mail intake did not file the request', diff: JSON.stringify({ unread, filed }) };
    // A crash after filing but before acknowledgement must not file the same mail again.
    unread = true;
    intakeOrganMail(spec, 'tc-super-agent', historicRoot, now, port, undefined, undefined, () => new Set());
    if (unread || filed.length !== 1) return { ok: false, reason: 'mail retry filed the goal twice', diff: JSON.stringify({ unread, filed }) };
    let refused = '';
    try { decidedMain(historicRoot, historicRepo, historicalBase, historicalHead); } catch (e) { refused = String(e); }
    if (!refused.includes('no GREEN main check')) return { ok: false, reason: 'historical range did not refuse unmeasured landing', diff: refused || 'landing accepted' };
    const input = { stage: 'live', window: 'recovery', vars: { stateRoot: historicRoot, seatState } } as Parameters<typeof runLanding>[0];
    const info = { commit: historicalBase, installedAt: '2026-12-22T00:00:00Z' };
    runLanding(input, now, info);
    const before = readFileSync(receipts(historicRoot), 'utf8');
    if (!before.includes(historicalPair)) return { ok: false, reason: 'rail-on-condition did not inspect the historical range', diff: before };
    mkdirSync(join(historicRoot, 'land-rail'), { recursive: true });
    writeFileSync(join(historicRoot, 'land-rail/main-status.json'), JSON.stringify({ status: 'green', head: historicalHead, checkedAt: '2026-12-24T11:00:00Z', failingChecks: [] }));
    const recovery = runLanding({ ...input, window: 'verified' }, now, info);
    const ledger = readFileSync(decisions(historicRoot), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    if (!('decision' in recovery) || recovery.decision !== 'auto' || !ledger.some(row => row.pair === historicalPair && row.decision === 'auto')) return { ok: false, reason: 'rail recovery decision missing', diff: JSON.stringify({ recovery, ledger }) };
    if (decidedMain(historicRoot, historicRepo, historicalBase, historicalHead) !== historicalHead) return { ok: false, reason: 'verified range not landable', diff: historicalPair };
    return { ok: true };
  },
}];
