import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { classifyMerges, emptyOutOfTrainState, ledgerLandings, outOfTrainTick, parseFirstParent, parseOutOfTrainPolicy, prOfSubject, type OutOfTrainDoors, type OutOfTrainState } from './index.js';

const policyText = readFileSync(join(import.meta.dir, '../../../graphs/policies/out-of-train-merge.yaml'), 'utf8');
const policy = parseOutOfTrainPolicy(policyText).policy!;
const NOW = Date.parse('2026-12-18T05:00:00Z');
const sha = (c: string) => c.repeat(40);
const line = (s: string, minAgo: number, subject: string) => `${s}\t${Math.floor((NOW - minAgo * 60_000) / 1000)}\t${subject}`;

test('the repo policy parses; a broken one is refused with reasons', () => {
  expect(policy.carrier).toBe('admin');
  expect(policy.graceMin).toBeLessThan(policy.lookbackMin);
  const bad = parseOutOfTrainPolicy('version: 2\nrecheck: maybe\n');
  expect(bad.policy).toBeNull();
  expect(bad.errors.join(' ')).toContain('version');
  expect(bad.errors.join(' ')).toContain('recheck');
});

test('PR of a subject: squash (#N) at the end, GitHub merge commit, none otherwise', () => {
  expect(prOfSubject('feat: x (#47871)')).toBe(47871);
  expect(prOfSubject('Merge pull request #42 from a/b')).toBe(42);
  expect(prOfSubject('see (#12) later')).toBeNull();
  expect(prOfSubject('hotfix')).toBeNull();
});

test('ledger landings: live non-synthetic landed rows ⊕ train.landed (mergeSha) · shadow/synthetic ignored · broken rows counted', () => {
  const ledger = [
    { mode: 'live', event: 'landed', pr: 1 }, { mode: 'live', event: 'post-land-review-recovered', pr: 2 },
    { mode: 'shadow', event: 'landed', pr: 3 }, { mode: 'live', event: 'landed', pr: 4, synthetic: true }, { mode: 'live', event: 'refused', pr: 5 },
  ].map(r => JSON.stringify(r)).join('\n') + '\n{broken\n';
  const train = JSON.stringify({ event: 'train.landed', pr: 6, mergeSha: sha('c') }) + '\n';
  const l = ledgerLandings(ledger, train);
  expect([...l.prs].sort()).toEqual([1, 2, 6]);
  expect([...l.shas]).toEqual([sha('c')]);
  expect(l.broken).toBe(1);
  // a last line still being appended (no newline yet) is not broken
  expect(ledgerLandings(`${JSON.stringify({ mode: 'live', event: 'landed', pr: 1 })}\n{"mode":"li`, null).broken).toBe(0);
});

const seenAt = (minAgo: number) => (c: ReturnType<typeof parseFirstParent>[number]) => ({ ...c, firstSeenMs: NOW - minAgo * 60_000 });

test('classify: in-train by PR or merge SHA · exempt prefix · pending by ARRIVAL inside grace · out-of-train with why', () => {
  const commits = [
    ...parseFirstParent([line(sha('a'), 50, 'feat (#1)'), line(sha('b'), 50, 'no number'), line(sha('c'), 50, 'squashed elsewhere'),
      line(sha('d'), 50, 'fix (#9)'), line(sha('f'), 50, 'Revert "feat (#1)"'), 'garbage']).map(seenAt(50)),
    // a month-old commit date that arrived 2 minutes ago is still inside grace
    ...parseFirstParent([line(sha('e'), 30 * 24 * 60, 'old (#10)')]).map(seenAt(2)),
  ];
  const c = classifyMerges(commits, { prs: new Set([1]), shas: new Set([sha('c')]) }, policy, NOW);
  expect(c.inTrain.map(x => x.sha)).toEqual([sha('a'), sha('c')]);
  expect(c.pending.map(x => x.sha)).toEqual([sha('e')]);
  expect(c.exempt.map(x => x.sha)).toEqual([sha('f')]);
  expect(c.outOfTrain.map(o => [o.commit.sha, o.why])).toEqual([[sha('b'), 'no-pr'], [sha('d'), 'pr-not-in-ledger']]);
});

