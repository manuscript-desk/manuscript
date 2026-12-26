import { z } from "zod";

export const DEFAULT_MAX_AGE_DAYS = 7;
export const AGE_LIMIT_PRESETS = [1, 3, 7, 14, 30] as const;
export const MIN_AGE_LIMIT_DAYS = 1;
export const MAX_AGE_LIMIT_DAYS = 90;
export const MS_PER_DAY = 86_400_000;

const days = z.number().int().min(MIN_AGE_LIMIT_DAYS).max(MAX_AGE_LIMIT_DAYS);
const timeMachine = z.enum(["excluded", "included", "unknown"]);
const timestamp = z.iso.datetime({ precision: 3 });
const recorded = { signedInAt: timestamp, reuseFrom: timestamp, expiresAt: timestamp };
const session = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("none") }),
  z.strictObject({ kind: z.literal("unrecorded") }),
  z.strictObject({ kind: z.literal("forgetting") }),
  z.strictObject({ kind: z.literal("recorded"), ...recorded }),
  z.strictObject({ kind: z.literal("expired"), ...recorded }),
]);

export const oxfordSessionViewSchema = z.strictObject({ configured: z.boolean(), session, maxAgeDays: days.nullable(), timeMachine, busy: z.boolean() });
export type OxfordSessionView = z.infer<typeof oxfordSessionViewSchema>;
export type OxfordSessionStatus = OxfordSessionView["session"];
export type TimeMachineExclusion = OxfordSessionView["timeMachine"];
export type ForgetOxfordSessionResult = { ok: true } | { ok: false; code: "busy" | "profile-in-use"; message: string };

export const patchOxfordSessionSchema = z.strictObject({ maxAgeDays: days });
export const deleteOxfordSessionSchema = z.strictObject({ confirm: z.literal("forget") });

export function formatSessionAge(signedInAt: string, nowMs: number): string {
  const minutes = Math.floor((nowMs - Date.parse(signedInAt)) / 60_000);
  const unit = minutes >= 1440 ? "day" : minutes >= 60 ? "hour" : "minute";
  const count = Math.floor(minutes / (unit === "day" ? 1440 : unit === "hour" ? 60 : 1));
  return count > 0 ? `Signed in ${count} ${unit}${count === 1 ? "" : "s"} ago` : "Signed in just now";
}
