import { useEffect } from "react";
import { useLocation } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";

/** Records each page opened, so unused pages can be folded away later. A failed write is ignored. */
export function usePageVisits(userId: string | undefined) {
  const { pathname } = useLocation();
  useEffect(() => {
    if (!userId) return;
    void (supabase as any).from("page_visits").insert({ user_id: userId, path: pathname.slice(0, 120) }).then(() => {}, () => {});
  }, [userId, pathname]);
}
