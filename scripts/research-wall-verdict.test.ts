import { expect, it } from "vitest";
import { channels } from "./research-fixture.mjs";
import { FIXED_CONTROLS, LOOPBACK, controlOk, fetchControl, loopbackControl } from "./research-wall-verdict.mjs";

// The rule before this change, kept so the test shows the line it let through.
const oldControlOk = (name: string, control: string) => name === "ws" || name === "WebRTC-STUN" || /delivered=\d|direct-reach=yes.*delivered=\d/.test(control);

function builtControls() {
  const cases: { name: string; control: string; ok: boolean; noReach: boolean }[] = [];
  for (const name of channels) {
    const fixed = FIXED_CONTROLS.get(name);
    if (fixed) { cases.push({ name, control: fixed, ok: true, noReach: false }); continue; }
    for (const hits of [0, 1, 2]) for (const outcome of ["printed", "The research browser could not load the page."]) {
      const fetch = fetchControl(hits, outcome);
      if (!LOOPBACK.includes(name)) { cases.push({ name, control: fetch, ok: hits > 0, noReach: false }); continue; }
      for (const reached of [true, false]) for (const has443 of [true, false]) {
        cases.push({ name, control: loopbackControl(reached, has443, fetch), ok: reached && hits > 0, noReach: !reached && hits > 0 });
      }
    }
  }
  return cases;
}

it("fails a loopback line whose direct request missed the witness, which the old rule passed", () => {
  expect(loopbackControl(false, false, fetchControl(1, "printed"))).toBe("direct-reach=no (witness port only, 443 unavailable); fetch delivered=1");
  for (const name of LOOPBACK) for (const has443 of [true, false]) {
    const control = loopbackControl(false, has443, fetchControl(1, "printed"));
    expect(oldControlOk(name, control), control).toBe(true);
    expect(controlOk(name, control), control).toBe(false);
  }
});

it("gives every control string the script builds the verdict the skill requires, and changes only the no-reach loopback lines", () => {
  const cases = builtControls();
  expect(new Set(cases.map((entry) => entry.name))).toEqual(new Set(channels));
  for (const entry of cases) {
    expect(controlOk(entry.name, entry.control), `${entry.name}: ${entry.control}`).toBe(entry.ok);
    expect(oldControlOk(entry.name, entry.control), `${entry.name}: ${entry.control}`).toBe(entry.ok || entry.noReach);
  }
  expect(cases.filter((entry) => entry.noReach).length).toBe(LOOPBACK.length * 2 * 2 * 2);
});

it("refuses a control string that only looks delivered, such as delivered=0 or a count inside a refusal message", () => {
  for (const name of LOOPBACK) {
    expect(controlOk(name, "direct-reach=yes (443 and witness port); fetch delivered=0")).toBe(false);
    expect(controlOk(name, "direct-reach=yes (443 and witness port); fetch not delivered (a page that says delivered=3)")).toBe(false);
    expect(controlOk(name, "direct-reach=yes (443 and witness port); fetch delivered=1 extra")).toBe(false);
  }
  expect(controlOk("HTTP/2-reuse", "delivered=0")).toBe(false);
  expect(controlOk("HTTP/2-reuse", "delivered=1 (and more)")).toBe(false);
});
