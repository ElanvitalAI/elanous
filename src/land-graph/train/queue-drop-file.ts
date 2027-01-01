/** The drop file of one queue file (beside it, like `<queue>.handoff.json`). */
export function queueDropFile(queueFile: string): string { return `${queueFile}.drops.jsonl`; }
