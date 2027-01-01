// What one evening, one house or one screen wants of the door beside its own wire: each such rule is a file of its own, named by one line in door-rules-list.ts.
// The door asks the rules at fixed places. It keeps for itself who a device is, what it may do and what may leave the house.
import { debug } from '../debug/log.js';
import * as listed from './door-rules-list.js';
import type { Device } from './device-list.js';
import type { DoorSources } from './door.js';
import type { RawAsk, RawWork } from './what-it-sees.js';
import type { DeviceKind, Right, WorkItem } from './wire.js';

type Message = Record<string, unknown> & { readonly k: string };
/** What a rule may use of the house. */
export interface House {
  /** The state folder of this Elanous. Absent in a trial that gave none. */ readonly root?: string;
  readonly sources: DoorSources;
  now(): number;
  /** The devices that have a line at this moment. */ here(): readonly Device[];
  /** One message to a device that is here and may see. False: it is not here, or it may not. */ tell(device: string, m: Message): boolean;
  tellAll(m: Message): void;
  /** What the screens show has changed: the door looks now. */ look(): void;
}
/** Taken, with the work `i` if there is one, or refused with one sentence for the glass. */
export type Reply = { readonly ok: true; readonly i?: string } | { readonly why: string; readonly text: string };
export interface DoorRule {
  /** What the device hears once with its welcome. */
  welcome?(device: Device): Record<string, unknown> | undefined;
  /** A device without a key asks to join. A sentence keeps it out. */
  knock?(kind: DeviceKind): string | undefined;
  /** A sentence said on a device that may speak, before any work begins. undefined: not mine. */
  says?(text: string, device: Device): Reply | undefined | Promise<Reply | undefined>;
  /** Messages of the wire that only this rule knows, each with the right it needs. The door checks the right. */
  readonly acts?: Readonly<Record<string, { readonly needs: Right; do(m: Message, device: Device): Reply | Promise<Reply> }>>;
  /** A rule-owned decision displayed through the existing decision screen. */
  decision?(m: Message, device: Device): Reply | undefined | Promise<Reply | undefined>;
  /** What stands in the ping of a device beside the time. */
  ping?(m: Message, device: Device): void;
  /** Every look of the door, before the screens are told: a second or two apart, sooner after news. */
  looked?(seen: { readonly work: readonly RawWork[]; readonly asks: readonly RawAsk[] }): void;
  /** About once a second while the door is open, also with nobody connected: for what is noticed because it is missing. */
  ticked?(): void;
  /** Called immediately when a question is answered so pending follow-ups stop at once. */
  answered?(key: string): void;
  /** The list one device is about to get. A rule may take away and put in front; it never sees more than the device may. */
  sees?(list: readonly WorkItem[], device: Device): readonly WorkItem[];
}
/** Made once for each door, so that a rule may remember something between two messages. */
export type MakeDoorRule = (house: House) => DoorRule;

const OWN = ['open', 'hello', 'ping', 'bye', 'say', 'rule', 'pick'];
const ANSWERS_KEPT = 200; // not-policy: a sentence sent again after a break comes within seconds

export function doorRules(house: House, made: Readonly<Record<string, MakeDoorRule>> = listed) {
  const rules = Object.entries(made).map(([name, make]) => ({ name, rule: make(house) })), acts = new Map<string, NonNullable<DoorRule['acts']>[string]>(), told = new Map<string, Promise<Reply | undefined>>();
  for (const { name, rule } of rules) for (const [k, act] of Object.entries(rule.acts ?? {})) { if (OWN.includes(k) || acts.has(k)) throw new Error(`the message «${k}» of the rule ${name} belongs to somebody else already`); acts.set(k, act); }
  const broke = (name: string, at: string, error: unknown): void => { debug.log('device-door', 'rule-failed', { rule: name, at, error: error instanceof Error ? error.name : 'unknown' }); };
  /** The same act of the same device counts once, however often its line is cut. One that threw may be tried again. */
  const once = (key: string, step: () => Promise<Reply | undefined>): Promise<Reply | undefined> => {
    const before = told.get(key); if (before) return before;
    const mine = step(); told.set(key, mine); mine.then((r) => { if (!r) told.delete(key); }, () => { told.delete(key); });
    if (told.size > ANSWERS_KEPT) told.delete(told.keys().next().value!);
    return mine;
  };
  return {
    act: (k: string) => acts.get(k),
    did: (id: string, k: string, m: Message, device: Device): Promise<Reply | undefined> => once(`${device.id}/${k}/${id}`, async () => await acts.get(k)!.do(m, device)),
    says: (id: string, text: string, device: Device): Promise<Reply | undefined> => once(`${device.id}/say/${id}`, async () => { for (const { rule } of rules) { const reply = await rule.says?.(text, device); if (reply) return reply; } return undefined; }),
    decision: (id: string, m: Message, device: Device): Promise<Reply | undefined> => once(`${device.id}/rule/${id}`, async () => { for (const { rule } of rules) { const reply = await rule.decision?.(m, device); if (reply) return reply; } return undefined; }),
    knock: (kind: DeviceKind): string | undefined => { for (const { rule } of rules) { const no = rule.knock?.(kind); if (no) return no; } return undefined; },
    // A rule that breaks here costs its own words only; the device still comes in.
    welcome: (device: Device): Record<string, unknown> => Object.assign({}, ...rules.map(({ name, rule }) => { try { return rule.welcome?.(device) ?? {}; } catch (error) { broke(name, 'welcome', error); return {}; } })) as Record<string, unknown>,
    ping: (m: Message, device: Device): void => { for (const { name, rule } of rules) try { rule.ping?.(m, device); } catch (error) { broke(name, 'ping', error); } },
    looked: (seen: Parameters<NonNullable<DoorRule['looked']>>[0]): void => { for (const { name, rule } of rules) try { rule.looked?.(seen); } catch (error) { broke(name, 'looked', error); } },
    ticked: (): void => { for (const { name, rule } of rules) try { rule.ticked?.(); } catch (error) { broke(name, 'ticked', error); } },
    answered: (key: string): void => { for (const { name, rule } of rules) try { rule.answered?.(key); } catch (error) { broke(name, 'answered', error); } },
    /** null: a rule that decides what may be shown is broken. The screen keeps what it has, because nobody knows what had to stay away. */
    sees: (list: readonly WorkItem[], device: Device): readonly WorkItem[] | null => { for (const { name, rule } of rules) try { list = rule.sees?.(list, device) ?? list; } catch (error) { broke(name, 'sees', error); return null; } return list; },
  };
}
