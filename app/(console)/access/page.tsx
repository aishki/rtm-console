import { redirect } from "next/navigation";

/** Access moved into the Developer area (backlog item 39). Old links and bookmarks land there. */
export default function AccessPage() {
  redirect("/developer/access");
}
