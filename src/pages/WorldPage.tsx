// The Factory tab: the Oasis city that grows from your records, with the older factory floor one tap away.
import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { X } from "lucide-react";
import { supabase as _supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useAppData } from "@/contexts/AppDataContext";
import WorldMap, { type Pick } from "@/components/world/WorldMap";
import { BUILDINGS, levelFor, nextStep, npcsFrom, type Npc } from "@/lib/world";

const FactoryFloor = lazy(() => import("@/pages/FactoryPage"));
const supabase = _supabase as any;

// Which table each building counts. The citadel uses your level and the uplink has no table.
const SOURCES: Record<string, { table: string; filter?: [string, string] }> = {
  quests: { table: "quests", filter: ["status", "completed"] },
  skills: { table: "skills" }, memory: { table: "mavis_memory" }, journal: { table: "journal_entries" },
  vault: { table: "vault_entries" }, council: { table: "councils" }, armory: { table: "inventory" },
  allies: { table: "allies" }, health: { table: "health_metrics" }, goals: { table: "mavis_goals" },
  studio: { table: "nora_content_queue" }, forge: { table: "website_projects" }, personas: { table: "personas" },
};

export default function WorldPage() {
  const { user } = useAuth() as any;
  const { profile } = useAppData();
  const [floor, setFloor] = useState(false);
  const [counts, setCounts] = useState<Record<string, number | null>>({});
  const [npcs, setNpcs] = useState<Npc[]>([]);
  const [pick, setPick] = useState<Pick | null>(null);

  useEffect(() => {
    if (!user?.id) return;
    const count = async (table: string, filter?: [string, string]) => {
      let q = supabase.from(table).select("*", { count: "exact", head: true }).eq("user_id", user.id);
      if (filter) q = q.eq(...filter);
      const { count: n, error } = await q;
      return error ? null : (n ?? 0);
    };
    (async () => {
      const entries = await Promise.all(Object.entries(SOURCES).map(async ([id, s]) => [id, await count(s.table, s.filter)] as const));
      const shadows = await supabase.from("quests").select("*", { count: "exact", head: true })
        .eq("user_id", user.id).eq("status", "completed").in("category", ["Boss", "Gate"]);
      setCounts({ ...Object.fromEntries(entries), gates: shadows.error ? null : shadows.count ?? 0 });
    })();
    supabase.from("personas").select("id,name,role,archetype,is_active").eq("user_id", user.id).order("name")
      .then(({ data }: any) => setNpcs(npcsFrom(data ?? [])));
  }, [user?.id]);

  const all: Record<string, number | null> = { ...counts, core: profile.level };
  const levelKey = BUILDINGS.map((b) => levelFor(b, all[b.id] ?? null)).join("");
  const levels = useMemo(() => Object.fromEntries(BUILDINGS.map((b, i) => [b.id, Number(levelKey[i])])), [levelKey]);

  if (floor) {
    return (
      <div className="relative h-full overflow-hidden">
        <Suspense fallback={null}><FactoryFloor /></Suspense>
        <button onClick={() => setFloor(false)} className="absolute top-12 right-3 z-40 px-3 py-1.5 rounded border border-primary/40 bg-background/90 text-xs font-mono text-primary">Oasis city</button>
      </div>
    );
  }

  const building = pick?.kind === "building" ? BUILDINGS.find((b) => b.id === pick.id) : undefined;
  const npc = pick?.kind === "npc" ? npcs.find((n) => n.id === pick.id) : undefined;
  const count = building ? all[building.id] ?? null : null;
  const next = building && count !== null ? nextStep(building, count) : null;

  return (
    <div className="relative h-full overflow-hidden">
      <WorldMap levels={levels} npcs={npcs} selected={pick} onPick={setPick} />
      <div className="absolute top-0 inset-x-0 flex items-start justify-between gap-2 px-3 py-2 pointer-events-none">
        <div>
          <p className="text-sm font-mono font-bold tracking-widest text-primary">THE OASIS</p>
          <p className="text-[10px] font-mono text-muted-foreground">Drag to explore · pinch to zoom · tap anything</p>
        </div>
        <button onClick={() => setFloor(true)} className="pointer-events-auto shrink-0 px-3 py-1.5 rounded border border-border bg-background/90 text-xs font-mono text-muted-foreground">Factory floor</button>
      </div>

      {(building || npc) && (
        <div className="absolute inset-x-2 bottom-2 sm:left-auto sm:w-80 rounded-lg border border-primary/30 bg-background/95 p-3 shadow-xl">
          <div className="flex items-start justify-between gap-2">
            <p className="text-sm font-mono font-bold" style={{ color: (building ?? npc)!.color }}>{(building ?? npc)!.name}</p>
            <button onClick={() => setPick(null)} aria-label="Close" className="text-muted-foreground"><X size={16} /></button>
          </div>
          {building && (
            <p className="text-[10px] font-mono uppercase text-muted-foreground mt-0.5">
              Level {levels[building.id]}
              {count !== null && ` · ${count.toLocaleString()} ${building.id === "core" ? "(your level)" : building.unit}`}
              {next !== null && ` · next at ${next.toLocaleString()}`}
            </p>
          )}
          {npc && <p className="text-[10px] font-mono uppercase text-muted-foreground mt-0.5">{npc.role}</p>}
          <p className="text-xs text-foreground mt-1">{building?.what ?? npc?.about}</p>
          <Link to={(building ?? npc)!.to} className="inline-block mt-2 px-4 py-1.5 rounded bg-primary text-primary-foreground text-xs font-mono uppercase">
            {building ? "Enter" : npc!.id === "nora" ? "Visit studio" : "Talk"}
          </Link>
        </div>
      )}
    </div>
  );
}
