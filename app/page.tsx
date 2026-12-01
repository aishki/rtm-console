import { redirect } from "next/navigation";
import { safeNext } from "@/lib/server/next";
import { readSession } from "@/lib/server/session";

// The sign-in screen. Signed-in people go on to the page they asked for (the console by default;
// the console shell sends roles that cannot open it on to their first allowed tab).
// Placeholder until the sign-in screen lands (Task 11).
export default async function Home({ searchParams }: { searchParams: Promise<{ next?: string | string[] }> }) {
  const { next } = await searchParams;
  const session = await readSession();
  if (session && !("denied" in session)) redirect(safeNext(Array.isArray(next) ? next[0] : next));
  return <main style={{ padding: 32 }}>Sign-in screen coming in Task 11</main>;
}
