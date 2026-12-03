export interface HerdrTabPane {
  paneId: string;
  agentStatus: string;
  seat?: string;
  terminalTitle?: string;
  cwd?: string;
  contextPercent?: number;
}
function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
export function parseHerdrPaneList(raw: string): HerdrTabPane[] {
  const root = object(JSON.parse(raw));
  const result = object(root?.result);
  const snapshot = object(result?.session_snapshot);
  const panes = result?.panes ?? snapshot?.panes;
  if (!Array.isArray(panes)) throw new Error("Herdr pane list missing result.panes");
  return panes.map((value, index) => {
    const pane = object(value);
    const paneId = pane?.pane_id;
    if (typeof paneId !== "string" || !paneId.trim()) throw new Error("Herdr pane list has invalid pane_id at index " + index);
    const status = typeof pane?.agent_status === "string" ? pane.agent_status : "unknown";
    const title = typeof pane?.terminal_title_stripped === "string" ? pane.terminal_title_stripped
      : typeof pane?.terminal_title === "string" ? pane.terminal_title : undefined;
    const context = pane?.context_percent ?? pane?.contextPercent;
    if (context !== undefined && (typeof context !== "number" || !Number.isFinite(context) || context < 0 || context > 100)) {
      throw new Error("Herdr pane list has invalid context percent at index " + index);
    }
    return {
      paneId, agentStatus: status,
      ...(typeof pane?.seat === "string" ? { seat: pane.seat } : {}),
      ...(title ? { terminalTitle: title } : {}),
      ...(typeof pane?.cwd === "string" ? { cwd: pane.cwd } : {}),
      ...(typeof context === "number" ? { contextPercent: context } : {}),
    };
  });
}
export function parsePaneSeatMap(text: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const match = /^([A-Za-z][A-Za-z0-9_-]*)\s+(w[A-Za-z0-9_-]+:p[A-Za-z0-9_-]+)(?:\s+#.*)?$/.exec(trimmed);
    if (!match) throw new Error(`invalid seat pane map row: ${trimmed}`);
    const [, seat, paneId] = match;
    if (result[paneId!] && result[paneId!] !== seat) throw new Error(`conflicting seat map for ${paneId}`);
    result[paneId!] = seat!;
  }
  return result;
}
export function parseHumanPaneIds(text: string): Set<string> {
  const ids = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const paneId = trimmed.split(/\s+/, 1)[0];
    if (!paneId || !/^w[A-Za-z0-9_-]+:p[A-Za-z0-9_-]+$/.test(paneId)) {
      throw new Error(`invalid human pane id: ${paneId ?? "missing"}`);
    }
    ids.add(paneId);
  }
  return ids;
}
export function parseWorkedAt(screenText: string, now: Date): Date | undefined {
  const line = screenText.split(/\r?\n/).reverse().find(value => /Worked for/i.test(value));
  if (!line) return undefined;
  const match = /Worked for\s*(?:•\s*)?(\d{1,2}):(\d{2})\s*(AM|PM)/i.exec(line);
  if (!match) return undefined;
  let hour = Number(match[1]), minute = Number(match[2]);
  if (hour < 1 || hour > 12 || minute > 59) return undefined;
  hour = hour % 12 + (match[3]!.toUpperCase() === "PM" ? 12 : 0);
  const value = new Date(now);
  value.setHours(hour, minute, 0, 0);
  if (value.getTime() > now.getTime() + 60_000) value.setDate(value.getDate() - 1);
  return value;
}
export function parseContextPercent(text: string): number | undefined {
  const patterns = [
    /context(?:\s+window)?(?:\s+(?:used|usage))?\s*[:=]?\s*([+-]?\d+(?:\.\d+)?)\s*%/gi,
    /(?<![\d.])([+-]?\d+(?:\.\d+)?)\s*%\s*(?:context|ctx)\b/gi,
  ];
  const matches = patterns.flatMap(pattern => [...text.matchAll(pattern)]);
  const latest = matches.sort((a, b) => (b.index ?? -1) - (a.index ?? -1))[0];
  if (!latest) return undefined;
  const value = Number(latest[1]);
  return Number.isFinite(value) && value >= 0 && value <= 100 ? value : undefined;
}
export function hasScreenContextReading(text: string): boolean {
  return /\bcontext\b[^\n%]*%|\b\d+(?:\.\d+)?\s*%\s*(?:context|ctx)\b/i.test(text);
}
