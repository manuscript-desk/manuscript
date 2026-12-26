import { expect } from "vitest";
import { NO_EXPECT_LINE } from "@/lib/research/search";
import { expectationError } from "@/lib/research/tools";

export const candidateBlocks = (text: string) => text.split("\n\n").filter((block) => /^\d+\. /.test(block));

export function expectLinesPass(text: string): string {
  for (const block of candidateBlocks(text)) {
    const lines = block.split("\n");
    const hints = lines.filter((line) => line.startsWith("expect: "));
    if (lines.includes(NO_EXPECT_LINE)) expect(hints).toEqual([]);
    else expect(hints.map((line) => expectationError(JSON.parse(line.slice("expect: ".length))))).toEqual([null]);
  }
  return text;
}
