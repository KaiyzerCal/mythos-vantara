import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";

export interface DigestingStatus {
  pathway: string; sequence: string; seq_number: number; proficiency: number;
  digesting: boolean; day: number; of: number; opens_on: string | null;
  asks: string; acting_quest_open: boolean; acting_title: string;
}

// The Black Sun's current sequence holds at 99% for its first seven days. One small read per screen; a failure just hides the banner.
export function useDigestingStatus(): DigestingStatus | null {
  const [status, setStatus] = useState<DigestingStatus | null>(null);
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const { data: { session } } = await supabase.auth.getSession();
        if (!session?.access_token) return;
        const { data } = await supabase.functions.invoke("mavis-actions", {
          body: { actions: [{ type: "get_digesting_status", params: {} }] },
          headers: { Authorization: `Bearer ${session.access_token}` },
        });
        const r = data?.results?.[0];
        if (alive && r?.success !== false) setStatus((r?.data?.status ?? null) as DigestingStatus | null);
      } catch { /* the banner is optional */ }
    })();
    return () => { alive = false; };
  }, []);
  return status;
}
