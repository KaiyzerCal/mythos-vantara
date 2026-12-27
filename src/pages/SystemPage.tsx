// The System: today's ritual and the last seven days, on one screen.
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Cpu } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { PageHeader, HudCard } from "@/components/SharedUI";
import AscensionCard from "@/components/AscensionCard";
import { buildRitual, buildWeek, clock, nyDate, type SysCalendar } from "../../supabase/functions/_shared/system";
import { loadSystem } from "../../supabase/functions/_shared/systemLoad";

type State = { today: ReturnType<typeof buildRitual>; week: ReturnType<typeof buildWeek> };

export default function SystemPage() {
  const { user } = useAuth() as any;
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!user?.id) return;
    const sb = supabase as any;
    const now = new Date();
    (async () => {
      const [data, brief] = await Promise.all([
        loadSystem(sb, user.id, now),
        sb.from("mavis_daily_briefs").select("sections").eq("user_id", user.id).eq("brief_date", nyDate(now)).maybeSingle(),
      ]);
      const calendar: SysCalendar[] = brief.data?.sections?.calendar ?? [];
      setState({ today: buildRitual({ now, ...data, calendar }), week: buildWeek({ now, ...data }) });
    })().catch((e) => setError(e.message));
  }, [user?.id]);

  const list = (items: string[], empty: string) =>
    items.length
      ? <ul className="text-sm font-mono space-y-1">{items.map((s, i) => <li key={i}>• {s}</li>)}</ul>
      : <p className="text-sm font-mono text-muted-foreground">{empty}</p>;
  const label = (text: string) => <p className="text-[10px] font-mono uppercase tracking-widest text-muted-foreground mb-2">{text}</p>;

  return (
    <div className="space-y-4">
      <PageHeader title="The System" subtitle="Today and the last seven days" icon={<Cpu size={20} />} />
      {error && <p className="text-sm text-destructive">{error}</p>}
      <AscensionCard />
      {!state && !error && <p className="text-sm font-mono text-muted-foreground">Reading…</p>}
      {state && (
        <>
          <HudCard>
            {label("Noticed")}
            <p className="text-sm font-mono">{state.today.observation}</p>
          </HudCard>
          <div className="grid gap-4 md:grid-cols-2">
            <HudCard>
              {label("Today's quests")}
              {list(state.today.quests.map((q) => q.title), "No active quests.")}
              <Link to="/quests" className="text-xs font-mono text-primary">All quests →</Link>
            </HudCard>
            <HudCard>
              {label("Gate")}
              <p className="text-sm font-mono">{state.today.gate?.title ?? "No gate open."}</p>
              <Link to="/gates" className="text-xs font-mono text-primary">Gates →</Link>
            </HudCard>
            <HudCard>
              {label("Sleep")}
              <p className="text-sm font-mono">{state.today.sleepHours === null ? "Not logged." : `${state.today.sleepHours} hours`}</p>
              <Link to="/health" className="text-xs font-mono text-primary">Log it →</Link>
            </HudCard>
            <HudCard>
              {label("Calendar")}
              {list(state.today.calendar.map((c) => `${clock(c.start)} ${c.title}`), "Nothing on today's brief.")}
            </HudCard>
          </div>
          <HudCard>
            {label("Last seven days")}
            <p className="text-sm font-mono">
              {state.week.cleared} quests cleared ({state.week.clearedBefore} before) · {state.week.xp} XP ({state.week.xpBefore} before)
              {state.week.sleepAvg !== null && ` · ${state.week.sleepAvg}h sleep average`}
            </p>
          </HudCard>
          <div className="grid gap-4 md:grid-cols-3">
            <HudCard>{label("Beaten")}{list([...state.week.gates, ...state.week.skills].slice(0, 8), "No boss, gate or skill level yet.")}</HudCard>
            <HudCard>{label("Slipped")}{list(state.week.slipped.slice(0, 8), "Nothing overdue.")}</HudCard>
            <HudCard>{label("Next arc")}<p className="text-sm font-mono font-bold">{state.week.arc.name}</p><p className="text-sm font-mono">{state.week.arc.goal}</p></HudCard>
          </div>
        </>
      )}
    </div>
  );
}
