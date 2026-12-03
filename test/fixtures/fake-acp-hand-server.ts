// Fake ACP hand server — literal NDJSON frames shaped after a real `agy acp`
// 1.5.20 capture (2026-12-01 smoke). Only the JSON-RPC id is substituted.
// Scenario = ACP_HAND_SEED (1..5):
//   1 normal turn · 2 permission (destructive denied, safe allowed) ·
//   3 quota error · 4 crash mid-turn · 5 auth required at session/new.
const seed = process.env.ACP_HAND_SEED ?? '1';
const SID = 'fake-agy-session-1';
const out = (line: string): void => { process.stdout.write(`${line}\n`); };
const upd = (update: string): void => out(`{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"${SID}","update":${update}}}`);

const waiting = new Map<string, (result: unknown) => void>();
const ask = (id: string, frame: string): Promise<unknown> => new Promise((resolve) => { waiting.set(id, resolve); out(frame); });

async function prompt(id: number): Promise<void> {
  upd('{"sessionUpdate":"available_commands_update","availableCommands":[{"name":"goal","description":"Run until the specified goal is completely finished."}]}');
  upd('{"sessionUpdate":"usage_update","used":0,"size":1048576}');
  if (seed === '8') {
    out(`{"jsonrpc":"2.0","result":{"extension":true},"id":${id}}`);
    return;
  }
  if (seed === '6') {
    upd('{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"extension ok","unknownContent":true},"unknownUpdate":true}');
    out(`{"jsonrpc":"2.0","result":{"stopReason":"end_turn","unknownResult":{"version":2}},"id":${id}}`);
    return;
  }
  if (seed === '1') {
    upd('{"sessionUpdate":"agent_thought_chunk","content":{"type":"text","text":"Reading the target file."}}');
    upd('{"sessionUpdate":"usage_update","used":25980,"size":1048576}');
    upd('{"sessionUpdate":"tool_call","toolCallId":"call_1","name":"read_file","status":"in_progress","kind":"read","title":"File README.md","rawInput":{"Path":"README.md","StartLine":1,"EndLine":5}}');
    upd('{"sessionUpdate":"tool_call_update","toolCallId":"call_1","name":"read_file","status":"completed","kind":"read","title":"File README.md"}');
    upd('{"sessionUpdate":"plan","entries":[{"content":"read","priority":"medium","status":"completed"}]}');
    upd('{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"README 첫 줄은 "}}');
    upd('{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"브랜드 마크 이미지입니다."}}');
    upd('{"sessionUpdate":"usage_update","used":26321,"size":1048576}');
    out(`{"jsonrpc":"2.0","result":{"stopReason":"end_turn","usage":{"inputTokens":28224,"outputTokens":328,"cachedReadTokens":23749,"cachedWriteTokens":0,"thoughtTokens":206,"totalTokens":52301}},"id":${id}}`);
    return;
  }
  if (seed === '2') {
    const denied = await ask('perm-1', `{"jsonrpc":"2.0","id":"perm-1","method":"session/request_permission","params":{"sessionId":"${SID}","toolCall":{"toolCallId":"call_rm","title":"Run command","kind":"execute","rawInput":{"CommandLine":"rm -rf build"}},"options":[{"optionId":"allow","name":"Allow","kind":"allow_once"},{"optionId":"reject","name":"Reject","kind":"reject_once"}]}}`);
    const allowed = await ask('perm-2', `{"jsonrpc":"2.0","id":"perm-2","method":"session/request_permission","params":{"sessionId":"${SID}","toolCall":{"toolCallId":"call_git","title":"Run command","kind":"execute","rawInput":{"CommandLine":"git status --short"}},"options":[{"optionId":"allow","name":"Allow","kind":"allow_once"},{"optionId":"reject","name":"Reject","kind":"reject_once"}]}}`);
    const pick = (r: unknown): string => JSON.stringify((r as { outcome?: unknown }).outcome ?? null);
    upd(`{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":${JSON.stringify(`rm=${pick(denied)} git=${pick(allowed)}`)}}}`);
    out(`{"jsonrpc":"2.0","result":{"stopReason":"end_turn"},"id":${id}}`);
    return;
  }
  if (seed === '3') {
    out(`{"jsonrpc":"2.0","error":{"code":-32603,"message":"RESOURCE_EXHAUSTED: You have exhausted your capacity on this model. Your quota will reset after 30s."},"id":${id}}`);
    return;
  }
  if (seed === '4') {
    upd('{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"partial"}}');
    setTimeout(() => process.exit(3), 20);
  }
}

let buffer = '';
process.stdin.on('data', (chunk: Buffer) => {
  buffer += chunk.toString('utf8');
  let index = buffer.indexOf('\n');
  while (index >= 0) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    index = buffer.indexOf('\n');
    if (!line) continue;
    const message = JSON.parse(line) as { id?: number | string; method?: string; result?: unknown };
    if (message.method === undefined && typeof message.id === 'string' && waiting.has(message.id)) {
      const resolve = waiting.get(message.id)!;
      waiting.delete(message.id);
      resolve(message.result);
      continue;
    }
    if (message.method === 'initialize') {
      out(`{"jsonrpc":"2.0","result":{"protocolVersion":${seed === '9' ? 3 : 1},"agentCapabilities":{"loadSession":true,"promptCapabilities":{"image":true,"audio":false,"embeddedContext":true}},"agentInfo":{"name":"Antigravity ACP Server","version":"1.5.20"},"authMethods":[{"id":"oauth-personal","name":"Log in with Google"}]},"id":${message.id}}`);
    } else if (message.method === 'session/new') {
      if (seed === '5') out(`{"jsonrpc":"2.0","error":{"code":-32000,"message":"Authentication required"},"id":${message.id}}`);
      else if (seed === '7') out(`{"jsonrpc":"2.0","result":{"unknown":true},"id":${message.id}}`);
      else out(`{"jsonrpc":"2.0","result":{"sessionId":"${SID}","models":{"availableModels":[{"modelId":"gemini-3.8-flash-low","name":"Gemini 3.8 Flash (Low)"}],"currentModelId":"gemini-3.8-flash-low"}},"id":${message.id}}`);
    } else if (message.method === 'session/prompt') {
      void prompt(Number(message.id));
    } else if (message.method === 'session/cancel') {
      // notification — nothing to answer
    }
  }
});
process.stdin.on('end', () => process.exit(0));

export {};
