import type { OrgId } from "@/lib/orgs";

// Which floor a session looks at: a Genesys org's, or (Admins only) its own private simulator or demo floor.

export type FloorChoice = OrgId | "sim" | "demo";
