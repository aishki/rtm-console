import { PageSkeleton } from "@/components/ui/Skeleton";

/** Shown at once on the way to this tab, until the page is ready: the page's containers, traced. */
export default function Loading() {
  return <PageSkeleton tab="console" />;
}
