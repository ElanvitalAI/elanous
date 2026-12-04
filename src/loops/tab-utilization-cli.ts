import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { elanousStateRoot } from "../autopilot/state-paths.js";
import { openMsgStoreReadOnly } from "../msg/msg-store.js";
import { acquireLockAsync } from "../storage/file-lock.js";
import { boardVersion } from "../release-loop/board-version.js";
import { parseState, runTabUtilizationCycle } from "./tab-utilization-runner.js";
import { tabUtilizationPolicy, type PendingTabAssignment, type TabCandidateCell, type TabUtilizationState } from "./tab-utilization.js";

const execFileAsync = promisify(execFile);
const MAX_BUFFER = tabUtilizationPolicy.max_buffer_bytes;
const timeout = 30_000;
async function command(file: string, args: string[], env: NodeJS.ProcessEnv = process.env): Promise<string> {
  const result = await execFileAsync(file, args, { env, timeout, maxBuffer: MAX_BUFFER });
  return result.stdout;
}
function jsonObject(raw: string): Record<string, unknown> {
  const value: unknown = JSON.parse(raw);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("expected JSON object");
  return value as Record<string, unknown>;
}
function messageId(value: unknown): string {
  const text = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : value;
  if (typeof text !== "string" || !/^[1-9]\d*$/.test(text) || !Number.isSafeInteger(Number(text))) {
    throw new Error("invalid positive message id");
  }
  return text;
}
export function parseMessages(raw: string): Array<{ id: string }> {
  const parsed: unknown = JSON.parse(raw);
  const value = Array.isArray(parsed) ? undefined : jsonObject(raw);
  const rows = Array.isArray(parsed) ? parsed : Array.isArray(value?.messages) ? value.messages : Array.isArray(value?.items) ? value.items : undefined;
  if (!rows) throw new Error("message list JSON missing messages array");
  return rows.map((row, index) => {
    const id = row && typeof row === "object" ? (row as Record<string, unknown>).id : undefined;
    try { return { id: messageId(id) }; }
    catch { throw new Error(`message list has invalid id at index ${index}`); }
  });
}
export function parseCells(raw: string): TabCandidateCell[] {
  const value = jsonObject(raw);
  if (!Array.isArray(value.items)) throw new Error("checklist JSON missing items array");
  return value.items.map((row, index) => {
    if (!row || typeof row !== "object" || Array.isArray(row)) throw new Error(`invalid checklist row at index ${index}`);
    const item = row as Record<string, unknown>;
    if (typeof item.id !== "string" || !item.id.trim() || typeof item.title !== "string" || !item.title.trim()
      || typeof item.status !== "string" || !["green", "yellow", "red", "done"].includes(item.status)
      || (item.priority !== undefined && (typeof item.priority !== "string" || !["P0", "P1", "P2"].includes(item.priority)))
      || (item.owner !== undefined && typeof item.owner !== "string")) {
      throw new Error(`invalid checklist row at index ${index}`);
    }
    if (item.status === "yellow" && (!item.priority || !(item.owner as string | undefined)?.trim())) {
      throw new Error(`yellow checklist row missing priority or owner at index ${index}`);
    }
    const evidence = typeof item.evidence === "string" ? item.evidence : "";
    const explicitUrl = typeof item.openPrUrl === "string" ? item.openPrUrl
      : typeof item.open_pr_url === "string" ? item.open_pr_url : undefined;
    const prUrl = /https:\/\/[^\s)]+\/pull\/\d+/.exec(evidence)?.[0];
    return { id: item.id, title: item.title, priority: typeof item.priority === "string" ? item.priority : "",
      status: item.status, owner: typeof item.owner === "string" ? item.owner : "",
      ...(explicitUrl || prUrl ? { openPrUrl: explicitUrl ?? prUrl } : {}) };
  });
}
function loadState(path: string): TabUtilizationState {
  try { return parseState(readFileSync(path, "utf8")); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return parseState(undefined);
    throw error;
  }
}
function persistState(path: string, state: TabUtilizationState): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify(state), { mode: 0o600 });
  renameSync(temporary, path);
}
export function hasExplicitStartReceipt(pending: PendingTabAssignment, replies: Array<{ from: string; body: string }>): boolean {
  return replies.some(reply => reply.from === pending.seat
    && reply.body.split(/\r?\n/).some(line => line.trim().startsWith(`START ${pending.cellId} `)
      || line.trim() === `START ${pending.cellId}`));
}
export async function withTabUtilizationLock<T>(statePath: string, task: (stillHeld: () => boolean) => Promise<T>): Promise<T> {
  mkdirSync(dirname(statePath), { recursive: true });
  const lock = await acquireLockAsync(`${statePath}.lock`, { breakDeadHolder: true });
  try { return await task(() => lock.stillHeld()); }
  finally { lock.release(); }
}
function readStartReceipt(pending: PendingTabAssignment): boolean {
  if (!pending.messageId) return false;
  const id = Number(pending.messageId);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error("invalid assignment message ID");
  const store = openMsgStoreReadOnly();
  try { return hasExplicitStartReceipt(pending, store.listReplies(id)); }
  finally { store.close(); }
}
function readSeatTool(path: string): { text: string; error?: string } {
  try { return { text: readFileSync(path, "utf8") }; }
  catch (error) { return { text: "", error: `${path}: ${error instanceof Error ? error.message : String(error)}` }; }
}
/** RELEASE-LINE-SINGLE-SOURCE: the board read (env override first) — the current working board, never a literal (was 0.3.11). */
export function tabUtilizationVersion(env: Readonly<Record<string, string | undefined>> = process.env): string {
  return env.ELANOUS_TAB_UTILIZATION_VERSION?.trim() || boardVersion();
}
export async function main(): Promise<void> {
  const statePath = join(elanousStateRoot(), "ops", "tab-utilization.json");
  const seatTools = join(homedir(), "elanous-hq", "seat-state", "OP", "tools");
  return withTabUtilizationLock(statePath, async stillHeld => {
  const state = loadState(statePath);
  const herdrEnv = { ...process.env, HERDR_ENV: "1" };
  const seatMap = readSeatTool(join(seatTools, "seat-panes.txt"));
  const humanMap = readSeatTool(join(seatTools, "human-panes.txt"));
  const result = await runTabUtilizationCycle({
    listPanes: () => command("herdr", ["pane", "list", "--json"], herdrEnv),
    readPane: paneId => command("herdr", ["pane", "read", paneId, "--json"], herdrEnv),
    unreadMessages: async seat => {
      const messages = parseMessages(await command("eln", ["msg", "list", "--to", seat, "--limit", "1000", "--json"]));
      if (messages.length === 1000) throw new Error(`inbox page saturated for ${seat}`);
      return messages;
    },
    hasStartReceipt: async pending => readStartReceipt(pending),
    listCells: async () => parseCells(await command("eln", ["release", "checklist", "list", "--version", tabUtilizationVersion(), "--json"])),
    postAssignment: async ({ seat, body }) => {
      if (!stillHeld()) throw new Error("tab utilization lock lost before post");
      const output = await command("eln", ["msg", "post", "--from", process.env.ELANOUS_TRACK ?? "MVP-B", "--to", seat,
        "--kind", "coord", "--body", body, "--reject-undeclared", "--json"]);
      const posted = jsonObject(output);
      return messageId(posted.id);
    },
    reportFailure: async (to, body) => {
      await command("eln", ["msg", "post", "--from", process.env.ELANOUS_TRACK ?? "MVP-B", "--to", to,
        "--kind", "report", "--body", body, "--reject-undeclared"]);
    },
    state, saveState: async value => {
      if (!stillHeld()) throw new Error("tab utilization lock lost before save");
      persistState(statePath, value);
    },
    seatPaneMapText: seatMap.text,
    humanPaneIdsText: humanMap.text,
    observationConfigError: [seatMap.error, humanMap.error].filter(Boolean).join("; ") || undefined,
    now: () => new Date(),
    log: (event, data) => console.log(JSON.stringify({ event, ...data })),
  });
  console.log(JSON.stringify(result));
  if (result.outcome === "failed") process.exitCode = 1;
  });
}
export async function startTabUtilizationCli(): Promise<void> {
  await main().catch(async error => {
  const reason = error instanceof Error ? error.message : String(error);
  try {
    await command("eln", ["msg", "post", "--from", process.env.ELANOUS_TRACK ?? "MVP-B", "--to", "OP",
      "--kind", "report", "--body", `TAB-UTILIZATION-LOOP startup failed: ${reason}`, "--reject-undeclared"]);
  } catch { /* no secondary failure can create an assignment */ }
  console.error(JSON.stringify({ outcome: "failed", reason }));
  process.exitCode = 1;
  });
}
