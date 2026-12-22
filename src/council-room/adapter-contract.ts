// COUNCIL-ROOM-VIEW C3 — external visualisations (agent town · pixel office · meeting viewers) attach ONLY as license-checked
// adapters or plugins that consume a `view@1` object. Core owns the ledger and the contract; an adapter can read, never write.
import type { RoomView } from './view.js';

/** Licenses a third-party visualisation may carry to be attached (permissive only). */
export const ALLOWED_ADAPTER_LICENSES: readonly string[] = ['MIT', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'ISC'];

export interface RoomAdapter {
  readonly id: string;
  readonly kind: 'adapter' | 'plugin';
  /** SPDX id, as checked by a person against the upstream repository */
  readonly license: string;
  readonly render: (view: RoomView) => unknown;
}

export type AdapterCheck = { readonly ok: true } | { readonly ok: false; readonly reason: string };

export function checkRoomAdapter(adapter: Pick<RoomAdapter, 'id' | 'kind' | 'license'>): AdapterCheck {
  if (!adapter.id.trim()) return { ok: false, reason: 'adapter id is empty' };
  if (adapter.kind !== 'adapter' && adapter.kind !== 'plugin') return { ok: false, reason: 'external visualisations attach as adapter or plugin only' };
  if (!ALLOWED_ADAPTER_LICENSES.includes(adapter.license)) return { ok: false, reason: `license ${adapter.license || '(none)'} is not on the allow list` };
  return { ok: true };
}

/** Hand the adapter a frozen copy of the view: it can draw it, it cannot change what the ledger said. */
export function renderWithAdapter(adapter: RoomAdapter, view: RoomView): unknown {
  const check = checkRoomAdapter(adapter);
  if (!check.ok) throw new Error(`council-room adapter ${adapter.id}: ${check.reason}`);
  return adapter.render(deepFreeze(structuredClone(view)));
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') for (const inner of Object.values(value)) deepFreeze(inner);
  return Object.freeze(value);
}
