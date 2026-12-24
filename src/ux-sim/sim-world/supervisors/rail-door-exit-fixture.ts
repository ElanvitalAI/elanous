import { liveRailDoor } from '../../../kit/stage-ledger/rail-live.js';

await liveRailDoor({ kind: 'install', door: 'sim' }, async () => {
  process.exit(7);
}, { stateRoot: process.argv[2], host: 'host-a', env: { ELANOUS_ACTOR: 'sim' }, terminal: { tty: false, user: null } });
