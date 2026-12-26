import { z } from "zod";
import { FOLDER, LABEL, NAME, UPLOAD_LIMIT_BYTES } from "./names";
import type { FigureCommand, FigurePath, FigureUndo, FloatLabel } from "./types";

export const UPLOAD_LIMIT_BASE64 = Math.ceil(UPLOAD_LIMIT_BYTES / 3) * 4;

const label = z.string().max(80).regex(LABEL);
const heading = z.string().regex(/^(chap|sec):[\w:.-]{1,200}$/);
const caption = z.string().trim().min(1).max(2000);

export const FIGURE_COMMAND_FIELDS = {
  add: { folder: z.string().max(130).regex(FOLDER), name: z.string().regex(NAME), data: z.base64().max(UPLOAD_LIMIT_BASE64) },
  place: { file: z.string().min(1).max(512), heading, into: z.enum(["plan", "prose"]), kind: z.enum(["figure", "table"]), caption, label },
  move: { label, heading },
  caption: { label, caption },
  undo: { token: z.uuid() },
} satisfies Record<FigureCommand["type"], z.ZodRawShape>;

export const FIGURE_COMMAND_TYPES = Object.keys(FIGURE_COMMAND_FIELDS) as FigureCommand["type"][];

export const FigureCommandSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("add"), ...FIGURE_COMMAND_FIELDS.add }),
  z.strictObject({ type: z.literal("place"), ...FIGURE_COMMAND_FIELDS.place }),
  z.strictObject({ type: z.literal("move"), ...FIGURE_COMMAND_FIELDS.move }),
  z.strictObject({ type: z.literal("caption"), ...FIGURE_COMMAND_FIELDS.caption }),
  z.strictObject({ type: z.literal("undo"), ...FIGURE_COMMAND_FIELDS.undo }),
]);

export const McpFigureAddInputSchema = z.strictObject({
  ...FIGURE_COMMAND_FIELDS.add,
  folder: FIGURE_COMMAND_FIELDS.add.folder.optional(),
});

export function toFigureCommand(input: z.output<typeof FigureCommandSchema>): FigureCommand {
  switch (input.type) {
    case "add": return input;
    case "place": return { ...input, file: input.file as FigurePath };
    case "move":
    case "caption": return { ...input, label: input.label as FloatLabel };
    case "undo": return { ...input, token: input.token as FigureUndo };
  }
}
