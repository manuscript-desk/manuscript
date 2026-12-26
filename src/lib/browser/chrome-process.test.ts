import { spawn } from "node:child_process";
import { afterEach, expect, it, vi } from "vitest";
import { ownsChrome, processStart, processStatus, sameProcess } from "./chrome-process.mjs";

afterEach(() => { vi.unstubAllEnvs(); });

it("reads one start time for a PID whatever the caller's time zone and locale", async () => {
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30_000)", "--", "--remote-debugging-pipe", "--user-data-dir=/tmp/zone-check"], { stdio: "ignore" });
  await new Promise((resolve) => child.once("spawn", resolve));
  try {
    const pid = child.pid!;
    const readings: (string | null)[] = [];
    for (const [zone, locale] of [["America/Los_Angeles", "C"], ["Asia/Tokyo", "C"], ["UTC", "fr_FR.UTF-8"], ["Asia/Tokyo", "de_DE.UTF-8"]]) {
      vi.stubEnv("TZ", zone); vi.stubEnv("LC_ALL", locale); vi.stubEnv("LC_TIME", locale); vi.stubEnv("LANG", locale);
      readings.push(await processStart(pid));
    }
    expect(readings[0]).toMatch(/^[A-Z][a-z]{2} [A-Z][a-z]{2} +\d+ \d\d:\d\d:\d\d \d{4}$/);
    expect(new Set(readings)).toEqual(new Set([readings[0]]));
    const chrome = { pid, started: readings[0]!, profile: "/tmp/zone-check" };
    vi.stubEnv("TZ", "Pacific/Auckland"); vi.stubEnv("LC_ALL", "fr_FR.UTF-8");
    expect((await processStatus(pid))?.started).toBe(chrome.started);
    expect(await sameProcess(pid, chrome.started)).toBe(true);
    expect(await ownsChrome(chrome)).toBe(true);
  } finally { child.kill("SIGKILL"); }
});
