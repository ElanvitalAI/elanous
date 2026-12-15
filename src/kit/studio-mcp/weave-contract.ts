import policy from '../../../graphs/policies/studio-mcp.yaml';

export function studioContractId(id: string): string {
  const { namespace, contract_version } = policy.weave;
  return `${namespace}.${id.replace(/[._]/g, '-')}@${contract_version}`;
}
