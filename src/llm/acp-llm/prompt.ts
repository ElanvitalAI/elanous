// ACP-NATIVE-LLM — LLMMessage[] + LLMOpts → one ACP session prompt, and back.
//
// An ACP agent takes one prompt per turn in a fresh session, so the mapping is:
//   leading system messages → the session system prompt (backend-declared `_meta` path)
//   per-turn system context → inline, right before the turn's user message (DIRECTOR-BRAIN-PARITY: the same place
//                             the Codex Responses serializer puts it — `cacheVolatile` notes and notes after the
//                             conversation started never fold into the session prompt, and a continued session
//                             still receives them)
//   one user message       → the prompt text as is
//   longer history         → a transcript block, then the last user message
//   images on the last user message → ACP image blocks (when the peer takes images)
// Tool calling is emulated: the declared tools become a JSON reply contract, the
// reply is parsed back into `tool_call` events. The graph above sees the same
// events an API provider emits.
import type { ContentBlock, LLMMessage, LLMOpts, ToolChoice } from '../../llm/types.js';
import type { LLMToolSpec } from '../tool-spec.js';

export interface AcpPromptBlockText { type: 'text'; text: string }
export interface AcpPromptBlockImage { type: 'image'; mimeType: string; data: string }
export interface AcpPromptBlockAudio { type: 'audio'; mimeType: string; data: string }
/** ACP embedded resource (needs `promptCapabilities.embeddedContext`) — media the peer takes no dedicated block for. */
export interface AcpPromptBlockResource { type: 'resource'; resource: { uri: string; mimeType: string; blob: string } }
export type AcpPromptBlock = AcpPromptBlockText | AcpPromptBlockImage | AcpPromptBlockAudio | AcpPromptBlockResource;

/** What the peer takes besides text (from its `initialize` promptCapabilities). */
export interface PeerPromptCaps { image?: boolean; audio?: boolean; embeddedContext?: boolean }

export interface MapMode {
  /** The caller's tools are served over MCP: no JSON reply contract for them. */
  nativeTools?: boolean;
  /** The session already holds the conversation up to this many non-system messages: send only the rest. */
  tailFrom?: number;
  /** DIRECTOR-BRAIN-PARITY — false = legacy: every system message folds into the session system prompt, and a
   *  continued session (tailFrom) drops them. Default true (per-turn context rides inline before the user turn). */
  inlineTurnContext?: boolean;
}

/** DIRECTOR-BRAIN-PARITY — the tag the per-turn context rides in (one block, same bytes on every ACP backend). */
export const ACP_TURN_CONTEXT_OPEN = '<turn-context>';
export const ACP_TURN_CONTEXT_CLOSE = '</turn-context>';

/** Leading, non-volatile system messages = the session system prompt; every other system message is per-turn context. */
export function splitSystemMessages(messages: readonly LLMMessage[]): { stable: LLMMessage[]; inline: Set<LLMMessage> } {
  const stable: LLMMessage[] = [];
  const inline = new Set<LLMMessage>();
  let started = false;
  for (const m of messages) {
    if (m.role !== 'system') { started = true; continue; }
    if (started || m.cacheVolatile) inline.add(m); else stable.push(m);
  }
  return { stable, inline };
}

export interface MappedAcpPrompt {
  system: string;
  blocks: AcpPromptBlock[];
  /** Reply contract the answer must meet (tools · JSON schema); null = free text. */
  contract: ReplyContract | null;
  /** Native tools with toolChoice required/forced: the reply must call this (any = `*`). */
  mustCall: string | null;
  /** Media parts carried as ACP blocks, by kind (observability). */
  media: { image: number; audio: number; resource: number; dropped: number };
}

export type ReplyContract =
  | { kind: 'tools'; tools: LLMToolSpec[]; choice: ToolChoice }
  | { kind: 'json'; name: string; schema: Record<string, unknown> };

type MediaSink = (kind: 'image' | 'audio' | 'video', mediaType: string, base64: string) => string;

