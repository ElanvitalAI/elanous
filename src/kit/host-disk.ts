/** Portable probe of the filesystem containing the remote user's home directory. */
export const HOME_DISK_DF = 'df -Pk "$HOME"';
export interface HomeDisk { freeGb: number; totalGb: number }
export function homeDisk(output: string): HomeDisk | null {
  const row = output.trim().split(/\r?\n/).at(-1)?.trim().split(/\s+/);
  if (!row || row.length < 6 || !/^\d+$/.test(row[1]!) || !/^\d+$/.test(row[3]!)) return null;
  const totalGb = Number(row[1]) / 1048576, freeGb = Number(row[3]) / 1048576;
  return Number.isFinite(totalGb) && totalGb > 0 && Number.isFinite(freeGb) && freeGb >= 0 && freeGb <= totalGb ? { freeGb, totalGb } : null;
}
