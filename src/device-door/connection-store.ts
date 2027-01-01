// Only observed losses are persisted. A last-seen time is not a disconnect time.
import { linkSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

export interface AwayState { readonly at: string; readonly told: boolean; readonly baseline?: true }
export function connectionStore(dir: string) {
  const folder = join(dir, 'device-connections');
  const path = (id: string): string => { if (!/^[a-f0-9]{12}$/u.test(id)) throw new Error('invalid device id'); return join(folder, `${id}.json`); };
  return {
    get(id: string): AwayState | undefined {
      let text: string;
      try { text = readFileSync(path(id), 'utf8'); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
      const state: unknown = JSON.parse(text);
      if (!state || typeof state !== 'object' || typeof (state as AwayState).at !== 'string' || !Number.isFinite(Date.parse((state as AwayState).at)) || typeof (state as AwayState).told !== 'boolean' || ((state as AwayState).baseline !== undefined && (state as AwayState).baseline !== true)) throw new Error('cannot read device connection state');
      return state as AwayState;
    },
    /** Record only when absence is first observed; never overwrite an observed loss. */
    ensureAway(id: string, at: string): AwayState {
      const existing = this.get(id); if (existing) return existing;
      const target = path(id); mkdirSync(folder, { recursive: true, mode: 0o700 });
      const temp = `${target}.${randomBytes(8).toString('hex')}.tmp`;
      try {
        writeFileSync(temp, JSON.stringify({ at, told: true, baseline: true }), { mode: 0o600, flag: 'wx' });
        try { linkSync(temp, target); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
      } finally { try { unlinkSync(temp); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; } }
      const state = this.get(id); if (!state) throw new Error('device connection state changed; try again'); return state;
    },
    set(id: string, state: AwayState): void {
      const target = path(id); mkdirSync(folder, { recursive: true, mode: 0o700 });
      const temp = `${target}.${randomBytes(8).toString('hex')}.tmp`;
      try { writeFileSync(temp, JSON.stringify(state), { mode: 0o600, flag: 'wx' }); renameSync(temp, target); }
      finally { try { unlinkSync(temp); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; } }
    },
    clear(id: string): void { try { unlinkSync(path(id)); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; } },
  };
}
