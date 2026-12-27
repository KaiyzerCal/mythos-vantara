// Tabs the user has hidden. Kept on the account, so the phone and the computer agree.
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";

export const lastTabKey = (hubId: string) => `vantara.tab.${hubId}`;

export function useHiddenTabs() {
  const { user } = useAuth() as any;
  const hidden: string[] = user?.user_metadata?.hidden_tabs ?? [];
  // updateUser fires USER_UPDATED, which refreshes `user` wherever it is read.
  async function toggle(to: string) {
    const next = hidden.includes(to) ? hidden.filter((t) => t !== to) : [...hidden, to];
    const { error } = await supabase.auth.updateUser({ data: { hidden_tabs: next } });
    if (error) toast.error(`Could not save: ${error.message}`);
  }
  return { hidden, toggle };
}
