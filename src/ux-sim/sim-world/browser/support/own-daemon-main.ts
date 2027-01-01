// Started by own-daemon.ts as a process of its own. The command line puts the fake brain in front of every test universe;
// here the brain is the scene's scripted one behind a real provider, so the daemon is started by its own function.
import './own-daemon-door.js';
import { setElanousConfigDir } from '../../../../elanous-config-dir.js';
import { runNexus } from '../../../../nexus/index.js';
import { setTestStateRoot } from '../../../../nexus/paths.js';

const [universe, port, work] = process.argv.slice(2);
if (!universe || !port || !work) throw new Error('usage: own-daemon-main <universe> <port> <work>');
setTestStateRoot(universe);
setElanousConfigDir(universe);
await runNexus({
  headless: true, httpHost: '127.0.0.1', httpStartPort: Number(port), toolCwd: work,
  autoMountShare: false, autoStartDaemonTab: false, autoStartChannelBots: false, autoStartPwaHostTab: false, enablePwaHostTab: false,
  skipSupervisor: true, skipEnvMigration: true, skipPushcutChannel: true, skipTelegramChannel: true, skipDiscordChannel: true, skipTerminalChannel: true,
  skipHeadlessSetupCheckForTesting: true, cleanGhostTailscaleServeFn: async () => undefined,
  pwaRegistrationDeps: { register() {}, unregister() {}, resolveLauncher: () => ({ kind: 'unknown' }) },
});
