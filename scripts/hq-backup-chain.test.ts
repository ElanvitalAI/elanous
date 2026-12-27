import { readGraphFile } from '../src/graph-v2/graph-document.js';
import * as fs from 'node:fs';
import { cronMin } from '../src/ux-sim/sim-world/supervisors/hq-backup-incr-rpo-gap';
import { haveTools, proveBackupRecovery, universe } from './hq-backup-chain.test-fixture';
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  acquireChainLock, acquireChainLockOnceMore, chainLockDecision,
  alertDue, backupAges, catchUpFrom, copyViolations, markHeld, pointerFor, mirrorAgeMin, recoverable, tailPrune, mirrorViolation, excludedBy, kstId, mergePending, nextLinkKind, parseChainPolicy, parseItemize, parseTimeValue, planRestore,
  resolveSets, rpoViolations, type Manifest,
} from './hq-backup-chain';

const REPO = join(import.meta.dir, '..');
const policyText = readFileSync(join(REPO, 'graphs/policies/hq-backup-chain.yaml'), 'utf8');
const policy = parseChainPolicy(policyText);

const m = (kind: Manifest['kind'], id: string, seq: number, prev: string | null, createdAt: string, base = 'F1', ledgers: Manifest['ledgers'] = []): Manifest => ({
  schema: 'hq-backup-chain-manifest@1', kind, id, seq, base_full: kind === 'full' ? id : base, prev, createdAt, created_kst: '', host: 'hq',
  hq_holder: 'hq', lease_gen: 1, files: 1, changed: [], deleted: [], sqlite: [], msg_last_id: null, features_rows: null, ledgers, archive: null, bytes: 0, sha256: null, // 출처: 내부 문서 `HQ-STANDBY-SWITCH` (manifest fixture)
});
const L = (path: string, lastRecordAt: string | null) => ({ path, tier: 't1' as const, kind: 'sqlite' as const, present: true, lastRecordAt, rows: 1, files: 1 }); // 출처: 내부 문서 `HQ-STANDBY-SWITCH` (ledger fixture)

describe('policy', () => {
  test('live policy: 04:40 full · five 4-hourly incrementals · 30-min tail · RPO lines · private record bucket takes every kind', () => {
    expect(policy.chain.maxIncrementals).toBe(5);
    expect(policy.schedule.incrCron.split(' ')[1].split(',').length).toBe(policy.chain.maxIncrementals);
    expect(policy.rpo.incrMin).toBeLessThanOrEqual(300); // 출처: docs/goals/DR-ESSENTIAL-BACKUP.contract.yaml (4 h cadence + 1 h slack)
    expect(policy.rpo.tailMin).toBeLessThanOrEqual(60); // 출처: docs/goals/DR-ESSENTIAL-BACKUP.contract.yaml (30 min tail + slack)
    const rec = policy.destinations.find((d) => d.enabled)!;
    expect(rec.kinds).toEqual(['full', 'incr', 'tail']);
  });
  test('every gap — full→first incr · incr-to-incr · last incr→next full — stays under incr_min (HQ-BACKUP-INCR-SCHEDULE-RPO-GAP)', () => {
    const full = cronMin(policy.schedule.fullCron)[0];
    const incr = cronMin(policy.schedule.incrCron);
    const day = 24 * 60;
    const wrap = (a: number, b: number) => (b > a ? b - a : b + day - a);
    const gaps = [wrap(full, incr[0])];
    for (let i = 1; i < incr.length; i++) gaps.push(incr[i] - incr[i - 1]);
    gaps.push(wrap(incr[incr.length - 1], full)); // the last incr → the next day's full
    for (const g of gaps) expect(g).toBeLessThan(policy.rpo.incrMin); // 출처: cell HQ-BACKUP-INCR-SCHEDULE-RPO-GAP (340분 공백 제거)
  });
  test('triggers carry the policy crons (one source) and run the chain from the reference tree as GUARDIAN', () => {
    const cron = (name: string, arg: string) => {
      const y = readGraphFile(join(REPO, `graphs/triggers/hq-backup-chain-${name}.yaml`)) as any;
      expect(y.loop.owner).toBe('GUARDIAN');
      expect(y.nodes[0].input.command).toContain(`scripts/hq-backup-chain.ts ${arg}`);
      // no human gcloud account: the ops shim sets CLOUDSDK_CONFIG to the automation SA (OPS-NO-HUMAN-REAUTH)
      expect(y.nodes[0].input.command).toContain('gcp-auto-env.sh'); expect(y.nodes[0].input.command).not.toMatch(/CLOUDSDK_CORE_ACCOUNT=|@gmail\.com/);
      return y.loop.trigger.cron;
    };
    expect(cron('full', 'full')).toBe(policy.schedule.fullCron);
    expect(cron('incr', 'incr')).toBe(policy.schedule.incrCron);
    expect(cron('tail', 'tail')).toBe(policy.schedule.tailCron);
    expect(cron('status', 'status --alert')).toBe(policy.schedule.statusCron);
  });
  test('a public bucket · an enabled destination without a uri · a record bucket missing a kind are refused', () => {
    expect(() => parseChainPolicy(policyText.replace('gs://elanous-ops-hq-dr', 'gs://elanvital-public'))).toThrow(/public/);
    expect(() => parseChainPolicy(policyText.replace('uri: gs://elanous-ops-hq-dr', "uri: ''"))).toThrow(/without a uri/);
    expect(() => parseChainPolicy(policyText.replace('kinds: [full, incr, tail]', 'kinds: [full]'))).toThrow(/record destination/);
  });
  test('set paths may not climb out of the state root', () => {
    expect(() => parseChainPolicy(policyText.replace('- hq                              # lease cache', '- ../secrets'))).toThrow(/relative path/);
  });
});

describe('sets', () => {
  const graph = readFileSync(join(REPO, policy.sets.graph), 'utf8');
  test('tier-1 holds mail · cells · stage · decisions · crown · world · incidents · health · board dirs; loop state is tier-2', () => {
    const items = resolveSets(policy, graph, JSON.stringify({ current: '0.4.14', previous: '0.4.13' }));
    const t1 = new Set(items.filter((i) => i.tier === 't1').map((i) => i.path));
    for (const p of ['msg/messages.db', 'release/features.sqlite', 'stage-ledger', 'decisions', 'crown-directives', 'federation.yaml', 'nexus/world.db',
      'incidents', 'elan/organs/fed-health-sweep', 'release/0.4.14', 'release/0.4.13']) expect(t1.has(p)).toBe(true);
    expect(items.find((i) => i.path === 'loop-agents')?.tier).toBe('t2');
  });
  test('a broken board pointer adds no guessed board dir', () => {
    expect(resolveSets(policy, graph, '{not json').some((i) => /^release\/\d/.test(i.path))).toBe(false);
  });
  test('secret-looking names never enter a link', () => {
    for (const p of ['backup-key/hq-backup.age.pub', 'x/acp-token.json', 'auth.json', 'a/b/my-secret.txt', 'msg/messages.db-wal', 'x/.git/HEAD', 'release/0.4.13/critpath-prepared/a'])
      expect(excludedBy(p, policy.sets.excludeGlobs)).toBe(true);
    expect(excludedBy('decisions/2026-12-13.jsonl', policy.sets.excludeGlobs)).toBe(false);
    expect(excludedBy('land-graph/smart-merge/wt/1-2/src/a.ts', policy.sets.excludeGlobs)).toBe(true);
    expect(excludedBy('land-graph/smart-merge/1-abc.json', policy.sets.excludeGlobs)).toBe(false);
  });
});

