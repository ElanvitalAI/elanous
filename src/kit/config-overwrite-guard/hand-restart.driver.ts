// Child for index.test.ts «hand restart»: a NON-test process (NODE_ENV=production) whose HOME is a temp dir, so the
// ops-universe config is <tmp HOME>/.elanous/config.json. It replays the incident write (defaults + errorReports notice,
// saved to the default path), then «restarts a hand» by re-reading the config and asking needsFirstRun.
// Prints one JSON line on stdout. Never runs against a real home: it aborts unless the config path is under PROBE_HOME.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const home = process.env.PROBE_HOME;
const { userConfigPath, buildUserConfig, saveUserConfig } = await import('../../user-config.js');
const path = userConfigPath();
const { isInsideOpsRoot } = await import('../../instance/test-write-guard.js');
if (!home || !path.startsWith(`${home}/`) || isInsideOpsRoot(path)) {
  process.stdout.write(`${JSON.stringify({ aborted: true, path })}\n`);
  process.exit(3);
}
const { needsFirstRun } = await import('../../onboarding.js');
const before = readFileSync(path, 'utf8');
const backups = (): string[] => readdirSync(dirname(path)).filter((n) => n.includes('.bak-guard-'));

// The incident: a config built from nothing (defaults), marked «error-report notice shown», saved to the default path.
const blank = buildUserConfig(join(home, 'absent.json'));
const incident = { ...blank, errorReports: { ...blank.errorReports, noticeShown: true } };
let refused: string | null = null;
try { saveUserConfig(incident); } catch (error) { refused = error instanceof Error ? error.name : String(error); }
const unchanged = readFileSync(path, 'utf8') === before;
const restart = buildUserConfig(path);
const afterRefusal = { refused, unchanged, needsFirstRun: needsFirstRun(restart), provider: restart.llm.provider, backups: backups().length };

// A real reset flow with an explicit intent goes through and leaves the old bytes next to the file.
saveUserConfig(incident, path, { intent: 'reset' });
const backupName = backups()[0];
const backupBytesMatch = backupName ? readFileSync(join(dirname(path), backupName), 'utf8') === before : false;
process.stdout.write(`${JSON.stringify({ path, afterRefusal, afterReset: { backups: backups().length, backupBytesMatch, exists: existsSync(path) } })}\n`);
