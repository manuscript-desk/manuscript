import { z } from "zod";

export { backup, createBackupService } from "./service";

export const BACKUP_ACTION = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("now"), acknowledge: z.literal("mass-deletion").optional() }),
  z.strictObject({ kind: z.literal("reveal") }),
]);
