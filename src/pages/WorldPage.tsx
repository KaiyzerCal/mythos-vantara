// The Factory tab: the Oasis city game, with the older factory floor one tap away.
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { X } from "lucide-react";
import { toast } from "sonner";
import { supabase as _supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useAppData } from "@/contexts/AppDataContext";
import WorldMap, { type Focus, type Layer, type Pick, type Scene } from "@/components/world/WorldMap";
import { BUILDINGS, levelFor, npcsFrom, placeBuildings, type Npc, type Place } from "@/lib/world";
import {
  BUILD_COST, BUILD_HOURS, ERAS, REQUEST_REWARD, STORE_HOURS, arrange, discovery, eraFor, exploreCost, frontier, happiness,
  hourly, hoursLeft, key, newRequest, openLand, readCity, requestDone, requestText, residentLife, rushCost, startJob,
  unlockedKinds, upgradeCost, waiting, working, earned, SLEEP_ESSENCE, TRAINING_ESSENCE, type CityState, type HealthDay, type QuestDone,
} from "@/lib/city";

import { useOasisArt } from "@/hooks/useOasisArt";
const FactoryFloor = lazy(() => import("@/pages/FactoryPage"));
const World3D = lazy(() => import("@/components/world/World3D"));
const supabase = _supabase as any;

// Which table each building counts. The citadel uses your level and the uplink has no table.
const SOURCES: Record<string, { table: string; filter?: [string, string] }> = {
  quests: { table: "quests", filter: ["status", "completed"] },
  skills: { table: "skills" }, memory: { table: "mavis_memory" }, journal: { table: "journal_entries" },
  vault: { table: "vault_entries" }, council: { table: "councils" }, armory: { table: "inventory" },
  allies: { table: "allies" }, health: { table: "health_metrics" }, goals: { table: "mavis_goals" },
  studio: { table: "nora_content_queue" }, forge: { table: "website_projects" }, personas: { table: "personas" },
};
const NAMES: Record<string, string> = { home: "Cottage", garden: "Garden", water: "Pool", shop: "Market Stall", hall: "Meeting Hall", tower: "Lookout", monument: "Monument" };
const HELPS: Record<string, string> = {
  home: "Somewhere to live. Happier with a shop next door.", garden: "Cheers everyone around it.", water: "Cheers everyone around it.",
  shop: "Makes nearby homes happier.", hall: "A place to gather.", tower: "Looks far.", monument: "Something to be proud of.",
};
type Panel = "build" | "plans" | "residents" | "life" | null;
type Placing = { kind: "new"; of: string } | { kind: "pitch"; place: Place } | { kind: "move"; id: string; name: string } | null;
type EventRow = { id: string; actor: string; text: string; created_at: string };
const btn = "px-3 py-1.5 rounded bg-primary text-primary-foreground text-xs font-mono disabled:opacity-40";
const ghost = "px-3 py-1.5 rounded border border-border text-xs font-mono text-muted-foreground disabled:opacity-40";

