import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { outside, relativeClosure } from "../../../land-guard/archive-deps.js";
import { updateAllElsTabs } from "../../../els/update-all.js";
import { liveSubRxTick } from "../../../kit/elan-organ/rx-levers-live.js";
import { appendRx, loadElanLedgerPolicy, readRx, rxPath, rxRow } from "../../../kit/elan-ledger/index.js";
import { defaultMsgStorePath, openMsgStore } from "../../../msg/msg-store.js";
import { MsgStore } from "../../../msg/msg-store.js";
import { createBody, liveDeps } from "../../../loop-agent/bodies/silence-watch.js";
import { fileAgentMemory } from "../../../loop-agent/memory.js";
import { tickAgent, type AgentPorts } from "../../../loop-agent/runtime.js";
import { withPolicies } from "../../../loop-agent/policy-context.js";
import { GRAPH_BODY_TICK, readGraphBody } from "../../../loop-agent/v3/graph-body.js";
import type { SimWorldScenario, SimWorldScenarioContext } from "../types.js";

const archive: SimWorldScenario = {
  id: "archive-side-effect-import", title: "Follow side effect imports and reject missing modules",
  async run({ universeRoot }) {
    const root = join(universeRoot, "repo");
    mkdirSync(join(root, "src/guard"), { recursive: true });
    mkdirSync(join(root, "src/outside"), { recursive: true });
    writeFileSync(join(root, "src/guard/main.ts"), "import \u0027../outside/setup.js\u0027;\nimport \u0027./missing.js\u0027;\n");
    writeFileSync(join(root, "src/outside/setup.ts"), "export {};\n");
    const files = { exists: (p: string) => existsSync(join(root, p)), read: (p: string) => readFileSync(join(root, p), "utf8") };
    const closure = relativeClosure(files, "src/guard/main.ts");
    const escaped = outside(["src/guard"], closure.files);
    if (escaped.join() !== "src/outside/setup.ts" || closure.unresolved.join() !== "src/guard/main.ts → ./missing.js")
      return { ok: false, diff: JSON.stringify({ escaped, unresolved: closure.unresolved }) };
    return { ok: true };
  },
};
const retired: SimWorldScenario = {
  id: "retired-op-seatless-pane", title: "Skip a retired OP discovered from a seatless pane",
  async run() {
    const sha = "a".repeat(40); let migrations = 0; let batons = 0; let clock = 0;
    const result = await updateAllElsTabs({
      sender: () => "OP", target: () => ({ desired: sha, installed: sha }), retiredSeats: () => new Set(["OP"]),
      list: async () => ({ hosts: [{ name: "local", reach: "local" }], panes: [{ address: "local:w/t/one", host: "local", reach: "local", seat: "", state: "working", cwd: "seats/OP", pid: 10, kind: "pty" }] }),
      seats: () => [{ id: "tui:10", ownerPid: 10, alive: true, kind: "tui", seat: "OP", workdir: "seats/OP", sessionId: "session", build: { sha: "b".repeat(40), source: "installed" } }],
      migrate: async () => { migrations++; return { status: "success", reason: "waiting" }; },
      baton: { acting: "TC", hand: async () => { batons++; return { ok: false }; }, giveBack: async () => { batons++; return true; }, skip: async () => { batons++; } },
      sleep: async () => { clock += 1000; }, now: () => clock, timeoutMs: 2000,
    });
    if (!result.ok || result.requested !== 0 || result.rows.length !== 1 || result.rows[0]?.seat !== "OP" || result.rows[0]?.result !== "skipped" || result.rows[0]?.detail !== "seat retired" || migrations || batons)
      return { ok: false, diff: JSON.stringify({ result, migrations, batons }) };
    return { ok: true };
  },
};
const rx: SimWorldScenario = {
  id: "RX-NO-DOOR-UNLISTED-ACTOR", title: "Card an owed row for an actor outside the lever table",
  async run({ universeRoot }) {
    const ledger = loadElanLedgerPolicy(); const now = new Date("2026-12-20T00:00:00Z");
    const file = rxPath(universeRoot, "organ", { organ: "tc" }, ledger);
    const id = `tc:subcoord:stalled:RELEASE-ROCKET@${now.toISOString()}`;
    appendRx(file, [rxRow({ id, actor: "RELEASE-ROCKET", elan: "TC", kpi: "throughput", symptom: "stalled", door: "repair", due: "2026-12-21T00:00:00Z", verify: "throughput >= 1", succession: ["COS", "OP"] }, now, ledger)]);
    liveSubRxTick(universeRoot, "RELEASE-ROCKET", now);
    const row = readRx(file).find(r => r.id === id); const store = openMsgStore(defaultMsgStorePath(universeRoot));
    const cards = store.listByRecipient("OP", 0, 20); store.close();
    if (row?.status !== "carded" || !row.no_act_door || cards.length !== 1 || !cards[0]?.refs?.includes(`rx:${id}`) || !cards[0]?.refs?.includes("cause:subcoord-stalled"))
      return { ok: false, diff: JSON.stringify({ row, cards }) };
    return { ok: true };
  },
};
const held: SimWorldScenario = {
  id: "succession-held-alert", title: "Retry a held succession card after delivery recovers",
  async run({ universeRoot }) {
    const root = join(universeRoot, "held"); mkdirSync(root, { recursive: true });
    const db = join(root, "messages.db"); const store = new MsgStore(db, { readers: null, addressBook: null, cosDoor: null, batonDir: null });
    const now = new Date("2026-12-20T01:00:00Z");
    const request = store.post({ from: "OP", to: "TC", body: "Please act", kind: "request", intent: "request", needsAck: true, deadlineAt: "2026-12-20T00:30:00Z", refs: ["act:sample"] });
    const deps = liveDeps(root, "SILENCE-WATCH", db, { parentOf: () => "OP" });
    const post = MsgStore.prototype.post; let holding = true;
    MsgStore.prototype.post = function (this: MsgStore, ...args: any[]): any {
      if (holding && args[0].from === "MSG-SLA") return { ...args[0], id: 0, createdAt: now.toISOString(), digested: 1 };
      return (post as any).apply(this, args);
    } as typeof MsgStore.prototype.post;
    try {
      const first = { due_cards: 0, rejected_cards: 0 };
      await withPolicies(readGraphBody("silence-watch-agent").card.policies, async () => deps.successionCards!(now, first));
      const before = store.db.query("SELECT alert_id FROM msg_sla_alerts WHERE message_id=?").all(request.id);
      holding = false;
      const second = { due_cards: 0, rejected_cards: 0 };
      await withPolicies(readGraphBody("silence-watch-agent").card.policies, async () => deps.successionCards!(now, second));
      const after = store.db.query("SELECT alert_id FROM msg_sla_alerts WHERE message_id=?").all(request.id) as { alert_id: number }[];
      const card = after[0]?.alert_id > 0 ? store.getMessage(after[0].alert_id) : null;
      if (first.due_cards !== 0 || before.length !== 0 || second.due_cards !== 1 || after.length !== 1 || !card || card.id <= 0)
        return { ok: false, diff: JSON.stringify({ first, before, second, after, card }) };
      return { ok: true };
    } finally { MsgStore.prototype.post = post; store.close(); }
  },
};
const retry: SimWorldScenario = {
  id: "succession-retry-after-three-failures", title: "Retry a failed batch on the next graph tick",
  async run({ universeRoot }) {
    const root = join(universeRoot, "retry"); mkdirSync(root, { recursive: true });
    const db = join(root, "messages.db"); const store = new MsgStore(db, { readers: null, addressBook: null, cosDoor: null, batonDir: null });
    const add = (name: string) => store.post({ from: "OP", to: "TC", body: name, kind: "request", intent: "request", needsAck: true, deadlineAt: "2026-12-20T00:30:00Z", refs: [`act:${name}`] }).id;
    const first = add("first"); const card = readGraphBody("silence-watch-agent").card;
    const memory = fileAgentMemory(root, "silence-watch", "OP"); memory.setLevel("live", "OP", "scene");
    const ports: AgentPorts = { memory, post: () => null, beat: () => undefined, speak: () => undefined, llm: null };
    const base = liveDeps(root, "SILENCE-WATCH", db, { parentOf: () => "OP" });
    const body = createBody({ stateRoot: root, card }, { ...base, readers: (_now, addrs) => new Map(addrs.map(a => [a, true])), stalled: () => [], mainRed: () => null, releasePhase: () => null, ring: () => true, post: () => null, ledgerAnswer: () => null });
    const post = MsgStore.prototype.post; let failures = 0; let failing = true;
    MsgStore.prototype.post = function (this: MsgStore, ...args: any[]): any {
      if (failing && args[0].from === "MSG-SLA") { failures++; throw new Error("delivery unavailable"); }
      return (post as any).apply(this, args);
    } as typeof MsgStore.prototype.post;
    try {
      const tick = (minute: number) => tickAgent(card, body, ports, new Date(Date.parse("2026-12-20T01:00:00Z") + minute * 60000), { graph: GRAPH_BODY_TICK, ...(card.policies ? { policies: card.policies } : {}) });
      const reports = []; for (let i = 0; i < 3; i++) reports.push(await tick(i * 5));
      const fresh = add("fresh"); failing = false; reports.push(await tick(15));
      const rows = store.db.query("SELECT message_id, alert_id FROM msg_sla_alerts ORDER BY message_id").all() as { message_id: number; alert_id: number }[];
      if (failures !== 3 || rows.length !== 2 || rows[0]?.message_id !== first || rows[1]?.message_id !== fresh || rows.some(row => !store.getMessage(row.alert_id)))
        return { ok: false, diff: JSON.stringify({ failures, first, fresh, rows, reports }) };
      return { ok: true };
    } finally { MsgStore.prototype.post = post; store.close(); }
  },
};

const scenes = [archive, retry, held, retired, rx];
export const simWorldScenarios: readonly SimWorldScenario[] = [...scenes, {
  id: "S58-007-SCENES", title: "Repaired finding scenes",
  async run(ctx: SimWorldScenarioContext) {
    for (const scene of scenes) { const result = await scene.run(ctx); if (!result.ok) return { ok: false, diff: `${scene.id}: ${result.diff}` }; }
    return { ok: true };
  },
}];
