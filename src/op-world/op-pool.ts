// The bare board owner names the OP pool. A writer lease and work-next policy
// determine whether an individual cell is available to a hand.
export function isOpPoolOwner(owner: string | undefined): boolean {
  return owner?.trim().toUpperCase() === 'OP';
}