export default function WorldPage() {
  const { user } = useAuth() as any;
  const { profile, currencies, spendCurrency } = useAppData();
  const [floor, setFloor] = useState(false);
  const [counts, setCounts] = useState<Record<string, number | null>>({});
  const [npcs, setNpcs] = useState<Npc[]>([]);
  const [places, setPlaces] = useState<Place[]>([]);
  const [events, setEvents] = useState<EventRow[]>([]);
  const [city, setCity] = useState<CityState | null>(null);
  const [done, setDone] = useState<QuestDone[]>([]);
  const [days, setDays] = useState<HealthDay[]>([]);
  const questTimes = useMemo(() => done.map((q) => q.created_at), [done]);
  const [raids, setRaids] = useState<Array<{ id: string; title: string }>>([]);
  const [pick, setPick] = useState<Pick | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const [placing, setPlacing] = useState<Placing>(null);
  const [busy, setBusy] = useState(false);
  // The 3D view is remembered on this device.
  const [solid, setSolid] = useState(() => localStorage.getItem("oasis-view") !== "flat");
  const { art, missing } = useOasisArt();
  const view3d = (on: boolean) => { setSolid(on); localStorage.setItem("oasis-view", on ? "3d" : "flat"); };
  const [command, setCommand] = useState(false);
  const [layer, setLayer] = useState<Layer>("none");
  const [focus, setFocus] = useState<Focus | null>(null);
  const [now, setNow] = useState(() => new Date());
  const cityRef = useRef<CityState | null>(null);
  const points = currencies.find((c) => c.name.toLowerCase() === "codex points")?.amount ?? 0;

  useEffect(() => { const id = setInterval(() => setNow(new Date()), 20_000); return () => clearInterval(id); }, []);

  const loadOasis = useCallback(async () => {
    if (!user?.id) return;
    const [p, e] = await Promise.all([
      supabase.from("oasis_places").select("*").eq("user_id", user.id).order("built_at").order("created_at"),
      supabase.from("oasis_events").select("id,actor,text,created_at").eq("user_id", user.id).order("created_at", { ascending: false }).limit(30),
    ]);
    if (p.data) setPlaces(p.data);
    if (e.data) setEvents(e.data);
  }, [user?.id]);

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
    // The activity log has one entry per finished quest, so an edited quest is never paid twice.
    supabase.from("activity_log").select("created_at,xp_amount").eq("user_id", user.id).eq("event_type", "quest_completed")
      .gte("created_at", new Date(Date.now() - 30 * 86_400_000).toISOString()).order("created_at", { ascending: false }).limit(1000)
      .then(({ data }: any) => setDone(data ?? []));
    supabase.from("health_metrics").select("date,sleep_duration_minutes,raw_data").eq("user_id", user.id)
      .order("date", { ascending: false }).limit(60)
      .then(({ data }: any) => setDays(data ?? []));
    supabase.from("quests").select("id,title,deadline").eq("user_id", user.id).eq("status", "active").not("deadline", "is", null).limit(500)
      .then(({ data }: any) => {
        const today = new Date().setHours(0, 0, 0, 0);
        setRaids((data ?? []).filter((q: any) => Date.parse(q.deadline) < today));
      });
    supabase.from("oasis_city").select("state").eq("user_id", user.id).maybeSingle().then(({ data, error }: any) => {
      // Never start a fresh city over one we failed to read.
      if (error) { toast.error("The city could not be loaded, so building is paused."); return; }
      cityRef.current = readCity(data?.state, new Date());
      setCity(cityRef.current);
    });
    loadOasis();
  }, [user?.id, loadOasis]);

  /** Every change to the city goes through here, on top of the latest state. */
  const commit = useCallback(async (change: (c: CityState) => CityState) => {
    if (!cityRef.current || !user?.id) return;
    const next = change(cityRef.current);
    cityRef.current = next;
    setCity(next);
    const { error } = await supabase.from("oasis_city").upsert({ user_id: user.id, state: next, updated_at: new Date().toISOString() });
    if (error) toast.error(`The city did not save: ${error.message}`);
  }, [user?.id]);

  // ── The city as it stands ─────────────────────────────────────
  const state = city ?? readCity(null, now);
  const added = useMemo(() => placeBuildings(places), [places]);
  const all: Record<string, number | null> = { ...counts, core: profile.level };
  const levels: Record<string, number> = {
    ...Object.fromEntries(BUILDINGS.map((b) => [b.id, levelFor(b, all[b.id] ?? null)])),
    ...Object.fromEntries(places.map((p) => [p.id, p.level])),
  };
  const busyIds = working(state, questTimes, now);
  const progress: Record<string, number> = {};
  for (const id of busyIds) {
    const job = state.jobs[id];
    levels[id] = job.level - 1;
    progress[id] = 1 - hoursLeft(job, questTimes, now) / job.hours;
  }
  const buildings = useMemo(() => arrange([...BUILDINGS, ...added], state.layout), [added, state.layout]);
  const open = openLand(state, buildings);
  const edge = frontier(open);
  const era = eraFor(Object.values(levels).reduce((a, b) => a + b, 0));
  const totalLevels = Object.values(levels).reduce((a, b) => a + b, 0);
  const mood = happiness(buildings.filter((b): b is (typeof added)[number] => "kind" in b), buildings, raids.length);
  const rate = hourly(levels, added.map((a) => a.id), mood);
  const fromLife = city ? earned(city, done, days).amount : 0;
  const stored = city ? waiting(city, rate, now) + fromLife : 0;
  const freeBuilders = ERAS[era].builders - busyIds.length;
    const homes = buildings.filter((b) => (b as any).kind === "home");
  const works = buildings.filter((b) => (b as any).kind !== "home");

  // Residents who want nothing yet think of something.
  useEffect(() => {
    if (!city || !npcs.length) return;
    const missing = npcs.filter((n) => !city.requests[n.id]);
    if (missing.length) commit((c) => ({ ...c, requests: { ...c.requests, ...Object.fromEntries(missing.map((n) => [n.id, newRequest(n.id, c.bonds[n.id] ?? 0, era, new Date())])) } }));
  }, [city, npcs, era, commit]);

  const note = (text: string) => supabase.from("oasis_events").insert({ user_id: user.id, actor: "You", text }).then(loadOasis);
  const short = (cost: number) => {
    if ((cityRef.current?.essence ?? 0) >= cost) return false;
    toast.error(`Not enough essence. It costs ${cost}. Finish a quest, log sleep or training, or help a resident.`);
    return true;
  };
  const noBuilder = () => {
    if (freeBuilders > 0) return false;
    toast.error("All builders are busy. Finish a quest to speed them up.");
    return true;
  };

  const collect = () => commit((c) => {
    const life = earned(c, done, days);
    return { ...c, essence: c.essence + life.amount + waiting(c, rate, new Date()), collectedAt: new Date().toISOString(), questsPaidTo: life.questsPaidTo, paidDays: life.paidDays };
  });

  /** Puts the thing being placed or moved onto the tapped block. */
  const drop = async (block: string) => {
    if (!placing || busy) return;
    const at = block.split(",").map(Number) as [number, number];
    if (!open.has(block)) return void toast("Explore that land first.");
    if (buildings.some((b) => key(b.at) === block)) return void toast("Something already stands there.");
    if (placing.kind === "move") {
      await commit((c) => ({ ...c, layout: { ...c.layout, [placing.id]: at } }));
      return setPlacing(null);
    }
    if (noBuilder() || short(BUILD_COST)) return;
    setBusy(true);
    const built = { status: "approved", built_at: new Date().toISOString() };
    const n = places.filter((p) => p.kind === (placing.kind === "new" ? placing.of : "")).length + 1;
    const { data, error } = placing.kind === "new"
      ? await supabase.from("oasis_places").insert({ user_id: user.id, kind: placing.of, name: `${NAMES[placing.of]} ${n}`, about: HELPS[placing.of], proposed_by: "You", ...built }).select("id").single()
      : await supabase.from("oasis_places").update(built).eq("id", placing.place.id).select("id").single();
    if (error) toast.error(`That did not save: ${error.message}`);
    else {
      await commit((c) => ({ ...c, essence: c.essence - BUILD_COST, layout: { ...c.layout, [data.id]: at }, jobs: { ...c.jobs, [data.id]: startJob(1, new Date()) } }));
      await loadOasis();
      setPlacing(null);
    }
    setBusy(false);
  };

  const upgrade = async (p: Place) => {
    const cost = upgradeCost(p.level);
    if (busy || noBuilder() || short(cost)) return;
    setBusy(true);
    const { error } = await supabase.from("oasis_places").update({ level: p.level + 1 }).eq("id", p.id);
    if (error) toast.error(`That did not save: ${error.message}`);
    else {
      await commit((c) => ({ ...c, essence: c.essence - cost, jobs: { ...c.jobs, [p.id]: startJob(p.level + 1, new Date()) } }));
      await loadOasis();
    }
    setBusy(false);
  };

  const rush = async (id: string, cost: number) => {
    if (busy) return;
    setBusy(true);
    const paid = await spendCurrency("Codex Points", cost);
    if (!paid.ok) toast.error(`Not enough Codex Points. You have ${paid.balance}, it costs ${cost}.`);
    else await commit((c) => { const jobs = { ...c.jobs }; delete jobs[id]; return { ...c, jobs }; });
    setBusy(false);
  };

  const explore = async (block: string) => {
    const cost = exploreCost(state.cleared.length);
    if (short(cost)) return;
    const found = discovery(block);
    await commit((c) => ({ ...c, essence: c.essence - cost + found.essence, cleared: [...c.cleared, block], exploredAt: new Date().toISOString() }));
    toast.success(`You found ${found.what}. +${found.essence} essence.`);
    note(`explored the fog and found ${found.what}.`);
    setPick(null);
  };

  const claim = async (npc: Npc) => {
    await commit((c) => {
      const bond = (c.bonds[npc.id] ?? 0) + 1;
      return { ...c, essence: c.essence + REQUEST_REWARD, bonds: { ...c.bonds, [npc.id]: bond }, requests: { ...c.requests, [npc.id]: newRequest(npc.id, bond, era, new Date()) } };
    });
    toast.success(`${npc.name} is delighted. +${REQUEST_REWARD} essence.`);
    note(`did ${npc.name} a favour.`);
  };

  const pass = async (p: Place) => { await supabase.from("oasis_places").update({ status: "rejected" }).eq("id", p.id); loadOasis(); };
  const visit = async () => {
    setBusy(true);
    const { data, error } = await supabase.functions.invoke("mavis-oasis", { body: {} });
    if (error || data?.error) toast.error("The city is quiet right now. Try again in a little while.");
    else if (data?.quiet) toast("Nothing new yet. Check back in a few minutes.");
    await loadOasis();
    setBusy(false);
  };

  const onPick = (p: Pick | null) => {
    if (placing) { if (p?.kind === "block") drop(p.id); return; }
    setPick(p);
    if (p) setPanel(null);
  };

  if (floor) {
    return (
      <div className="relative h-full overflow-hidden">
        <Suspense fallback={null}><FactoryFloor /></Suspense>
        <button onClick={() => setFloor(false)} className="absolute top-12 right-3 z-40 px-3 py-1.5 rounded border border-primary/40 bg-background/90 text-xs font-mono text-primary">Oasis city</button>
      </div>
    );
  }

  const building = pick?.kind === "building" ? buildings.find((b) => b.id === pick.id) : undefined;
  const npc = pick?.kind === "npc" ? npcs.find((n) => n.id === pick.id) : undefined;
  const raid = pick?.kind === "raid" ? raids.find((r) => r.id === pick.id) : undefined;
  const block = pick?.kind === "block" && edge.has(pick.id) ? pick.id : undefined;
  const place = places.find((p) => p.id === building?.id);
  const left = building && progress[building.id] !== undefined ? hoursLeft(state.jobs[building.id], questTimes, now) : 0;
  const ideas = places.filter((p) => p.status === "proposed");
  const facts = { places: places.filter((p) => p.status === "approved"), explored: state.exploredAt, questTimes };

  const Resident = ({ n }: { n: Npc }) => {
    const life = residentLife(n, homes, works);
    const request = state.requests[n.id];
    const bond = state.bonds[n.id] ?? 0;
    const done = request && requestDone(request, facts);
    return (
      <>
        <p className="text-[10px] font-mono text-muted-foreground">Lives at {life.home} · works at {life.job} · friendship {"♥".repeat(Math.min(5, bond)) || "new"}{bond > 5 ? ` ×${bond}` : ""}</p>
        {request && <p className="text-xs mt-1">“{requestText(request)}”</p>}
        {done && <button onClick={() => claim(n)} className={`${btn} mt-1.5`}>Done · claim {REQUEST_REWARD}</button>}
      </>
    );
  };

  const finished = city ? Object.keys(city.jobs).filter((id) => !busyIds.includes(id) && buildings.some((b) => b.id === id)) : [];
  const favours = npcs.filter((n) => city?.requests[n.id] && requestDone(city.requests[n.id], facts));
  const mine = buildings.filter((b): b is (typeof added)[number] => "kind" in b);
  const moods = Object.fromEntries(buildings.map((b) => [b.id, happiness(mine.filter((a) => Math.abs(a.at[0] - b.at[0]) <= 1 && Math.abs(a.at[1] - b.at[1]) <= 1), buildings, raids.length)]));
  const incomes = Object.fromEntries(buildings.map((b) => [b.id, hourly({ [b.id]: levels[b.id] ?? 0 }, added.map((a) => a.id), mood)]));
  const scene: Scene = { era, open, edge, progress, raids, placing: !!placing, layer, moods, incomes, markers: new Set([...finished, ...favours.map((n) => n.id)]) };

  /** Fly to a building or resident and open its card. */
  const goTo = (kind: "building" | "npc", id: string) => {
    setFocus((f) => ({ id, n: (f?.n ?? 0) + 1 }));
    setPick({ kind, id });
    setPanel(null); setCommand(false);
  };
  const actorId = (actor: string) => npcs.find((n) => n.name.toLowerCase() === actor.toLowerCase())?.id;
  const latest = events[0];
  const alerts = finished.length + favours.length + raids.length;

  const lastSeen = npc && events.find((e) => e.actor.toLowerCase() === npc.name.toLowerCase())?.text;

  return (
    <div className="relative h-full overflow-hidden">
      {solid ? (
        <Suspense fallback={<p className="p-8 pt-32 text-center text-xs font-mono text-muted-foreground">Raising the city…</p>}>
          <World3D art={art} scene={scene} buildings={buildings} levels={levels} npcs={npcs} selected={pick} focus={focus} onPick={onPick}
            onFail={() => { view3d(false); toast.error("This device could not draw the 3D view."); }} />
        </Suspense>
      ) : (
        <WorldMap art={art} scene={scene} buildings={buildings} levels={levels} npcs={npcs} selected={pick} focus={focus} onPick={onPick} />
      )}

      <div className="absolute top-0 inset-x-0 px-3 py-2 pointer-events-none">
        <div className="flex items-start justify-between gap-2">
          <div>
            <p className="text-sm font-mono font-bold tracking-widest text-primary">THE OASIS</p>
            <p className="text-[10px] font-mono text-muted-foreground">
              {ERAS[era].name}{era < ERAS.length - 1 && ` · next age at ${ERAS[era + 1].at} levels (${totalLevels})`}
            </p>
            {missing > 0 && <p className="text-[10px] font-mono text-primary animate-pulse">Painting the city · {missing} to go</p>}
          </div>
          <button onClick={() => view3d(!solid)} className="pointer-events-auto ml-auto shrink-0 px-3 py-1.5 rounded border border-primary/50 bg-background/90 text-xs font-mono text-primary">{solid ? "Flat map" : "3D view"}</button>
          <button onClick={() => setFloor(true)} className="pointer-events-auto shrink-0 px-3 py-1.5 rounded border border-border bg-background/90 text-xs font-mono text-muted-foreground">Factory floor</button>
        </div>
        {city && (
          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[10px] font-mono">
            <span className="rounded bg-background/90 border border-border px-2 py-1 text-primary">✦ {city.essence.toLocaleString()} essence</span>
            <button onClick={collect} disabled={stored < 1} title={`${fromLife} from real life, plus ${rate} an hour (holds ${STORE_HOURS} hours)`} className="pointer-events-auto rounded bg-primary text-primary-foreground px-2 py-1 disabled:opacity-40">Collect {stored.toLocaleString()}</button>
            <button onClick={() => setCommand(!command)} aria-expanded={command} className={`pointer-events-auto rounded border px-2 py-1 bg-background/90 ${command ? "border-primary text-primary" : "border-border"}`}>
              Command{alerts ? ` · ${alerts}` : ""}
            </button>
          </div>
        )}
        {city && command && (
          <div className="pointer-events-auto mt-2 ml-auto w-72 max-w-full max-h-[50vh] overflow-y-auto rounded-lg border border-primary/30 bg-background/95 p-3 text-[11px] font-mono shadow-xl">
            <p className="uppercase text-[10px] text-muted-foreground">City</p>
            <p className="mt-1">{mood >= 75 ? "😊" : mood >= 45 ? "😐" : "😟"} Happiness {mood}% · 🔨 {Math.max(0, freeBuilders)}/{ERAS[era].builders} builders free</p>
            <p>Earned by you: {fromLife.toLocaleString()} (quests, sleep +{SLEEP_ESSENCE}, training +{TRAINING_ESSENCE})</p>
            <p>Waiting income: {rate} an hour</p>
            <p className="uppercase text-[10px] text-muted-foreground mt-2">Map layers</p>
            <div className="mt-1 flex flex-wrap gap-1">
              {(["happiness", "income", "raids", "residents"] as const).map((l) => (
                <button key={l} aria-pressed={layer === l} onClick={() => setLayer(layer === l ? "none" : l)} className={`rounded border px-2 py-1 capitalize ${layer === l ? "border-primary text-primary" : "border-border text-muted-foreground"}`}>{l}</button>
              ))}
            </div>
            <p className="uppercase text-[10px] text-muted-foreground mt-2">Alerts</p>
            {!alerts && <p className="mt-1">All quiet.</p>}
            {finished.map((id) => <button key={id} onClick={() => { goTo("building", id); commit((c) => { const jobs = { ...c.jobs }; delete jobs[id]; return { ...c, jobs }; }); }} className="block w-full text-left mt-1 text-primary">● {buildings.find((b) => b.id === id)?.name} is finished</button>)}
            {favours.map((n) => <button key={n.id} onClick={() => goTo("npc", n.id)} className="block w-full text-left mt-1" style={{ color: n.color }}>● {n.name}'s favour is ready to claim</button>)}
            {raids.slice(0, 5).map((r) => <button key={r.id} onClick={() => { setPick({ kind: "raid", id: r.id }); setCommand(false); }} className="block w-full text-left mt-1 text-destructive">● Raid: {r.title}</button>)}
          </div>
        )}
      </div>

      <div className="absolute z-50 inset-x-2 bottom-2 flex flex-col gap-2 sm:left-auto sm:w-96">
        {placing ? (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-primary bg-background/95 p-3">
            <p className="text-xs font-mono">Tap a glowing plot to {placing.kind === "move" ? `move ${placing.name}` : `build (${BUILD_COST} essence, ${BUILD_HOURS[1]} hour)`}.</p>
            <button onClick={() => setPlacing(null)} className={ghost}>Cancel</button>
          </div>
        ) : (building || npc || raid || block) ? (
          <div className="rounded-lg border border-primary/30 bg-background/95 p-3 shadow-xl">
            <div className="flex items-start justify-between gap-2">
              <p className="text-sm font-mono font-bold" style={{ color: (building ?? npc)?.color }}>{building?.name ?? npc?.name ?? (raid ? "Shadow raider" : "Unexplored land")}</p>
              <button onClick={() => setPick(null)} aria-label="Close" className="text-muted-foreground"><X size={16} /></button>
            </div>
            {building && (
              <>
                <p className="text-[10px] font-mono uppercase text-muted-foreground">Level {levels[building.id]}{place && ` · idea by ${place.proposed_by}`}</p>
                <p className="text-xs mt-1">{building.what}</p>
                {left > 0 && <p className="text-xs mt-1 text-primary">Building: {left < 1 ? `${Math.ceil(left * 60)} minutes` : `${left.toFixed(1)} hours`} left. Each finished quest takes off 30 minutes.</p>}
                <div className="mt-2 flex flex-wrap gap-2">
                  {building.to && <Link to={building.to} className={btn}>Enter</Link>}
                  {left > 0 && <button disabled={busy} onClick={() => rush(building.id, rushCost(left))} className={btn}>Finish now · {rushCost(left)} Codex Points ({points.toLocaleString()})</button>}
                  {place && left <= 0 && place.level < 5 && <button disabled={busy} onClick={() => upgrade(place)} className={btn}>Upgrade · {upgradeCost(place.level)} essence · {BUILD_HOURS[place.level + 1]}h</button>}
                  <button onClick={() => { setPlacing({ kind: "move", id: building.id, name: building.name }); setPick(null); }} className={ghost}>Move</button>
                </div>
              </>
            )}
            {npc && (
              <>
                <Resident n={npc} />
                {lastSeen && <p className="text-xs text-muted-foreground mt-1 italic">Lately: {lastSeen}</p>}
                <Link to={npc.to} className={`${btn} inline-block mt-2`}>{npc.id === "nora" ? "Visit studio" : "Talk"}</Link>
              </>
            )}
            {raid && (
              <>
                <p className="text-xs mt-1">It came from an overdue quest: <span className="font-bold">{raid.title}</span>. Finish or reschedule the quest and it leaves.</p>
                <Link to="/quests" className={`${btn} inline-block mt-2`}>Face it</Link>
              </>
            )}
            {block && city && (
              <>
                <p className="text-xs mt-1">Fog covers this district. Clear it to build here and see what is hidden.</p>
                <button onClick={() => explore(block)} className={`${btn} mt-2`}>Explore · {exploreCost(city.cleared.length)} essence</button>
              </>
            )}
          </div>
        ) : panel && (
          <div className="max-h-[45vh] overflow-y-auto rounded-lg border border-primary/30 bg-background/95 p-3 shadow-xl">
            {panel === "build" && (
              <>
                <p className="text-[10px] font-mono uppercase text-muted-foreground">Build · {BUILD_COST} essence each</p>
                {ERAS.flatMap((e, i) => e.kinds.map((k) => (
                  <div key={k} className="mt-2 flex items-center justify-between gap-2">
                    <p className="text-xs"><span className="font-mono font-bold text-primary">{NAMES[k]}</span> {unlockedKinds(era).includes(k) ? HELPS[k] : `Unlocks in the ${e.name}.`}</p>
                    <button disabled={!city || i > era} onClick={() => { setPlacing({ kind: "new", of: k }); setPanel(null); }} className={btn}>Place</button>
                  </div>
                )))}
              </>
            )}
            {panel === "plans" && (
              <>
                <p className="text-[10px] font-mono uppercase text-muted-foreground">Ideas from your residents</p>
                {!ideas.length && <p className="text-xs mt-2">No ideas yet. Ask MAVIS or a persona what the Oasis should have next.</p>}
                {ideas.map((p) => (
                  <div key={p.id} className="mt-2 border-t border-border pt-2">
                    <p className="text-xs font-mono font-bold text-primary">{p.name} <span className="font-normal text-muted-foreground">· {p.kind} · by {p.proposed_by}</span></p>
                    <p className="text-xs mt-0.5">{p.about}</p>
                    <div className="mt-1.5 flex gap-2">
                      <button disabled={!city} onClick={() => { setPlacing({ kind: "pitch", place: p }); setPanel(null); }} className={btn}>Place it · {BUILD_COST}</button>
                      <button onClick={() => pass(p)} className={ghost}>Not now</button>
                    </div>
                  </div>
                ))}
              </>
            )}
            {panel === "residents" && npcs.map((n) => (
              <div key={n.id} className="mb-2 border-b border-border pb-2">
                <p className="text-xs font-mono font-bold" style={{ color: n.color }}>{n.name}</p>
                <Resident n={n} />
              </div>
            ))}
            {panel === "life" && (
              <>
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[10px] font-mono uppercase text-muted-foreground">Life in the Oasis</p>
                  <button disabled={busy} onClick={visit} className="px-2 py-1 rounded border border-primary/40 text-[10px] font-mono text-primary disabled:opacity-50">{busy ? "Looking…" : "What's happening now?"}</button>
                </div>
                {!events.length && <p className="text-xs mt-2">Nobody has stirred yet.</p>}
                {events.map((e) => {
                  const id = actorId(e.actor);
                  return <button key={e.id} disabled={!id} onClick={() => id && goTo("npc", id)} className="block w-full text-left text-xs mt-2"><span className="font-mono font-bold text-primary">{e.actor}</span> {e.text}</button>;
                })}
              </>
            )}
          </div>
        )}
        {!placing && !panel && !pick && latest && (
          <button onClick={() => { const id = actorId(latest.actor); if (id) goTo("npc", id); else setPanel("life"); }} className="truncate rounded border border-border bg-background/90 px-3 py-1.5 text-left text-[11px]">
            <span className="text-primary font-mono">● LIVE </span><span className="font-mono font-bold">{latest.actor}</span> {latest.text}
          </button>
        )}
        {!placing && (
          <div className="flex gap-1.5 sm:justify-end">
            {(["build", "plans", "residents", "life"] as const).map((k) => (
              <button key={k} onClick={() => { setPick(null); setPanel(panel === k ? null : k); }} className={`flex-1 sm:flex-none px-3 py-2 rounded border text-xs font-mono capitalize ${panel === k ? "border-primary text-primary bg-background" : "border-border bg-background/90 text-muted-foreground"}`}>
                {k === "plans" && ideas.length ? `Plans (${ideas.length})` : k === "life" ? "Life" : k}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
