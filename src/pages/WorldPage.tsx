// The Factory tab: the Oasis city that grows from your records, with the older factory floor one tap away.
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { X } from "lucide-react";
import { supabase as _supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useAppData } from "@/contexts/AppDataContext";
import WorldMap, { type Pick } from "@/components/world/WorldMap";
import { BUILDINGS, PLACE_COST, levelFor, nextStep, npcsFrom, placeBuildings, upgradeCost, type Npc, type Place } from "@/lib/world";
import { toast } from "sonner";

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

/** The last thing the tapped resident was seen doing. */
const lastSeen = (pick: Pick | null, npcs: Npc[], events: Array<{ actor: string; text: string }>) => {
  const name = pick?.kind === "npc" ? npcs.find((n) => n.id === pick.id)?.name : undefined;
  return name ? events.find((e) => e.actor.toLowerCase() === name.toLowerCase())?.text : undefined;
};

export default function WorldPage() {
  const { user } = useAuth() as any;
  const { profile, currencies, spendCurrency } = useAppData();
  const [places, setPlaces] = useState<Place[]>([]);
  const [events, setEvents] = useState<Array<{ id: string; actor: string; text: string; created_at: string }>>([]);
  const [panel, setPanel] = useState<"plans" | "life" | null>(null);
  const [busy, setBusy] = useState(false);
  const points = currencies.find((c) => c.name.toLowerCase() === "codex points")?.amount ?? 0;

  const loadOasis = useCallback(async () => {
    if (!user?.id) return;
    const [p, e] = await Promise.all([
      supabase.from("oasis_places").select("*").eq("user_id", user.id).order("built_at").order("created_at"),
      supabase.from("oasis_events").select("id,actor,text,created_at").eq("user_id", user.id).order("created_at", { ascending: false }).limit(30),
    ]);
    if (p.data) setPlaces(p.data);
    if (e.data) setEvents(e.data);
  }, [user?.id]);
  useEffect(() => { loadOasis(); }, [loadOasis]);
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
  const base = useMemo(() => Object.fromEntries(BUILDINGS.map((b, i) => [b.id, Number(levelKey[i])])), [levelKey]);
  const added = useMemo(() => placeBuildings(places), [places]);
  const city = useMemo(() => [...BUILDINGS, ...added], [added]);
  const levels: Record<string, number> = { ...base, ...Object.fromEntries(places.map((p) => [p.id, p.level])) };
  const waiting = places.filter((p) => p.status === "proposed");

  /** Takes the points first, then makes the change; gives up cleanly if either fails. */
  const pay = async (cost: number, id: string, change: Record<string, unknown>) => {
    if (busy) return;
    setBusy(true);
    const paid = await spendCurrency("Codex Points", cost);
    if (!paid.ok) toast.error(`Not enough Codex Points. You have ${paid.balance}, it costs ${cost}. Clear quests to earn more.`);
    else {
      const { error } = await supabase.from("oasis_places").update(change).eq("id", id);
      if (error) toast.error(`That did not save: ${error.message}`);
      await loadOasis();
    }
    setBusy(false);
  };
  const build = (p: Place) => pay(PLACE_COST, p.id, { status: "approved", built_at: new Date().toISOString() });
  const pass = async (p: Place) => { await supabase.from("oasis_places").update({ status: "rejected" }).eq("id", p.id); loadOasis(); };
  const visit = async () => {
    setBusy(true);
    const { data, error } = await supabase.functions.invoke("mavis-oasis", { body: {} });
    if (error || data?.error) toast.error("The city is quiet right now. Try again in a little while.");
    else if (data?.quiet) toast("Nothing new yet. Check back in a few minutes.");
    await loadOasis();
    setBusy(false);
  };

  if (floor) {
    return (
      <div className="relative h-full overflow-hidden">
        <Suspense fallback={null}><FactoryFloor /></Suspense>
        <button onClick={() => setFloor(false)} className="absolute top-12 right-3 z-40 px-3 py-1.5 rounded border border-primary/40 bg-background/90 text-xs font-mono text-primary">Oasis city</button>
      </div>
    );
  }

  const building = pick?.kind === "building" ? city.find((b) => b.id === pick.id) : undefined;
  const place = places.find((p) => p.id === building?.id);
  const lately = lastSeen(pick, npcs, events);
  const npc = pick?.kind === "npc" ? npcs.find((n) => n.id === pick.id) : undefined;
  const count = building ? all[building.id] ?? null : null;
  const next = building && !place && count !== null ? nextStep(building, count) : null;

  return (
    <div className="relative h-full overflow-hidden">
      <WorldMap buildings={city} levels={levels} npcs={npcs} selected={pick} onPick={setPick} />
      <div className="absolute top-0 inset-x-0 flex items-start justify-between gap-2 px-3 py-2 pointer-events-none">
        <div>
          <p className="text-sm font-mono font-bold tracking-widest text-primary">THE OASIS</p>
          <p className="text-[10px] font-mono text-muted-foreground">Drag to explore · pinch to zoom · tap anything</p>
        </div>
        <button onClick={() => setFloor(true)} className="pointer-events-auto shrink-0 px-3 py-1.5 rounded border border-border bg-background/90 text-xs font-mono text-muted-foreground">Factory floor</button>
      </div>

      {!pick && (
        <div className="absolute z-50 inset-x-2 bottom-2 flex flex-col gap-2 sm:left-auto sm:w-80">
          {panel && (
            <div className="max-h-[45vh] overflow-y-auto rounded-lg border border-primary/30 bg-background/95 p-3 shadow-xl">
              {panel === "plans" ? (
                <>
                  <p className="text-[10px] font-mono uppercase text-muted-foreground">Ideas waiting for you · {points.toLocaleString()} Codex Points</p>
                  {!waiting.length && <p className="text-xs mt-2">No ideas yet. Ask MAVIS or a persona what the Oasis should have next.</p>}
                  {waiting.map((p) => (
                    <div key={p.id} className="mt-2 border-t border-border pt-2">
                      <p className="text-xs font-mono font-bold text-primary">{p.name} <span className="font-normal text-muted-foreground">· {p.kind} · by {p.proposed_by}</span></p>
                      <p className="text-xs mt-0.5">{p.about}</p>
                      <div className="mt-1.5 flex gap-2">
                        <button disabled={busy} onClick={() => build(p)} className="px-3 py-1 rounded bg-primary text-primary-foreground text-xs font-mono disabled:opacity-50">Build · {PLACE_COST}</button>
                        <button disabled={busy} onClick={() => pass(p)} className="px-3 py-1 rounded border border-border text-xs font-mono text-muted-foreground">Not now</button>
                      </div>
                    </div>
                  ))}
                </>
              ) : (
                <>
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-[10px] font-mono uppercase text-muted-foreground">Life in the Oasis</p>
                    <button disabled={busy} onClick={visit} className="px-2 py-1 rounded border border-primary/40 text-[10px] font-mono text-primary disabled:opacity-50">{busy ? "Looking…" : "What's happening now?"}</button>
                  </div>
                  {!events.length && <p className="text-xs mt-2">Nobody has stirred yet.</p>}
                  {events.map((e) => <p key={e.id} className="text-xs mt-2"><span className="font-mono font-bold text-primary">{e.actor}</span> {e.text}</p>)}
                </>
              )}
            </div>
          )}
          <div className="flex gap-2 sm:justify-end">
            {(["plans", "life"] as const).map((k) => (
              <button key={k} onClick={() => setPanel(panel === k ? null : k)} className={`px-3 py-1.5 rounded border text-xs font-mono ${panel === k ? "border-primary text-primary bg-background" : "border-border bg-background/90 text-muted-foreground"}`}>
                {k === "plans" ? `Plans${waiting.length ? ` (${waiting.length})` : ""}` : "Town life"}
              </button>
            ))}
          </div>
        </div>
      )}

      {(building || npc) && (
        <div className="absolute z-50 inset-x-2 bottom-2 sm:left-auto sm:w-80 rounded-lg border border-primary/30 bg-background/95 p-3 shadow-xl">
          <div className="flex items-start justify-between gap-2">
            <p className="text-sm font-mono font-bold" style={{ color: (building ?? npc)!.color }}>{(building ?? npc)!.name}</p>
            <button onClick={() => setPick(null)} aria-label="Close" className="text-muted-foreground"><X size={16} /></button>
          </div>
          {building && (
            <p className="text-[10px] font-mono uppercase text-muted-foreground mt-0.5">
              Level {levels[building.id]}
              {place && ` · idea by ${place.proposed_by}`}
              {count !== null && ` · ${count.toLocaleString()} ${building.id === "core" ? "(your level)" : building.unit}`}
              {next !== null && ` · next at ${next.toLocaleString()}`}
            </p>
          )}
          {npc && <p className="text-[10px] font-mono uppercase text-muted-foreground mt-0.5">{npc.role}</p>}
          <p className="text-xs text-foreground mt-1">{building?.what ?? npc?.about}</p>
          {lately && <p className="text-xs text-muted-foreground mt-1 italic">Lately: {lately}</p>}
          {place ? (
            place.level < 5
              ? <button disabled={busy} onClick={() => pay(upgradeCost(place.level), place.id, { level: place.level + 1 })} className="mt-2 px-4 py-1.5 rounded bg-primary text-primary-foreground text-xs font-mono uppercase disabled:opacity-50">Upgrade · {upgradeCost(place.level)} points</button>
              : <p className="mt-2 text-[10px] font-mono uppercase text-primary">Fully upgraded</p>
          ) : (
            <Link to={(building ?? npc)!.to} className="inline-block mt-2 px-4 py-1.5 rounded bg-primary text-primary-foreground text-xs font-mono uppercase">
              {building ? "Enter" : npc!.id === "nora" ? "Visit studio" : "Talk"}
            </Link>
          )}
        </div>
      )}
    </div>
  );
}
