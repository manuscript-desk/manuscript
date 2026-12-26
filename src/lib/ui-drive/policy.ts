export interface UiStep {
  ref: string;
  action: string;
  args?: unknown[];
  component?: string;
  label?: string;
  confirm?: string;
}

export const DESK_TOOL_NAMES = ["mcp__desk__snapshot", "mcp__desk__act", "mcp__desk__query"] as const;

// Actions that only change what the author sees. Keep, undo, commit and press are not here.
export const ALLOWED_ACTIONS = ["setValue", "setChecked", "show"] as const;

interface Control {
  components: readonly string[];
  label: string;
  action: (typeof ALLOWED_ACTIONS)[number];
  args: (args: unknown[]) => boolean;
}

const PLAN_FILTERS = new Set(["all", "todo"]);
const PANELS = new Set(["agent", "changes"]);

export const ALLOWED_CONTROLS: readonly Control[] = [
  {
    components: ["tabs"],
    label: "Panel",
    action: "setValue",
    args: (args) => args.length === 1 && typeof args[0] === "string" && PANELS.has(args[0]),
  },
  {
    components: ["switch"],
    label: "LaTeX source",
    action: "setChecked",
    args: (args) => args.length === 1 && typeof args[0] === "boolean",
  },
  {
    components: ["toggle"],
    label: "Plan items",
    action: "setValue",
    args: (args) => {
      if (args.length !== 1) return false;
      const [value] = args;
      return Array.isArray(value) && value.length === 1 && typeof value[0] === "string" && PLAN_FILTERS.has(value[0]);
    },
  },
  {
    components: ["change-list"],
    label: "Changes to review",
    action: "show",
    args: (args) => args.length === 1 && typeof args[0] === "string" && args[0] !== "",
  },
];

const ACTIONS: readonly string[] = ALLOWED_ACTIONS;

// The server sees a ref, not a component, so it can check the action only.
export function checkStep(step: unknown): { ok: true } | { ok: false; message: string } {
  if (typeof step !== "object" || step === null) return { ok: false, message: "A step must be an object." };
  const { ref, action } = step as { ref?: unknown; action?: unknown };
  if (typeof ref !== "string" || ref === "" || typeof action !== "string") {
    return { ok: false, message: "A step needs a ref and an action." };
  }
  if (!ACTIONS.includes(action)) {
    return {
      ok: false,
      message: `The desk lets you use only ${ALLOWED_ACTIONS.join(", ")}. '${action}' is for the author. Tell the author what to press.`,
    };
  }
  return { ok: true };
}

export function allowStep(step: UiStep): boolean {
  if (step.confirm) return false;
  if (!ACTIONS.includes(step.action)) return false;
  const args = step.args ?? [];
  return ALLOWED_CONTROLS.some(
    (control) =>
      step.component !== undefined &&
      control.components.includes(step.component) &&
      step.label === control.label &&
      step.action === control.action &&
      control.args(args),
  );
}
