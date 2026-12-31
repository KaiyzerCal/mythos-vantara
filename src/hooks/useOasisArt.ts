import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";

/** Painted pictures by key: b-<building>, n-<resident>, p-<place>. */
export type Art = Record<string, HTMLImageElement>;
export const artKey = (kind: "building" | "npc", id: string, place = false) => `${kind === "npc" ? "n" : place ? "p" : "b"}-${id}`;

/** Loads the city's pictures and, while the page is open, has the blanks painted one at a time. */
export function useOasisArt() {
  const [art, setArt] = useState<Art>({});
  const [missing, setMissing] = useState(0);

  useEffect(() => {
    let live = true;
    const loading = new Set<string>();
    const show = (urls: Record<string, string>) => {
      for (const [k, url] of Object.entries(urls)) {
        if (loading.has(k)) continue;
        loading.add(k);
        const img = new Image();
        img.crossOrigin = "anonymous";
        img.onload = () => { if (live) setArt((a) => ({ ...a, [k]: img })); };
        img.src = url;
      }
    };
    (async () => {
      let action = "art", failed = 0;
      // Three misses in a row means the painter is down; the next visit tries again.
      while (live && failed < 3) {
        const { data, error } = await supabase.functions.invoke("mavis-oasis", { body: { action } });
        if (!live) return;
        if (error || !data?.urls) { failed++; continue; }
        failed = 0;
        show(data.urls);
        setMissing(data.missing);
        if (!data.missing) return;
        action = "paint";
      }
      if (live) setMissing(0);
    })();
    return () => { live = false; };
  }, []);

  return { art, missing };
}
