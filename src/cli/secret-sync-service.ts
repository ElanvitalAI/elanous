/**
 * VAULT-ITEM-SYNC — keeps this computer's keys and the member's server vault the same, one key at a time.
 * Two rules hold everywhere: a value that only one side has is never thrown away without a person, and nothing is written over a value
 * this computer has not seen. The numbers and the words are those of docs in vault-sync-route.ts.
 */
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import vaultSyncPolicy from '../../graphs/policies/vault-sync.yaml';
import { acquireLockAsync } from '../storage/file-lock.js';
import { makeVaultItem, openVaultItem, vaultNameMark, type SecretHistoryAnswer, type SecretSyncAnswer, type SecretSyncAsk, type SecretSyncChange, type SecretSyncChoice,
  type VaultCard, type VaultChooseRequest, type VaultComputer, type VaultDoorError, type VaultEpoch, type VaultHistoryAnswer, type VaultHistoryRequest, type VaultItem, type VaultItemRow, type VaultMovedAnswer,
  type VaultMovedRequest, type VaultOtherAnswer, type VaultOtherRequest, type VaultPullAnswer, type VaultPullRequest, type VaultWaitAnswer, type VaultWaitRequest,
  type VaultWriteAnswer, type VaultWriteRequest } from '../members/vault-items.js';
import { isMemberSyncId, isSiteSignInId, signInOf } from './secret-sync-names.js';
import { openName, readState, sealName, valueMark, writeState, type SyncEntry } from './secret-sync-state.js';

const policy = vaultSyncPolicy as unknown as { readonly pull_limit: number; readonly full_fetch_after_hours: number; readonly tries: number; readonly ask_from_missing: number };
/** Nothing was ever synced here and the server did not say that it could be: a screen stays silent about it. */
export const NOT_STARTED = 'not-started';
/** This computer names the key, but its value cannot be read here now. */
const UNREADABLE = 'unreadable-here';

type Said<T> = Promise<T | VaultDoorError>;
/** The doors of the server. `key` makes a repeated request one request. */
export interface SecretSyncWire {
  pull(request: VaultPullRequest): Said<VaultPullAnswer>;
  write(request: VaultWriteRequest, key: string): Said<VaultWriteAnswer>;
  other(request: VaultOtherRequest, key: string): Said<VaultOtherAnswer>;
  choose(request: VaultChooseRequest, key: string): Said<VaultWriteAnswer>;
  history(request: VaultHistoryRequest): Said<VaultHistoryAnswer>;
  wait(request: VaultWaitRequest): Said<VaultWaitAnswer>;
  moved(request: VaultMovedRequest, key: string): Said<VaultMovedAnswer>;
}
export interface SecretSyncLocalVault {
  list(): Promise<readonly string[]>; get(name: string): Promise<string | undefined>;
  set(name: string, value: string): Promise<void>; remove(name: string): Promise<void>;
}
/** The sealed backup of before: opened on this computer, null when the server has none. */
export interface SecretSyncEnvelope {
  readonly generation: number; readonly entries: Readonly<Record<string, string>>;
  /** Names this computer had with exactly these values when that backup was made or restored. */
  readonly had: ReadonlySet<string>;
}
export interface SecretSyncServiceInput {
  readonly card: VaultCard; readonly identityFile: string;
  /** What this computer calls itself, for a value that only it has. */
  readonly computer: VaultComputer;
  readonly door: SecretSyncWire; readonly local: SecretSyncLocalVault;
  readonly envelope: () => Promise<SecretSyncEnvelope | null>;
  readonly now?: () => Date; readonly fsync?: (fd: number) => void;
}
export interface SecretSyncService {
  /** `changed`: names the person saved or removed a moment ago. */
  sync(changed?: readonly string[]): Promise<SecretSyncAnswer>;
  choose(name: string, choice: string): Promise<SecretSyncAnswer>;
  restore(name: string, version: string): Promise<SecretSyncAnswer>;
  history(name?: string): Promise<SecretHistoryAnswer>;
  /** True when the server has something new, false when its waiting time is over. */
  waitForChange(): Promise<boolean>;
}

