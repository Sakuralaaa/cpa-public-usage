import { getPublicSnapshot } from "@/lib/service";
import { Dashboard } from "./dashboard";

export const dynamic = "force-dynamic";

export default async function Page() {
  // Server render uses the same cached, whitelisted snapshot as /api/public.
  const snapshot = await getPublicSnapshot().catch(() => null);
  return <Dashboard initial={snapshot} />;
}
