import { useMemo, useSyncExternalStore } from "react";
import { desktopGrant, keyFor } from "./api";

type WorkspaceGrant = { project: string; cap: string };

// The browser's storage event only reaches other windows. Both entry points
// can stay mounted in this window while DSH switches its selected panel.
const changes = new EventTarget();
function subscribe(notify: () => void) {
  changes.addEventListener("change", notify);
  window.addEventListener("storage", notify);
  return () => {
    changes.removeEventListener("change", notify);
    window.removeEventListener("storage", notify);
  };
}

export function useWorkspaceGrant(session: string) {
  const key = keyFor(session);
  const raw = useSyncExternalStore(subscribe, () =>
    (desktopGrant() ? localStorage.getItem(key) : null) ?? sessionStorage.getItem(key));
  return useMemo((): WorkspaceGrant | null => {
    if (!raw) return null;
    try {
      const value = JSON.parse(raw);
      return typeof value?.project === "string" && typeof value.cap === "string" ? value : null;
    } catch {
      return null;
    }
  }, [raw]);
}

export function writeWorkspaceGrant(session: string, grant: WorkspaceGrant | null) {
  const key = keyFor(session);
  if (grant) {
    (desktopGrant() ? localStorage : sessionStorage).setItem(key, JSON.stringify(grant));
  } else {
    if (desktopGrant()) localStorage.removeItem(key);
    sessionStorage.removeItem(key);
  }
  changes.dispatchEvent(new Event("change"));
}
