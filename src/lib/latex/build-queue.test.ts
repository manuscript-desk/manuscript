import { expect, it } from "vitest";
import { stepQueue, type Queue } from "./build-queue";

it("folds repeated wants into one build, with fresh winning", () => {
  let queue: Queue = { kind: "idle" };
  for (const fresh of [false, true, false]) queue = stepQueue(queue, { type: "want", fresh });
  expect(queue).toEqual({ kind: "waiting", fresh: true });
  queue = stepQueue(queue, { type: "start" });
  expect(queue).toEqual({ kind: "running", next: null });
  expect(stepQueue(queue, { type: "finish" })).toEqual({ kind: "idle" });
});

it("keeps a running build single-flight and folds wants into one follow-up", () => {
  let queue: Queue = { kind: "running", next: null };
  for (const fresh of [false, true, false]) queue = stepQueue(queue, { type: "want", fresh });
  expect(stepQueue(queue, { type: "start" })).toEqual(queue);
  expect(stepQueue(queue, { type: "finish" })).toEqual({ kind: "waiting", fresh: true });
});

it("ignores finish and start when no matching work exists", () => {
  expect(stepQueue({ kind: "idle" }, { type: "finish" })).toEqual({ kind: "idle" });
  expect(stepQueue({ kind: "idle" }, { type: "start" })).toEqual({ kind: "idle" });
});
