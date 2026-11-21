"use client";

import { create } from "zustand";
import { setBackendAuthToken } from "@/lib/backend-auth";
import { createUuid } from "@/lib/id";
import {
  browserAuthRequest,
  listProfiles,
  ManagerHttpError,
  managerRequest,
  normalizeManagerUrl,
  profileApiBase,
  type ManagerConfig,
  type ProfileView,
} from "@/lib/manager-client";

export type { ManagerConfig } from "@/lib/manager-client";
export type BackendStatus = "disconnected" | "connecting" | "connected";
interface BackendManagerConfig extends ManagerConfig {
  electronManaged?: boolean;
}
type ProfileAction = "start" | "stop" | "restart";
export interface ManagerConnection {
  status: BackendStatus;
  profiles: ProfileView[];
  error?: string;
  authRequired?: boolean;
}

interface BackendState {
  managers: BackendManagerConfig[];
  connections: Record<string, ManagerConnection>;
  pending: Record<string, ProfileAction>;
  activeManagerId: string | null;
  activeProfile: string;
  activeBackendId: string | null;
  apiBase: string;
  status: BackendStatus;
  hydrated: boolean;
  connectionRevision: number;
  saveManager: (
    input: Omit<ManagerConfig, "id"> & { id?: string },
  ) => Promise<void>;
  deleteManager: (id: string) => void;
  refreshManager: (id: string) => Promise<boolean>;
  selectProfile: (managerId: string, profileId: string) => Promise<void>;
  selectRunningProfile: (
    managerId: string,
    profileId: string,
    startedAt: string | null,
  ) => boolean;
  profileAction: (
    managerId: string,
    profileId: string,
    action: ProfileAction,
  ) => Promise<void>;
  selectBrowser: () => Promise<void>;
  signInBrowser: (token: string) => Promise<void>;
  signOutBrowser: () => Promise<void>;
  initialize: () => void;
}

const MANAGERS_KEY = "darox_managers_v1";
const TOKENS_KEY = "darox_manager_tokens_v1";
const SESSION_TOKENS_KEY = "darox_manager_session_tokens_v1";
const SELECTION_KEY = "darox_manager_selection_v1";
const BROWSER_MANAGER_ID = "browser-default";
const ELECTRON_MANAGER_ID = "electron-default";

function readJson(storage: Storage, key: string, fallback: unknown): any {
  try {
    return JSON.parse(storage.getItem(key) || "null") ?? fallback;
  } catch {
    return fallback;
  }
}

function persist(managers: BackendManagerConfig[]) {
  const persistentManagers = managers.filter(
    (m) => !m.electronManaged && !m.cookieAuth,
  );
  localStorage.setItem(
    MANAGERS_KEY,
    JSON.stringify(
      persistentManagers.map(({ token: _token, ...manager }) => manager),
    ),
  );
  localStorage.setItem(
    TOKENS_KEY,
    JSON.stringify(
      Object.fromEntries(
        persistentManagers
          .filter((m) => m.rememberToken)
          .map((m) => [m.id, m.token]),
      ),
    ),
  );
  sessionStorage.setItem(
    SESSION_TOKENS_KEY,
    JSON.stringify(
      Object.fromEntries(
        persistentManagers
          .filter((m) => !m.rememberToken)
          .map((m) => [m.id, m.token]),
      ),
    ),
  );
}

function readManagers(): ManagerConfig[] {
  const stored = readJson(localStorage, MANAGERS_KEY, []);
  const tokens = readJson(localStorage, TOKENS_KEY, {});
  const sessionTokens = readJson(sessionStorage, SESSION_TOKENS_KEY, {});
  if (!Array.isArray(stored)) return [];
  return stored.flatMap((manager): ManagerConfig[] => {
    if (
      !manager ||
      typeof manager.id !== "string" ||
      manager.id === BROWSER_MANAGER_ID ||
      typeof manager.url !== "string" ||
      typeof manager.name !== "string"
    )
      return [];
    try {
      const token = (manager.rememberToken ? tokens : sessionTokens)?.[
        manager.id
      ];
      return [
        {
          id: manager.id,
          name: manager.name,
          url: normalizeManagerUrl(manager.url),
          rememberToken: manager.rememberToken === true,
          token: typeof token === "string" ? token : "",
        },
      ];
    } catch {
      return [];
    }
  });
}

