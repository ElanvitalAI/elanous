// TEST-LEFTOVERS-REMOVED: Bun never runs `process.on('exit')` under `bun test` (measured 12-23 on Bun 1.4.2, passing and failing runs), so every
// run left its isolation folders: one server held 40,000 of them. A preload's `afterAll` does run, once, after the last file.
import { afterAll } from 'bun:test';
import { rmSync } from 'node:fs';

const paths: string[] = [];
const remove = (): void => { for (const p of paths.splice(0)) try { rmSync(p, { recursive: true, force: true }); } catch { /* the host's cleaner takes it later */ } };
afterAll(remove);
process.on('exit', remove);

/** For the preload only: these are gone when the whole run ends. A run that is killed leaves them to the host's cleaner. */
export const removeAtEnd = (...p: string[]): void => { paths.push(...p); };