/** The server said no: what the person hears instead of a sync. */
class Refused extends Error { constructor(readonly said: VaultDoorError) { super(said.error); } }
/** Another computer wrote in this moment: look again. */
class Again extends Error {}
const refusal = (value: object): value is VaultDoorError => 'error' in value && typeof value.error === 'string';
async function must<T extends object>(asked: Said<T>): Promise<T> { const said = await asked; if (refusal(said)) throw new Refused(said); return said; }
/** A lost answer is asked for once more with the same key, so nothing is written twice. */
async function twice<T>(ask: (key: string) => Said<T>): Said<T> { const key = randomUUID(); try { return await ask(key); } catch { return ask(key); } }

const STATES: Readonly<Record<string, SecretSyncAnswer['state']>> = { 'vault-sync-closed': 'closed', 'vault-sync-paused': 'paused', 'backup-app-update-required': 'update', 'vault-behind': 'server-behind',
  unauthorized: 'signed-out', unavailable: 'offline', 'vault-pull-no-progress': 'offline' };

interface Seen { readonly row: VaultItemRow; readonly value: string | undefined; readonly mark: string }
interface Other extends Seen { readonly id: string }
interface View {
  readonly epoch: VaultEpoch; readonly number: number; readonly full: boolean; readonly forgotBefore: number; readonly moved: boolean;
  readonly present: ReadonlyMap<string, Seen>; readonly others: ReadonlyMap<string, readonly Other[]>; readonly names: ReadonlySet<string>; readonly refused: { name: string; reason: string }[];
}
interface Count { sent: number; received: number; removed: number; restored: number | null; changed: SecretSyncChange[] }

/** One question for one sign-in: a name from one account with the password of another opens nothing. */
function oneQuestion(answer: SecretSyncAnswer): SecretSyncAnswer {
  const seen = new Set<string>();
  return { ...answer, ask: answer.ask.filter(({ name }) => { const one = signInOf(name); if (seen.has(one)) return false; seen.add(one); return true; }) };
}

