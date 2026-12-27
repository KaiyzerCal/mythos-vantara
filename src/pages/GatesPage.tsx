// Gates: a challenge you open on demand, with 24 hours to clear it. Shadows: every boss and gate already beaten.
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { DoorOpen } from "lucide-react";
import { toast } from "sonner";
import { supabase as _supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { PageHeader, HudCard } from "@/components/SharedUI";
import SeasonCard from "@/components/SeasonCard";
import { GATE_HOURS, GATE_RANKS, shadowGrade, shadowName } from "@/lib/gates";
import { loadNeglectedList } from "../../supabase/functions/_shared/skillCoverageLoad";
import { practiceFor, proposeQuest } from "../../supabase/functions/_shared/neglectQuests";

const supabase = _supabase as any;

interface Row { id: string; title: string; status: string; difficulty: string; category: string; deadline: string | null; updated_at: string }

export default function GatesPage() {
  const { user } = useAuth() as any;
  const [rows, setRows] = useState<Row[]>([]);
  const [rank, setRank] = useState<(typeof GATE_RANKS)[number]["rank"]>("D");
  const [challenge, setChallenge] = useState("");
  const [opening, setOpening] = useState(false);
  const [offers, setOffers] = useState<{ title: string; challenge: string }[]>([]);

  useEffect(() => {
    if (!user?.id) return;
    loadNeglectedList(supabase, user.id)
      .then((list) => setOffers(list.slice(0, 3).map((s) => ({ title: proposeQuest(s).title, challenge: `${s.name}: ${practiceFor(s)}`.slice(0, 80) }))))
      .catch(() => setOffers([]));
  }, [user?.id]);

  const load = useCallback(async () => {
    if (!user?.id) return;
    const { data, error } = await supabase.from("quests")
      .select("id,title,status,difficulty,category,deadline,updated_at")
      .eq("user_id", user.id).in("category", ["Boss", "Gate"]).order("updated_at", { ascending: false }).limit(500);
    if (error) toast.error(error.message);
    else setRows(data ?? []);
  }, [user?.id]);

  useEffect(() => { load(); }, [load]);

  const open = rows.filter((r) => r.status === "active" && (!r.deadline || new Date(r.deadline).getTime() > Date.now()));
  const openGate = open.find((r) => r.category === "Gate");
  const shadows = rows.filter((r) => r.status === "completed");

  async function openNewGate() {
    const what = challenge.trim();
    if (!what) { toast.error("Say what you will face"); return; }
    const gate = GATE_RANKS.find((g) => g.rank === rank)!;
    setOpening(true);
    await supabase.from("quests").update({ status: "failed" }).eq("user_id", user.id).eq("category", "Gate").eq("status", "active").lt("deadline", new Date().toISOString());
    const { error } = await supabase.from("quests").insert({
      user_id: user.id, title: `${gate.rank}-Rank Gate: ${what.slice(0, 80)}`, description: what, type: "side", status: "active",
      difficulty: gate.difficulty, category: "Gate", xp_reward: gate.xp, codex_points_reward: gate.cp,
      progress_current: 0, progress_target: 1, deadline: new Date(Date.now() + GATE_HOURS * 3_600_000).toISOString(),
    });
    setOpening(false);
    if (error) toast.error(error.message);
    else { setChallenge(""); load(); }
  }

  return (
    <div className="space-y-4 max-w-3xl mx-auto">
      <PageHeader title="Gates & Shadows" subtitle="Clear a gate, and what you beat rises to serve you" icon={<DoorOpen size={18} />} />

      <SeasonCard onSummon={load} />

      <HudCard>
        {openGate ? (
          <div className="space-y-1">
            <p className="text-sm font-mono text-foreground">{openGate.title}</p>
            <p className="text-xs font-mono text-muted-foreground">
              Closes {openGate.deadline ? new Date(openGate.deadline).toLocaleString() : "when cleared"}. Complete it in <Link to="/quests" className="underline">Quests</Link> to claim the shadow.
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            <p className="text-xs font-mono text-muted-foreground">Open a gate. You have {GATE_HOURS} hours.</p>
            <input value={challenge} onChange={(e) => setChallenge(e.target.value)} placeholder="What will you face?" className="w-full bg-muted/30 border border-border rounded px-3 py-2 text-sm font-mono focus:outline-none" />
            <div className="flex flex-wrap gap-2 items-center">
              {GATE_RANKS.map((g) => (
                <button key={g.rank} onClick={() => setRank(g.rank)} className={`px-3 py-1.5 rounded border text-xs font-mono ${rank === g.rank ? "border-primary text-primary" : "border-border text-muted-foreground"}`}>
                  {g.rank} · {g.xp} XP
                </button>
              ))}
              <button onClick={openNewGate} disabled={opening} className="ml-auto px-4 py-1.5 rounded bg-primary text-primary-foreground text-xs font-mono uppercase disabled:opacity-50">Open gate</button>
            </div>
          </div>
        )}
      </HudCard>

      {!openGate && offers.length > 0 && (
        <HudCard>
          <p className="text-xs font-mono text-muted-foreground mb-2">OFFERED — skills that have gone quiet</p>
          <div className="flex flex-col items-start gap-1">
            {offers.map((o) => (
              <button key={o.title} onClick={() => setChallenge(o.challenge)} className="text-sm font-mono text-primary text-left hover:underline">
                {o.title}
              </button>
            ))}
          </div>
        </HudCard>
      )}
      <HudCard>
        <p className="text-xs font-mono uppercase text-muted-foreground mb-2">Shadow army ({shadows.length})</p>
        {shadows.length === 0 ? (
          <p className="text-xs font-mono text-muted-foreground">No shadows yet. Beat a boss or clear a gate.</p>
        ) : (
          <ul className="grid gap-2 sm:grid-cols-2">
            {shadows.map((s) => (
              <li key={s.id} className="flex items-center gap-2 border border-border rounded px-3 py-2">
                <span className="text-sm font-mono text-primary w-5">{shadowGrade(s.difficulty)}</span>
                <span className="text-xs font-mono text-foreground truncate">{shadowName(s.title)}</span>
                <span className="ml-auto text-[10px] font-mono text-muted-foreground">{new Date(s.updated_at).toLocaleDateString()}</span>
              </li>
            ))}
          </ul>
        )}
      </HudCard>
    </div>
  );
}
