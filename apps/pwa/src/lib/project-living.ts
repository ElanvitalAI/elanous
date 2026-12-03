export function projectTabs(messages: readonly { blocks?: readonly { kind: string }[] }[]): string[] {
  return messages.some((message) => message.blocks?.some((block) => block.kind === 'tool_diff')) ? ['Chat', 'Changes'] : ['Chat'];
}

export function replaceInstructionLine(instructions: string, index: number, value: string): string {
  const lines = instructions.split('\n');
  if (index < 0 || index >= lines.length) return instructions;
  if (value.trim()) lines[index] = value; else lines.splice(index, 1);
  return lines.join('\n');
}