const HEAD = sha('9');
function doors(over: Partial<OutOfTrainDoors> = {}, start: OutOfTrainState = emptyOutOfTrainState()) {
  const posts: string[] = []; let state = structuredClone(start); const rechecks: (number | null)[] = []; const gitCalls: string[][] = [];
  const d: OutOfTrainDoors = {
    git: (args) => {
      gitCalls.push(args);
      if (args[0] === 'rev-parse') return { ok: true, lines: [HEAD] };
      return { ok: true, lines: [line(sha('b'), 50, 'direct'), line(sha('d'), 40, 'fix (#9)'), line(sha('a'), 30, 'ok (#1)')] };
    },
    readLedger: () => ({ ok: true, text: `${JSON.stringify({ mode: 'live', event: 'landed', pr: 1 })}\n` }),
    readTrain: () => ({ ok: true, text: null }),
    readState: () => structuredClone(state),
    writeState: (s) => { state = structuredClone(s); return null; },
    alert: (key) => { posts.push(key); return 'sent'; },
    recheck: (pr) => { rechecks.push(pr); return { ok: true, job: `j${pr ?? 0}` }; },
    ...over,
  };
  return { d, posts, rechecks, gitCalls, state: () => state };
}
const later = (min: number) => NOW + min * 60_000;

test('tick: first sight starts the grace clock; after grace each outside merge is alerted once and re-gated', () => {
  const t = doors();
  expect(outOfTrainTick(policy, t.d, NOW).acts).toEqual([]);           // arrived now → pending
  expect(t.state().head).toBe(HEAD);
  expect(t.state().pending.map(c => c.sha)).toEqual([sha('b'), sha('d')]);
  const r = outOfTrainTick(policy, t.d, later(policy.graceMin + 1));
  expect(t.posts).toEqual([`out-of-train:${sha('b')}`, `out-of-train:${sha('d')}`]);
  expect(t.rechecks).toEqual([null, 9]);
  expect(r.acts.map(a => a.recheck)).toEqual(['pregate-light j0', 'pregate-light j9']);
  expect(outOfTrainTick(policy, t.d, later(policy.graceMin + 2)).acts).toEqual([]);
  expect(t.posts).toHaveLength(2);
});

test('after the first run only what ARRIVED since the last head is read (head..ref) — an old commit date pushed now is caught', () => {
  const t = doors({}, { head: sha('8'), pending: [], done: [] });
  const old = line(sha('e'), 60 * 24 * 60, 'old commit (#77)');
  t.d.git = (args) => { t.gitCalls.push(args); return args[0] === 'rev-parse' ? { ok: true, lines: [HEAD] } : { ok: true, lines: [old] }; };
  outOfTrainTick(policy, t.d, NOW);
  expect(t.gitCalls[1]).toEqual(['log', `${sha('8')}..${policy.ref}`, '--first-parent', '--format=%H%x09%ct%x09%s%x09%cn']);
  outOfTrainTick(policy, t.d, later(policy.graceMin + 1));
  expect(t.posts).toEqual([`out-of-train:${sha('e')}`]);
});

test('a failed re-gate or alert is not done: it stays pending and is retried next tick', () => {
  let failRecheck = true; let failAlert = false;
  const t = doors({
    recheck: (pr) => (failRecheck ? { ok: false, why: 'desk down' } : { ok: true, job: `j${pr ?? 0}` }),
    alert: (key) => (failAlert ? 'failed' : (t.posts.push(key), 'sent')),
  });
  outOfTrainTick(policy, t.d, NOW);
  const r1 = outOfTrainTick(policy, t.d, later(policy.graceMin + 1));
  expect(r1.acts.map(a => [a.sha, a.done])).toEqual([[sha('b'), false], [sha('d'), false]]);
  expect(t.state().pending.map(c => c.sha)).toEqual([sha('b'), sha('d')]);
  failRecheck = false;
  const r2 = outOfTrainTick(policy, t.d, later(policy.graceMin + 2));
  expect(r2.acts.map(a => [a.sha, a.done])).toEqual([[sha('b'), true], [sha('d'), true]]);
  expect(t.state().done.sort()).toEqual([sha('b'), sha('d')].sort());
  const t2 = doors({ alert: () => (failAlert ? 'failed' : 'sent') });
  failAlert = true;
  outOfTrainTick(policy, t2.d, NOW); outOfTrainTick(policy, t2.d, later(policy.graceMin + 1));
  expect(t2.state().done).toEqual([]);
  expect(t2.state().pending).toHaveLength(2);
});

