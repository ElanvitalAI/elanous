import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { BrowserSessionActor, type BrowserCommand, type BrowserEventKind } from './browser-session-actor.js';

function withActor(run: (actor: BrowserSessionActor, ctx: { commands: BrowserCommand[]; handoffs: number[]; clock: { now: number } }) => void): void {
  const root = mkdtempSync(join(tmpdir(), 'browser-session-actor-'));
  const previous = getElanousConfigDirOverride();
  const previousSource = getElanousConfigDirOverrideSource();
  setElanousConfigDir(root);
  const commands: BrowserCommand[] = [];
  const handoffs: number[] = [];
  const clock = { now: 1_000_000 };
  const actor = new BrowserSessionActor({
    automatic: false, inbox: { explicitInboxDir: join(root, 'inbox') }, now: () => clock.now,
    command: (c) => { commands.push(c); }, handoff: () => { handoffs.push(clock.now); },
  });
  try { run(actor, { commands, handoffs, clock }); }
  finally {
    actor.end();
    if (previous === undefined) resetElanousConfigDir();
    else setElanousConfigDir(previous, previousSource);
    rmSync(root, { recursive: true, force: true });
  }
}

test('consent blocks steps and cursor updates until the matching inbox answer is delivered', () => {
  withActor((actor) => {
    const seen: BrowserEventKind[] = [];
    actor.subscribe((event) => seen.push(event.kind));
    let delivered = 0;
    const adapt = () => { delivered++; };
    actor.waitForConsent('pending-card');
    actor.enqueue('continue');
    actor.enqueueConsentAnswer('unrelated-card');
    actor.drainInbox();
    expect(actor.publish('step', 'Blocked step', adapt)).toBe(false);
    expect(actor.publish('cursor', 'Blocked cursor', adapt)).toBe(false);
    expect(seen).toEqual(['waiting-for-consent']);
    expect(delivered).toBe(0);
    actor.enqueueConsentAnswer('pending-card');
    expect(actor.publish('step')).toBe(false);
    actor.drainInbox();
    actor.publish('step', 'Resumed step', adapt);
    actor.publish('cursor', 'Resumed cursor', adapt);
    expect(seen).toEqual(['waiting-for-consent', 'consent-resolved', 'step', 'cursor']);
    expect(delivered).toBe(2);
  });
});

test('take over holds progress until Continue · a late subscriber replays from its last seq', () => {
  withActor((actor, { commands }) => {
    actor.publish('step', 'one');
    actor.enqueue('hand-to-person');
    actor.drainInbox();
    expect(actor.publish('step', 'blocked while the person holds the tab')).toBe(false);
    actor.enqueue('continue');
    actor.drainInbox();
    expect(actor.publish('step', 'two')).toBe(true);
    expect(commands).toEqual(['hand-to-person', 'continue']);
    const replay: Array<[number, BrowserEventKind]> = [];
    actor.subscribe((event) => replay.push([event.seq, event.kind]), 2);
    expect(replay).toEqual([[3, 'continued'], [4, 'step']]);
  });
});

test('Stop through the inbox ends the session: no more events, the stop command ran once', () => {
  withActor((actor, { commands }) => {
    const seen: BrowserEventKind[] = [];
    actor.subscribe((event) => seen.push(event.kind));
    actor.publish('step', 'one');
    actor.enqueue('stop');
    actor.drainInbox();
    expect(actor.active).toBe(false);
    expect(actor.publish('step', 'after stop')).toBe(false);
    expect(commands).toEqual(['stop']);
    expect(seen).toEqual(['step', 'stopped']);
  });
});

test('a stalled session routes decide → stop → verify → handoff; a fresh one is left alone', () => {
  withActor((actor, { commands, handoffs, clock }) => {
    actor.publish('step', 'one');
    clock.now += actor.stallMs - 1;
    expect(actor.supervise()).toBe(false);
    clock.now += 1;
    expect(actor.supervise()).toBe(true);
    expect(actor.supervise()).toBe(false);
    actor.drainInbox();
    expect(commands).toEqual(['stop']);
    expect(actor.active).toBe(false);
    expect(handoffs).toEqual([clock.now]);
  });
});