describe('chain', () => {
  test('no chain, or 5 incrementals already, makes the next link a full (reset)', () => {
    expect(nextLinkKind('incr', null, 5)).toBe('full');
    expect(nextLinkKind('incr', { full: 'F', incr: ['a', 'b', 'c', 'd'] }, 5)).toBe('incr');
    expect(nextLinkKind('incr', { full: 'F', incr: ['a', 'b', 'c', 'd', 'e'] }, 5)).toBe('full');
    expect(nextLinkKind('full', { full: 'F', incr: [] }, 5)).toBe('full');
  });
  test('changes pending from a failed upload ride the next link; a later delete cancels an earlier change', () => {
    const p1 = mergePending({ changed: [], deleted: [] }, ['a', 'b'], []);
    expect(mergePending(p1, ['c'], ['b'])).toEqual({ changed: ['a', 'c'], deleted: ['b'] });
  });
  test('rsync itemize: transfers and deletions only', () => {
    expect(parseItemize('>f+++++++++ decisions/a.jsonl\n.f..t...... decisions/b.jsonl\ncd+++++++++ x/\n*deleting   old.jsonl\n>f.st...... msg/inbox/1')).toEqual({ changed: ['decisions/a.jsonl', 'msg/inbox/1'], deleted: ['old.jsonl'] });
  });
  const F = m('full', 'F1', 0, null, '2026-12-12T19:40:00Z', 'F1', [L('msg/messages.db', '2026-12-12T19:39:00Z')]);
  const I1 = m('incr', 'I1', 1, 'F1', '2026-12-12T23:20:00Z', 'F1', [L('msg/messages.db', '2026-12-12T23:19:00Z')]);
  const I2 = m('incr', 'I2', 2, 'I1', '2026-12-13T03:20:00Z', 'F1', [L('msg/messages.db', '2026-12-13T03:19:00Z')]);
  const I3 = m('incr', 'I3', 3, 'I2', '2026-12-13T07:20:00Z');
  const T = m('tail', 'T1', 0, null, '2026-12-13T03:50:00Z', 'F1', [L('msg/messages.db', '2026-12-13T03:49:00Z')]);
  test('normal chain: full → incrementals in seq order → newest tail newer than the last link', () => {
    const p = planRestore(F, [I2, I1], [T], { incr: 'all', tail: true });
    expect(p.incr.map((x) => x.id)).toEqual(['I1', 'I2']);
    expect(p.tail?.id).toBe('T1');
    expect(p.gaps).toEqual([]);
    expect(catchUpFrom(p).find((c) => c.path === 'msg/messages.db')).toEqual({ path: 'msg/messages.db', tier: 't1', lastRecordAt: '2026-12-13T03:49:00Z', from: 'T1' });
  });
  test('worst case: a missing incremental stops the chain there (never guessed) and names what was left out', () => {
    const p = planRestore(F, [I1, I3], [], { incr: 'all', tail: false });
    expect(p.incr.map((x) => x.id)).toEqual(['I1']);
    expect(p.gaps).toEqual(['missing-seq:F1#2', 'after-gap:I3']);
    const onlyFull = planRestore(F, [I1, I2], [], { incr: 'none', tail: false });
    expect(onlyFull.incr).toEqual([]);
    expect(onlyFull.gaps).toEqual(['not-applied:I1', 'after-gap:I2']);
    expect(catchUpFrom(onlyFull)[0].lastRecordAt).toBe('2026-12-12T19:39:00Z');
  });
  test('an incremental of another full or with a broken prev is not joined', () => {
    expect(planRestore(F, [m('incr', 'X', 1, 'F0', '2026-12-12T23:20:00Z', 'F0')], [], { incr: 'all', tail: false }).incr).toEqual([]);
    expect(planRestore(F, [m('incr', 'Y', 1, 'ZZ', '2026-12-12T23:20:00Z')], [], { incr: 'all', tail: false }).gaps).toEqual(['prev-mismatch:Y']);
  });
  test('a tail older than the last applied link is not applied', () => {
    expect(planRestore(F, [I1, I2], [m('tail', 'T0', 0, null, '2026-12-13T01:00:00Z')], { incr: 'all', tail: true }).tail).toBeNull();
  });
  test('a missing last incremental named by LATEST is a gap · a broken chain applies no tail', () => {
    const p = planRestore(F, [I1], [T], { incr: 'all', tail: true, expected: ['I1', 'I2'] });
    expect(p.incr.map((x) => x.id)).toEqual(['I1']);
    expect(p.gaps).toEqual(['missing-manifest:I2', 'tail-not-applied:T1']);
    expect(p.tail).toBeNull();
    expect(planRestore(F, [I1, I3], [T], { incr: 'all', tail: true }).tail).toBeNull();
    expect(planRestore(F, [I1, I2], [T], { incr: 'all', tail: true, expected: ['I1', 'I2'] }).tail?.id).toBe('T1');
  });
  test('a tail removes files under its tier-1 roots that it no longer holds (deleted at the HQ)', () => {
    expect(tailPrune(['elanous/decisions/a.jsonl', 'elanous/decisions/gone.jsonl', 'elanous/loop-agents/x', 'seat-state/n.md'], ['elanous/decisions'], ['elanous/decisions/a.jsonl']))
      .toEqual(['elanous/decisions/gone.jsonl']);
  });
  test('alerts: same severity inside the window is deduped · P1 → P0 re-alerts · an old or missing stamp is due', () => {
    const now = Date.parse('2026-12-13T03:00:00Z'); const recent = String(now - 60000);
    expect(alertDue(null, 'P1', now, 60)).toBe(true);
    expect(alertDue(`${recent} P1`, 'P1', now, 60)).toBe(false);
    expect(alertDue(`${recent} P1`, 'P0', now, 60)).toBe(true);
    expect(alertDue(recent, 'P0', now, 60)).toBe(true);
    expect(alertDue(`${recent} P0`, 'P1', now, 60)).toBe(false);
    expect(alertDue(`${now - 61 * 60000} P0`, 'P0', now, 60)).toBe(true); // 출처: 내부 문서 `HQ-STANDBY-SWITCH` (realert window + 1 min)
  });
  test('a failed declared copy stays a violation until a later good copy', () => {
    expect(copyViolations({ s3: { full: { id: 'F1', at: 'x', error: 'e' } } }).map((v) => v.kind)).toEqual(['copy-s3-full']);
    expect(copyViolations({})).toEqual([]);
  });
  test('ids are KST minutes', () => { expect(kstId(Date.parse('2026-12-12T19:40:00Z'))).toBe('20261213-0440'); });
});

