import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { parse } from 'yaml';
import { resolveSafe } from '../boot/daemon-tools/path-guard.js';
import { requestConfirmation } from '../hitl/confirm.js';
import { getSecretAsync } from '../nexus/config/secrets/index.js';
import type { ToolRuntime } from './types.js';

type Input = {
  type: 'string' | 'number' | 'array' | 'object';
  kind?: 'file' | 'positional' | 'flags';
  flag?: string;
  keys?: string[];
  values?: 'id';
  description?: string;
};
type Command = {
  command: string[];
  quote?: string[];
  creditFields?: string[];
  inputs?: Record<string, Input>;
  required?: string[];
  output?: Record<string, string[]>;
};
type Tool = Partial<Command> & {
  name: string;
  description: string;
  selector?: { name: string; default?: string };
  variants?: Record<string, Command>;
};
type Policy = {
  executable: string;
  secret: string;
  credentialsEnv: string;
  configEnv: string;
  workspaceEnv: string;
  fileExtensions: string[];
  env: Record<string, string>;
  timeoutMs: number;
  approvalAboveCredits: number;
};

type CliSession = (argv: string[]) => Promise<unknown>;
type CliDeps = {
  session<T>(policy: Policy, signal: AbortSignal | undefined, run: (cli: CliSession) => Promise<T>): Promise<T>;
  confirm: typeof requestConfirmation;
};

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function field(value: unknown, names: string[]): unknown {
  if (Array.isArray(value)) return names.includes('$item') && typeof value[0] === 'string' ? value[0] : field(value[0], names);
  if (record(value)) {
    for (const key of names) if (Object.hasOwn(value, key)) return value[key];
  }
}

function redact(value: unknown, secrets: readonly string[]): unknown {
  if (typeof value === 'string') {
    return secrets.reduce((result, secret) => result.replaceAll(secret, '[redacted]'), value);
  }
  if (Array.isArray(value)) return value.map(item => redact(item, secrets));
  if (record(value)) {
    return Object.fromEntries(Object.entries(value).flatMap(([key, item]) =>
      /token|password|credential|authorization|secret/i.test(key) || secrets.some(secret => key.includes(secret))
        ? [] : [[key, redact(item, secrets)]]));
  }
  return value;
}

