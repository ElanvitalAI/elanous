import { setOpsValue } from '../../../kit/ops-values/door.js';

const done = new Set<string>();
/** The lifecycle trigger buys, deletes and cleans nothing by default. A scene about the whole hand-over switches all three on, once per root. */
export async function machineSwitchesOn(stateRoot: string, now?: Date): Promise<void> {
  if (done.has(stateRoot)) return;
  for (const key of ['buy_fixed', 'replace_deletes', 'disk_clean']) {
    const r = await setOpsValue({ key: 'machine-lifecycle.yaml#' + key, value: 1, by: 'DIRECTOR', why: 'CEO «Synthetic yes»' }, { stateRoot, ...(now ? { now } : {}) });
    if (!r.ok) throw Error(r.error);
  }
  done.add(stateRoot);
}