describe('copy pointers', () => {
  test('a copy carries only the links it holds; an incr of another full is not joined', () => {
    let h = markHeld({ full: null, incr: [], tail: null }, 'full', 'F2', '2026-12-13T04:08:00Z', 'F2', 0, null);
    h = markHeld(h, 'incr', 'I1', '2026-12-13T05:00:00Z', 'F1', 1, 'F1');
    expect(h.incr).toEqual([]);
    expect(markHeld(h, 'incr', 'I2', '2026-12-13T06:00:00Z', 'F2', 2, 'I1')).toBe(h);
    expect(markHeld(h, 'incr', 'I1', '2026-12-13T05:00:00Z', 'F2', 1, 'wrong')).toBe(h);
    h = markHeld(h, 'incr', 'I1', '2026-12-13T05:00:00Z', 'F2', 1, 'F2');
    h = markHeld(h, 'incr', 'I2', '2026-12-13T06:00:00Z', 'F2', 2, 'I1');
    const p = pointerFor({ full: 'F2', incr: ['I1', 'I2'], tail: 'T9', updated_kst: '', tail_at: '2026-12-13T04:01:00Z' }, h);
    expect(p).toMatchObject({ full: 'F2', incr: ['I1', 'I2'], tail: null });
  });
});

describe('RPO', () => {
  const now = Date.parse('2026-12-13T03:00:00Z');
  test('fresh chain: no violation · a full refreshes incr and tail · an unchanged tail check counts', () => {
    const ages = backupAges({ full: 'F', incr: ['I'], tail: 'T', updated_kst: '', full_at: '2026-12-12T19:40:00Z', incr_at: '2026-12-12T23:20:00Z', tail_at: '2026-12-13T01:00:00Z', tail_checked_at: '2026-12-13T02:40:00Z' }, now);
    expect(ages).toEqual({ full: 440, incr: 220, tail: 20 });
    expect(rpoViolations(ages, policy.rpo)).toEqual([]);
  });
  test('stalled triggers: P1 past the line, P0 past 12 h; no backup at all is P0 for every kind', () => {
    const late = rpoViolations(backupAges({ full: 'F', incr: [], tail: null, updated_kst: '', full_at: '2026-12-12T19:40:00Z' }, now), policy.rpo);
    expect(late.map((v) => `${v.kind}:${v.severity}`)).toEqual(['incr:P1', 'tail:P1']);
    const dead = rpoViolations(backupAges({ full: 'F', incr: [], tail: null, updated_kst: '', full_at: '2026-12-11T00:00:00Z' }, now), policy.rpo);
    expect(dead.every((v) => v.severity === 'P0')).toBe(true);
    expect(rpoViolations(backupAges(null, now), policy.rpo).map((v) => v.severity)).toEqual(['P0', 'P0', 'P0']);
  });
  test('warm mirror age = the newest t1 row that says mirror=applied (start + seconds) · skipped/refused rows never count', () => {
    const led = [
      'ts\tcmd\tmode\tresult\tseconds\tbytes\tfiles\tdbs_ok\tdetail',
      '20261213-104826\tready\tlag\tWARN\t0\t-\t-\t-\tmsb1 mirror lag=31m',
      '20261213-110031\tt1\tt1\tOK\t209\t1\t1\t5/5\tevent=- mirror=applied dbs=13/13',
      '20261213-111825\tt1\tt1\tOK\t172\t1\t1\t5/5\tevent=- mirror=REFUSED dbs=12/13',
      '20261213-112000\tt1\tt1\tSAME-CONTENT\t3\t-\t-\t-\tevent=- hash=x',
    ].join('\n');
    const at = Date.parse('2026-12-13T02:00:31Z') + 209000; // 11:00:31 KST + 209 s
    expect(mirrorAgeMin(led, at + 31 * 60000)).toBe(31);
    expect(mirrorViolation(31, policy.rpo)).toEqual({ kind: 'mirror', ageMin: 31, limitMin: 30, severity: 'P1' });
    expect(mirrorViolation(50, policy.rpo)?.severity).toBe('P0');
    expect(mirrorViolation(10, policy.rpo)).toBeNull();
    expect(mirrorViolation(mirrorAgeMin('', 0), policy.rpo)?.severity).toBe('P0');
  });
  test('time values: epoch s · ms · ISO · junk · far future', () => {
    expect(parseTimeValue(1797128305, now)).toBe(1797128305000);
    expect(parseTimeValue('1797128305000', now)).toBe(1797128305000);
    expect(parseTimeValue('2026-12-13T02:00:00Z', now)).toBe(Date.parse('2026-12-13T02:00:00Z'));
    expect(parseTimeValue('pending', now)).toBeNull();
    expect(parseTimeValue('2099-01-01T00:00:00Z', now)).toBeNull();
  });
});

