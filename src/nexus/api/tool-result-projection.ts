// CHAIN-CUT-META-API — PWA / dashboard projections of a tool result, moved verbatim out of meta-api.ts so
// acp/server.ts stops importing the router (acp/server <-> meta-api was a two-way edge).

export const PWA_TOOL_RESULT_MAX_BYTES = 64 * 1024;

export type ToolResultMeta = {
  id: string;
  name: string;
  ok: boolean;
  summary?: string;
  result?: unknown;
};

type PwaToolResultMeta = Omit<ToolResultMeta, 'result'> & {
  result?: unknown;
  resultOmittedReason?: 'too_large' | 'unserializable';
};

/** Preserve raw tool results for the PWA only when their JSON wire value is safe. */
export function projectPwaToolResult(info: ToolResultMeta): PwaToolResultMeta {
  const { result, ...meta } = info;
  if (result === undefined) return meta;
  try {
    const serialized = JSON.stringify(result);
    if (serialized === undefined) return { ...meta, resultOmittedReason: 'unserializable' };
    if (Buffer.byteLength(serialized, 'utf8') > PWA_TOOL_RESULT_MAX_BYTES) {
      return { ...meta, resultOmittedReason: 'too_large' };
    }
    return { ...meta, result: JSON.parse(serialized) };
  } catch {
    return { ...meta, resultOmittedReason: 'unserializable' };
  }
}

export function projectDashboardToolResult(info: ToolResultMeta): {
  sessionUpdate: 'tool_call_update';
  toolCallId: string;
  status: 'completed' | 'failed';
  title?: string;
} {
  return {
    sessionUpdate: 'tool_call_update',
    toolCallId: info.id,
    status: info.ok ? 'completed' : 'failed',
    ...(info.summary ? { title: info.summary } : {}),
  };
}