test('automatic mode: a Stop written to the inbox wakes the actor through the inbox watcher (no polling)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'browser-session-actor-watch-'));
  const previous = getElanousConfigDirOverride();
  const previousSource = getElanousConfigDirOverrideSource();
  setElanousConfigDir(root);
  const commands: BrowserCommand[] = [];
  const actor = new BrowserSessionActor({ inbox: { explicitInboxDir: join(root, 'inbox') }, command: (c) => { commands.push(c); }, handoff: () => {} });
  try {
    actor.publish('step', 'one');
    actor.enqueue('stop');
    const deadline = Date.now() + 3000;
    while (actor.active && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
    expect(actor.active).toBe(false);
    expect(commands).toEqual(['stop']);
  } finally {
    actor.end();
    if (previous === undefined) resetElanousConfigDir();
    else setElanousConfigDir(previous, previousSource);
    rmSync(root, { recursive: true, force: true });
  }
});

test('the pane mirrors its own handoff and takeover without sending a command back', () => {
  withActor((actor, { commands }) => {
    const seen: BrowserEventKind[] = [];
    actor.subscribe((event) => seen.push(event.kind));
    actor.markHandedToPerson();
    actor.markHandedToPerson();
    expect(actor.publish('step', 'blocked')).toBe(false);
    actor.markContinued();
    actor.markContinued();
    expect(actor.publish('step', 'resumed')).toBe(true);
    expect(seen).toEqual(['handed-to-person', 'continued', 'step']);
    expect(commands).toEqual([]);
  });
});

test('an inbox hand-off that the pane mirrors back is one event · awaitingConsent follows the card', () => {
  const root = mkdtempSync(join(tmpdir(), 'browser-session-actor-mirror-'));
  const previous = getElanousConfigDirOverride();
  const previousSource = getElanousConfigDirOverrideSource();
  setElanousConfigDir(root);
  let actor: BrowserSessionActor | undefined;
  actor = new BrowserSessionActor({
    automatic: false, inbox: { explicitInboxDir: join(root, 'inbox') },
    command: (c) => { if (c === 'hand-to-person') actor?.markHandedToPerson(); }, handoff: () => {},
  });
  try {
    const seen: BrowserEventKind[] = [];
    actor.subscribe((event) => seen.push(event.kind));
    actor.enqueue('hand-to-person');
    actor.drainInbox();
    expect(seen).toEqual(['handed-to-person']);
    expect(actor.awaitingConsent).toBe(false);
    actor.waitForConsent('card-1');
    expect(actor.awaitingConsent).toBe(true);
    actor.enqueueConsentAnswer('card-1');
    actor.drainInbox();
    expect(actor.awaitingConsent).toBe(false);
  } finally {
    actor.end();
    if (previous === undefined) resetElanousConfigDir();
    else setElanousConfigDir(previous, previousSource);
    rmSync(root, { recursive: true, force: true });
  }
});

// ── r1 (#47473) must1 · edges: dialog consent token · registration retry · stall timer re-arm ──

test('a native consent dialog is released only by its own settle — idle and error do not release it', () => {
  withActor((actor) => {
    const settle = actor.beginDialogConsent();
    expect(settle).toBeDefined();
    expect(actor.awaitingConsent).toBe(true);
    actor.publish('idle');
    actor.publish('error', 'page error');
    expect(actor.awaitingConsent).toBe(true);
    expect(actor.publish('step', 'blocked')).toBe(false);
    settle!();
    expect(actor.awaitingConsent).toBe(false);
    expect(actor.publish('step', 'after')).toBe(true);
    settle!(); // a second settle is a no-op (no negative count that would release a later dialog early)
    const next = actor.beginDialogConsent();
    actor.publish('idle');
    expect(actor.awaitingConsent).toBe(true);
    next!();
  });
});