// Synthetic round trip (U1): a tiny HQ state → full → mutate → incr → tail → restore (normal · only-full · with tail) → diff-state.
// Real tools (sqlite3 · rsync · tar · zstd · age); skipped where a gate host lacks one of them.
describe.skipIf(!haveTools)('round trip in a test universe', () => {
  test('recovers I1 then I2 only after visibility, restores root deletions and refuses an old fallback', () => {
    proveBackupRecovery();
  }, 120000);
  test('장면 ② ①②: a copy added later never points at a link it lacks · a missing link is a gap, the restore runs to the last whole point', () => {
    const { root, src, dest, id, sql, env, run, last } = universe();
    expect(run('full').out).toContain('full OK');
    sql("insert into msg_messages(body, created_at) values ('t','2026-12-13T02:00:00Z');");
    Bun.sleepSync(1100); expect(run('tail').out).toContain('tail OK');
    env.HQ_CHAIN_DEST = `local:${dest},local:${dest}-copy@chain`; // the copy bucket arrives after the tail (12-13 13:0x)
    Bun.sleepSync(1100); expect(run('full').out).toContain('full OK');
    const copyLatest = JSON.parse(fs.readFileSync(join(`${dest}-copy`, 'LATEST.json'), 'utf8'));
    const recLatest = JSON.parse(fs.readFileSync(join(dest, 'LATEST.json'), 'utf8'));
    expect(recLatest.tail).not.toBeNull(); expect(copyLatest.tail).toBeNull(); expect(copyLatest.full).toBe(recLatest.full);
    // the record names a tail whose files are gone → gap, restore to full
    const tailDir = join(dest, 'tail', recLatest.tail); fs.rmSync(tailDir, { recursive: true });
    const r = last(run('restore', '--target', join(root, 'r-gap'), '--identity-file', id).out);
    expect(r.restored).toBe(true); expect(r.tail).toBeNull(); expect(r.gaps).toContain(`missing-link:tail/${recLatest.tail}`);
  }, 120000);
  test('G2 · G3: a whole-chain copy carries LATEST; restore picks the readable copy · macOS ._ shadows never travel', () => {
    const { root, src, dest, id, env, run, last } = universe();
    env.HQ_CHAIN_DEST = `local:${dest},local:${dest}-copy@chain`;
    // a macOS xattr makes bsdtar write a ._ AppleDouble shadow — on Linux it read as a fake .db (16/32 quick_check · 장면 ② G3)
    Bun.spawnSync(['xattr', '-w', 'com.elanous.test', 'v', join(src, 'msg/messages.db')], { stderr: 'ignore' });
    fs.writeFileSync(join(src, 'decisions/._d.jsonl'), 'apple-double');
    expect(run('full').out).toContain('full OK');
    const latest = fs.readFileSync(join(dest, 'LATEST.json'), 'utf8');
    expect(fs.readFileSync(join(`${dest}-copy`, 'LATEST.json'), 'utf8')).toBe(latest);
    const tar = Bun.spawnSync(['bash', '-c', `age -d -i '${id}' '${dest}/full/'*/bundle.tar.zst.age | zstd -d -q | tar -t -f -`]).stdout.toString();
    expect(tar.split('\n').filter((p) => p.split('/').some((x) => x.startsWith('._')))).toEqual([]);
    fs.rmSync(join(dest, 'LATEST.json')); // the first bucket unreadable (org policy)
    const r = last(run('restore', '--target', join(root, 'r-copy'), '--identity-file', id).out);
    expect(r.source).toBe('override1'); expect(r.restored).toBe(true); expect(r.quick_check).toBe('1/1');
    fs.rmSync(join(`${dest}-copy`, 'LATEST.json'));
    const none = last(run('restore', '--target', join(root, 'r-none'), '--identity-file', id).out);
    expect(none.restored).toBe(false); expect(none.gaps.length).toBe(2);
  }, 120000);
  test('full + incr + tail → restore equals the HQ; only-full lists the ledgers behind; no secret travels', () => {
    const { root, src, dest, id, sql, run, last } = universe();
    expect(run('full').out).toContain('full OK');
    sql("insert into msg_messages(body, created_at) values ('b','2026-12-13T05:00:00Z');");
    fs.appendFileSync(join(src, 'decisions/d.jsonl'), JSON.stringify({ ts: '2026-12-13T05:00:00Z', id: 'd2' }) + '\n');
    fs.rmSync(join(src, 'decisions/gone.jsonl'));
    Bun.sleepSync(1100); // a distinct minute-id suffix
    const inc = run('incr'); expect(inc.out).toContain('incr OK'); expect(inc.out).toContain('deleted 1');
    const latest = JSON.parse(fs.readFileSync(join(dest, 'LATEST.json'), 'utf8'));
    expect(latest.incr.length).toBe(1);
    const imf = JSON.parse(fs.readFileSync(join(dest, 'incr', latest.incr[0], 'MANIFEST.json'), 'utf8'));
    expect(imf.changed).toEqual(['elanous/decisions/d.jsonl', 'elanous/msg/messages.db']);
    expect(imf.msg_last_id).toBe(2); expect(imf.prev).toBe(latest.full); expect(imf.base_full).toBe(latest.full);
    const ok = join(root, 'r-ok'); const r = run('restore', '--target', ok, '--identity-file', id, '--tail', 'none');
    const receipt = last(r.out);
    expect(receipt.restored).toBe(true); expect(receipt.incr_applied.length).toBe(1); expect(receipt.msg_last_id).toBe(2); expect(receipt.quick_check).toBe('1/1'); expect(receipt.gaps).toEqual([]);
    expect(fs.existsSync(join(ok, 'decisions/gone.jsonl'))).toBe(false);
    expect(fs.existsSync(join(ok, 'decisions/x-secret.json'))).toBe(false);
    expect(fs.readFileSync(join(ok, '.restored/seat-state/OP/note.md'), 'utf8')).toBe('n1');
    const same = JSON.parse(run('diff-state', '--hq', src, '--restored', ok, '--json').out);
    expect(same.summary.behind + same.summary.missing).toBe(0);
    const worst = join(root, 'r-worst'); const w = last(run('restore', '--target', worst, '--identity-file', id, '--incr', 'none', '--tail', 'none').out);
    expect(w.restored).toBe(true); expect(w.msg_last_id).toBe(1); expect(w.gaps[0]).toStartWith('not-applied:');
    const behind = JSON.parse(run('diff-state', '--hq', src, '--restored', worst, '--json').out);
    const msg = behind.rows.find((x: any) => x.path === 'msg/messages.db');
    expect(msg.verdict).toBe('BEHIND'); expect(msg.rowsBehind).toBe(1); expect(msg.lagMin).toBe(240); // 출처: 내부 문서 `HQ-STANDBY-SWITCH` (fixture 01:00 → 05:00)
    // tier-1 changes after the incr: a new row and a deleted ledger file ride the tail · restore = full → incr → tail
    sql("insert into msg_messages(body, created_at) values ('c','2026-12-13T05:30:00Z');");
    fs.rmSync(join(src, 'decisions/d.jsonl'));
    Bun.sleepSync(1100);
    const t = run('tail'); expect(t.out).toContain('tail OK');
    const withTail = join(root, 'r-tail'); const rt = last(run('restore', '--target', withTail, '--identity-file', id).out);
    expect(rt.restored).toBe(true); expect(rt.tail).toBe(JSON.parse(fs.readFileSync(join(dest, 'LATEST.json'), 'utf8')).tail); expect(rt.gaps).toEqual([]);
    expect(rt.msg_last_id).toBe(3);
    expect(fs.existsSync(join(withTail, 'decisions/d.jsonl'))).toBe(false);
  }, 120000);

  test('evidence ledgers and seat documents of any age travel, run output does not; the host copy holds no secret value', () => {
    const { root, src, hq, id, env, run, last } = universe();
    const old = new Date(Date.now() - 40 * 86_400_000);
    const put = (rel: string, text = 'v') => { const f = join(hq, 'seat-state', rel); fs.mkdirSync(join(f, '..'), { recursive: true }); fs.writeFileSync(f, text); fs.utimesSync(f, old, old); };
    const carried = ['OP/PLAN.md', 'OP/tools/run.sh', 'OP/evidence/ledger.tsv', 'OP/evidence/state.json', 'OP/evidence/20261101/plan.md'];
    const left = ['OP/evidence/20261101/run.json', 'OP/evidence/shot.png', 'OP/evidence/a/b/deep.md', 'OP/evidence/my-token.json', 'OP/deep/er/old.md'];
    for (const f of [...carried, ...left]) put(f);
    fs.writeFileSync(join(hq, 'seat-state/OP/evidence/big.tsv'), 'x'.repeat(6 * 1024 * 1024));
    fs.writeFileSync(join(src, 'config.json'), JSON.stringify({ llm: { model: 'm1', apiKey: 'plain-value' }, list: ['x'.repeat(50)] }));
    env.HOME = join(root, 'home');
    const pol = env.HQ_CHAIN_POLICY!; fs.writeFileSync(pol, fs.readFileSync(pol, 'utf8').replace('host_facts: false', 'host_facts: true'));
    expect(run('full').out).toContain('full OK');
    const to = join(root, 'r'); expect(last(run('restore', '--target', to, '--identity-file', id).out).restored).toBe(true);
    const has = (f: string) => fs.existsSync(join(to, '.restored/seat-state', f));
    expect(carried.filter((f) => !has(f))).toEqual([]);
    expect([...left, 'OP/evidence/big.tsv'].filter(has)).toEqual([]);
    expect(JSON.parse(fs.readFileSync(join(to, '.restored/host/config.redacted.json'), 'utf8'))).toEqual({ llm: { model: 'm1', apiKey: '<redacted>' }, list: ['<redacted>'] });
    // The next full prunes documents past the window from the stage and must carry these again.
    Bun.sleepSync(1100); expect(run('full').out).toContain('full OK');
    const again = join(root, 'r2'); expect(last(run('restore', '--target', again, '--identity-file', id).out).restored).toBe(true);
    expect(carried.filter((f) => !fs.existsSync(join(again, '.restored/seat-state', f)))).toEqual([]);
  }, 120000);
  test('a keep pattern that could reach the shell is refused', () => {
    expect(() => parseChainPolicy(policyText.replace("dir: '*/tools'", "dir: '$(id)'"))).toThrow('invalid sets.seat_state.keep');
  });
  test('a vanished last incremental is a gap and the tail is not applied over it', () => {
    const { root, sql, dest, id, run, last } = universe();
    expect(run('full').out).toContain('full OK');
    sql("insert into msg_messages(body, created_at) values ('b','2026-12-13T05:00:00Z');");
    Bun.sleepSync(1100);
    expect(run('incr').out).toContain('incr OK');
    sql("insert into msg_messages(body, created_at) values ('c','2026-12-13T05:30:00Z');");
    Bun.sleepSync(1100);
    expect(run('tail').out).toContain('tail OK');
    const latest = JSON.parse(fs.readFileSync(join(dest, 'LATEST.json'), 'utf8'));
    fs.rmSync(join(dest, 'incr', latest.incr[0]), { recursive: true });
    const r = last(run('restore', '--target', join(root, 'r'), '--identity-file', id).out);
    expect(r.incr_applied).toEqual([]); expect(r.tail).toBeNull();
    expect(r.gaps).toEqual([`missing-manifest:${latest.incr[0]}`, `tail-not-applied:${latest.tail}`]);
    expect(r.msg_last_id).toBe(1);
  }, 120000);

  test('a link whose stage sync fails mid-way still carries the change on the next incr', () => {
    const { root, src, dest, env, run } = universe();
    expect(run('full').out).toContain('full OK');
    fs.appendFileSync(join(src, 'decisions/d.jsonl'), JSON.stringify({ ts: '2026-12-13T05:00:00Z', id: 'd2' }) + '\n');
    // the elanous rsync lands in the stage, then the seat-state rsync (--files-from) fails — an rsync shim injects the failure
    const realRsync = Bun.spawnSync(['sh', '-c', 'command -v rsync']).stdout.toString().trim();
    const bin = join(root, 'bin'); fs.mkdirSync(bin);
    fs.writeFileSync(join(bin, 'rsync'), `#!/bin/sh\ncase "$*" in *files-from*) [ -f '${join(root, 'heal')}' ] || { echo 'rsync error: injected' >&2; exit 12; };; esac\nexec '${realRsync}' "$@"\n`, { mode: 0o755 });
    env.PATH = `${bin}:${process.env.PATH}`;
    const failed = run('incr');
    expect(failed.code).toBe(1); expect(failed.out).toContain('incr FAIL');
    fs.writeFileSync(join(root, 'heal'), '');
    Bun.sleepSync(1100);
    expect(run('incr').out).toContain('incr OK');
    const latest = JSON.parse(fs.readFileSync(join(dest, 'LATEST.json'), 'utf8'));
    const imf = JSON.parse(fs.readFileSync(join(dest, 'incr', latest.incr[latest.incr.length - 1], 'MANIFEST.json'), 'utf8'));
    expect(imf.changed).toContain('elanous/decisions/d.jsonl');
  }, 120000);

  test('a restore whose database fails quick_check leaves the target untouched', () => {
    const { root, src, dest, id, run, last } = universe();
    expect(run('full').out).toContain('full OK');
    const latest = JSON.parse(fs.readFileSync(join(dest, 'LATEST.json'), 'utf8'));
    const dir = join(dest, 'full', latest.full); const mf = JSON.parse(fs.readFileSync(join(dir, 'MANIFEST.json'), 'utf8'));
    const x = join(root, 'x'); fs.mkdirSync(x);
    const arch = join(dir, mf.archive); const pub = fs.readFileSync(join(src, 'backup-key/hq-backup.age.pub'), 'utf8').trim();
    expect(Bun.spawnSync(['bash', '-o', 'pipefail', '-c', `age -d -i '${id}' '${arch}' | zstd -d -q | (tar -x -f - -C '${x}' && cat >/dev/null)`]).exitCode).toBe(0);
    fs.writeFileSync(join(x, 'elanous/msg/messages.db'), 'not a database at all — damaged in transit');
    expect(Bun.spawnSync(['bash', '-o', 'pipefail', '-c', `cd '${x}' && tar -c -f - elanous | zstd -q | age -r '${pub}' -o '${arch}'`]).exitCode).toBe(0);
    mf.sha256 = new Bun.CryptoHasher('sha256').update(fs.readFileSync(arch)).digest('hex'); fs.writeFileSync(join(dir, 'MANIFEST.json'), JSON.stringify(mf));
    const target = join(root, 'target'); fs.mkdirSync(join(target, 'msg'), { recursive: true });
    fs.writeFileSync(join(target, 'msg/messages.db'), 'existing'); fs.writeFileSync(join(target, 'config.json'), '{}');
    const r = run('restore', '--target', target, '--identity-file', id, '--tail', 'none');
    expect(r.code).toBe(1);
    expect(last(r.out).target_untouched).toBe(true);
    expect(fs.readFileSync(join(target, 'msg/messages.db'), 'utf8')).toBe('existing');
    expect(fs.readdirSync(target).sort()).toEqual(['config.json', 'msg']);
  }, 120000);

  test('one number answers «how old is the newest copy»: the freshest of mirror and offsite, the whole state beside it', () => {
    const ages = { full: 530, incr: 53, tail: 15 };
    expect(recoverable(ages, 12)).toEqual({ criticalMin: 12, criticalFrom: 'mirror', wholeMin: 53 });
    expect(recoverable(ages, null)).toEqual({ criticalMin: 15, criticalFrom: 'offsite', wholeMin: 53 });
    expect(recoverable({ full: null, incr: null, tail: null }, null)).toEqual({ criticalMin: null, criticalFrom: 'none', wholeMin: null });
  });

  test('a path that becomes excluded leaves the stage, so the next full does not carry it again', () => {
    const { src, root, dest, run } = universe();
    const wt = join(src, 'land-graph/smart-merge/wt/1-2'); fs.mkdirSync(wt, { recursive: true });
    fs.writeFileSync(join(wt, 'a.ts'), 'x'); fs.writeFileSync(join(src, 'land-graph/smart-merge/1-abc.json'), '{}');
    const stage = join(root, 'work/stage/elanous/land-graph/smart-merge');
    fs.mkdirSync(join(stage, 'wt/old'), { recursive: true }); fs.writeFileSync(join(stage, 'wt/old/b.ts'), 'y');
    expect(run('full').out).toContain('full OK');
    expect(fs.existsSync(join(stage, 'wt'))).toBe(false);
    const id = JSON.parse(fs.readFileSync(join(dest, 'LATEST.json'), 'utf8')).full;
    expect(JSON.stringify(JSON.parse(fs.readFileSync(join(dest, 'full', id, 'MANIFEST.json'), 'utf8')).changed)).not.toContain('smart-merge/wt/');
  }, 120000);

  test('a failed secondary full copy stays a violation and the next run (any kind) re-sends that same full', () => {
    const { root, dest, env, run } = universe();
    const bad = join(root, 'file-not-dir'); fs.writeFileSync(bad, '');
    env.HQ_CHAIN_DEST = `local:${dest},local:${join(bad, 'sub')}`;
    expect(run('full').out).toContain('full OK');
    const fullId = JSON.parse(fs.readFileSync(join(dest, 'LATEST.json'), 'utf8')).full;
    const st = JSON.parse(run('status', '--json').out);
    expect(st.violations.map((v: any) => v.kind)).toContain('copy-override1-full');
    const second = join(root, 'second');
    env.HQ_CHAIN_DEST = `local:${dest},local:${second}`;
    Bun.sleepSync(1100);
    expect(run('incr').out).toContain('incr OK');
    expect(fs.existsSync(join(second, 'full', fullId, 'MANIFEST.json'))).toBe(true);
    expect(fs.readdirSync(join(second, 'full', fullId)).length).toBe(2); // 출처: 내부 문서 `HQ-STANDBY-SWITCH` (archive + MANIFEST)
    expect(JSON.parse(run('status', '--json').out).violations.map((v: any) => v.kind)).not.toContain('copy-override1-full');
  }, 120000);

  test('two failed full copies retain both archives; repairing an older full does not rewind the pointer', () => {
    const { root, dest, env, run } = universe();
    const copy = dest + '-copy';
    const bin = join(root, 'bin'); fs.mkdirSync(bin);
    const mode = join(root, 'mode'); fs.writeFileSync(mode, 'all');
    const realCp = Bun.spawnSync(['which', 'cp']).stdout.toString().trim();
    fs.writeFileSync(join(bin, 'cp'), `#!/bin/sh
case "$2" in
  "$COPY_DEST"/full/*)
    failure=$(cat "$COPY_MODE")
    case "$failure:$2" in all:*|*/full/"$failure"/*) exit 1 ;; esac ;;
esac
exec '${realCp}' "$@"
`, { mode: 0o755 });
    Object.assign(env, { PATH: `${bin}:${process.env.PATH}`, HQ_CHAIN_DEST: `local:${dest},local:${copy}@chain`,
      COPY_MODE: mode, COPY_DEST: copy });
    const ptr = (dir: string) => JSON.parse(fs.readFileSync(join(dir, 'LATEST.json'), 'utf8'));
    const failures = () => JSON.parse(run('status', '--json').out).violations.filter((v: any) => v.kind === 'copy-override1-full');
    expect(run('full').code).toBe(0);
    const f1 = ptr(dest).full;
    expect(run('full').code).toBe(0);
    const f2 = ptr(dest).full;
    expect(f2).not.toBe(f1);
    const retry = join(root, 'work/copy-retry/override1/full');
    for (const full of [f1, f2]) expect(fs.readdirSync(join(retry, full)).sort()).toEqual(['MANIFEST.json', 'bundle.tar.zst.age']);
    expect(fs.existsSync(join(copy, 'LATEST.json'))).toBe(false);
    fs.writeFileSync(mode, f1);
    expect(run('tail').code).toBe(0);
    expect(ptr(copy).full).toBe(f2);
    expect(failures()).toMatchObject([{ id: f1 }]);
    fs.writeFileSync(mode, 'none');
    const retryOnSkip = run('tail');
    expect(retryOnSkip.code).toBe(0);
    expect(retryOnSkip.out).toContain('SKIP (interval)');
    expect(ptr(copy).full).toBe(f2);
    for (const full of [f1, f2]) {
      const path = join(copy, 'full', full);
      const original = join(dest, 'full', full);
      for (const name of ['MANIFEST.json', 'bundle.tar.zst.age']) {
        expect(fs.readFileSync(join(path, name)).equals(fs.readFileSync(join(original, name)))).toBe(true);
      }
    }
    expect(failures()).toEqual([]);
  }, 120000);

  test('the record pointer is untouched when the archive upload succeeds without creating an object', () => {
    const { root, dest, env, sql, run } = universe();
    expect(run('full').code).toBe(0);
    const latest = fs.readFileSync(join(dest, 'LATEST.json'), 'utf8');
    const bin = join(root, 'bin'); fs.mkdirSync(bin);
    const realCp = Bun.spawnSync(['which', 'cp']).stdout.toString().trim();
    fs.writeFileSync(join(bin, 'cp'), `#!/bin/sh
case "$2" in "$RECORD_DEST"/incr/*/bundle.tar.zst.age) exit 0 ;; esac
exec '${realCp}' "$@"
`, { mode: 0o755 });
    Object.assign(env, { PATH: `${bin}:${process.env.PATH}`, RECORD_DEST: dest });
    sql("insert into msg_messages(body) values ('b');");
    const fail = run('incr');
    expect(fail.code).toBe(1);
    expect(fail.out).toContain('incomplete upload');
    expect(fs.readFileSync(join(dest, 'LATEST.json'), 'utf8')).toBe(latest);
    env.PATH = process.env.PATH;
    expect(run('incr').code).toBe(0);
    const pointer = JSON.parse(fs.readFileSync(join(dest, 'LATEST.json'), 'utf8'));
    expect(pointer.incr).toHaveLength(1);
    const link = join(dest, 'incr', pointer.incr[0]);
    expect(JSON.parse(fs.readFileSync(join(link, 'MANIFEST.json'), 'utf8')).msg_last_id).toBe(2);
    expect(fs.statSync(join(link, 'bundle.tar.zst.age')).size).toBeGreaterThan(0);
  }, 120000);

  test('a restore over an existing target removes backed-up files the HQ deleted · excluded names and other files stay', () => {
    const { root, src, id, run, last } = universe();
    expect(run('full').out).toContain('full OK');
    const target = join(root, 'target'); fs.mkdirSync(join(target, 'decisions'), { recursive: true });
    fs.writeFileSync(join(target, 'decisions/stale.jsonl'), '{}\n'); fs.writeFileSync(join(target, 'decisions/my-secret.json'), 'k');
    fs.writeFileSync(join(target, 'config.json'), '{}');
    const r = last(run('restore', '--target', target, '--identity-file', id, '--tail', 'none').out);
    expect(r.restored).toBe(true);
    expect(fs.existsSync(join(target, 'decisions/stale.jsonl'))).toBe(false);
    expect(fs.existsSync(join(target, 'decisions/d.jsonl'))).toBe(true);
    expect(fs.readFileSync(join(target, 'decisions/my-secret.json'), 'utf8')).toBe('k');
    expect(fs.existsSync(join(target, 'config.json'))).toBe(true);
    expect(fs.existsSync(join(src, 'decisions/gone.jsonl'))).toBe(true);
  }, 120000);

  test('a full manifest with an absent path root removes backed-up target data even without a tombstone', () => {
    const { src, root, id, dest, run, last } = universe();
    fs.rmSync(join(src, 'decisions'), { recursive: true });
    expect(run('full').code).toBe(0);
    const latest = JSON.parse(fs.readFileSync(join(dest, 'LATEST.json'), 'utf8'));
    const full = JSON.parse(fs.readFileSync(join(dest, 'full', latest.full, 'MANIFEST.json'), 'utf8'));
    expect(full.deleted).toEqual([]);
    expect(full.ledgers.find((l: any) => l.path === 'decisions').present).toBe(false);
    const target = join(root, 'restore');
    fs.mkdirSync(join(target, 'decisions'), { recursive: true });
    fs.writeFileSync(join(target, 'decisions/old.jsonl'), '{}');
    const r = run('restore', '--target', target, '--identity-file', id);
    expect(r.code).toBe(0);
    expect(last(r.out).restored).toBe(true);
    expect(fs.existsSync(join(target, 'decisions'))).toBe(false);
  }, 120000);

  test('every required delivery is retried until it succeeds: the fed-health row (mail fallback never stands in) and the P0 telegram', () => {
    const { root, env, run } = universe();
    const bin = join(root, 'bin'); fs.mkdirSync(bin); const log = join(root, 'eln.log');
    // fake eln: `fed health post` fails while «no-fed» exists · `fed health telegram` fails while «no-tg» exists · mail always works
    fs.writeFileSync(join(bin, 'eln'), `#!/bin/sh\necho "$*" >> '${log}'\ncase "$*" in "fed health post"*) [ -f '${join(root, 'no-fed')}' ] && exit 1;; "fed health telegram"*) [ -f '${join(root, 'no-tg')}' ] && exit 1;; esac\nexit 0\n`, { mode: 0o755 });
    Object.assign(env, { PATH: `${bin}:${process.env.PATH}`, HQ_CHAIN_NO_ALERT: '0' });
    const st = (n: string) => join(root, 'work/state', n);
    const count = (re: RegExp) => fs.readFileSync(log, 'utf8').split('\n').filter((l) => re.test(l)).length;
    fs.writeFileSync(join(root, 'no-fed'), ''); fs.writeFileSync(join(root, 'no-tg'), '');
    run('status', '--alert');
    expect(fs.existsSync(st('alert-hq-backup-recoverable'))).toBe(false); // mail went out, the ledger row did not
    expect(fs.existsSync(st('alert-hq-backup-recoverable.mail'))).toBe(true);
    fs.rmSync(join(root, 'no-fed'));
    run('status', '--alert');
    expect(fs.readFileSync(st('alert-hq-backup-recoverable'), 'utf8')).toMatch(/^\d+ P0$/);
    expect(fs.existsSync(st('alert-hq-backup-recoverable.tg'))).toBe(false); // telegram failed — retried next run
    const posts = count(/fed health post.*hq-backup-recoverable/);
    fs.rmSync(join(root, 'no-tg'));
    run('status', '--alert');
    expect(fs.existsSync(st('alert-hq-backup-recoverable.tg'))).toBe(true);
    expect(count(/fed health post.*hq-backup-recoverable/)).toBe(posts); // the row is not posted twice
    const tg = count(/fed health telegram/);
    run('status', '--alert');
    expect(count(/fed health telegram/)).toBe(tg);
    // The reverse order: Telegram succeeds while fed-health still fails. Only fed-health remains due.
    fs.rmSync(join(root, 'work/state'), { recursive: true });
    fs.writeFileSync(join(root, 'no-fed'), '');
    run('status', '--alert');
    expect(fs.existsSync(st('alert-hq-backup-recoverable'))).toBe(false);
    expect(fs.existsSync(st('alert-hq-backup-recoverable.tg'))).toBe(true);
    const telegramSent = count(/fed health telegram/);
    const failedFed = count(/fed health post.*hq-backup-recoverable/);
    const mailed = count(/msg post.*hq-backup-recoverable/);
    run('status', '--alert');
    expect(count(/fed health telegram/)).toBe(telegramSent);
    expect(count(/fed health post.*hq-backup-recoverable/)).toBe(failedFed + 1);
    expect(count(/msg post.*hq-backup-recoverable/)).toBe(mailed);
    fs.rmSync(join(root, 'no-fed'));
    run('status', '--alert');
    expect(fs.existsSync(st('alert-hq-backup-recoverable'))).toBe(true);
    expect(count(/fed health telegram/)).toBe(telegramSent);
  }, 120000);
  test('a tail whose record pointer failed to upload is re-sent next run (the fingerprint waits for the pointer)', () => {
    const { root, sql, dest, env, run } = universe();
    expect(run('full').out).toContain('full OK');
    const realCp = Bun.spawnSync(['sh', '-c', 'command -v cp']).stdout.toString().trim();
    const bin = join(root, 'bin'); fs.mkdirSync(bin); const flag = join(root, 'no-latest');
    fs.writeFileSync(join(bin, 'cp'), `#!/bin/sh\ncase "$*" in *LATEST.json*) [ -f '${flag}' ] && { echo 'cp: injected' >&2; exit 1; };; esac\nexec '${realCp}' "$@"\n`, { mode: 0o755 });
    env.PATH = `${bin}:${process.env.PATH}`;
    sql("insert into msg_messages(body, created_at) values ('t','2026-12-13T02:00:00Z');");
    fs.writeFileSync(flag, '');
    Bun.sleepSync(1100); expect(run('tail').out).toContain('tail FAIL');
    fs.rmSync(flag);
    Bun.sleepSync(1100); const again = run('tail').out;
    expect(again).toContain('tail OK'); expect(again).not.toContain('SAME');
    expect(JSON.parse(fs.readFileSync(join(dest, 'LATEST.json'), 'utf8')).tail).not.toBeNull();
  }, 120000);
});

