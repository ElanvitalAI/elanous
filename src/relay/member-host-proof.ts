export function memberRelayHostProofMessage(input: {
    serverId: string;
    hostSigningPublicKey: string;
    user?: string;
    takeover?: boolean;
}) {
    return Buffer.from('elanous-member-relay-host-v1:' + JSON.stringify({ serverId: input.serverId, hostSigningPublicKey: input.hostSigningPublicKey, user: input.user ?? null, takeover: input.takeover === true }));
}