export function profileKey(managerId: string, profileId: string): string {
  return `${managerId}:${profileId}`;
}

export const useBackendStore = create<BackendState>((set, get) => {
  const versions = new Map<string, number>();
  const probes = new WeakMap<
    ManagerConfig,
    { version: number; result: Promise<boolean> }
  >();
  let initialized = false;
  const executions = new Map<string, string>();

  const syncActive = () => {
    const state = get();
    const manager = state.managers.find((m) => m.id === state.activeManagerId);
    const connection = manager ? state.connections[manager.id] : undefined;
    const profile = connection?.profiles.find(
      (p) => p.id === state.activeProfile,
    );
    const activeBackendId =
      manager && profile ? profileKey(manager.id, profile.id) : null;
    const execution =
      activeBackendId && profile?.status === "running"
        ? `${activeBackendId}:${profile.started_at}`
        : null;
    const previousExecution = activeBackendId
      ? executions.get(activeBackendId)
      : undefined;
    const changedExecution =
      execution !== null &&
      previousExecution !== undefined &&
      execution !== previousExecution;
    if (activeBackendId && execution)
      executions.set(activeBackendId, execution);
    setBackendAuthToken(manager?.token, manager?.url, manager?.cookieAuth);
    set({
      activeBackendId,
      apiBase: manager && profile ? profileApiBase(manager, profile.id) : "",
      status:
        connection?.status === "connected" && profile?.status === "running"
          ? "connected"
          : connection?.status === "connecting" ||
              (connection?.status === "connected" &&
                (profile?.status === "starting" ||
                  profile?.status === "stopping"))
            ? "connecting"
            : "disconnected",
      connectionRevision: state.connectionRevision + (changedExecution ? 1 : 0),
    });
  };

  const select = (managerId: string | null, profileId: string) => {
    set({ activeManagerId: managerId, activeProfile: profileId });
    localStorage.setItem(
      SELECTION_KEY,
      JSON.stringify({ managerId, profileId }),
    );
    syncActive();
  };

  const applyProfiles = (manager: ManagerConfig, profiles: ProfileView[]) => {
    set((state) => ({
      connections: {
        ...state.connections,
        [manager.id]: { status: "connected", profiles },
      },
    }));
    if (
      get().activeManagerId === manager.id &&
      !profiles.some((p) => p.id === get().activeProfile)
    ) {
      select(
        manager.id,
        (profiles.find((p) => p.status === "running") || profiles[0])?.id || "",
      );
    } else syncActive();
  };

  return {
    managers: [],
    connections: {},
    pending: {},
    activeManagerId: null,
    activeProfile: "",
    activeBackendId: null,
    apiBase: "",
    status: "disconnected",
    hydrated: false,
    connectionRevision: 0,

    saveManager: async (input) => {
      const original = input.id
        ? get().managers.find((m) => m.id === input.id)
        : undefined;
      if (original?.cookieAuth)
        throw new Error("This connection is managed by the web deployment.");
      const manager: ManagerConfig = {
        name: input.name.trim() || input.url.trim(),
        token: input.token,
        rememberToken: input.rememberToken,
        id: input.id || createUuid(),
        url: normalizeManagerUrl(input.url),
        ...(original?.electronManaged ? { electronManaged: true } : {}),
      };
      const profiles = await listProfiles(manager);
      if (
        input.id &&
        get().managers.find((m) => m.id === input.id) !== original
      )
        throw new Error("This Manager connection changed. Please try again.");
      if (original?.electronManaged) {
        if (manager.url !== original.url)
          throw new Error(
            "The desktop Manager URL is set at startup. Add a separate connection for another URL.",
          );
        const result = await window.darox?.saveManagerToken({
          url: manager.url,
          token: manager.token,
        });
        if (result && !result.cached)
          window.alert(
            result.warning ||
              "The token is available for this session but could not be cached.",
          );
      }
      const managers = original
        ? get().managers.map((m) => (m.id === manager.id ? manager : m))
        : [...get().managers, manager];
      persist(managers);
      set({ managers, connectionRevision: get().connectionRevision + 1 });
      applyProfiles(manager, profiles);
      select(
        manager.id,
        profiles.find((p) => p.id === get().activeProfile)?.id ||
          (profiles.find((p) => p.status === "running") || profiles[0])?.id ||
          "",
      );
    },

    deleteManager: (id) => {
      if (id === BROWSER_MANAGER_ID) return;
      const managers = get().managers.filter((m) => m.id !== id);
      const connections = { ...get().connections };
      delete connections[id];
      persist(managers);
      set({ managers, connections });
      if (get().activeManagerId === id) {
        const manager = managers[0];
        const profiles = manager ? connections[manager.id]?.profiles || [] : [];
        select(
          manager?.id || null,
          (profiles.find((p) => p.status === "running") || profiles[0])?.id ||
            "",
        );
      }
    },

    refreshManager: (id) => {
      const manager = get().managers.find((m) => m.id === id);
      if (!manager) return Promise.resolve(false);
      const version = versions.get(id) || 0;
      const existing = probes.get(manager);
      if (existing?.version === version) return existing.result;
      const result = (async () => {
        try {
          const profiles = await listProfiles(manager);
          if (
            (versions.get(id) || 0) !== version ||
            get().managers.find((m) => m.id === id) !== manager
          )
            return false;
          applyProfiles(manager, profiles);
          return true;
        } catch (error) {
          if (
            (versions.get(id) || 0) !== version ||
            get().managers.find((m) => m.id === id) !== manager
          )
            return false;
          const previous = get().connections[id];
          const message =
            error instanceof Error ? error.message : "Unable to reach Manager.";
          const temporary =
            error instanceof TypeError ||
            (error instanceof Error && error.name === "TimeoutError") ||
            (error instanceof ManagerHttpError && error.status >= 500);
          // An unavailable probe does not invalidate the last known worker execution.
          if (temporary && previous?.status === "connected") {
            set((state) => ({
              connections: {
                ...state.connections,
                [id]: { ...previous, error: message },
              },
            }));
            return false;
          }
          const authRequired =
            manager.cookieAuth &&
            error instanceof ManagerHttpError &&
            error.status === 401;
          set((state) => ({
            connectionRevision:
              state.connectionRevision +
              (authRequired &&
              state.activeManagerId === id &&
              !state.connections[id]?.authRequired
                ? 1
                : 0),
            connections: {
              ...state.connections,
              [id]: {
                status: "disconnected",
                authRequired,
                profiles: authRequired
                  ? []
                  : state.connections[id]?.profiles || [],
                error: message,
              },
            },
          }));
          syncActive();
          return false;
        }
      })().finally(() => {
        if (probes.get(manager)?.result === result) probes.delete(manager);
      });
      probes.set(manager, { version, result });
      return result;
    },

    selectProfile: async (managerId, profileId) => {
      const refreshed = await get().refreshManager(managerId);
      const connection = get().connections[managerId];
      if (!refreshed || connection?.status !== "connected")
        throw new Error(connection?.error || "Manager disconnected.");
      const profile = connection.profiles.find((p) => p.id === profileId);
      if (!profile)
        throw new Error("Profile is no longer configured in this Manager.");
      select(managerId, profileId);
      if (profile.status === "stopped" || profile.status === "failed")
        await get().profileAction(managerId, profileId, "start");
    },

    selectRunningProfile: (managerId, profileId, startedAt) => {
      const connection = get().connections[managerId];
      const profile = connection?.profiles.find((p) => p.id === profileId);
      if (
        connection?.status !== "connected" ||
        profile?.status !== "running" ||
        (profile.started_at ?? null) !== startedAt
      )
        return false;
      if (
        get().activeManagerId !== managerId ||
        get().activeProfile !== profileId
      )
        select(managerId, profileId);
      return true;
    },

    profileAction: async (managerId, profileId, action) => {
      const manager = get().managers.find((m) => m.id === managerId);
      const key = profileKey(managerId, profileId);
      if (!manager || get().pending[key]) return;
      set((state) => ({ pending: { ...state.pending, [key]: action } }));
      try {
        const accepted = await managerRequest<ProfileView>(
          manager,
          `/${encodeURIComponent(profileId)}/${action}`,
          "POST",
        );
        if (get().managers.find((m) => m.id === managerId) !== manager) return;
        versions.set(managerId, (versions.get(managerId) || 0) + 1);
        applyProfiles(
          manager,
          (get().connections[managerId]?.profiles || []).map((p) =>
            p.id === profileId ? accepted : p,
          ),
        );
        // A 202 acknowledges the operation; only a subsequent terminal view completes it.
        const deadline = Date.now() + 45000;
        while (get().managers.find((m) => m.id === managerId) === manager) {
          const refreshed = await get().refreshManager(managerId);
          const connection = get().connections[managerId];
          if (!refreshed || connection?.status !== "connected")
            throw new Error(connection?.error || "Manager disconnected.");
          const profile = connection.profiles.find((p) => p.id === profileId);
          if (!profile)
            throw new Error("Profile is no longer configured in this Manager.");
          if (profile.status === "failed")
            throw new Error(profile.last_error || "Profile operation failed.");
          if (profile.status === (action === "stop" ? "stopped" : "running"))
            return;
          if (Date.now() >= deadline)
            throw new Error(
              "Profile operation is still pending. Refresh its status later.",
            );
          await new Promise((resolve) => setTimeout(resolve, 300));
        }
      } finally {
        const pending = { ...get().pending };
        delete pending[key];
        set({ pending });
        await get().refreshManager(managerId);
      }
    },

    selectBrowser: async () => {
      if (!get().managers.some((manager) => manager.id === BROWSER_MANAGER_ID))
        return;
      select(BROWSER_MANAGER_ID, "");
      await get().refreshManager(BROWSER_MANAGER_ID);
    },

    signInBrowser: async (token) => {
      await browserAuthRequest("login", token);
      versions.set(
        BROWSER_MANAGER_ID,
        (versions.get(BROWSER_MANAGER_ID) || 0) + 1,
      );
      await get().refreshManager(BROWSER_MANAGER_ID);
      if (get().connections[BROWSER_MANAGER_ID]?.authRequired) {
        throw new Error(
          "Browser sign-in did not persist. Check that cookies are allowed.",
        );
      }
    },

    signOutBrowser: async () => {
      await browserAuthRequest("logout");
      // Reload to close all live sockets and discard cached conversation data.
      window.location.reload();
    },

    initialize: () => {
      if (initialized) return;
      initialized = true;
      void (async () => {
        const storedManagers = readManagers();
        let electronManager: BackendManagerConfig | undefined;
        try {
          const bootstrap = await window.darox?.getBootstrapManager();
          if (bootstrap) {
            electronManager = {
              id: ELECTRON_MANAGER_ID,
              name: bootstrap.name.trim() || "Default",
              url: normalizeManagerUrl(bootstrap.url),
              token: bootstrap.token,
              rememberToken: false,
              electronManaged: true,
            };
          }
        } catch (error) {
          console.error("Unable to load Electron Manager configuration", error);
        }
        const browserManager: BackendManagerConfig | undefined =
          !window.darox && window.location?.protocol === "https:"
            ? {
                id: BROWSER_MANAGER_ID,
                name: "This deployment",
                url: window.location.origin,
                token: "",
                rememberToken: false,
                cookieAuth: true,
              }
            : undefined;
        const managers = electronManager
          ? [
              ...storedManagers.filter((m) => m.id !== ELECTRON_MANAGER_ID),
              electronManager,
            ]
          : browserManager
            ? [browserManager, ...storedManagers]
            : storedManagers;
        const selection = readJson(localStorage, SELECTION_KEY, {});
        const manager =
          managers.find((m) => m.id === selection?.managerId) ||
          electronManager ||
          managers[0];
        set({
          managers,
          connections: Object.fromEntries(
            managers.map((m) => [m.id, { status: "connecting", profiles: [] }]),
          ),
          hydrated: true,
        });
        select(
          manager?.id || null,
          typeof selection?.profileId === "string" ? selection.profileId : "",
        );
        await Promise.allSettled(
          managers.map((item) => get().refreshManager(item.id)),
        );
      })();
    },
  };
});
