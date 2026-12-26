import { z } from "zod";

export const writerIdSchema = z.uuid();
export const instant = z.string().refine((value) => /^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value)));
export const ownerSchema = z.strictObject({ format: z.literal(1), writerId: writerIdSchema, createdAt: instant });

export type BackupOwner = z.infer<typeof ownerSchema>;
