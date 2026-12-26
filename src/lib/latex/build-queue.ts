export type Queue =
  | { kind: "idle" }
  | { kind: "waiting"; fresh: boolean }
  | { kind: "running"; next: { fresh: boolean } | null };

export type QueueEvent = { type: "want"; fresh: boolean } | { type: "start" } | { type: "finish" };

export function stepQueue(queue: Queue, event: QueueEvent): Queue {
  switch (event.type) {
    case "want":
      if (queue.kind === "running") return { kind: "running", next: { fresh: event.fresh || (queue.next?.fresh ?? false) } };
      return { kind: "waiting", fresh: event.fresh || (queue.kind === "waiting" && queue.fresh) };
    case "start":
      return queue.kind === "waiting" ? { kind: "running", next: null } : queue;
    case "finish":
      return queue.kind === "running" ? queue.next ? { kind: "waiting", fresh: queue.next.fresh } : { kind: "idle" } : queue;
  }
}
