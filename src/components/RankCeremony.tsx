// A full-screen moment the first time the app sees a higher rank than last time.
import { useEffect, useState } from "react";
import { useLocation } from "react-router-dom";
import { motion } from "framer-motion";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { RANK_COLORS, type Rank } from "@/types/rpg";
import { isRankUp } from "@/lib/gates";
import { feel } from "@/lib/feel";

export default function RankCeremony() {
  const { user } = useAuth() as any;
  const { pathname } = useLocation();
  const [risen, setRisen] = useState<{ rank: Rank; level: number } | null>(null);

  const [tick, setTick] = useState(0);

  useEffect(() => {
    const bump = () => setTick((n) => n + 1);
    window.addEventListener("vantara:progress", bump);
    return () => window.removeEventListener("vantara:progress", bump);
  }, []);

  useEffect(() => {
    if (!user?.id) return;
    supabase.from("profiles").select("rank, level").eq("id", user.id).maybeSingle().then(({ data }) => {
      if (!data?.rank) return;
      const key = `vantara.rankSeen.${user.id}`;
      const seen = localStorage.getItem(key);
      localStorage.setItem(key, data.rank);
      if (isRankUp(seen, data.rank)) feel("level");
      if (isRankUp(seen, data.rank)) setRisen({ rank: data.rank as Rank, level: Number(data.level) });
    });
  }, [user?.id, pathname, tick]);

  if (!risen) return null;
  const color = RANK_COLORS[risen.rank] ?? "#FFD700";
  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/90" role="dialog" aria-label="Rank up">
      <motion.div initial={{ scale: 0.6, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={{ duration: 0.8 }} className="text-center px-6">
        <p className="text-xs font-mono uppercase tracking-[0.4em] text-muted-foreground">The System acknowledges</p>
        <p className="mt-4 text-8xl font-bold font-mono" style={{ color, textShadow: `0 0 48px ${color}` }}>{risen.rank}</p>
        <p className="mt-4 text-sm font-mono text-foreground">Rank up. Level {risen.level}.</p>
        <button onClick={() => setRisen(null)} className="mt-8 px-6 py-2 rounded border text-xs font-mono uppercase tracking-widest" style={{ borderColor: color, color }}>
          Rise
        </button>
      </motion.div>
    </div>
  );
}
