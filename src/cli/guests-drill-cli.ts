import { setTimeout, clearTimeout } from 'node:timers';
import type { Command } from 'commander';
import { createDeviceList } from '../device-door/device-list.js';
import { guestsNow } from '../device-door/can-do.js';
import { formatDrill, observeDrill, readDrills, startDrill } from '../device-door/drill.js';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { localNexusBaseUrl, readLocalNexusToken } from '../nexus/local-endpoint.js';
import { askForGuest } from '../exec-requests/ask-model.js';

const POLL_MS = 2_000; // not-policy: a short observation interval for a human rehearsal
const PROBE_MS = 3_000; // not-policy: an unavailable endpoint must not block the remaining observations
export async function bounded<T>(work: Promise<T>): Promise<T | undefined> {
  let cancel = () => {};
  try { return await Promise.race([work, new Promise<undefined>((resolve) => { const timer = setTimeout(resolve, PROBE_MS); cancel = () => clearTimeout(timer); })]); } // wait-reason: an outside probe may never answer
  catch { return undefined; } finally { cancel(); }
}
async function observations(root: string): Promise<string[]> {
  const ids: string[] = [];
  const base = localNexusBaseUrl(), token = readLocalNexusToken();
  const [door, internet, ai] = await Promise.all([
    base && token ? bounded(fetch(`${base}/v1/house-devices`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(PROBE_MS) }).then(async (r) => r.ok ? await r.json() as { state?: string; devices?: { id: string; connected: boolean }[] } : undefined)) : undefined,
    bounded(fetch('https://elanous.ai', { method: 'HEAD', signal: AbortSignal.timeout(PROBE_MS) }).then(() => true)),
    bounded(askForGuest('Reply with one word: ready', 'better')),
  ]);
  if (door) { ids.push('elanous'); if (door.state === 'on') ids.push('door'); for (const d of door.devices ?? []) if (d.connected) ids.push(`screen:${d.id}`); }
  if (internet) ids.push('internet');
  if (typeof ai === 'string' && ai.trim()) ids.push('ai');
  if (guestsNow(effectiveInstanceRoot()) === 'here') ids.push('guest-mode');
  return ids;
}
export function registerGuestsDrillCommands(program: Command): void {
  const guests = program.commands.find((c) => c.name() === 'guests') ?? program.command('guests');
  guests.command('drill').description('Time a host-operated cold restart; use --resume after the computer restarts')
    .option('--resume', 'resume the unfinished drill instead of starting another')
    .action(async (options: { resume?: boolean }) => {
      try {
        const root = getElanousConfigDir();
        if (!options.resume) {
          const screens = createDeviceList(root).list().filter((d) => d.kind === 'lg' || d.kind === 'samsung' || d.kind === 'appletv');
          startDrill(root, screens); console.log('시작됨. 직접 전원을 끊고 다시 켠 뒤 eln guests drill --resume 을 실행하세요.');
          return;
        }
        const current = readDrills(root).at(-1);
        if (!current || current.finishedAt !== null) throw new Error('이어갈 진행 중인 연습이 없습니다. 먼저 eln guests drill 을 실행하세요.');
        for (;;) {
          const run = observeDrill(root, await observations(root));
          if (!run) throw new Error('진행 중인 연습이 없습니다.');
          if (run.finishedAt !== null) { for (const line of formatDrill(run)) console.log(line); if (run.steps.some((s) => s.elapsedMs === null)) process.exitCode = 1; return; }
          await new Promise((resolve) => setTimeout(resolve, POLL_MS)); // wait-reason: poll readiness while devices reconnect
        }
      } catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; }
    });
}