test('a consent card answer does not release a dialog that is still open', () => {
  withActor((actor) => {
    actor.waitForConsent('card-1');
    // A dialog cannot begin while the card waits (mayProceed is false): open it first, then the card.
    expect(actor.beginDialogConsent()).toBeUndefined();
    actor.enqueueConsentAnswer('card-1');
    actor.drainInbox();
    expect(actor.awaitingConsent).toBe(false);
    const settle = actor.beginDialogConsent()!;
    actor.waitForConsent('card-2');
    actor.enqueueConsentAnswer('card-2');
    actor.drainInbox();
    expect(actor.awaitingConsent).toBe(true);
    settle();
    expect(actor.awaitingConsent).toBe(false);
  });
});

test('a failed world registration is retried on the next step with the same id; end() releases only a written row', () => {
  const root = mkdtempSync(join(tmpdir(), 'browser-session-actor-reg-'));
  const previous = getElanousConfigDirOverride();
  const previousSource = getElanousConfigDirOverrideSource();
  setElanousConfigDir(root);
  const ids: string[] = [];
  let fail = true;
  const log: string[] = [];
  const actor = new BrowserSessionActor({
    automatic: false, inbox: { explicitInboxDir: join(root, 'inbox') }, command: () => {}, handoff: () => {}, log: (l) => log.push(l),
    register: (decl) => { ids.push(decl.id); return !fail; },
  });
  try {
    expect(actor.hasWorldRow).toBe(false);
    expect(log.some((l) => l.includes('retrying'))).toBe(true);
    actor.publish('idle'); // not progress: no retry storm on every event
    expect(ids.length).toBe(1);
    fail = false;
    actor.publish('step', 'one');
    expect(actor.hasWorldRow).toBe(true);
    actor.publish('step', 'two');
    expect(ids).toEqual([actor.id, actor.id]); // same id twice, then no more: one row, never a duplicate
  } finally {
    actor.end();
    if (previous === undefined) resetElanousConfigDir();
    else setElanousConfigDir(previous, previousSource);
    rmSync(root, { recursive: true, force: true });
  }
});

test('automatic mode: a stall check that fires early or throws re-arms itself until the stall is real', async () => {
  const root = mkdtempSync(join(tmpdir(), 'browser-session-actor-stall-'));
  const previous = getElanousConfigDirOverride();
  const previousSource = getElanousConfigDirOverrideSource();
  setElanousConfigDir(root);
  const clock = { now: 1_000_000 };
  let throwOnce = false;
  const handoffs: number[] = [];
  const log: string[] = [];
  const actor = new BrowserSessionActor({
    inbox: { explicitInboxDir: join(root, 'inbox') }, stallMs: 40, log: (l) => log.push(l),
    now: () => { if (throwOnce) { throwOnce = false; throw new Error('clock read failed'); } return clock.now; },
    command: () => {}, handoff: () => { handoffs.push(clock.now); },
  });
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  try {
    actor.publish('step', 'one');
    await sleep(120); // fired (at least) twice — the session clock has not moved, so it is not stale yet
    expect(actor.active).toBe(true);
    throwOnce = true; // the next check throws
    await sleep(80);
    expect(log.some((l) => l.includes('clock read failed'))).toBe(true);
    clock.now += 40; // now the last step is stale: the re-armed timer must still be there to see it
    const deadline = Date.now() + 2000;
    while (actor.active && Date.now() < deadline) await sleep(20);
    expect(actor.active).toBe(false);
    expect(handoffs.length).toBe(1);
  } finally {
    actor.end();
    if (previous === undefined) resetElanousConfigDir();
    else setElanousConfigDir(previous, previousSource);
    rmSync(root, { recursive: true, force: true });
  }
});
