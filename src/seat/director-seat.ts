// SEAT-RENAME-DIRECTOR (CEO 12-19 07:2x) — one name per body.
//
// S: the address `OP` named two bodies — the eln TUI seat (the CEO's window · the console that sees and commands the whole
//    federation) and the OP Elan organ (the top coordinator · <state>/elan/organs/op · the top council's host). Coordinators'
//    mail and prescriptions to «OP» and the CEO's requests to «OP» landed in the same inbox, and `eln msg route OP` woke the
//    organ's dashboard pane (a viewer, not an agent).
// C: the CEO split them — DIRECTOR = the seat (CEO intent window ⊕ federation console · the OP Elan's face and hands) ·
//    OP = the organ only (the address coordinators write to; DIRECTOR reads that inbox as the council bundle).
// A: this module is the one place that knows the split:
//    - DIRECTOR_SEAT / OP_ORGAN — the two addresses.
//    - isOpFaceSeat(seat) — «does this caller act as the OP seat?» Every gate that granted the OP seat (els rights · seat
//      model writer · goal setter · pulse · requirement loop · role pack) asks this instead of `seat === 'OP'`, so DIRECTOR
//      inherits the OP seat's rights. `OP` stays in the set while a TUI still runs in seats/OP (the cutover window) — drop it
//      here once no seat body runs as OP.
//    - crownSeat() — where a CEO request goes: DIRECTOR once a DIRECTOR seat row is registered (the TUI runs in
//      seats/DIRECTOR), else OP (before the 13:00 cutover · and as the way back). Mail to `OP` is never re-addressed:
//      prescriptions and coordinator mail keep going to the organ.
// 관측: `eln msg route DIRECTOR` · `eln msg route OP` · `eln seat contract DIRECTOR`. 수복과 인계: no DIRECTOR row → OP takes the
//    CEO request (the old path) — never a lost message.
// ⛔ `eln seat rename OP DIRECTOR` — it would alias every mail to OP (the organ's inbox) onto the seat.

export const DIRECTOR_SEAT = 'DIRECTOR';
export const OP_ORGAN = 'OP';
/** Seats that act as the OP seat (rights · loops · boot). DIRECTOR first · OP = the pre-cutover seat name. */
export const OP_FACE_SEATS: readonly string[] = [DIRECTOR_SEAT, OP_ORGAN];

const up = (s: string | null | undefined): string => (s ?? '').trim().toUpperCase();

/** True when `seat` acts as the OP seat (DIRECTOR, or OP during the cutover window). */
export function isOpFaceSeat(seat: string | null | undefined): boolean {
  return OP_FACE_SEATS.includes(up(seat));
}

export type RegistryRowsReader = () => readonly { readonly address: string }[];

function defaultRegistryRows(): readonly { readonly address: string }[] {
  try {
    // the registry's own root rule (msg-wake resolveSeatStateRoot): prod = ~/elanous-hq/seat-state · another universe = <root>/seat-state
    const { seatStateRoot } = require('./seat-identity.js') as typeof import('./seat-identity.js');
    const { effectiveInstanceRoot, prodInstanceRoot } = require('../instance/resolve.js') as typeof import('../instance/resolve.js');
    const mod = require('../loops/seat-registry.js') as typeof import('../loops/seat-registry.js');
    const instance = effectiveInstanceRoot();
    const root = instance === prodInstanceRoot() ? seatStateRoot() : `${instance}/seat-state`;
    const read = mod.readSeatRegistry(mod.seatRegistryPath(root));
    return read.status === 'ready' && read.registry ? read.registry.seats : [];
  } catch { return []; }
}

/** The seat a CEO request is delivered to: DIRECTOR when a DIRECTOR row is registered, else OP (fail-soft: unreadable = OP). */
export function crownSeat(rows: RegistryRowsReader = defaultRegistryRows): string {
  try { return rows().some((r) => up(r.address) === DIRECTOR_SEAT) ? DIRECTOR_SEAT : OP_ORGAN; }
  catch { return OP_ORGAN; }
}
