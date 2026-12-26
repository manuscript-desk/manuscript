import type { createAgent } from "@ui-sdk/react/agent";

type Agent = ReturnType<typeof createAgent>;

// Both createAgent instances share the SDK's retired controls, including their flattened values in act results.
export function currentControls(agent: Agent): Agent {
  const present = (entries: ReturnType<Agent["snapshot"]>) => entries.filter((entry) => !entry.offPage);
  const refOf = (name: string) => name.split(" ", 1)[0];
  return {
    ...agent,
    snapshot: () => present(agent.snapshot()),
    async query(input) {
      const result = await agent.query(input);
      return Array.isArray(result) ? present(result) : result;
    },
    async act(input, options) {
      const beforeLive = present(agent.snapshot());
      const beforeRefs = new Set(beforeLive.map((entry) => entry.ref));
      const result = await agent.act(input, options);
      const afterAll = agent.snapshot();
      const afterLive = present(afterAll);
      const retiredRefs = new Set(afterAll.filter((entry) => entry.offPage).map((entry) => entry.ref));
      const onThisPage = [...beforeLive, ...afterLive];
      const steps = result.steps.map((step) => ({ ...step,
        ...(step.gone && { gone: step.gone.filter((name) => beforeRefs.has(refOf(name))) }),
        ...(step.changes && { changes: step.changes.filter((change) => onThisPage.some((entry) => entry.component === change.component && entry.label === change.label)) }),
      }));
      return { ...result, steps, values: Object.fromEntries(Object.entries(result.values).filter(([key]) => !retiredRefs.has(refOf(key)))),
        appeared: present(result.appeared), ...(result.open && { open: present(result.open) }) };
    },
  };
}
