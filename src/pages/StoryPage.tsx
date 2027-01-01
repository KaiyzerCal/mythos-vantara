// The Story: one chapter per rank. Name a real challenge for the chapter's boss, beat it, raise its district.
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { BookMarked, Check, Lock } from "lucide-react";
import { toast } from "sonner";
import { supabase as _supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useAppData } from "@/contexts/AppDataContext";
import { PageHeader, HudCard } from "@/components/SharedUI";
import { RANK_COLORS } from "@/types/rpg";
import { bossFor, bossTitle, chapters, currentChapter, type Chapter } from "@/lib/saga";

const supabase = _supabase as any;
const BOSS_DAYS = 7;

export default function StoryPage() {
  const { user } = useAuth() as any;
  const { profile, quests, completeQuest, refetchQuests } = useAppData();
  const [raised, setRaised] = useState<string[]>([]);
  const [naming, setNaming] = useState<string | null>(null);
  const [challenge, setChallenge] = useState("");
  const [busy, setBusy] = useState(false);
  const level = Number(profile?.level ?? 1);
  const now = currentChapter(level);

  useEffect(() => {
    if (!user?.id) return;
    supabase.from("oasis_places").select("name").eq("user_id", user.id).eq("kind", "monument")
      .then(({ data }: { data: { name: string }[] | null }) => setRaised((data ?? []).map((p) => p.name)));
  }, [user?.id]);

  async function openBoss(c: Chapter) {
    if (!challenge.trim()) { toast.error("Name the real thing you will beat"); return; }
    setBusy(true);
    const { error } = await supabase.from("quests").insert({
      user_id: user.id, title: bossTitle(c, challenge), description: challenge.trim(), type: "epic", status: "active",
      difficulty: c.difficulty, category: "Boss", xp_reward: c.xp, codex_points_reward: c.cp,
      progress_current: 0, progress_target: 1, deadline: new Date(Date.now() + BOSS_DAYS * 86_400_000).toISOString(),
    });
    setBusy(false);
    if (error) { toast.error(error.message); return; }
    setNaming(null); setChallenge(""); await refetchQuests();
  }

  async function beat(id: string) {
    setBusy(true);
    try { await completeQuest(id); } catch (e) { toast.error(e instanceof Error ? e.message : "That did not save."); }
    setBusy(false);
  }

  async function raise(c: Chapter) {
    setBusy(true);
    const { error } = await supabase.from("oasis_places").insert({
      user_id: user.id, name: c.district, kind: "monument", about: `Raised when ${c.boss} fell.`,
      proposed_by: "The Story", status: "approved", built_at: new Date().toISOString(),
    });
    setBusy(false);
    if (error) toast.error(error.message);
    else { setRaised((r) => [...r, c.district]); toast.success(`${c.district} now stands in your city`); }
  }

  return (
    <div className="space-y-3 max-w-3xl mx-auto">
      <PageHeader title="Your Story" subtitle="One chapter per rank. It does not end at X." icon={<BookMarked size={18} />} />
      {chapters(level).map((c) => {
        const open = level >= c.level;
        const boss = bossFor(c, quests);
        const beaten = boss?.status === "completed";
        const here = c.id === now.id;
        return (
          <HudCard key={c.id} className={here ? "border-primary/60" : open ? "" : "opacity-60"}>
            <div className="flex items-center gap-3">
              <span className="w-12 text-2xl font-bold font-mono" style={{ color: RANK_COLORS[c.rank] }}>{c.rank}</span>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-mono text-foreground">{c.title}</p>
                <p className="text-[11px] font-mono text-muted-foreground">Level {c.level}{here ? " · you are here" : ""}</p>
              </div>
              {beaten ? <Check size={16} className="text-primary" aria-label="Boss beaten" /> : !open && <Lock size={14} className="text-muted-foreground" aria-label="Locked" />}
            </div>
            <p className="mt-2 text-xs text-muted-foreground">{c.line}</p>
            <p className="mt-1 text-[11px] font-mono text-muted-foreground">
              Boss: {c.boss} · District: {c.district}{c.abilities.length ? ` · MAVIS: ${c.abilities.join(", ")}` : ""}
            </p>
            {open && boss?.status === "active" && (
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <span className="text-xs font-mono text-foreground">{boss.title}</span>
                <button disabled={busy} onClick={() => beat(boss.id)} className="min-h-11 px-4 rounded-lg bg-primary text-primary-foreground text-xs font-mono uppercase disabled:opacity-50">I beat it</button>
              </div>
            )}
            {open && !boss && naming !== c.id && (
              <button onClick={() => { setNaming(c.id); setChallenge(""); }} className="mt-2 min-h-11 px-4 rounded-lg border border-primary/40 text-primary text-xs font-mono uppercase">
                Face {c.boss} · {c.xp} XP
              </button>
            )}
            {open && !boss && naming === c.id && (
              <div className="mt-2 space-y-2">
                <input autoFocus value={challenge} onChange={(e) => setChallenge(e.target.value)} placeholder="What real thing will you beat this week?" className="w-full bg-muted/30 border border-border rounded px-3 py-2 text-sm focus:outline-none" />
                <button disabled={busy} onClick={() => openBoss(c)} className="min-h-11 px-4 rounded-lg bg-primary text-primary-foreground text-xs font-mono uppercase disabled:opacity-50">Start the fight · {BOSS_DAYS} days</button>
              </div>
            )}
            {beaten && (raised.includes(c.district)
              ? <Link to="/factory" className="mt-2 block text-xs font-mono text-primary underline">{c.district} stands in your city</Link>
              : <button disabled={busy} onClick={() => raise(c)} className="mt-2 min-h-11 px-4 rounded-lg border border-primary/40 text-primary text-xs font-mono uppercase disabled:opacity-50">Raise {c.district}</button>)}
          </HudCard>
        );
      })}
    </div>
  );
}