export function createSecretSyncService(input: SecretSyncServiceInput): SecretSyncService {
  const { card, door, local } = input, secret = card.recoverySecret, file = `${input.identityFile}.vault-sync`, now = input.now ?? (() => new Date());
  const markOf = (name: string) => vaultNameMark(secret, card.vault, name), // The end of a key tells two keys apart; the end of a password or an account name is told to nobody.
    last4 = (name: string, value: string | undefined) => value && value.length > 8 && !isSiteSignInId(name) ? value.slice(-4) : '';
  const lock = async <T>(work: () => Promise<T>): Promise<T> => { const held = await acquireLockAsync(`${input.identityFile}.lock`, { breakDeadHolder: true }); try { return await work(); } finally { held.release(); } };
  const said = (state: SecretSyncAnswer['state'], more: Partial<SecretSyncAnswer> = {}): SecretSyncAnswer => ({ state, sent: 0, received: 0, removed: 0, changed: [], ask: [], refused: [], restored: null, ...more });
  const failed = (error: unknown): Pick<SecretSyncAnswer, 'state' | 'reason'> => {
    const word = error instanceof Refused ? error.said.error : error instanceof Error && /^[A-Za-z0-9_:-]{1,80}$/.test(error.message) ? error.message : 'failed';
    // The door asked for a known computer, and the account did not take this one (for example: it has too many).
    if (word.startsWith('BACKUP_DEVICE_REFUSED')) return { state: 'blocked', reason: /:(device-[a-z-]+)$/.exec(word)?.[1] ?? word };
    if (!(error instanceof Refused) && !existsSync(file)) return { state: 'offline', reason: NOT_STARTED };
    return error instanceof Refused ? { state: STATES[word] ?? (word.startsWith('vault-http-5') ? 'offline' : 'blocked'), reason: word } : { state: 'offline', reason: word };
  };

  /** Everything the server has, or what is new since the last time, opened here. Null: this vault has no key there yet. */
  async function look(everything: boolean): Promise<View | null> {
    const state = readState(file);
    let from = everything || state.pending || !state.round || !state.fullAt || now().getTime() - Date.parse(state.fullAt) >= policy.full_fetch_after_hours * 3_600_000 ? 0 : state.cursor;
    const start = await door.pull({ epoch: state.round, after: from, limit: policy.pull_limit });
    if (refusal(start)) { if (start.error as string === 'not-found') return null; throw new Refused(start); }
    let page = start;
    if (page.epoch.id !== state.round && state.round) from = 0; // the server answers another round from its beginning
    else if (from && (page.forgotBefore > state.cursor || page.others.length)) { from = 0; page = await must(door.pull({ epoch: page.epoch.id, after: 0, limit: policy.pull_limit })); }
    // Every page carries the round it belongs to; a restore in the middle starts over.
    const round = page.epoch.id, rows = new Map<string, VaultItemRow>();
    for (let after = from; ;) {
      for (const row of page.items) { rows.set(row.item.mark, row); after = Math.max(after, row.number); }
      if (!page.more) break;
      if (!page.items.length) throw new Error('vault-pull-no-progress');
      page = await must(door.pull({ epoch: round, after, limit: policy.pull_limit }));
      if (page.epoch.id !== round) throw new Again();
    }
    const present = new Map<string, Seen>(), others = new Map<string, Other[]>(), names = new Set<string>(), refused: View['refused'] = [];
    const bad = (mark: string, reason: string) => { const known = state.items[mark]; refused.push({ name: known ? openName(secret, known.name) : '', reason }); };
    for (const [mark, row] of rows) {
      const known = state.items[mark];
      try {
        const { name, value } = await openVaultItem(card, row.item, 'present'), seen = { row, value, mark: valueMark(secret, value) };
        if (!isMemberSyncId(name)) continue; // a newer app may keep more kinds of names; they are not this one's to store
        // Within one round a key only goes forward, and whoever wrote it had seen at least what this computer saw.
        if (known?.round === round && (row.number < known.number || row.number === known.number && seen.mark !== known.value
          || row.number > known.number && (row.item.epoch !== round || row.item.kind === 'write' && row.item.seen < known.number))) { bad(mark, 'item-out-of-order'); continue; }
        present.set(name, seen); names.add(name);
      } catch { bad(mark, 'item-refused'); }
    }
    for (const row of page.others) {
      try { const { name, value } = await openVaultItem(card, row.item, 'other'); if (!isMemberSyncId(name)) continue; names.add(name); others.set(name, [...others.get(name) ?? [], { row, id: row.id, value, mark: valueMark(secret, value) }]); } catch { bad(row.item.mark, 'item-refused'); }
    }
    return { epoch: page.epoch, number: page.number, full: from === 0, forgotBefore: page.forgotBefore, moved: page.moved !== null, present, others, names, refused };
  }

  const choicesOf = (name: string, here: string | undefined, seen: Seen | undefined, others: readonly Other[]): SecretSyncChoice[] => {
    const list: SecretSyncChoice[] = [], marks = new Set<string>(), hereMark = valueMark(secret, here), self = [...others, ...seen ? [seen] : []].find(one => one.mark === hereMark)?.row;
    const add = (id: string, mark: string, value: string | undefined, at: string, computer: VaultItemRow['computer']) => { if (!marks.has(mark)) { marks.add(mark); list.push({ id, here: mark === hereMark, deleted: value === undefined, computer, at, last4: last4(name, value) }); } };
    add('here', hereMark, here, self?.at ?? now().toISOString(), input.computer);
    if (seen) add('server', seen.mark, seen.value, seen.row.at, seen.row.computer);
    else add('removed', valueMark(secret, undefined), undefined, now().toISOString(), input.computer);
    for (const other of others) add(other.id, other.mark, other.value, other.row.at, other.row.computer);
    return list;
  };

  /** One pass over all keys. Throws `Again` when another computer was quicker; what was done until then is kept. */
  async function pass(view: View, count: Count, changed: ReadonlySet<string>, envelope: SecretSyncEnvelope | null): Promise<{ ask: SecretSyncAsk[]; refused: { name: string; reason: string }[] }> {
    const state = readState(file), items: Record<string, SyncEntry> = { ...state.items }, ask: SecretSyncAsk[] = [], refused = [...view.refused], round = view.epoch.id;
    const listed = new Set(await local.list()), names = new Set([...listed, ...view.names, ...changed]), blocked = new Set(refused.map(row => row.name));
    for (const entry of Object.values(items)) names.add(openName(secret, entry.name));
    if (state.round && state.round !== round) count.restored ??= 0;
    // An empty vault with a memory of keys is a vault that was lost, not a person who removed every key.
    const lost = !listed.size && Object.values(items).some(entry => entry.value !== valueMark(secret, undefined));
    // Several keys gone that nobody removed with a command here: a storage that was switched looks like this too, so a person says it first.
    // Each of them stays a question until it is answered, also when the others were.
    const gone = Object.entries(items).map(([mark, entry]) => ({ mark, entry, name: openName(secret, entry.name) })).filter(one => one.entry.value !== valueMark(secret, undefined) && !listed.has(one.name) && !changed.has(one.name));
    const doubtful = new Set((lost ? [] : new Set(gone.map(one => signInOf(one.name))).size >= policy.ask_from_missing ? gone : gone.filter(one => one.entry.gone)).map(one => one.name));
    for (const { mark, entry, name } of gone) if (doubtful.has(name)) items[mark] = { ...entry, gone: true };
    let settled = false;
    const note = (name: string, how: SecretSyncChange['how']) => { if (!count.changed.some(row => row.name === name && row.how === how)) count.changed.push({ name, how }); };
    const settle = (name: string, number: number, value: string) => { items[markOf(name)] = { number, round, value, name: items[markOf(name)]?.name ?? sealName(secret, name) }; };
    const item = (name: string, value: string | undefined, seen: number, more: { kind?: VaultItem['kind']; prior?: number } = {}) => makeVaultItem(card, { name, epoch: round, seen, ...(value === undefined ? { deleted: true } : { value }), ...more });
    /** Sends what this computer has. False: the server has no room for it, and it stays here. */
    const send = async (name: string, value: string | undefined, seen: number, prior?: number): Promise<boolean> => {
      const locked = await item(name, value, seen, prior === undefined ? {} : { kind: 'carry', prior }), answer = await twice(key => door.write({ item: locked }, key));
      if (!refusal(answer)) {
        settle(name, answer.number, valueMark(secret, value));
        count.sent++; if (prior !== undefined) count.restored = (count.restored ?? 0) + 1;
        note(name, 'sent');
        return true;
      }
      if (answer.error === 'vault-changed') throw new Again();
      if (answer.error !== 'vault-full' && answer.error !== 'vault-too-large') throw new Refused(answer);
      refused.push({ name, reason: answer.error });
      return false;
    };
    /** Takes over what the server has, unless the person changed the key here in this moment. */
    const take = async (name: string, here: string | undefined, seen: Seen, how?: 'returned'): Promise<void> => {
      if (await local.get(name) !== here) throw new Again();
      if (seen.value === undefined) { if (here !== undefined) { await local.remove(name); count.removed++; note(name, 'removed'); } }
      else { await local.set(name, seen.value); count.received++; note(name, how ?? 'received'); }
      settle(name, seen.row.number, seen.mark);
    };
    try {
      for (const name of [...names].sort()) {
        if (blocked.has(name)) continue;
        const here = await local.get(name), hereMark = valueMark(secret, here), others = view.others.get(name) ?? [], known = view.present.get(name);
        // The first time here, the sealed backup says what this computer started from. It is never a reason to delete.
        const start = here === undefined ? undefined : envelope?.entries[name];
        const entry = items[markOf(name)] ?? (known && start !== undefined && (start === here || envelope!.had.has(name)) ? { number: -1, round, value: valueMark(secret, start), name: '' } : undefined);
        const missing = here === undefined && lost && !changed.has(name);
        const touched = entry ? hereMark !== entry.value : here !== undefined;
        if (here === '') continue; // nothing to lock, and never a deletion
        // Named but not readable (a locked keychain, a refused prompt): no deletion, and nothing is known about its value. The next run looks again.
        if (here === undefined && listed.has(name)) { refused.push({ name, reason: UNREADABLE }); continue; }
        let clash: SecretSyncAsk['why'] | null = null;
        if (!known) {
          if (entry && !view.full) { // the server has what it had
            if (touched && !missing && !(here === undefined && doubtful.has(name))) await send(name, here, entry.number);
            else if (here === undefined && touched) throw new Again(); // everything is needed to bring it back
          } else if (entry && entry.round !== round) { if (!missing && !(here === undefined && doubtful.has(name))) await send(name, here, 0, entry.number); } // lost in the restore
          else if (entry && here === undefined) delete items[markOf(name)];
          else if (entry || here !== undefined && state.round === round && view.forgotBefore > state.cursor) clash = here === undefined ? null : 'not-on-server';
          else if (here !== undefined) await send(name, here, 0);
        } else {
          const { row } = known, since = row.item.epoch === round ? row.item.kind === 'carry' ? row.item.prior! : row.item.seen : row.number;
          // After a restore: this computer saw a later value than the one the server went back to.
          const ahead = entry && entry.round !== round && entry.number > since && known.mark !== hereMark;
          if (hereMark === known.mark) settle(name, row.number, known.mark);
          else if (missing) await take(name, here, known, 'returned');
          else if (here === undefined && doubtful.has(name)) clash = 'gone-here';
          else if (ahead && (row.item.epoch !== round || row.item.kind === 'carry')) await send(name, here, row.number, entry.number);
          else if (entry?.offered?.value === hereMark && entry.offered.round === round && row.number > entry.offered.number && !others.some(other => other.mark === hereMark)) await take(name, here, known);
          else if (!touched && !ahead) await take(name, here, known);
          else if (entry && entry.round === round && entry.number === row.number) await send(name, here, row.number);
          else if (entry && known.mark === entry.value) await send(name, here, row.number);
          else clash = here === undefined ? 'deleted-here' : known.value === undefined ? 'deleted-there' : 'both-changed';
          if (clash && !(here === undefined && doubtful.has(name)) && !others.some(other => other.mark === hereMark)) {
            const kept = await item(name, here, row.number, { kind: 'other' }), answer = await twice(key => door.other({ item: kept }, key));
            if (refusal(answer) && answer.error === 'vault-changed') throw new Again();
            if (refusal(answer) && answer.error !== 'vault-choose-first') throw new Refused(answer);
            // An empty value is one no computer can have, so a key that was never settled here stays unsettled.
            if (!refusal(answer)) items[markOf(name)] = { ...items[markOf(name)] ?? { number: 0, round, value: valueMark(secret, ''), name: sealName(secret, name) }, offered: { value: hereMark, number: row.number, round } };
          }
        }
        const mine = clash ? here : await local.get(name), choices = clash || others.some(other => other.mark !== (known?.mark ?? hereMark)) ? choicesOf(name, mine, known, others) : [];
        if (choices.length > 1) ask.push({ name, why: clash ?? 'both-changed', choices });
      }
      settled = true;
    } finally {
      const pending = !settled || ask.length > 0 || refused.length > 0;
      // Keys that are not settled keep their old line, so the next run sees the same question again.
      writeState(file, { version: 1, round, cursor: view.number, pending, fullAt: view.full ? now().toISOString() : state.fullAt, items }, input.fsync);
    }
    return { ask, refused };
  }

  /** The keys of the sealed backup go up one by one; the backup itself stays where it is. */
  async function unpack(envelope: SecretSyncEnvelope, view: View | null): Promise<void> {
    let round = view?.epoch.id ?? null;
    for (const [name, value] of Object.entries(envelope.entries)) {
      if (view?.present.has(name)) continue; // another computer was here first, and the pass compares it
      for (let tries = 0; ; tries++) {
        const locked = await makeVaultItem(card, { name, value, epoch: round ?? 'first', seen: 0 }), answer = await twice(key => door.write({ item: locked }, key));
        if (!refusal(answer)) break;
        // The first write of a vault learns the round from the refusal.
        if (answer.error === 'vault-changed' && !answer.current && answer.epoch && answer.epoch.id !== round && tries < policy.tries) { round = answer.epoch.id; continue; }
        if (answer.error === 'vault-changed' && answer.current) break;
        throw new Refused(answer);
      }
    }
  }

  async function run(changed: readonly string[] = [], count: Count = { sent: 0, received: 0, removed: 0, restored: null, changed: [] }): Promise<SecretSyncAnswer> {
    const asked = new Set(changed), sum = () => ({ sent: count.sent, received: count.received, removed: count.removed, changed: count.changed, restored: count.restored });
    try {
      for (let tries = 1; ; tries++) {
        try {
          let view = await look(tries > 1);
          if (!view?.moved) {
            const envelope = await input.envelope();
            if (!envelope) return said('off', { reason: 'no-backup' });
            await unpack(envelope, view);
            view = await look(true);
            if (!view) throw new Again();
            const done = await pass(view, count, asked, envelope), check = await look(true);
            // Every key of the backup has a line on the server now, one that this computer can open.
            const open = Object.keys(envelope.entries).filter(name => !check?.present.has(name));
            if (open.length) return said('blocked', { ...sum(), reason: 'vault-not-moved', ask: done.ask, refused: [...done.refused, ...open.map(name => ({ name, reason: 'not-moved' }))] });
            const answer = await twice(key => door.moved({ envelope: envelope.generation, count: Object.keys(envelope.entries).length }, key));
            if (refusal(answer)) { if (answer.error === 'vault-envelope-changed') throw new Again(); throw new Refused(answer); }
            return said('synced', { ...sum(), ...done });
          }
          // After its days the backup is gone; then a value that differs is simply asked about.
          const start = readState(file).round === null ? await input.envelope().catch(() => null) : null;
          const done = await pass(view, count, asked, start);
          return said('synced', { ...sum(), ...done });
        } catch (error) { if (!(error instanceof Again)) throw error; if (tries >= policy.tries) return said('offline', { ...sum(), reason: 'too-busy' }); }
      }
    } catch (error) { return said('offline', { ...sum(), ...failed(error) }); }
  }

  /** Writes a value the person picked, closes the ones that waited, and brings it here. */
  async function put(name: string, pick: (view: View, here: string | undefined) => Promise<{ value: string | undefined } | null>, close: boolean): Promise<SecretSyncAnswer> {
    try {
      const here = await local.get(name);
      if (here === undefined && (await local.list()).includes(name)) return said('blocked', { reason: UNREADABLE, refused: [{ name, reason: UNREADABLE }] });
      const view = await look(true), picked = view && await pick(view, here);
      if (!view || !picked) return said('blocked', { reason: 'choice-gone', refused: [{ name, reason: 'choice-gone' }] });
      const seen = view.present.get(name), value = picked.value;
      const locked = await makeVaultItem(card, { name, epoch: view.epoch.id, seen: seen?.row.number ?? 0, ...(value === undefined ? { deleted: true } : { value }) });
      const answer = await twice<VaultWriteAnswer>(key => close ? door.choose({ item: locked, close: (view.others.get(name) ?? []).map(other => other.id) }, key) : door.write({ item: locked }, key));
      if (refusal(answer)) { if (answer.error === 'vault-changed') return run(); throw new Refused(answer); }
      const state = readState(file), mark = markOf(name);
      if (await local.get(name) === here) { if (value === undefined) { if (here !== undefined) await local.remove(name); } else if (value !== here) await local.set(name, value); }
      writeState(file, { ...state, pending: true, items: { ...state.items, [mark]: { number: answer.number, round: answer.epoch.id, value: valueMark(secret, value), name: sealName(secret, name) } } }, input.fsync);
      return run([], { sent: 0, received: 0, removed: 0, restored: null, changed: [{ name, how: value === undefined ? 'removed' : 'returned' }] });
    } catch (error) { return said('offline', failed(error)); }
  }

  return {
    sync: changed => lock(async () => oneQuestion(await run(changed))).catch((error: unknown) => said('offline', failed(error))),
    choose: (name, choice) => lock(async () => {
      let from: string | undefined;
      const pick = (one: string, id: string) => put(one, async (view, here) => {
        const seen = view.present.get(one), other = view.others.get(one)?.find(row => row.id === id);
        from ??= id === 'server' ? seen?.row.computer.id : other?.row.computer.id;
        return id === 'here' ? { value: here } : id === 'server' && seen ? { value: seen.value } : id === 'removed' && !seen ? { value: undefined } : other ? { value: other.value } : null;
      }, true);
      let answer = await pick(name, choice);
      // The other parts of the same sign-in follow the same computer; a part that cannot stays a question of its own.
      for (const row of answer.ask.filter(row => row.name !== name && signInOf(row.name) === signInOf(name))) {
        const same = choice === 'here' ? row.choices.find(one => one.id === 'here') : row.choices.find(one => one.id !== 'here' && one.computer.id === from) ?? row.choices.find(one => one.id === choice);
        if (!same) continue;
        const next = await pick(row.name, same.id);
        answer = { ...next, changed: [...answer.changed, ...next.changed] };
        if (next.state !== 'synced') break;
      }
      return oneQuestion(answer);
    }).catch((error: unknown) => said('offline', failed(error))),
    restore: (name, version) => lock(async () => oneQuestion(await put(name, async () => {
      const row = (await must(door.history({ mark: markOf(name) }))).earlier.find(one => one.id === version);
      return row ? { value: (await openVaultItem(card, row.item, 'earlier')).value } : null;
    }, false))).catch((error: unknown) => said('offline', failed(error))),
    history: name => lock(async (): Promise<SecretHistoryAnswer> => {
      try {
        const view = await look(true), { earlier } = await must(door.history(name === undefined ? {} : { mark: markOf(name) })), found = new Map<string, SecretHistoryAnswer['items'][number]>();
        for (const row of earlier) {
          const opened = await openVaultItem(card, row.item, 'earlier').catch(() => null);
          if (!opened || opened.value === undefined) continue; // an earlier deletion is nothing to go back to
          const kept = found.get(opened.name) ?? { name: opened.name, deleted: view?.present.get(opened.name)?.value === undefined, earlier: [] };
          found.set(opened.name, { ...kept, earlier: [...kept.earlier, { id: row.id, at: row.at, computer: row.computer, last4: last4(opened.name, opened.value), until: row.until }] });
        }
        return { state: 'synced', items: [...found.values()] };
      } catch (error) { return { state: failed(error).state, items: [] }; }
    }).catch((): SecretHistoryAnswer => ({ state: 'offline', items: [] })),
    async waitForChange() {
      const { round, cursor } = readState(file);
      if (!round) throw new Error('not-synced-yet');
      return (await must(door.wait({ epoch: round, after: cursor }))).number !== cursor;
    },
  };
}
