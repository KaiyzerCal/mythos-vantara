import { Link } from "react-router-dom";
import { Hourglass } from "lucide-react";
import { useDigestingStatus } from "@/hooks/useDigestingStatus";

const pretty = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" });

// Shown only while the Black Sun's current sequence is inside its minimum stay. Says what to do with the time: live the role.
export function DigestingBanner({ className = "" }: { className?: string }) {
  const s = useDigestingStatus();
  if (!s || !s.digesting) return null;
  return (
    <div className={`rounded border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs font-mono ${className}`}>
      <div className="flex items-center gap-2 text-amber-400">
        <Hourglass size={12} />
        <span className="uppercase tracking-widest">Digesting</span>
        <span className="text-foreground">Seq.{s.seq_number} {s.sequence}</span>
        <span className="ml-auto text-muted-foreground">day {s.day} of {s.of}{s.opens_on ? ` · can finish ${pretty(s.opens_on)}` : ""}</span>
      </div>
      {s.asks && <p className="mt-1 text-muted-foreground">{s.asks}</p>}
      <p className="mt-1 text-muted-foreground">
        Points over 99% deepen its abilities. Time here is for living the role{s.acting_quest_open ? " — " : "."}
        {s.acting_quest_open && <Link to="/quests" className="text-primary hover:underline">your acting quest is waiting</Link>}
      </p>
    </div>
  );
}
