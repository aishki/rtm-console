import { redirect } from "next/navigation";
import { SignIn } from "@/components/chrome/SignIn";
import { env } from "@/lib/env";
import { landingFor, safeNext } from "@/lib/server/next";
import { readSession } from "@/lib/server/session";

// The sign-in screen. Signed-in people go on to the page they asked for, else their role's first tab.
export default async function Home({ searchParams }: { searchParams: Promise<{ next?: string | string[] }> }) {
  const raw = (await searchParams).next;
  const next = Array.isArray(raw) ? raw[0] : raw;
  const session = await readSession();
  if (session && !("denied" in session)) redirect(landingFor(next, session.me.role));
  return <SignIn next={next === undefined ? undefined : safeNext(next)} supportUrl={env().NEXT_PUBLIC_SUPPORT_URL} />;
}
