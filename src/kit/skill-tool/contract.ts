import type { ValidateFunction } from 'ajv';

export type Command = [string, ...string[]];
type Step = {
  id: string;
  cmd: Command;
  timeout_s?: number;
  env?: Record<string, string>;
};

type ToolInput = {
  id: string;
  input: {
    schema: { properties: Record<string, unknown> };
    deny_patterns?: string[];
  };
};

export type AdapterTool = ToolInput & { adapter: { aiTool: 'bookforge_pdf' } };
export type ProcessTool = ToolInput & {
  locate: ({ env: string } | { path: string })[];
  probe: ({ id: string } & ({ cmd: Command; expect?: string } | { file: string }))[];
  secrets?: string[];
  secret_env?: Record<string, string>;
  query_templates?: Record<string, string>;
  steps: Step[];
  output: { kind: 'json'; to: string; begin?: string; end?: string };
};

export type Tool = AdapterTool | ProcessTool;

export type Fence = { target: 'key' | 'value'; regex: RegExp; reason: string };
export type LoadedTool = { tool: Tool; validate: ValidateFunction; fence: Fence[]; approval?: string };

export function fill(template: string, values: Record<string, string>): string {
  return template.replace(/\{\{([a-z_]+)\}\}/g, (_, key: string) => {
    if (!Object.hasOwn(values, key)) throw new Error('Unknown tool template field');
    return values[key]!;
  });
}

export function inputValues({ tool, validate, fence }: LoadedTool, input: unknown, folder: string) {
  if (input && typeof input === 'object') {
    for (const [key, value] of Object.entries(input)) {
      const rule = fence.find(({ target, regex }) =>
        target === 'key' ? regex.test(key) : typeof value === 'string' && regex.test(value));
      if (rule) {
        const field = Object.hasOwn(tool.input.schema.properties, key) ? key : 'undeclared field';
        throw new Error(`Input refused by privacy policy (${field}: ${rule.reason})`);
      }
    }
  }
  if (!validate(input) || Object.values(input as object).some(value => typeof value === 'string' && value.includes('\0'))) throw new Error('Input does not match tool schema');
  const values: Record<string, string> = Object.assign(Object.create(null), input, { folder });
  if (!('adapter' in tool)) {
    for (const key of Object.keys(tool.input.schema.properties)) values[key] ??= '';
  }
  return values;
}

export function plan(tool: ProcessTool, values: Record<string, string>) {
  if (tool.query_templates) {
    const query = Object.hasOwn(tool.query_templates, values.axis!) && tool.query_templates[values.axis!];
    if (!query) throw new Error('Missing query template for axis');
    values.query = fill(query, values);
  }
  const command = ([file, ...args]: Command): Command => [file, ...args.map(arg => fill(arg, values))];
  const steps = tool.steps.map(step => ({
    ...step,
    cmd: command(step.cmd),
  }));
  const output = tool.output;
  const path = fill(output.to, values);
  return { steps, output, path };
}

export function jsonPayload(stdout: string, begin?: string, end?: string): string {
  try {
    const lines = stdout.split(/\r?\n/);
    const first = lines.indexOf(begin ?? '');
    const last = lines.lastIndexOf(end ?? '');
    if (begin && (first < 0 || last <= first)) throw new Error();
    return JSON.stringify(JSON.parse(begin ? lines.slice(first + 1, last).join('\n') : stdout)) + '\n';
  } catch {
    throw new Error('Tool output did not contain valid JSON');
  }
}
