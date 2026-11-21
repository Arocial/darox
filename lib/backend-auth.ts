let token: string | undefined;
let managerUrl: string | undefined;
let cookieAuth = false;

export function setBackendAuthToken(
  value?: string,
  url?: string,
  useCookie = false,
): void {
  token = value || undefined;
  managerUrl = url;
  cookieAuth = useCookie;
}

export function getBackendAuthToken(url?: string): string | undefined {
  if (url && managerUrl) {
    const httpUrl = url.replace(/^ws:/i, "http:").replace(/^wss:/i, "https:");
    if (!httpUrl.startsWith(`${managerUrl}/`)) return undefined;
  }
  return token;
}

export function backendFetchCredentials(): RequestCredentials {
  return cookieAuth ? "same-origin" : "omit";
}
