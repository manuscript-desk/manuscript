export const TITLE_MAX = 200;
export const SUBTITLE_MAX = 300;

export type TitleField = "title" | "subtitle";

/** Plain text. An omitted field is left as it is on disk. subtitle "" clears the subtitle. */
export interface TitleEdit {
  title?: string;
  subtitle?: string;
}

export type TitleResult =
  | { status: "saved" }
  | { status: "unchanged" }
  | { status: "held"; sectionId: string }
  | { status: "moved" }
  | { status: "refused"; field: TitleField; message: string };

/** What the dialog is seeded with. markup: the stored LaTeX is not what the plain writer would write. */
export interface TitleView {
  text: string;
  markup: boolean;
}
