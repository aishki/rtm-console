import type { ReactNode } from "react";
import { DevArea } from "@/components/dev/DevArea";

/** The Developer area (backlog item 39): rtmdevs only, one tab with its own section strip. */
export default function DeveloperLayout({ children }: { children: ReactNode }) {
  return <DevArea>{children}</DevArea>;
}
