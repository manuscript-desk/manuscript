// @vitest-environment jsdom
import "@/test/dom";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SaveRequest, SaveResult, SourcePath, SourceText, Version, WorkspaceStatus } from "@/lib/latex/types";
import { useWorkspace } from "./use-workspace";

const path = "thesis/a.tex" as SourcePath;
const otherPath = "thesis/b.tex" as SourcePath;
const version = (text: string) => text as Version;
let disk: SourceText;
let status: WorkspaceStatus;
let answer: SaveResult;
let saves: SaveRequest[];
let statusCalls: number;

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  disk = { path, text: "base", version: version("base"), editable: true };
  status = { versions: { [path]: disk.version, [otherPath]: version("other") }, run: { working: false }, build: { running: null, queued: false, shown: null, last: null } };
  answer = { status: "saved", version: version("saved"), merged: null };
  saves = [];
  statusCalls = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/latex/files") return Response.json({ files: [{ path, role: "main" }, { path: otherPath, role: "chapter" }] });
    if (url === "/api/latex/status") { statusCalls++; return Response.json(status); }
    if (init?.method === "POST") { saves.push(JSON.parse(String(init.body))); return Response.json(answer); }
    return Response.json(url.includes(encodeURIComponent(otherPath)) ? { ...disk, path: otherPath, text: "other" } : disk);
  }));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

async function tick(ms = 1000) { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); }
async function start(visible = true) {
  const hook = renderHook(({ visible }) => useWorkspace(visible), { initialProps: { visible } });
  await act(async () => { await hook.result.current.open(path); });
  return hook;
}

describe("workspace requests and recovery", () => {
  it("saves once one second after the last keystroke and clears the recovery copy", async () => {
    const hook = await start();
    act(() => hook.result.current.dispatch(path, { type: "typed", text: "first" }));
    await tick(900);
    act(() => hook.result.current.dispatch(path, { type: "typed", text: "mine" }));
    await tick(999);
    expect(saves).toEqual([]);
    expect(JSON.parse(localStorage.getItem(`manuscript:latex:${path}`)!)).toEqual({ base: "base", text: "mine" });
    await tick(1);
    expect(saves).toEqual([{ path, base: "base", text: "mine", onConflict: "refuse" }]);
    expect(hook.result.current.active?.text).toBe("mine");
    expect(localStorage.getItem(`manuscript:latex:${path}`)).toBeNull();
  });
  it("restores a stash against its original base after the disk moved", async () => {
    localStorage.setItem(`manuscript:latex:${path}`, JSON.stringify({ base: "old base", text: "recovered" }));
    const hook = await start();
    expect(hook.result.current.active?.text).toBe("recovered");
    await tick();
    expect(saves[0]).toEqual({ path, base: "old base", text: "recovered", onConflict: "refuse" });
  });
  it("keeps each file's text when switching and warns before closing dirty buffers", async () => {
    const hook = await start();
    act(() => hook.result.current.dispatch(path, { type: "typed", text: "mine" }));
    await act(async () => { await hook.result.current.open(otherPath); });
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    await act(async () => { await hook.result.current.open(path); });
    expect(hook.result.current.active?.text).toBe("mine");
  });
  it("holds text while a run works and sends it when polling sees the run end", async () => {
    status.run = { working: true, runId: "run", sectionId: "intro" };
    answer = { status: "held", sectionId: "intro" };
    const hook = await start();
    act(() => hook.result.current.dispatch(path, { type: "typed", text: "mine" }));
    await tick();
    expect(hook.result.current.active?.sync.kind).toBe("held");
    expect(hook.result.current.run).toEqual({ working: true, runId: "run", sectionId: "intro" });
    expect(saves).toHaveLength(1);
    status.run = { working: false };
    answer = { status: "saved", version: version("both"), merged: "both" };
    await tick();
    expect(saves).toHaveLength(2);
    expect(hook.result.current.active?.text).toBe("both");
    expect(hook.result.current.run).toEqual({ working: false });
  });
  it("fetches changed clean files without overwriting typing that arrives during the fetch", async () => {
    const replace = vi.fn();
    const hook = renderHook(() => useWorkspace(true, replace));
    await act(async () => { await hook.result.current.open(path); });
    disk = { ...disk, text: "external", version: version("external") };
    status.versions[path] = disk.version;
    let release!: (response: Response) => void;
    const fetcher = vi.mocked(fetch);
    const original = fetcher.getMockImplementation()!;
    fetcher.mockImplementation((url, init) => url === `/api/latex/file?path=${encodeURIComponent(path)}`
      ? new Promise((resolve) => { release = resolve; }) : original(url, init));
    await tick();
    expect(release).toBeTypeOf("function");
    act(() => hook.result.current.dispatch(path, { type: "typed", text: "mine" }));
    await act(async () => release(Response.json(disk)));
    expect(hook.result.current.active?.text).toBe("mine");
    expect(replace).not.toHaveBeenCalled();
    expect(saves).toEqual([]);
  });
  it("polls slowly while hidden, immediately on focus and never overlaps requests", async () => {
    const hook = await start(false);
    expect(statusCalls).toBe(1);
    await tick(4999);
    expect(statusCalls).toBe(1);
    await tick(1);
    expect(statusCalls).toBe(2);
    let release!: (value: Response) => void;
    const fetcher = vi.mocked(fetch);
    fetcher.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    act(() => { window.dispatchEvent(new Event("focus")); window.dispatchEvent(new Event("focus")); });
    hook.rerender({ visible: true });
    await tick(5000);
    expect(fetcher.mock.calls.filter(([url]) => url === "/api/latex/status")).toHaveLength(3);
    await act(async () => release(Response.json(status)));
    await tick(1000);
    expect(statusCalls).toBe(3);
  });
  it("flushes a pending save with keepalive on unmount and stops later polls and timers", async () => {
    const hook = await start();
    act(() => hook.result.current.dispatch(path, { type: "typed", text: "mine" }));
    hook.unmount();
    expect(saves).toEqual([{ path, base: "base", text: "mine", onConflict: "refuse" }]);
    expect(vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === "POST")?.[1]?.keepalive).toBe(true);
    expect(JSON.parse(localStorage.getItem(`manuscript:latex:${path}`)!)).toEqual({ base: "base", text: "mine" });
    const calls = vi.mocked(fetch).mock.calls.length;
    await tick(10_000);
    expect(vi.mocked(fetch).mock.calls).toHaveLength(calls);
    expect(saves).toHaveLength(1);
  });
  it("clears a transient polling error as soon as a later status poll succeeds", async () => {
    const hook = await start();
    const fetcher = vi.mocked(fetch);
    const original = fetcher.getMockImplementation()!;
    let fail = true;
    fetcher.mockImplementation((url, init) => url === "/api/latex/status" && fail
      ? Promise.reject(new Error("Network offline"))
      : original(url, init));
    await tick(1000);
    expect(hook.result.current.error).toBe("Network offline");
    fail = false;
    await tick(1000);
    expect(hook.result.current.error).toBeNull();
  });
});
