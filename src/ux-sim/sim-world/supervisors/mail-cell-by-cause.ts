import { boardCauseCells, intakeOrganMail, mailPolicy, prescriptionsPath, type OrganMail, type OrganMailPort } from '../../../kit/elan-organ/coordinator-mail.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { addItem, listChecklist, setItem } from '../../../release-loop/checklist.js';
import { setElanousConfigDir, resetElanousConfigDir } from '../../../elanous-config-dir.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const incident = 'landing-audit-door:pregate-head:review-must-open';
const now = new Date('2026-12-25T00:00:00Z');
const message = (id: number, known = true): OrganMail => ({ id, from: 'LANDING-AUDIT', kind: 'request',
  body: known ? `[사건 ${incident} · P1] PR #${id} waits for a landing audit receipt` : `[사건 unknown-${id} · P1] investigate` });

function world(root: string, messages: OrganMail[], enabled = true, perTick = messages.length + 1, duty: string[] = []) {
  mkdirSync(root, { recursive: true });
  setElanousConfigDir(root);
  const spec = loadOrgans().find(o => o.spec?.id === 'tc')?.spec;
  if (!spec) throw new Error('TC organ missing');
  const box = new Map(messages.map(m => [m.id, m]));
  const filed: { id: string; body: string; claim: string }[] = [];
  const replies: number[] = [];
  const cards: string[] = [];
  const letters: { to: string; body: string; key: string }[] = [];
  const port: OrganMailPort = {
    unread: (_address, max) => [...box.values()].slice(0, max), reply: (_to, _from, _body, id) => { replies.push(id); },
    ack: (_address, id) => { box.delete(id); },
    cosCard: (_from, body) => { cards.push(body); return true; },
    notify: (to, _from, body, key) => { if (letters.some(l => l.key === key)) return false; letters.push({ to, body, key }); return true; },
    causeCells: boardCauseCells,
    fileGoal: (id, title, owner, _mail, body, claim) => {
      addItem('9.9.9', { id, title, owner, body, doneCriterion: claim, dispatchKind: 'ops' });
      filed.push({ id, body, claim }); return id;
    },
  };
  const original = mailPolicy();
  const policy = { ...original, perTick,
    route: { ...original.route, goalCell: { ...original.route.goalCell, on: enabled ? 1 : 0 } } };
  const tick = (at = now) => intakeOrganMail(spec, 'tc-super-agent', root, at, port, policy, undefined, () => new Set(duty));
  return { tick, port, box, filed, replies, cards, letters, rows: () => readRx(prescriptionsPath(root, spec.id)),
    board: () => listChecklist('9.9.9').items, close: resetElanousConfigDir };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'MAIL-CELL-BY-CAUSE', title: 'Mails share a measured cause; unknown causes stay mail', async run(ctx) {
    const pair = world(join(ctx.universeRoot, 'pair'), [message(1), message(2), message(3, false)]);
    pair.tick(); pair.tick();
    const pairCells = pair.board().length;
    const unknownRetained = pair.box.has(3) && pair.rows().some(r => r.id.endsWith('mail#3') && r.why === 'cause not known');
    pair.close();
    if (pairCells !== 1 || !unknownRetained) return { ok: false, diff: `pair cells=${pairCells} unknown retained=${unknownRetained}` };
    // Mail that waits for a person or a cause fills a small tick once and never again: the known one behind it is reached.
    const behind = world(join(ctx.universeRoot, 'behind'), [...Array.from({ length: 7 }, (_, i) => message(i + 1, false)), { ...message(8, false), originKind: 'human' }, message(9)], true, 5);
    behind.tick(); behind.tick(); behind.tick();
    const reached = behind.board().length === 1 && !behind.box.has(9) && behind.box.has(1) && behind.box.has(8) && behind.rows().length === 9;
    behind.close();
    if (!reached) return { ok: false, diff: `the known mail behind eight waiting ones: cells=${behind.filed.length} unread=${[...behind.box.keys()]}` };
    const known = Array.from({ length: 91 }, (_, i) => i % 2 ? message(i + 1) : { ...message(i + 1), body: `PR #${i + 1} waits for a receipt`, refs: [`incident:${incident}`] });
    const unknown = [{ ...message(92), refs: ['incident:unknown'] }, { ...message(93, false), at: '2020-01-01T00:00:00Z' }, message(94, false)];
    const human: OrganMail = { id: 95, from: 'OP', kind: 'question', body: 'A human request', originKind: 'human' };
    const w = world(ctx.universeRoot, [...known, ...unknown, human]);
    w.tick(); w.box.set(1, known[0]!); w.tick();
    const cells = w.board();
    const rows = w.rows();
    const measure = /`([^`]+)` reports 0/u.exec(cells[0]?.doneCriterion ?? '')?.[1];
    const measureRoot = join(ctx.universeRoot, 'measure');
    const auditDir = join(measureRoot, 'elan', 'organs', 'op');
    mkdirSync(auditDir, { recursive: true });
    const runMeasure = () => measure ? Bun.spawnSync(['zsh', '-c', measure], { env: { ...process.env, ELANOUS_STATE_DIR: measureRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit' }, stdout: 'pipe', stderr: 'pipe' }) : null;
    // One audit an hour; the newest one carries the doors.
    const audits = (doors: unknown[], hours = 6) => Array.from({ length: hours }, (_, i) => JSON.stringify({ at: new Date(Date.now() - i * 3_590_000).toISOString(), doors: i ? [] : doors }) + '\n').join('');
    writeFileSync(join(auditDir, 'landing-audit.jsonl'), audits([], 1));
    const missing = runMeasure();
    writeFileSync(join(auditDir, 'landing-audit.jsonl'), audits([{ act: 'pregate-head', cause: 'review-must-open' }]));
    const blocked = runMeasure();
    writeFileSync(join(auditDir, 'landing-audit.jsonl'), audits([]));
    const cleared = runMeasure();
    const ok = cells.length === 1 && known.every(m => (cells[0]!.body ?? '').split('\n').filter(line => line === `msg:${m.id}`).length === 1)
      && /receipt/iu.test(cells[0]!.doneCriterion ?? '') && /(?:eln|bun|rg|jq)/u.test(cells[0]!.doneCriterion ?? '')
      && missing?.exitCode !== 0 && blocked?.exitCode === 0 && blocked.stdout.toString().trim() === '1'
      && cleared?.exitCode === 0 && cleared.stdout.toString().trim() === '0'
      && unknown.every(m => w.box.has(m.id) !== (m.id === 93) && rows.filter(r => r.id.endsWith(`mail#${m.id}`) && r.status !== 'verified' && r.why === 'cause not known').length === 1)
      && w.cards.length === 1 && w.cards[0]!.includes(human.body)
      && w.replies.filter(id => id !== human.id).length <= mailPolicy().route.receiptPerPeer.max;
    ctx.recorder.event('mail-cause.observed', { cells: cells.length, unread: w.box.size, rows: rows.length });
    w.close();
    return ok ? { ok: true } : { ok: false, diff: `cells=${cells.length} unread=${w.box.size} rows=${rows.length} first=${JSON.stringify(rows[0])}` };
  } },
  { id: 'MAIL-CELL-BEHIND-A-FULL-PAGE', title: 'A question behind a thousand waiting mails still reaches its door', async run(ctx) {
    const { openMsgStore } = await import('../../../msg/msg-store.js');
    const { liveOrganMail } = await import('../../../kit/elan-organ/coordinator-mail.js');
    const file = join(ctx.universeRoot, 'msg.db'); mkdirSync(ctx.universeRoot, { recursive: true });
    const store = openMsgStore(file);
    try {
      for (let i = 0; i < 1000; i++) store.post({ from: 'LANDING-AUDIT', to: 'TC', kind: 'request', body: `[사건 unknown-${i} · P1] investigate` });
      store.post({ from: 'OP', to: 'TC', kind: 'question', body: 'Which of the two shall land first?' });
    } finally { store.close(); }
    const live = liveOrganMail(file), got = live.unread('TC', Number.MAX_SAFE_INTEGER);
    const w = world(ctx.universeRoot, [], true, 400);
    w.port.unread = live.unread; w.port.ack = live.ack; // the real store; the card and the reply stay in the scene
    let ticks = 0;
    while (!w.cards.length && ticks < 5) { w.tick(); ticks++; }
    w.tick(); // it was answered: no second card, and the thousand still wait
    const left = live.unread('TC', Number.MAX_SAFE_INTEGER), last = got.at(-1)!.id;
    w.close();
    ctx.recorder.event('mail-cause.pages', { read: got.length, ticks, cards: w.cards.length, waiting: left.length });
    const ok = got.length === 1001 && new Set(got.map(m => m.id)).size === 1001 && w.cards.length === 1 && w.cards[0]!.includes('Which of the two')
      && left.length === 1000 && !left.some(m => m.id === last) && w.filed.length === 0;
    return ok ? { ok: true } : { ok: false, diff: `read=${got.length} ticks=${ticks} cards=${w.cards.length} waiting=${left.length} cells=${w.filed.length}` };
  } },
  { id: 'UNKNOWN-MAIL-TOLD-BEFORE-READ', title: 'The owner hears of mail nobody knows the cause of before it is marked read', async run(ctx) {
    const hour = 3_600_000, day = 24; // the shipped mail_max_age_min
    const at = (h: number) => new Date(now.getTime() + h * hour);
    const sent = (id: number, h: number, more: Partial<OrganMail> = {}): OrganMail => ({ ...message(id, false), at: at(h).toISOString(), ...more });
    const wrong: string[] = [];
    const w = world(ctx.universeRoot, [sent(1, 0), sent(2, 3), sent(3, 5), sent(4, 12), sent(5, 0, { from: 'OP' }), sent(6, 0, { originKind: 'human' })], true, 10, ['OP']);
    w.tick(at(12)); w.tick(at(day - 0.1));
    if (w.letters.length || w.box.size !== 6) wrong.push(`told before the time was over: ${w.letters.length} letters, ${w.box.size} unread`);
    const notify = w.port.notify!; w.port.notify = () => { throw new Error('no store'); };
    w.tick(at(day + 0.1));
    if (w.box.size !== 6) wrong.push(`marked read without a letter: ${[...w.box.keys()]}`);
    w.port.notify = notify; const ack = w.port.ack; w.port.ack = () => { throw new Error('killed'); };
    w.tick(at(day + 0.2)); w.port.ack = ack;
    w.tick(at(day + 0.3)); w.tick(at(day + 0.4));
    if (w.letters.length !== 1 || w.letters[0]!.to !== 'OP' || !/우편 4통/u.test(w.letters[0]!.body) || !/3통 · LANDING-AUDIT · \[사건 unknown-# · P#\] investigate · #1 #2 #3/u.test(w.letters[0]!.body)) wrong.push(`letters: ${JSON.stringify(w.letters)}`);
    if ([...w.box.keys()].join() !== '4,6') wrong.push(`unread after the letter: ${[...w.box.keys()]} (the younger one and the person's stay)`);
    w.tick(at(day + 13)); w.tick(at(day + 13));
    if (w.letters.length !== 2 || [...w.box.keys()].join() !== '6') wrong.push(`the next round: ${w.letters.length} letters, unread ${[...w.box.keys()]}`);
    if (w.board().length || w.replies.filter(id => id === 5).length !== 1) wrong.push(`cells ${w.board().length}, answers ${w.replies}`);
    ctx.recorder.event('mail-unknown.told', { letters: w.letters.length, unread: w.box.size }); w.close();
    return wrong.length ? { ok: false, diff: wrong.join('\n') } : { ok: true };
  } },
  { id: 'MAIL-CELL-SWITCH', title: 'The off switch leaves mail in place', async run(ctx) {
    const w = world(ctx.universeRoot, [message(1)], false); w.tick();
    ctx.recorder.event('mail-cause.switch', { cells: w.board().length, unread: w.box.has(1) });
    const ok = w.board().length === 0 && w.box.has(1); w.close();
    return ok ? { ok: true } : { ok: false, diff: `cells=${w.filed.length} unread=${w.box.has(1)}` };
  } },
  { id: 'MAIL-CELL-CAUSE-RETURNS', title: 'A signed cause opens a successor naming its predecessor', async run(ctx) {
    const w = world(ctx.universeRoot, [message(1)]); w.tick();
    const first = w.filed[0];
    if (!first) { w.close(); return { ok: false, diff: 'first cell was not filed' }; }
    setItem('9.9.9', first.id, { status: 'green', evidence: 'synthetic signed result' }, 'JUDGE-BUTLER');
    w.box.set(2, message(2)); w.tick();
    const next = w.filed[1];
    w.box.set(3, message(3)); w.tick();
    const successor = w.board().find(i => i.id === next?.id);
    ctx.recorder.event('mail-cause.recurrence', { first: first.id, next: next?.id ?? null });
    w.close();
    return first && next && first.id !== next.id && next.body.includes(first.id) && w.filed.length === 2
      && (successor?.body ?? '').split('\n').filter(line => line === 'msg:3').length === 1
      ? { ok: true } : { ok: false, diff: `first=${JSON.stringify(first)} next=${JSON.stringify(next)}` };
  } },
];
