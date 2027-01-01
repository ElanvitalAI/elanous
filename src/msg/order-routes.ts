// ORDER-REACHES-WHO-CAN: one place that takes an order to someone who can act on it, or opens the cell that builds the missing act.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { policiesDir } from '../kit/ops-values/reader.js';
import { actOwner } from './order-doors.js';

export interface OrderRoutes { readonly default_owner: string; readonly symptoms: Readonly<Record<string, { readonly act?: string; readonly cell?: string; readonly owner?: string; readonly find?: boolean }>> }
export type OrderDoor = (argv: readonly string[]) => { rc: number | null; out: string };
/** Where the order went. `to` and `act` = the owner who got it · `cell` = nobody can act yet. */
export interface Routed { readonly symptom: string; readonly named: string; readonly to?: string; readonly act?: string; readonly cell?: string }

export function loadOrderRoutes(path = join(policiesDir(), 'order-routes.yaml')): OrderRoutes {
  const raw = parse(readFileSync(path, 'utf8')) as OrderRoutes;
  if (!raw?.default_owner) throw new Error('order-routes.yaml: default_owner missing');
  for (const [id, r] of Object.entries(raw?.symptoms ?? {}))
    if (!r || !!r.act === !!r.cell) throw new Error(`order-routes.yaml: ${id} needs an act or a cell`);
  return { default_owner: raw.default_owner, symptoms: raw.symptoms ?? {} };
}

const slug = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]+/gu, '-').replace(/^-|-$/gu, '');
const valueOf = (argv: readonly string[], flag: string) => { const i = argv.indexOf(flag); return i < 0 ? '' : argv[i + 1] ?? ''; };
const refused = (r: { rc: number | null; out: string }, to: string) => r.rc === 2 && r.out.includes(`no-act-door: ${to} `);

/** Send one order (`msg post … --to <owner> --body <text>`). A failed door is returned as it is; only «cannot act» is routed on. */
export function sendOrder(door: OrderDoor, argv: readonly string[], symptom: string, o: { readonly version?: string; readonly routes?: OrderRoutes; readonly openCells?: ReadonlySet<string> } = {}):
  { rc: number | null; out: string; routed?: Routed } {
  const named = valueOf(argv, '--to'), body = valueOf(argv, '--body');
  if (argv[0] !== 'msg' || argv[1] !== 'post' || !named || !body) return door(argv);
  const routes = o.routes ?? loadOrderRoutes(), route = routes.symptoms[symptom];
  const to = route?.act ? actOwner(route.act) : null;
  if (route?.act && to) {
    const r = door([...argv.map((a, i) => argv[i - 1] === '--to' ? to : a), '--ref', `act:${route.act}`]);
    if (!refused(r, to)) return r.rc === 0 ? { ...r, routed: { symptom, named, to, act: route.act } } : r;
  } else if (!route?.cell) {
    const r = door(argv);
    if (!refused(r, named)) return r.rc === 0 ? { ...r, routed: { symptom, named, to: named } } : r;
  }
  const cell = route?.cell ?? `NO-DOOR-${slug(named)}-${slug(symptom)}`, routed: Routed = { symptom, named, cell };
  if (o.openCells?.has(cell)) return { rc: 0, out: `${symptom}→cell ${cell} (open)`, routed };
  const [title, done] = route?.find
    ? [/unobserved|hq-overload/u.test(symptom) ? 'HQ stays overloaded and no known cause explains it: find the cause and fix it' : `${symptom.replace('cause-search:', '')} stays below its target: find the cause and fix it`, `The cause is named with its numbers, its fix has landed, and the next two CEO ticks no longer list ${symptom.replace('cause-search:', '')}`]
    : [`${named} cannot act on ${symptom}: build the act or name the owner who has it`, `An order for ${symptom} runs an act, and graphs/policies/order-routes.yaml names that act`];
  const add = door(['release', 'checklist', 'add', cell, title, '--made-by', 'order-routes',
    // owner = the seat accountable for it (the hand that takes it holds the lease) · due = the release it is on
    ...(o.version ? ['--version', o.version] : []), '--priority', 'P0', '--kind', 'code', '--owner', route?.owner ?? routes.default_owner,
    // The cell door requires both a source path and a runnable proof scene.
    '--ref', 'graphs/policies/order-routes.yaml', '--body', `${body}\n대상 경로: graphs/policies/order-routes.yaml`, '--proof-universe', 'sim', '--proof-command', `eln sim run 'supervisors/GOAL-${cell}-PROOF'`,
    '--done', done]);
  // The cell from an earlier order is the same outcome.
  return add.rc === 0 || add.out.includes(`이미 있는 칸: ${cell}`) ? { rc: 0, out: `${symptom}→cell ${cell}`, routed } : add;
}