describe('chain lock owner (HQ-MOVE-BACKUP-CHAIN-NODE C2)', () => {
  const T = Date.parse('2026-12-14T00:00:00Z'); // 출처: seat-state/OP/dr-1213/contracts/HQ-MOVE-BACKUP-CHAIN-NODE.contract.yaml E1 (12-14 00:2x)
  test('a run killed by the trigger time limit leaves an ownerless lock → the next run reclaims it (12-14 00:2x · 5 h of «holds lock»)', () => {
    expect(chainLockDecision({ owner: null, dirAgeMs: 29 * 60_000, now: T, host: 'hq', pidAlive: () => false })).toEqual({ take: true, reclaimed: 'ownerless lock 29 min' });
  });
  test('owner pid dead on this host → reclaim at once; alive inside the cap → refuse; alive past the cap → reclaim; other host → only the cap', () => {
    const owner = { pid: 4242, host: 'hq', startedAt: new Date(T - 4 * 60_000).toISOString() };
    expect(chainLockDecision({ owner, dirAgeMs: 4 * 60_000, now: T, host: 'hq', pidAlive: () => false })).toMatchObject({ take: true });
    expect(chainLockDecision({ owner, dirAgeMs: 4 * 60_000, now: T, host: 'hq', pidAlive: () => true })).toMatchObject({ take: false });
    expect(chainLockDecision({ owner: { ...owner, startedAt: new Date(T - 4 * 3_600_000).toISOString() }, dirAgeMs: 0, now: T, host: 'hq', pidAlive: () => true })).toMatchObject({ take: true });
    expect(chainLockDecision({ owner: { ...owner, host: 'other' }, dirAgeMs: 0, now: T, host: 'hq', pidAlive: () => false })).toMatchObject({ take: false });
  });
  test('two reclaimers race on a dead owner\'s lock → exactly one takes it (rename is the arbiter)', () => {
    const work = fs.mkdtempSync(join(tmpdir(), 'chain-lock-race-'));
    fs.mkdirSync(join(work, 'lock')); fs.writeFileSync(join(work, 'lock', 'owner.json'), JSON.stringify({ pid: 999_999, host: 'hq', startedAt: new Date(T).toISOString() }));
    const first = acquireChainLock(work, T + 60_000, 'hq', () => false);
    expect(first.reclaimed).toMatch(/dead/);
    expect(() => acquireChainLock(work, T + 60_001, 'hq', (pid) => pid === process.pid)).toThrow(/another chain run holds/);
    first.release();
    expect(fs.existsSync(join(work, 'lock'))).toBe(false);
  });
  test('a link that meets a running one asks once more after the wait, and only once', async () => {
    const work = fs.mkdtempSync(join(tmpdir(), 'chain-lock-again-'));
    const running = acquireChainLock(work);
    const waits: number[] = [];
    const taken = await acquireChainLockOnceMore(work, 5, async (ms) => { waits.push(ms); running.release(); });
    expect(waits).toEqual([300_000]);
    await expect(acquireChainLockOnceMore(work, 5, async (ms) => { waits.push(ms); })).rejects.toThrow(/another chain run holds/);
    await expect(acquireChainLockOnceMore(work, 0, async (ms) => { waits.push(ms); })).rejects.toThrow(/another chain run holds/);
    expect(waits).toEqual([300_000, 300_000]);
    expect(fs.existsSync(join(work, 'lock/owner.json'))).toBe(true); // the running link keeps its lock
    taken.release();
  });
  test('a failure that is not a held lock is thrown at once with its own error, in full and incr too', async () => {
    const work = fs.mkdtempSync(join(tmpdir(), 'chain-lock-denied-'));
    const waits: number[] = [];
    const denied = Object.assign(new Error('EACCES: permission denied, mkdir'), { code: 'EACCES' });
    await expect(acquireChainLockOnceMore(work, 5, async (ms) => { waits.push(ms); }, () => { throw denied; })).rejects.toBe(denied);
    expect(waits).toEqual([]);
    const file = join(work, 'not-a-folder'); fs.writeFileSync(file, ''); // the work folder cannot be made: ENOTDIR / EEXIST from the disk, no lock
    for (const link of ['full', 'incr']) {
      const r = Bun.spawnSync([process.execPath, join(import.meta.dir, 'hq-backup-chain.ts'), link], { env: { ...process.env, HOME: work, HQ_CHAIN_WORK: join(file, 'chain') }, stderr: 'pipe', stdout: 'pipe', timeout: 30_000 }); // not-policy: far under the 5 min wait
      const said = r.stderr.toString() + r.stdout.toString();
      expect(r.exitCode).toBeGreaterThan(0);
      expect(said).toContain('ENOTDIR');
      expect(said).not.toContain('once more in');
    }
  });
  test('a lock being created (no owner yet, seconds old) is not stolen', () => {
    expect(chainLockDecision({ owner: null, dirAgeMs: 5_000, now: T, host: 'hq', pidAlive: () => false })).toMatchObject({ take: false });
  });
  test('acquire writes the owner, a second acquire refuses while the owner lives, and reclaims after it dies', () => {
    const work = fs.mkdtempSync(join(tmpdir(), 'chain-lock-'));
    let alive = true;
    const t0 = Date.now();
    const a = acquireChainLock(work, t0, 'hq', () => alive);
    expect(JSON.parse(fs.readFileSync(join(work, 'lock', 'owner.json'), 'utf8')).pid).toBe(process.pid);
    expect(() => acquireChainLock(work, t0 + 500, 'hq', () => alive)).toThrow(/another chain run holds/);
    alive = false;
    const b = acquireChainLock(work, t0 + 1_000, 'hq', () => alive);
    expect(b.reclaimed).toMatch(/dead/);
    a.release(); // the reclaimed old owner exits late — its atomic release moves the lock aside, sees B's owner, puts it back
    expect(fs.existsSync(join(work, 'lock', 'owner.json'))).toBe(true);
    b.release();
    expect(fs.existsSync(join(work, 'lock'))).toBe(false);
  });
});