/** Text for one block; media parts are handed to `media` (which returns the reference written in their place). */
function blockText(block: ContentBlock, media?: MediaSink): string {
  switch (block.type) {
    case 'text': return block.text;
    case 'image': return media ? media('image', block.mediaType, block.base64) : '[image]';
    case 'audio': return media ? media('audio', block.mediaType, block.base64) : '[audio]';
    case 'video': return media ? media('video', block.mediaType, block.base64) : '[video]';
    case 'tool_use': return `[assistant called tool ${block.name} id=${block.id} with ${JSON.stringify(block.input)}]`;
    case 'tool_result': {
      const body = typeof block.content === 'string' ? block.content
        : block.content.map((c) => (c.type === 'text' ? c.text : media ? media('image', c.mediaType, c.base64) : '[image]')).join('\n');
      return `[result of tool call id=${block.tool_use_id}${block.isError ? ' (error)' : ''}]\n${body}`;
    }
  }
}

function messageText(message: LLMMessage, media?: MediaSink): string {
  return typeof message.content === 'string' ? message.content : message.content.map((b) => blockText(b, media)).join('\n');
}

function contractFor(opts: LLMOpts): ReplyContract | null {
  const tools = opts.tools?.length ? opts.tools : undefined;
  if (tools && opts.toolChoice !== 'none') return { kind: 'tools', tools, choice: opts.toolChoice ?? 'auto' };
  if (opts.responseFormat?.type === 'json_schema') {
    return { kind: 'json', name: opts.responseFormat.json_schema.name, schema: opts.responseFormat.json_schema.schema };
  }
  return null;
}

export function contractInstruction(contract: ReplyContract): string {
  if (contract.kind === 'json') {
    return [
      `Reply with one JSON value named "${contract.name}" that matches this JSON Schema, and nothing else (no prose, no code fence):`,
      JSON.stringify(contract.schema),
    ].join('\n');
  }
  const forced = typeof contract.choice === 'object' ? contract.choice.name : null;
  const lines = [
    'You can request these functions. They are run by the caller, not by you:',
    ...contract.tools.map((t) => `- ${t.name}: ${t.description.replace(/\s+/g, ' ').trim()}\n  parameters (JSON Schema): ${JSON.stringify(t.parameters)}`),
    '',
    'Reply with exactly one JSON object and nothing else (no prose, no code fence), in one of these two forms:',
    '{"type":"tool_calls","calls":[{"name":"<function name>","arguments":{...}}]}',
    '{"type":"final","text":"<your answer to the user>"}',
  ];
  if (contract.choice === 'required') lines.push('You must use the "tool_calls" form in this reply.');
  if (forced) lines.push(`You must use the "tool_calls" form and call "${forced}".`);
  lines.push('Use "final" once the tool results you already have are enough to answer.');
  return lines.join('\n');
}

function mustCallFor(opts: LLMOpts): string | null {
  if (!opts.tools?.length) return null;
  if (opts.toolChoice === 'required') return '*';
  return typeof opts.toolChoice === 'object' ? opts.toolChoice.name : null;
}

/** The session system prompt of a call: its leading, non-volatile system messages (all of them with `inlineTurnContext: false`). */
export function acpSessionSystem(messages: readonly LLMMessage[], mode: Pick<MapMode, 'inlineTurnContext'> = {}): string {
  const stable = mode.inlineTurnContext === false ? messages.filter((m) => m.role === 'system') : splitSystemMessages(messages).stable;
  return stable.map((m) => messageText(m)).filter(Boolean).join('\n\n');
}

/** LLMMessage[] → one ACP prompt. Media on any user turn (and tool-result images) ride as ACP blocks the peer
 *  takes — image · audio · else an embedded resource — and are referenced in the text as `[image #n]`. */
