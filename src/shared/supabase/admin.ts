import "server-only";

import { createClient } from "@supabase/supabase-js";
import type { Database } from "./database.types";
import { supabaseServiceKey, supabaseUrl } from "./env";

// Service-role client: bypasses RLS. Only for server-side writes to tables
// with no policies (e.g. leads). Never expose to the client bundle — the
// server-only import makes that a build error.
export function createAdminClient() {
  return createClient<Database>(
    supabaseUrl(),
    supabaseServiceKey(),
    { auth: { persistSession: false, autoRefreshToken: false } }
  );
}
