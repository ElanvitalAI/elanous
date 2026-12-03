// Static, incremental guard: existing debt is tolerated only at its previous per-file count.
// This is deliberately a heuristic, not a proof that a script contains no business logic.
import ts from 'typescript';

export function inScope(path: string): boolean {
  return /^(scripts|packs)\//.test(path) && /\.(?:[cm]?[jt]s|sh|bash|py)$/.test(path)
    && !/(?:^|\/)(?:fixtures|node_modules)\//.test(path) && !/\.(?:test|spec)\.[cm]?[jt]s$/.test(path);
}

const direct = /(?:^|[\s/;|&])(?:claude\s+(?:[^\n]*\s)?(?:-p|--print)\b|codex\s+exec\b|agy(?:\s|$))/;

export function inspectScript(path: string, source: string): string[] {
  const findings: string[] = [];
  if (/\.(?:sh|bash)$/.test(path)) {
    const lines = source.split('\n').map(line => line.trim()).filter(line => line && !line.startsWith('#'));
    for (const line of lines) if (direct.test(line)) findings.push('direct LLM CLI invocation');
    const steps = lines.filter(line => /^(?:[\w./-]+)(?:\s|$)/.test(line)
      && !/^(?:if|then|else|elif|fi|for|while|do|done|case|esac|function|export|local|set|cd|echo|printf|exit|return|source|trap|test)\b/.test(line)
      && !/^[\w]+\s*=/.test(line));
    for (let i = 1; i < steps.length; i++) findings.push('multiple shell steps');
    return findings;
  }
  if (path.endsWith('.py')) {
    const lines = source.split('\n').filter(line => !line.trim().startsWith('#'));
    let steps = 0;
    for (const line of lines) {
      if (/\b(?:subprocess\.(?:run|Popen|call|check_output|check_call)|os\.system)\s*\(/.test(line)) {
        steps++;
        if (direct.test(line.replace(/[\[\](),'"]/g, ' '))) findings.push('direct LLM CLI invocation');
      }
    }
    for (let i = 1; i < steps; i++) findings.push('multiple process steps');
    return findings;
  }
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  let processes = 0;
  const visit = (node: ts.Node) => {
    if (ts.isBlock(node) || ts.isSourceFile(node)) {
      const awaits = node.statements.filter(statement => {
        const text = statement.getText(file);
        return /\bawait\b/.test(text) && !/\b(?:exec|execSync|execFile|execFileSync|spawn|spawnSync|Bun\.spawn)\s*\(/.test(text)
          && (ts.isExpressionStatement(statement) || ts.isVariableStatement(statement));
      }).length;
      for (let i = 1; i < awaits; i++) findings.push('multiple async steps');
    }
    if (ts.isCallExpression(node)) {
      const name = node.expression.getText(file);
      if (/^(?:exec|execSync|execFile|execFileSync|spawn|spawnSync|Bun\.spawn|Bun\.spawnSync)$/.test(name)) {
        processes++;
        const args = node.arguments.map(arg => ts.isStringLiteralLike(arg) ? arg.text : arg.getText(file)).join(' ');
        if (direct.test(args.replace(/[\[\],'"]/g, ' '))) findings.push('direct LLM CLI invocation');
      }
    }
    if (ts.isTaggedTemplateExpression(node) && /^(?:\$|Bun\.\$)$/.test(node.tag.getText(file))) {
      processes++;
      if (direct.test(node.template.getText(file).slice(1, -1))) findings.push('direct LLM CLI invocation');
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  for (let i = 1; i < processes; i++) findings.push('multiple process steps');
  return findings;
}

export function regressions(before: string[], after: string[]): string[] {
  const remaining = [...before];
  return after.filter(finding => {
    const index = remaining.indexOf(finding);
    if (index < 0) return true;
    remaining.splice(index, 1);
    return false;
  });
}