test('tick holds without evidence — unreadable/absent/broken ledger keeps arrivals pending; unreadable state or git sends nothing', () => {
  for (const over of [
    { readLedger: () => ({ ok: false as const, why: 'EISDIR' }) },
    { readLedger: () => ({ ok: true as const, text: null }) },
    { readLedger: () => ({ ok: true as const, text: '{broken\n' }) },
  ]) {
    const t = doors(over);
    outOfTrainTick(policy, t.d, NOW);
    const r = outOfTrainTick(policy, t.d, later(policy.graceMin + 1));
    expect(t.posts).toEqual([]);
    expect(t.state().pending).toHaveLength(3);
    expect(r.facts.join(' ')).toContain('판정 보류');
  }
  for (const over of [{ readState: () => null }, { git: () => ({ ok: false as const, why: 'no repo' }) }]) {
    const t = doors(over);
    outOfTrainTick(policy, t.d, later(policy.graceMin + 1));
    expect(t.posts).toEqual([]);
    expect(t.rechecks).toEqual([]);
  }
});

test('acts per tick are capped — the rest stay pending for the next tick', () => {
  const many = Array.from({ length: 8 }, (_, i) => line(i.toString(16).repeat(40).slice(0, 40), 50, `x${i}`));
  const t = doors();
  t.d.git = (args) => (args[0] === 'rev-parse' ? { ok: true, lines: [HEAD] } : { ok: true, lines: many });
  const p = { ...policy, maxActsPerTick: 3 };
  outOfTrainTick(p, t.d, NOW);
  const r = outOfTrainTick(p, t.d, later(policy.graceMin + 1));
  expect(r.acts).toHaveLength(3);
  expect(r.facts.some(f => f.includes('5건 다음 틱'))).toBe(true);
  expect(t.state().pending).toHaveLength(5);
});

test('version commits are exempt only when changing version files only; alert includes who and server or not known', () => {
  const bodies: string[] = [];
  const t = doors({
    git: (args) => {
      if (args[0] === 'rev-parse') return { ok: true, lines: [HEAD] };
      if (args[0] === 'diff-tree') {
        const target = args[args.length - 1];
        if (target === sha('1')) return { ok: true, lines: ['package.json', 'server.json', 'integrations/acp-registry/elanous/agent.json', 'release/0.4.31-draft.md'] };
        if (target === sha('2')) return { ok: true, lines: ['package.json', 'src/extra.ts'] };
        return { ok: false, why: 'no diff' };
      }
      return {
        ok: true,
        lines: [
          `${sha('1')}\t${Math.floor((NOW - 50 * 60_000) / 1000)}\tversion: 0.4.31-dev.0 (#60358)\trelease-bot`,
          `${sha('2')}\t${Math.floor((NOW - 50 * 60_000) / 1000)}\tversion: 0.4.32-dev.0\tcharlie`,
          `${sha('3')}\t${Math.floor((NOW - 50 * 60_000) / 1000)}\thotfix: direct push`,
        ],
      };
    },
    alert: (key, _to, body) => { t.posts.push(key); bodies.push(body); return 'sent'; },
    landingServer: (c) => c.sha === sha('2') ? 'build-1' : null,
  });
  outOfTrainTick(policy, t.d, NOW);
  outOfTrainTick(policy, t.d, later(policy.graceMin + 1));
  expect(t.posts).toEqual([`out-of-train:${sha('2')}`, `out-of-train:${sha('3')}`]);
  expect(bodies[0]).toContain('who charlie');
  expect(bodies[0]).toContain('server build-1');
  expect(bodies[1]).toContain('who not known');
  expect(bodies[1]).toContain('server not known');
});
