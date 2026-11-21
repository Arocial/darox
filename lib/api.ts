import {
  backendFetchCredentials,
  getBackendAuthToken,
} from "@/lib/backend-auth";

export async function daroxFetch(
  input: string | URL | globalThis.Request,
  init?: RequestInit,
): Promise<Response> {
  const url = input instanceof Request ? input.url : input.toString();
  const token = getBackendAuthToken(url);
  const headers = new Headers(init?.headers);
  if (token) headers.set("Authorization", `Bearer ${token}`);
  return fetch(input, {
    ...init,
    headers,
    credentials: backendFetchCredentials(),
  });
}

export async function ticketedWsUrl(
  url: string,
  token: string,
  signal: AbortSignal,
): Promise<string> {
  const socketUrl = new URL(url);
  const endpoint = new URL(url);
  endpoint.protocol = socketUrl.protocol === "wss:" ? "https:" : "http:";
  const proxyPath = socketUrl.pathname.lastIndexOf("/api/profiles/");
  endpoint.pathname = `${proxyPath < 0 ? "" : socketUrl.pathname.slice(0, proxyPath)}/auth/ws-ticket`;
  endpoint.search = "";
  endpoint.hash = "";
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ path: socketUrl.pathname }),
    credentials: "omit",
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
  });
  if (!response.ok) {
    throw new Error(`Unable to obtain WebSocket ticket (${response.status}).`);
  }
  const { ticket } = await response.json();
  if (typeof ticket !== "string" || !ticket) {
    throw new Error("Manager did not return a WebSocket ticket.");
  }
  socketUrl.searchParams.set("ticket", ticket);
  return socketUrl.toString();
}
