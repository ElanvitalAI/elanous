// ELAN-CONTEXT-RECEPTOR — one read per TUI tick. Keep the cached prefix intact and
// leave delivery accounting with the inbox and bus (ack only after a completed turn).
import { debug, redactSecretText } from '../debug/log.js';
import { detectSeat, resolveSeatMemoryContext } from '../seat/seat-boot-preamble.js';
import { parseTaskMemoryMode, resolveTaskMemoryMode } from '../seat-memory/task-memory-mode.js';
import type { InboxSnapshotTurnDeps } from '../msg/inbox-snapshot-turn.js';

interface TurnInput {
  cwd: string;
  prompt: string;
  memory?: unknown;
  health?: string;
  // The pinned prefix and the fresh WORLD/KPI, purpose and owner blocks.
  context: () => { stable: string | undefined; volatile: string[] };
  stateRoot?: string;
  inbox?: InboxSnapshotTurnDeps;
  seatBootDeps?: import('../seat/seat-boot-preamble.js').SeatBootDeps;
  rules?: import('../kit/decision-parity/live.js').DecisionParityDeps;
}

function compact(text: string, limit: number): string {
  return text.length <= limit ? text : text.slice(0, limit - 1) + '…';
}

export async function receiveSeatTurn(input: TurnInput) {
  const { stable, volatile } = input.context();
  const blocks = [...volatile];
  if (input.health) blocks.push(input.health);
  // Mail and bus authority belong to the launching seat, even after a session cwd change.
  const seat = detectSeat(process.cwd(), input.seatBootDeps?.env)?.seat ?? null;
  let actor = null;
  try { actor = resolveSeatMemoryContext(input.cwd, input.seatBootDeps); }
  catch { /* a missing memory store must not interrupt mail delivery */ }
  try {
    const mail = (require('../msg/inbox-snapshot-turn.js') as typeof import('../msg/inbox-snapshot-turn.js')).seatInboxSnapshotText(seat, input.inbox);
    if (mail) blocks.push(mail);
  } catch { /* unavailable inbox */ }
  const busTurn = await (async () => {
    try {
      const { remoteHandHqEln, callHqTool } = require('../kit/remote-hand/hq-ledger.js') as typeof import('../kit/remote-hand/hq-ledger.js');
      const hq = remoteHandHqEln(input.seatBootDeps?.env);
      if (hq) {
        const { HQ_MAIL_REST } = require('../kit/remote-hand/hq-mail-rest-contract.js') as typeof import('../kit/remote-hand/hq-mail-rest-contract.js');
        const { liveHqMailPolicy } = require('../kit/remote-hand/hq-mail-policy.js') as typeof import('../kit/remote-hand/hq-mail-policy.js');
        const call = (request: import('../kit/remote-hand/hq-mail-rest-contract.js').HqMailRestRequest) =>
          callHqTool(hq, HQ_MAIL_REST, request, { surface: 'tui', signal: AbortSignal.timeout(liveHqMailPolicy().connectTimeoutMs) });
        const digest = await call({ op: 'bus-digest' }) as import('../op-context-bus/seat-turn.js').SeatSpacesDigest;
        return { digest, ack: () => call({
          op: 'bus-ack', blocks: digest.blocks.map(({ space, ackTo }) => ({ space, ackTo })),
        }) };
      }
      if (!seat) return null;
      const stateRoot = input.stateRoot ?? (require('../autopilot/state-paths.js') as typeof import('../autopilot/state-paths.js')).elanousStateRoot();
      const { seatBusDigests, ackSeatDigests } = require('../op-context-bus/seat-turn.js') as typeof import('../op-context-bus/seat-turn.js');
      const digest = seatBusDigests(stateRoot, { seat, now: Date.now() });
      return { digest, ack: () => ackSeatDigests(stateRoot, seat, digest) };
    } catch { return null; }
  })();
  if (busTurn?.digest.text) blocks.push(busTurn.digest.text);

  // Source budgets are independent so a noisy board cannot evict a delivered
  // message, a bus item with a pending ack, or the decision template.
  if (seat === 'OP' && actor?.seat === 'OP') {
    try {
      const root = input.stateRoot ?? (require('../autopilot/state-paths.js') as typeof import('../autopilot/state-paths.js')).elanousStateRoot();
      const io = (require('../nexus/world/guide/live.js') as typeof import('../nexus/world/guide/live.js')).liveSignalBoardIo(root, actor.seat);
      if (!io) throw new Error('Board unavailable');
      const { owns, hears } = (require('../nexus/world/guide/signals.js') as typeof import('../nexus/world/guide/signals.js')).receptorInbox(io, actor.seat);
      const rows = [...owns, ...hears];
      if (rows.length) {
        const lines = rows.slice(0, 8).map(r =>
          compact(redactSecretText(`${r.key} [${r.owner}] ${r.detail}`).replace(/\s+/gu, ' '), 240));
        blocks.push([`## Open signals (${rows.length})`, ...lines].join('\n'));
      }
    } catch { blocks.push('Open signals unavailable'); }
    if (resolveTaskMemoryMode(parseTaskMemoryMode(input.memory)) === 'on') try {
      const { readSeatMemoryIndex } = require('../seat-memory/seat-memory.js') as typeof import('../seat-memory/seat-memory.js');
      const pinned = new Set(stable?.split('\n'));
      const fresh = new Set(redactSecretText(readSeatMemoryIndex(actor.dir)).split('\n').filter(line => line.trim() && !pinned.has(line)));
      if (fresh.size) blocks.push('## Additional memory index entries\n' + compact([...fresh].join('\n'), 1600));
    } catch { debug.log('repl', 'seat-memory-index-unavailable', { seat }); }
  }
  let decisionSeat: string | null = null;
  if (actor) try {
    const live = require('../kit/decision-parity/live.js') as typeof import('../kit/decision-parity/live.js');
    const rules = live.decisionParityBlockForSeatTurn(actor.seat, input.cwd, [input.prompt, ...blocks].join('\n'), input.rules);
    if (rules) { blocks.push(rules); decisionSeat = actor.seat; }
  } catch { /* unavailable rules */ }
  return { stable, blocks, busTurn, decisionSeat };
}