async function withCliSession<T>(policy: Policy, signal: AbortSignal | undefined, run: (cli: CliSession) => Promise<T>): Promise<T> {
  const raw = await getSecretAsync(policy.secret);
  if (!raw) throw new Error('Connect the creative service in the secret store first.');
  let credentials: unknown;
  try { credentials = JSON.parse(raw); } catch { throw new Error('The creative service credentials are invalid.'); }
  if (!record(credentials) || typeof credentials.access_token !== 'string' || !credentials.access_token) {
    throw new Error('The creative service credentials are invalid.');
  }
  const { refresh_token, workspace_id, ...accessCredentials } = credentials;
  const secrets = [credentials.access_token, refresh_token].filter((value): value is string => typeof value === 'string' && !!value);
  signal?.throwIfAborted();
  const dir = await mkdtemp(join(tmpdir(), 'elanous-cli-'));
  try {
    const credentialsPath = join(dir, 'credentials.json');
    await writeFile(credentialsPath, JSON.stringify(accessCredentials), { mode: 0o600 });
    return await run(async argv => {
      const deadline = AbortSignal.timeout(policy.timeoutMs);
      const commandSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
      commandSignal.throwIfAborted();
      try {
        const child = Bun.spawn([policy.executable, ...argv], {
          env: {
            PATH: process.env.PATH,
            ...policy.env,
            ...(typeof workspace_id === 'string' ? { [policy.workspaceEnv]: workspace_id } : {}),
            [policy.credentialsEnv]: credentialsPath,
            [policy.configEnv]: join(dir, 'config.json'),
          },
          stdin: 'ignore',
          stderr: 'ignore',
          stdout: 'pipe',
          signal: commandSignal,
        });
        const [code, stdout] = await Promise.all([child.exited, new Response(child.stdout).text()]);
        commandSignal.throwIfAborted();
        if (code !== 0) throw new Error();
        return redact(JSON.parse(stdout), secrets);
      } catch {
        if (signal?.aborted) throw new Error('The creative request was cancelled.');
        if (deadline.aborted) throw new Error('The creative service timed out. Check recent jobs before retrying a submission.');
        throw new Error('The creative service could not complete the request. Check your connection and account.');
      }
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function scalar(value: unknown): value is string | number | boolean {
  return (typeof value === 'string' && !value.includes('\0') && !value.startsWith('@')) ||
    (typeof value === 'number' && Number.isFinite(value)) || typeof value === 'boolean';
}

function flag(name: string, value: unknown, id = false): string {
  if (!scalar(value) || (id && (typeof value !== 'string' ||
    !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value)))) {
    throw new Error('A creative tool argument has an invalid value. Upload local media first.');
  }
  return `--${name}=${value}`;
}

async function argumentsFor(command: Command, args: Record<string, unknown>, cwd: string, extensions: string[]): Promise<string[]> {
  const inputs = command.inputs ?? {};
  if (Object.keys(args).some(name => !Object.hasOwn(inputs, name)) ||
    command.required?.some(name => !Object.hasOwn(args, name))) {
    throw new Error('Provide the arguments for the selected creative action.');
  }
  const positional: string[] = [];
  const flags = new Map<string, string[]>();
  for (const [name, input] of Object.entries(inputs)) {
    if (!Object.hasOwn(args, name)) continue;
    const value = args[name];
    if (input.kind === 'flags') {
      if (!record(value)) throw new Error('Provide creative parameters as an object.');
      for (const [key, val] of Object.entries(value)) {
        const normalized = key.replaceAll('_', '-').toLowerCase();
        if (!/^[a-z][a-z0-9_-]*$/.test(key) || flags.has(normalized) ||
          (input.keys ? !input.keys.includes(key) :
            /wait|file|path|prompt|image|video|audio|media|reference|^json$|^help$|^no-color$/.test(normalized) &&
              !/^(image|video|audio)-(size|quality|duration|count|format|resolution)$/.test(normalized))) {
          throw new Error('Use model parameters for settings and the media field for uploaded references.');
        }
        flags.set(normalized, [flag(key, val, input.values === 'id')]);
      }
    } else if (input.kind === 'file') {
      try {
        if (typeof value !== 'string') throw new Error();
        const path = resolveSafe(value, cwd);
        if (!extensions.includes(extname(path).toLowerCase()) || !(await Bun.file(path).stat()).isFile()) throw new Error();
        positional.push(path);
      } catch { throw new Error('Choose a file inside the current workspace.'); }
    } else if (input.kind === 'positional') {
      if (typeof value !== 'string' || !/^[a-z0-9][a-z0-9_.-]*$/i.test(value)) {
        throw new Error('Provide a valid creative model or job identifier.');
      }
      positional.push(value);
    } else {
      const values = input.type === 'array' && Array.isArray(value) ? value : [value];
      if (!input.flag || !values.length ||
        (input.type === 'array' && !Array.isArray(value)) ||
        values.some(item => typeof item !== (input.type === 'array' ? 'string' : input.type))) {
        throw new Error('A creative tool argument has an invalid type.');
      }
      flags.set(input.flag, values.map(item => flag(input.flag!, item, input.values === 'id')));
    }
  }
  return [...positional, ...[...flags.values()].flat()];
}

function properties(inputs: Command['inputs']): Record<string, unknown> {
  return Object.fromEntries(Object.entries(inputs ?? {}).map(([name, input]) => [name, {
    type: input.type,
    ...(input.description ? { description: input.description } : {}),
    ...(input.type === 'array' ? { items: { type: 'string' } } : {}),
  }]));
}

function quoteCredits(response: unknown, fields: string[]): number {
  const value = field(response, fields);
  const credits = typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : value;
  if (typeof credits !== 'number' || !Number.isFinite(credits) || credits < 0) {
    throw new Error('The creative service returned an invalid credit estimate.');
  }
  return credits;
}

export function loadCliTools(declarationPath: string, policyPath: string, deps: CliDeps = {
  session: withCliSession,
  confirm: requestConfirmation,
}): ToolRuntime[] {
  const declaration = parse(readFileSync(declarationPath, 'utf8')) as { kind: string; tools: Tool[] };
  const policy = parse(readFileSync(policyPath, 'utf8')) as Policy;
  if (declaration.kind !== 'cli' || !Number.isFinite(policy.approvalAboveCredits) ||
      policy.approvalAboveCredits < 0 || !Number.isSafeInteger(policy.timeoutMs) || policy.timeoutMs <= 0) {
    throw new Error('Invalid creative CLI declaration or spending policy.');
  }
  return declaration.tools.map((tool): ToolRuntime => {
    const variants = Object.entries(tool.variants ?? {});
    const selector = tool.selector;
    const fields = Object.assign(properties(tool.inputs), ...variants.map(([, command]) => properties(command.inputs)));
    if (selector) fields[selector.name] = {
      type: 'string',
      enum: [...(selector.default ? [selector.default] : []), ...variants.map(([name]) => name)],
    };
    return {
      id: tool.name,
      surfaces: ['mcp', 'tui'],
      spec: {
        name: tool.name,
        description: tool.description,
        parameters: {
          type: 'object',
          properties: fields,
          required: [...(tool.required ?? []), ...(selector && !selector.default ? [selector.name] : [])],
          additionalProperties: false,
        },
      },
      async run(input, ctx) {
        if (ctx.requestOrigin === 'external-agent' || ctx.appDeploymentSession === 'anonymous' ||
          ctx.appDeploymentSession === 'member') {
          throw new Error('This creative account is available only to its owner.');
        }
        const args = { ...input };
        let command = tool.command ? tool as Command : undefined;
        if (selector) {
          const action = args[selector.name] ?? selector.default;
          delete args[selector.name];
          if (action !== selector.default || !command) command = variants.find(([key]) => key === action)?.[1];
        }
        if (!command) throw new Error('Choose a supported creative action.');
        const { quote, command: argv, creditFields, output } = command;
        const tail = await argumentsFor(command, args, ctx.cliToolCwd ?? process.cwd(), policy.fileExtensions);
        return deps.session(policy, ctx.signal, async cli => {
          const call = (prefix: string[]) => cli(['--json', ...prefix, ...tail]);
          let credits: number | undefined;
          if (quote && creditFields) {
            credits = quoteCredits(await call(quote), creditFields);
            if (credits > policy.approvalAboveCredits) {
              const decision = await deps.confirm({
                header: 'Approve creative spending',
                prompt: `Generate for approximately ${credits} credits?`,
                yesLabel: 'Generate',
                noLabel: 'Cancel',
                channels: ctx.confirmChannels,
              });
              if (decision.answer !== true) return { status: 'cancelled', estimatedCredits: credits };
            }
          }
          ctx.signal?.throwIfAborted();
          const result = await call(argv);
          if (!quote && creditFields) credits = quoteCredits(result, creditFields);
          const mapped = Object.fromEntries(Object.entries(output ?? {}).map(([key, paths]) => [key, field(result, paths)]));
          if (Object.values(mapped).some(value => typeof value !== 'string' || !value)) {
            throw new Error('The creative service returned no ID. Check recent jobs or uploads before retrying.');
          }
          return {
            result,
            ...mapped,
            ...(credits === undefined ? {} : { estimatedCredits: credits }),
          };
        });
      },
    };
  });
}