export function mapMessagesToAcpPrompt(messages: readonly LLMMessage[], opts: LLMOpts = {}, peer: boolean | PeerPromptCaps = false, mode: MapMode = {}): MappedAcpPrompt {
  const caps: PeerPromptCaps = typeof peer === 'boolean' ? { image: peer } : peer;
  const media = { image: 0, audio: 0, resource: 0, dropped: 0 };
  const extra: AcpPromptBlock[] = [];
  let n = 0;
  const sink: MediaSink = (kind, mediaType, base64) => {
    n++;
    if (kind === 'image' && caps.image) { extra.push({ type: 'image', mimeType: mediaType, data: base64 }); media.image++; return `[image #${n}]`; }
    if (kind === 'audio' && caps.audio) { extra.push({ type: 'audio', mimeType: mediaType, data: base64 }); media.audio++; return `[audio #${n}]`; }
    if (caps.embeddedContext) {
      extra.push({ type: 'resource', resource: { uri: `elanous://attachment/${n}`, mimeType: mediaType, blob: base64 } });
      media.resource++;
      return `[${kind} #${n}: attachment elanous://attachment/${n}]`;
    }
    media.dropped++;
    return `[${kind} #${n} not sent: this model takes no ${kind}]`;
  };
  const inlineMode = mode.inlineTurnContext !== false;
  const split = inlineMode ? splitSystemMessages(messages) : { stable: messages.filter((m) => m.role === 'system'), inline: new Set<LLMMessage>() };
  const system = acpSessionSystem(messages, mode);
  // Non-system messages, each with the per-turn context notes that came right before it (and any trailing ones).
  const all: LLMMessage[] = [];
  const contextBefore = new Map<LLMMessage, string[]>();
  let pendingContext: string[] = [];
  let nonSystemSeen = 0;
  for (const m of messages) {
    if (m.role === 'system') {
      if (!split.inline.has(m)) continue;
      const text = messageText(m).trim();
      // A continued session already holds the notes sent before its tail.
      if (text && (mode.tailFrom === undefined || nonSystemSeen >= mode.tailFrom)) pendingContext.push(text);
      continue;
    }
    if (pendingContext.length) { contextBefore.set(m, pendingContext); pendingContext = []; }
    all.push(m);
    nonSystemSeen++;
  }
  const trailingContext = pendingContext;
  const withContext = (m: LLMMessage, body: string): string => {
    const ctx = contextBefore.get(m);
    return ctx?.length ? `${ACP_TURN_CONTEXT_OPEN}\n${ctx.join('\n\n')}\n${ACP_TURN_CONTEXT_CLOSE}\n\n${body}` : body;
  };
  const turns = mode.tailFrom !== undefined ? all.slice(mode.tailFrom) : all;
  const parts: string[] = [];
  if (mode.tailFrom !== undefined) {
    // The session already holds everything before: only the new user turn(s), each with its turn context.
    parts.push(turns.map((m) => withContext(m, messageText(m, sink))).join('\n\n'));
  } else {
    let lastUser = -1;
    for (let i = turns.length - 1; i >= 0; i--) if (turns[i]!.role === 'user') { lastUser = i; break; }
    const before = lastUser >= 0 ? turns.slice(0, lastUser) : turns;
    const after = lastUser >= 0 ? turns.slice(lastUser + 1) : [];
    const last = lastUser >= 0 ? turns[lastUser]! : undefined;
    // With assistant turns after the last user message (tool loop), the whole
    // conversation is history and the answer continues from the end.
    const continuing = after.length > 0;
    const transcript = continuing ? [...before, last!, ...after] : before;
    if (transcript.length) {
      parts.push('<conversation>');
      // Media of earlier turns is kept: the model sees every image of the conversation, not only the last one.
      for (const m of transcript) {
        const ctx = contextBefore.get(m);
        if (ctx?.length) parts.push(`[context]\n${ctx.join('\n\n')}`);
        parts.push(`[${m.role}]\n${messageText(m, m.role === 'assistant' ? undefined : sink)}`);
      }
      parts.push('</conversation>');
    }
    if (last && !continuing) parts.push(withContext(last, transcript.length ? `[user]\n${messageText(last, sink)}` : messageText(last, sink)));
    // Context after the last message (e.g. [user, volatile system]) is kept on every path — never dropped.
    if (trailingContext.length) parts.push(`${ACP_TURN_CONTEXT_OPEN}\n${trailingContext.join('\n\n')}\n${ACP_TURN_CONTEXT_CLOSE}`);
    if (continuing) parts.push('Continue as the assistant from the end of the conversation above.');
  }
  if (mode.tailFrom !== undefined && trailingContext.length) parts.push(`${ACP_TURN_CONTEXT_OPEN}\n${trailingContext.join('\n\n')}\n${ACP_TURN_CONTEXT_CLOSE}`);
  const mustCall = mode.nativeTools ? mustCallFor(opts) : null;
  // Native tools: the vendor's own tool use replaces the tools contract; a JSON schema still needs one.
  const contract = mode.nativeTools ? contractFor({ ...opts, tools: [] }) : contractFor(opts);
  if (contract) parts.push('', contractInstruction(contract));
  if (mustCall) parts.push('', mustCall === '*' ? 'Call one of your tools in this reply.' : `Call the "${mustCall}" tool in this reply.`);
  const blocks: AcpPromptBlock[] = [{ type: 'text', text: parts.join('\n') }, ...extra];
  return { system, blocks, contract, mustCall, media };
}

