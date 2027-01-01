import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { shellQuote } from '../task-agent/shell-quote.js';

export function loadGrokCliPolicy() {
  const p = parse(readFileSync(new URL('../../graphs/policies/grok-cli.yaml', import.meta.url), 'utf8'));
  if (!/^https:\/\/[a-z0-9.-]+$/.test(p.issuer) || !/^[a-f0-9-]{36}$/.test(p.client_id)
    || !/^\d+\.\d+\.\d+$/.test(p.minimum_version) || !Array.isArray(p.probe_args)
    || p.probe_args.length !== 2 || p.probe_args[0] !== '--single' || typeof p.probe_args[1] !== 'string'
    || !Number.isFinite(p.probe_timeout_ms) || !Array.isArray(p.probe_timeout_bounds_ms)
    || p.probe_timeout_bounds_ms.length !== 2 || !p.probe_timeout_bounds_ms.every((n: unknown) => Number.isSafeInteger(n) && Number(n) > 0)
    || p.probe_timeout_bounds_ms[0] > p.probe_timeout_bounds_ms[1]) throw Error('Invalid Grok CLI policy');
  return { authKey: `${p.issuer}::${p.client_id}`, minimumVersion: String(p.minimum_version),
    probeArgs: p.probe_args as string[], timeoutMs: Math.max(p.probe_timeout_bounds_ms[0], Math.min(p.probe_timeout_bounds_ms[1], p.probe_timeout_ms)) as number };
}

/** `grok 1.0.122 (6601fc1d2a9d)` · `grok 1.0.104 (c886b8920efa) [stable]`: the build and channel behind the number are not read. */
export function grokVersionReady(output: string, floor: string): boolean {
  const v = output.trim().match(/^(?:grok(?: build)?\s+)?v?(\d+)\.(\d+)\.(\d+)(?:\s+\([0-9a-z]+\))?(?:\s+\[[a-z]+\])?$/i);
  if (!v) return false;
  const actual = v.slice(1).map(Number), required = floor.split('.').map(Number);
  for (let i = 0; i < required.length; i++) if (actual[i] !== required[i]) return actual[i]! > required[i]!;
  return true;
}

// Serialized into the existing SSH readiness command. Raw CLI output never leaves the worker.
export function grokLoginProbe(): string {
  const p = loadGrokCliPolicy();
  const code = `
const fs=require("node:fs"), os=require("node:os"), path=require("node:path"), cp=require("node:child_process"), p=${JSON.stringify(p)};
const emit=v=>{ console.log("brain_login="+v); console.log("brain_auth="+(v==="ok"?"ok":"missing")); };
const hasKey=v=>typeof v==="string"&&v.trim().length>0;
const env={...process.env};
for(const k of ["XAI_API_KEY","GROK_API_KEY","GROK_CODE_XAI_API_KEY"]) delete env[k];
const run=args=>cp.spawnSync("grok",args,{env,encoding:"utf8",timeout:p.timeoutMs,maxBuffer:65536,stdio:["ignore","pipe","pipe"]});
const version=run(["--version"]);
if(version.status!==0 || !(${grokVersionReady.toString()})(version.stdout,p.minimumVersion)) emit("grok-upgrade-required");
else {
  const home=env.HOME||os.homedir();
  let auth; try { auth=JSON.parse(fs.readFileSync(path.join(home,".grok","auth.json"),"utf8")); } catch {}
  if(!hasKey(auth?.[p.authKey]?.key)) emit(hasKey(auth?.["https://auth.x.ai::hq-mirror"]?.key)?"grok-auth-key-mismatch":"grok-not-signed-in");
  else {
    const r=run(p.probeArgs), text=(r.stdout||"")+"\\n"+(r.stderr||"");
    emit(/not signed in|authentication required/i.test(text)?"grok-not-signed-in":r.error?.code==="ETIMEDOUT"?"grok-probe-timeout":r.status===0 && r.stdout.trim()?"ok":"grok-signed-in-call-failed");
  }
}`;
  return `node -e ${shellQuote(code)} 2>/dev/null`;
}
