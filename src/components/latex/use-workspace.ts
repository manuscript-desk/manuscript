"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { historyRestored } from "@/components/history/client";
import { dirty, stepBuffer, type Buffer, type BufferEvent } from "@/lib/latex/buffer";
import type { BuildStatus, RunState, SaveResult, SourceList, SourcePath, SourceText, SyncRequest, SyncResult, WorkspaceStatus } from "@/lib/latex/types";

const emptyBuild: BuildStatus = { running: null, queued: false, last: null, shown: null };
const stashKey = (path: string) => `manuscript:latex:${path}`;

async function request<T>(url: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, body === undefined ? { cache: "no-store", signal } : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal,
  });
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(typeof error?.error === "string" ? error.error : `Request failed (${response.status}).`);
  }
  return response.json();
}

function readStash(path: SourcePath): { base: string; text: string } | null {
  try {
    const value = JSON.parse(localStorage.getItem(stashKey(path)) ?? "null");
    return value && typeof value.base === "string" && typeof value.text === "string" ? value : null;
  } catch { return null; }
}

export function useWorkspace(visible: boolean, onReplace?: (path: SourcePath, text: string) => void) {
  const buffers = useRef(new Map<SourcePath, Buffer>());
  const timers = useRef(new Map<SourcePath, ReturnType<typeof setTimeout>>());
  const fetching = useRef(new Set<SourcePath>());
  const opening = useRef(new Map<SourcePath, Promise<void>>());
  const working = useRef<boolean | null>(null);
  const mounted = useRef(false);
  const openSequence = useRef(0);
  const visibility = useRef(visible);
  const idleStreak = useRef(0);
  const pollNow = useRef<(() => void) | null>(null);
  const replace = useRef(onReplace);
  useLayoutEffect(() => { replace.current = onReplace; });
  const [snapshot, setSnapshot] = useState<Map<SourcePath, Buffer>>(new Map());
  const [files, setFiles] = useState<SourceList["files"]>([]);
  const [activePath, setActivePath] = useState<SourcePath | null>(null);
  const [build, setBuild] = useState<BuildStatus>(emptyBuild);
  const [run, setRun] = useState<RunState>({ working: false });
  const [error, setError] = useState<string | null>(null);
  const [pollError, setPollError] = useState<string | null>(null);

  const dispatch = useCallback(function apply(path: SourcePath, event: BufferEvent) {
    if (!mounted.current) return;
    const current = buffers.current.get(path);
    if (!current) return;
    const next = stepBuffer(current, event);
    buffers.current.set(path, next.buffer);
    setSnapshot(new Map(buffers.current));
    const schedule = (delay = 1000) => {
      clearTimeout(timers.current.get(path));
      timers.current.set(path, setTimeout(() => apply(path, { type: "idle" }), delay));
    };
    for (const effect of next.effects) {
      switch (effect.type) {
        case "save":
          void request<SaveResult>("/api/latex/file", effect.request).then((result) => {
            apply(path, { type: "answered", result });
            if (result.status === "saved" && mounted.current) {
              void request<SourceList>("/api/latex/files").then((list) => { if (mounted.current) setFiles(list.files); })
                .catch((cause: Error) => { if (mounted.current) setError(cause.message); });
            }
          }).catch((cause: Error) => apply(path, { type: "refused", message: cause.message }));
          break;
        case "fetch":
          if (fetching.current.has(path)) break;
          fetching.current.add(path);
          void request<SourceText>(`/api/latex/file?path=${encodeURIComponent(path)}`).then((disk) => {
            apply(path, { type: "fetched", disk });
          }).catch((cause: Error) => { if (mounted.current) setError(cause.message); })
            .finally(() => fetching.current.delete(path));
          break;
        case "stash":
        case "unstash":
          try {
            if (effect.type === "stash") localStorage.setItem(stashKey(path), JSON.stringify({ base: effect.base, text: effect.text }));
            else localStorage.removeItem(stashKey(path));
          } catch {
            setError("This browser could not keep a recovery copy. Keep this tab open until the text is saved.");
          }
          break;
        case "replace": replace.current?.(path, effect.text); break;
      }
    }
    if (event.type === "typed") { idleStreak.current = 0; schedule(); }
    if (event.type === "fetched" && current.sync.kind === "gone" && dirty(next.buffer)) schedule();
    if (event.type === "refused") schedule(Math.min(30_000, 1000 * 2 ** (next.buffer.sync.kind === "failed" ? next.buffer.sync.attempts - 1 : 0)));
  }, []);

  const open = useCallback(async (path: SourcePath) => {
    idleStreak.current = 0;
    const sequence = ++openSequence.current;
    try {
      if (!buffers.current.has(path)) {
        let pending = opening.current.get(path);
        if (!pending) {
          pending = request<SourceText>(`/api/latex/file?path=${encodeURIComponent(path)}`).then((disk) => {
            if (!mounted.current) return;
            const stash = readStash(path);
            buffers.current.set(path, { path, agreed: { text: stash?.base ?? disk.text, version: stash ? null : disk.version }, text: stash?.text ?? disk.text, editable: disk.editable, sync: { kind: "idle" } });
            if (stash) dispatch(path, { type: "typed", text: stash.text });
            setSnapshot(new Map(buffers.current));
          }).finally(() => opening.current.delete(path));
          opening.current.set(path, pending);
        }
        await pending;
      }
      if (mounted.current && sequence === openSequence.current) { setActivePath(path); setError(null); }
    } catch (cause) { if (mounted.current) setError((cause as Error).message); }
  }, [dispatch]);

  useEffect(() => {
    visibility.current = visible;
    idleStreak.current = 0;
    pollNow.current?.();
  }, [visible]);

  useEffect(() => {
    mounted.current = true;
    const controller = new AbortController();
    void request<SourceList>("/api/latex/files", undefined, controller.signal).then((list) => setFiles(list.files))
      .catch((cause: Error) => { if (!controller.signal.aborted) setError(cause.message); });
    const timeouts = timers.current;
    const openedBuffers = buffers.current;
    return () => {
      mounted.current = false;
      controller.abort();
      for (const timer of timeouts.values()) clearTimeout(timer);
      for (const buffer of openedBuffers.values()) {
        const next = stepBuffer(buffer, { type: "idle" });
        for (const effect of next.effects) {
          if (effect.type === "save") void fetch("/api/latex/file", {
            method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(effect.request), keepalive: true,
          }).catch(() => {});
        }
      }
    };
  }, []);

  useEffect(() => {
    let inFlight = false;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    let versions: string | null = null;
    const controller = new AbortController();
    const poll = async () => {
      if (inFlight || stopped) return;
      clearTimeout(timer);
      inFlight = true;
      try {
        const status = await request<WorkspaceStatus>("/api/latex/status", undefined, controller.signal);
        if (stopped) return;
        setPollError(null);
        const ended = working.current === true && !status.run.working;
        working.current = status.run.working;
        setBuild(status.build);
        setRun(status.run);
        for (const path of buffers.current.keys()) {
          dispatch(path, { type: "disk", version: status.versions[path] ?? null });
          if (ended || !status.run.working) dispatch(path, { type: "runEnded" });
        }
        const nextVersions = JSON.stringify(status.versions);
        const changed = versions !== null && versions !== nextVersions;
        if (changed) {
          const list = await request<SourceList>("/api/latex/files", undefined, controller.signal);
          if (!stopped) setFiles(list.files);
        }
        versions = nextVersions;
        const activeWork = status.run.working || Boolean(status.build.running) || status.build.queued || ended || changed;
        idleStreak.current = activeWork ? 0 : Math.min(idleStreak.current + 1, 4);
      } catch (cause) {
        if (!stopped) setPollError((cause as Error).message);
        idleStreak.current = 0;
      } finally {
        inFlight = false;
        if (!stopped) {
          const visibleNow = visibility.current && document.visibilityState === "visible";
          const delay = !visibleNow ? 5000
            : idleStreak.current <= 1 ? 1000
            : idleStreak.current === 2 ? 2000
            : idleStreak.current === 3 ? 4000
            : 5000;
          timer = setTimeout(poll, delay);
        }
      }
    };
    const wake = () => { idleStreak.current = 0; void poll(); };
    pollNow.current = poll;
    void poll();
    window.addEventListener("focus", wake);
    window.addEventListener(historyRestored, wake);
    document.addEventListener("visibilitychange", wake);
    return () => { stopped = true; pollNow.current = null; clearTimeout(timer); controller.abort(); window.removeEventListener("focus", wake); window.removeEventListener(historyRestored, wake); document.removeEventListener("visibilitychange", wake); };
  }, [dispatch]);

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if ([...buffers.current.values()].some((buffer) => dirty(buffer) || buffer.sync.kind === "sending")) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

  const recompile = useCallback(async (fresh = false) => {
    idleStreak.current = 0;
    try { setBuild(await request<BuildStatus>("/api/latex/build", { fresh })); }
    catch (cause) { setError((cause as Error).message); }
  }, []);
  const sync = useCallback(async (input: SyncRequest) => {
    try { return await request<SyncResult>("/api/latex/sync", input); }
    catch (cause) { setError((cause as Error).message); return { to: "nothing", reason: (cause as Error).message } as const; }
  }, []);

  return { run, files, buffers: snapshot, active: activePath ? snapshot.get(activePath) ?? null : null, build, error: error ?? pollError, open, dispatch, recompile, sync };
}