/** First balanced top-level JSON object/array in a reply (tolerates a code fence or a stray sentence around it). */
export function extractJson(text: string): unknown {
  const trimmed = text.trim();
  try { return JSON.parse(trimmed); } catch { /* fall through */ }
  const start = trimmed.search(/[{[]/);
  if (start < 0) throw new Error('no JSON value in the reply');
  const open = trimmed[start]!;
  const close = open === '{' ? '}' : ']';
  let depth = 0; let inString = false; let escaped = false;
  for (let i = start; i < trimmed.length; i++) {
    const ch = trimmed[i]!;
    if (inString) { if (escaped) escaped = false; else if (ch === '\\') escaped = true; else if (ch === '"') inString = false; continue; }
    if (ch === '"') inString = true;
    else if (ch === open) depth++;
    else if (ch === close && --depth === 0) return JSON.parse(trimmed.slice(start, i + 1));
  }
  throw new Error('unterminated JSON value in the reply');
}

export type ParsedReply =
  | { kind: 'text'; text: string }
  | { kind: 'tool_calls'; calls: Array<{ name: string; args: Record<string, unknown> }> };

function missingRequired(schema: Record<string, unknown>, value: Record<string, unknown>): string[] {
  const required = Array.isArray(schema.required) ? schema.required.filter((k): k is string => typeof k === 'string') : [];
  return required.filter((k) => !(k in value));
}

/** Reply text → final text or tool calls, checked against the contract. Throws with a reason the re-ask quotes back. */
export function parseContractReply(contract: ReplyContract, text: string): ParsedReply {
  const value = extractJson(text);
  if (contract.kind === 'json') {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const missing = missingRequired(contract.schema, value as Record<string, unknown>);
      if (missing.length) throw new Error(`missing required field(s): ${missing.join(', ')}`);
    }
    return { kind: 'text', text: JSON.stringify(value) };
  }
  const obj = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  if (!obj) throw new Error('the reply must be one JSON object');
  const mustCall = contract.choice === 'required' || typeof contract.choice === 'object';
  if (obj.type === 'final') {
    if (mustCall) throw new Error('this reply must use the "tool_calls" form');
    if (typeof obj.text !== 'string') throw new Error('"final" needs a string "text"');
    return { kind: 'text', text: obj.text };
  }
  if (obj.type !== 'tool_calls' || !Array.isArray(obj.calls) || obj.calls.length === 0) {
    throw new Error('"type" must be "tool_calls" (with a non-empty "calls" list) or "final"');
  }
  const byName = new Map(contract.tools.map((t) => [t.name, t]));
  const calls = obj.calls.map((raw, i) => {
    const call = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
    const name = typeof call.name === 'string' ? call.name : '';
    const tool = byName.get(name);
    if (!tool) throw new Error(`calls[${i}].name "${name}" is not one of: ${[...byName.keys()].join(', ')}`);
    const args = call.arguments && typeof call.arguments === 'object' && !Array.isArray(call.arguments) ? call.arguments as Record<string, unknown> : null;
    if (!args) throw new Error(`calls[${i}].arguments must be a JSON object`);
    const missing = missingRequired(tool.parameters, args);
    if (missing.length) throw new Error(`calls[${i}] (${name}) is missing required argument(s): ${missing.join(', ')}`);
    return { name, args };
  });
  if (typeof contract.choice === 'object' && !calls.some((c) => c.name === (contract.choice as { name: string }).name)) {
    throw new Error(`this reply must call "${contract.choice.name}"`);
  }
  return { kind: 'tool_calls', calls };
}

export function reaskText(reason: string): string {
  return `Your previous reply could not be used: ${reason}. Reply again with only the JSON described before.`;
}
