import type { ReactNode } from "react";
import { WritingSplit } from "@/components/writing/split";

export default function WritingLayout({ children }: { children: ReactNode }) {
  return <WritingSplit>{children}</WritingSplit>;
}
