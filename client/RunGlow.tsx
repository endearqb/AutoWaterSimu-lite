import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import css from "./RunGlow.module.css";

type Ending = "success" | "failure";

interface RunGlowProps {
  runId?: string;
  status?: string;
  /** The viewer's choice from the run settings; off keeps the light dark. */
  enabled: boolean;
  /** Share of the time limit used by the live run, 0–1; null when no run is live. */
  progress: number | null;
}

const ENDING_MS = 1700;
const storageKey = "autowatersimu-lite:run-glow";

function readEnabled() {
  try {
    return localStorage.getItem(storageKey) !== "off";
  } catch {
    return true;
  }
}

/** The light is a per-viewer preference kept in this browser, never a model revision. */
export function useRunGlowPreference(): [boolean, (on: boolean) => void] {
  const [enabled, setEnabled] = useState(readEnabled);
  useEffect(() => {
    // Other workspaces open in this browser follow the same choice.
    const sync = (e: StorageEvent) => {
      if (e.key === storageKey || e.key === null) setEnabled(readEnabled());
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);
  function change(on: boolean) {
    setEnabled(on);
    try {
      localStorage.setItem(storageKey, on ? "on" : "off");
    } catch {
      // The choice still holds for this page without storage.
    }
  }
  return [enabled, change];
}

/** The workspace around a hidden anchor; an edge light covers all of it. */
export function useWorkspaceFrame(): [React.RefObject<HTMLSpanElement | null>, HTMLElement | null] {
  const anchor = useRef<HTMLSpanElement>(null);
  const [frame, setFrame] = useState<HTMLElement | null>(null);
  useEffect(() => {
    setFrame(anchor.current?.closest<HTMLElement>(".aw-workspace") ?? anchor.current?.parentElement ?? null);
  }, []);
  return [anchor, frame];
}

const BREATH_S = 5;

/** Seconds per breath: resting until half the limit, then quickening to 1.2 s at the limit. */
function breathOf(p: number) {
  if (p <= 0.5) return BREATH_S;
  if (p <= 0.8) return BREATH_S - ((p - 0.5) / 0.3) * 2;
  return 3 - ((Math.min(p, 1) - 0.8) / 0.2) * 1.8;
}

/**
 * Decorative edge light for a live run; the run bar carries its status in text.
 * It lights the whole workspace, so it stays with the result view a finished run opens.
 */
export default function RunGlow({ runId, status, progress, enabled }: RunGlowProps) {
  const [ending, setEnding] = useState<Ending | null>(null);
  const liveRun = useRef<string | undefined>(undefined);
  const live = progress != null;
  const light = useRef<HTMLDivElement>(null);
  const [anchor, frame] = useWorkspaceFrame();

  useEffect(() => {
    if (live) {
      liveRun.current = runId;
      setEnding(null);
      return;
    }
    // Only a run watched while live gets the closing light, not one opened from history.
    const seen = !!runId && liveRun.current === runId;
    liveRun.current = undefined;
    if (!seen) return;
    if (status === "succeeded") setEnding("success");
    else if (status === "failed" || status === "timed_out" || status === "interrupted") setEnding("failure");
  }, [live, runId, status]);

  useEffect(() => {
    if (!ending) return;
    const timer = setTimeout(() => setEnding(null), ENDING_MS);
    return () => clearTimeout(timer);
  }, [ending]);

  // The last live share stays while the light fades, so it goes out in its own colour.
  const [p, setP] = useState(0);
  if (live) {
    const next = Math.min(1, Math.max(0, progress));
    if (next !== p) setP(next);
  }

  // Changing the rate of the running breath keeps its phase, so it quickens without a jump.
  useEffect(() => {
    if (!live || !enabled) return;
    const rate = BREATH_S / breathOf(p);
    for (const a of light.current?.getAnimations({ subtree: true }) ?? [])
      if ("animationName" in a && a.playbackRate !== rate) a.updatePlaybackRate(rate);
  }, [live, enabled, p, frame]);

  return (
    <>
      <span ref={anchor} hidden />
      {frame &&
        createPortal(
          <div
            ref={light}
            className={css.glow}
            data-state={!enabled ? "idle" : live ? "running" : ending ?? "idle"}
            style={{ "--p": p.toFixed(4) } as React.CSSProperties}
            aria-hidden="true"
          />,
          frame,
        )}
    </>
  );
}
