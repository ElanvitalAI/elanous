// The address a computer dials: kept apart from the connector, so that a program which only checks an address does not load it.
function loopback(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return (
    normalized === "localhost" ||
    normalized === "127.0.0.1" ||
    normalized === "::1"
  );
}

export function validateRelayUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("relayUrl must be a ws:// or wss:// URL");
  }
  if (
    url.username ||
    url.password ||
    url.hash ||
    (url.protocol !== "wss:" && url.protocol !== "ws:")
  ) {
    throw new Error(
      "relayUrl must be a ws:// or wss:// URL without credentials or fragment",
    );
  }
  if (url.protocol === "ws:" && !loopback(url.hostname.toLowerCase())) {
    throw new Error("non-loopback relay connections require wss://");
  }
  if (!url.pathname || url.pathname === "/") url.pathname = "/host";
  if (url.pathname !== "/host") throw new Error("relayUrl path must be /host");
  return url;
}
