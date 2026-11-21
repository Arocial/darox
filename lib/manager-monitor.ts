import { useBackendStore } from "@/components/darox-ui/backend-store";

export function refreshManager(managerId: string): Promise<boolean> {
  return useBackendStore.getState().refreshManager(managerId);
}

export async function refreshActiveBackend(): Promise<boolean> {
  const before = useBackendStore.getState();
  if (!before.activeManagerId) return false;
  if (!(await refreshManager(before.activeManagerId))) return false;
  const after = useBackendStore.getState();
  return (
    after.status === "connected" &&
    after.activeBackendId === before.activeBackendId &&
    after.connectionRevision === before.connectionRevision
  );
}

export function monitorManager(managerId: string): () => void {
  let disposed = false;
  let refreshing = false;
  let timer: ReturnType<typeof setTimeout>;

  const refresh = async () => {
    if (disposed || refreshing) return;
    clearTimeout(timer);
    if (!document.hidden && navigator.onLine) {
      refreshing = true;
      try {
        await refreshManager(managerId);
      } finally {
        refreshing = false;
      }
    }
    if (!disposed) timer = setTimeout(() => void refresh(), 3000);
  };
  const foreground = () => {
    if (!document.hidden) void refresh();
  };
  const online = () => void refresh();
  timer = setTimeout(() => void refresh(), 3000);
  document.addEventListener("visibilitychange", foreground);
  window.addEventListener("online", online);
  return () => {
    disposed = true;
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", foreground);
    window.removeEventListener("online", online);
  };
}
