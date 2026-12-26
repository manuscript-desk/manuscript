import { z } from "zod";

export interface FindInput { claim: string; query: string; limit?: number }

const text = z.string().max(300).regex(/\S/);
export const FIND_INPUT_SHAPE = { claim: text, query: text, limit: z.number().int().min(1).max(8).optional() };
const findInput = z.object(FIND_INPUT_SHAPE);

export function findInputError(raw: unknown): string | null {
  if (!raw || typeof raw !== "object") return "Give a claim and a search query.";
  const parsed = findInput.safeParse(raw);
  if (parsed.success) return null;
  const field = parsed.error.issues[0]?.path[0];
  return field === "limit" ? "limit must be an integer from 1 to 8." : `${field === "query" ? "query" : "claim"} must be a non-empty string of at most 300 characters.`;
}
