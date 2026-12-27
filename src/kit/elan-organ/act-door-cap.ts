/** Hourly room for one act door.
 *  `perHourMax` is the policy floor, `ceiling` the policy ceiling (loadActDoors). The hour runs up
 *  to the ceiling (or `perHourMax` when no ceiling is configured) and never up to the waiting queue. */
export function actDoorHourCap(
  door: { readonly perHourMax: number; readonly ceiling?: number },
): number {
  const floor = Math.max(0, door.perHourMax);
  return Math.max(floor, door.ceiling ?? floor);
}

/** How many items this call may run. `cap` is actDoorHourCap. `used` and `refused` are this
 *  door's rows in the last hour. A waiting queue is not an input — 872 plans do not add room. */
export function actDoorRoom(cap: number, used: number, refused: number): number {
  return Math.max(0, Math.min(cap - used, cap - refused));
}
