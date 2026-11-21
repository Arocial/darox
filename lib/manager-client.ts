export type ProfileStatus =
  | "stopped"
  | "starting"
  | "running"
  | "stopping"
  | "failed";

export interface ProfileView {
  id: string;
  autostart: boolean;
  status: ProfileStatus;
  started_at: string | null;
  exit_code: number | null;
  last_error: string | null;
}

export interface ManagerConfig {
  id: string;
  name: string;
  url: string;
  token: string;
  rememberToken: boolean;
  cookieAuth?: boolean;
}

export class ManagerHttpError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function isLoopbackHost(hostname: string): boolean {
  return /^(localhost\.?|127(?:\.\d{1,3}){3}|\[::1\])$/i.test(hostname);
}

export function isRemoteHttpManager(url: string): boolean {
  const parsed = new URL(url);
  return parsed.protocol === "http:" && !isLoopbackHost(parsed.hostname);
}

export async function browserAuthRequest(
  action: "login" | "logout",
  token?: string,
): Promise<void> {
  if (window.location.protocol !== "https:") {
    throw new Error("Browser sign-in requires HTTPS.");
  }
  const response = await fetch(`/auth/${action}`, {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(5000),
    ...(action === "login" && {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    }),
  });
  if (response.status !== 204) {
    throw new ManagerHttpError(
      response.status,
      action === "login" && response.status === 401
        ? "Incorrect deployment key."
        : action === "login" && response.status === 429
          ? "Too many sign-in attempts. Wait a minute before trying again."
          : `Unable to ${action === "login" ? "sign in" : "sign out"} (${response.status}).`,
    );
  }
}

export function normalizeManagerUrl(value: string): string {
  const input = value.trim();
  const explicit = /^https?:\/\//i.test(input);
  const url = new URL(explicit ? input : `https://${input}`);
  if (!explicit && isLoopbackHost(url.hostname)) {
    // Reparse to preserve an explicitly written port such as 443.
    return normalizeManagerUrl(`http://${input}`);
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error(
      "Use an HTTP or HTTPS Manager URL without credentials, query parameters, or a fragment.",
    );
  }
  return url.toString().replace(/\/+$/, "");
}

export function profileApiBase(
  manager: ManagerConfig,
  profile: string,
): string {
  return `${manager.url}/api/profiles/${encodeURIComponent(profile)}/proxy`;
}

export async function managerRequest<T>(
  manager: ManagerConfig,
  path: string,
  method = "GET",
): Promise<T> {
  const headers = new Headers();
  if (manager.token) headers.set("Authorization", `Bearer ${manager.token}`);
  const response = await fetch(`${manager.url}/api/profiles${path}`, {
    method,
    headers,
    credentials: manager.cookieAuth ? "same-origin" : "omit",
    cache: "no-store",
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) {
    let detail = "";
    try {
      detail = (await response.json()).detail || "";
    } catch {}
    throw new ManagerHttpError(
      response.status,
      response.status === 401
        ? manager.cookieAuth
          ? "Sign in with the deployment key."
          : "Manager authentication failed. Check the API token."
        : response.status === 409
          ? "Another profile operation is in progress. Wait for it to finish."
          : `Manager request failed (${response.status})${typeof detail === "string" && detail ? `: ${detail}` : "."}`,
    );
  }
  return response.json();
}

export async function listProfiles(
  manager: ManagerConfig,
): Promise<ProfileView[]> {
  const profiles = await managerRequest<ProfileView[]>(manager, "");
  if (
    !Array.isArray(profiles) ||
    !profiles.every(
      (profile) =>
        profile &&
        typeof profile.id === "string" &&
        /^[a-zA-Z0-9_][a-zA-Z0-9_-]*$/.test(profile.id) &&
        ["stopped", "starting", "running", "stopping", "failed"].includes(
          profile.status,
        ),
    )
  )
    throw new Error("This URL did not return an Arox Manager profile list.");
  return profiles;
}
