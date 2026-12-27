// MAVIS's level and what it has unlocked, computed from the same records the server reads.
import { useEffect, useState } from "react";
import { Lock, Unlock } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { HudCard } from "@/components/SharedUI";
import { EARNED_TITLES, loadTitles } from "../../supabase/functions/_shared/titles";
import { ABILITIES, loadAscension, xpForLevel, type Ascension } from "../../supabase/functions/_shared/ascension";

export default function AscensionCard() {
  const { user } = useAuth() as any;
  const [a, setA] = useState<Ascension | null>(null);
  const [error, setError] = useState("");
  const [titles, setTitles] = useState<Awaited<ReturnType<typeof loadTitles>> | null>(null);

  useEffect(() => {
    if (!user?.id) return;
    loadAscension(supabase, user.id).then(setA).catch((e) => setError(e.message));
    loadTitles(supabase, user.id).then(setTitles).catch((e) => setError(e.message));
  }, [user?.id]);

  if (error) return <p className="text-sm text-destructive">{error}</p>;
  if (!a) return null;
  const from = xpForLevel(a.level);
  const pct = Math.min(100, Math.round(((a.xp - from) / (a.nextAt - from)) * 100));

  return (
    <HudCard>
      <p className="text-[10px] font-mono uppercase tracking-widest text-muted-foreground mb-2">MAVIS</p>
      <p className="text-lg font-mono font-bold">Level {a.level} <span className="text-xs text-muted-foreground font-normal">{a.nextAt - a.xp} XP to {a.level + 1}</span></p>
      <div className="h-1.5 rounded bg-muted my-2"><div className="h-full rounded bg-primary" style={{ width: `${pct}%` }} /></div>
      <ul className="space-y-2 mt-3">
        {ABILITIES.map((x) => {
          const open = a.unlocked.includes(x.id);
          return (
            <li key={x.id} className={`flex gap-2 text-sm font-mono ${open ? "" : "text-muted-foreground"}`}>
              {open ? <Unlock size={14} className="mt-0.5 shrink-0 text-primary" /> : <Lock size={14} className="mt-0.5 shrink-0" />}
              <span><b>{x.name}</b> {x.does}{!open && ` Needs MAVIS ${x.mavis} and you ${x.you}.`}</span>
            </li>
          );
        })}
      </ul>
      <p className="text-xs font-mono text-muted-foreground mt-3">MAVIS earns XP from your chats, what it remembers, actions it completes and quests you clear.</p>
      {titles && (
        <div className="mt-4 border-t border-border/50 pt-3">
          <p className="text-[10px] font-mono uppercase tracking-widest text-muted-foreground mb-2">Titles · +{titles.pct}% quest XP</p>
          <ul className="space-y-1 text-sm font-mono">
            {EARNED_TITLES.map((t) => {
              const has = titles.earned.some((e) => e.name === t.name);
              return <li key={t.name} className={has ? "" : "text-muted-foreground"}><b>{t.name}</b> +{t.pct}%{!has && ` · ${t.need}`}</li>;
            })}
          </ul>
        </div>
      )}
    </HudCard>
  );
}
