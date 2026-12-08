// Browser-local canvas viewport persistence (Option A): panning and zooming are viewer
// preferences stored in localStorage so they never create model revisions or stale preflights.
import type { Viewport } from "@xyflow/react";

const prefix = "autowatersimu-lite:viewport:";

export function isValidViewport(v: unknown): v is Viewport {
  if (!v || typeof v !== "object") return false;
  const { x, y, zoom } = v as Record<string, unknown>;
  return (
    typeof x === "number" &&
    Number.isFinite(x) &&
    typeof y === "number" &&
    Number.isFinite(y) &&
    typeof zoom === "number" &&
    Number.isFinite(zoom) &&
    zoom > 0
  );
}

function isPlaceholderViewport(v: Viewport): boolean {
  return v.x === 0 && v.y === 0 && v.zoom === 1;
}

export function viewportKey(projectId: string, graphId?: string): string {
  return prefix + projectId + (graphId ? ":" + graphId : "");
}

export function readViewport(
  projectId: string,
  graphId: string | undefined,
  fallback: unknown,
): Viewport | undefined {
  try {
    const raw = localStorage.getItem(viewportKey(projectId, graphId));
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (isValidViewport(parsed)) return parsed;
    }
  } catch {
    // Viewer preference only; ignore unavailable storage.
  }
  if (isValidViewport(fallback) && !isPlaceholderViewport(fallback)) return fallback;
  return undefined;
}

export function saveViewport(
  projectId: string,
  graphId: string | undefined,
  v: Viewport,
): void {
  if (!isValidViewport(v)) return;
  try {
    localStorage.setItem(
      viewportKey(projectId, graphId),
      JSON.stringify({ x: v.x, y: v.y, zoom: v.zoom }),
    );
  } catch {
    // Viewer preference only; ignore quota or privacy storage failures.
  }
}

export function clearViewport(projectId: string, graphId?: string): void {
  try {
    localStorage.removeItem(viewportKey(projectId, graphId));
  } catch {
    // Ignore storage failures.
  }
}
