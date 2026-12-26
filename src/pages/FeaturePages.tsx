import { questPayout } from "@/types/rpg";
// ============================================================
// VANTARA.EXE — QuestsPage, CouncilsPage, EnergyPage
// ============================================================
import { useState, useRef, useEffect, useCallback, useMemo } from "react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { motion, AnimatePresence } from "framer-motion";
import { Target, Plus, Trash2, CheckCircle2, XCircle, Filter, Loader2, Users, MessageCircle, Send, Square, X, Edit2, ArrowDown, ArrowUp, Database, PhoneCall, Check, ChevronDown, ChevronRight, Wand2, ArrowRight, Copy, Brain, ChevronsUpDown } from "lucide-react";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";
import { Command, CommandInput, CommandList, CommandEmpty, CommandGroup, CommandItem } from "@/components/ui/command";
import { useAppData } from "@/contexts/AppDataContext";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { PageHeader, HudCard, ProgressBar, QuestTypeBadge, RarityBadge, FieldError, fieldClass, ScanPopover } from "@/components/SharedUI";
import { Skeleton } from "@/components/ui/skeleton";
import { AvatarUploader } from "@/components/AvatarUploader";
import ReactMarkdown from "react-markdown";
import { useElevenLabsTts } from "@/hooks/useElevenLabsTts";
import { useChatAttachments } from "@/hooks/useChatAttachments";
import { VoicePicker } from "@/components/chat/VoicePicker";
import { AttachmentTray, AttachButton } from "@/components/chat/AttachmentTray";
import { DEFAULT_VOICE_BY_GENDER, findVoice, type VoiceGender } from "@/lib/voiceCatalog";
import { VoiceChatOverlay } from "@/components/VoiceChatOverlay";
import type { VoicePersona } from "@/components/VoiceChatOverlay";
import { buildCouncilMemberPrompt, buildCouncilMemberVoicePrompt, buildContextSummary } from "@/mavis/councilPersona";
import { loadFullAppContext } from "@/mavis/appContextLoader";
import type { AppContextSnapshot } from "@/mavis/appContextLoader";
import { truncateAtWord } from "@/lib/truncateAtWord";

const QUEST_TYPES = ["all", "main", "epic", "side", "daily"] as const;
const QUEST_STATUSES = ["all", "active", "completed", "failed", "locked"] as const;

function SubQuestRow({ sq, onComplete, onFail, onDelete }: { sq: any; onComplete: (id: string) => void; onFail: (id: string) => void; onDelete: (id: string) => void }) {
  return (
    <div className={`flex items-center gap-2 pl-4 py-1.5 border-l-2 ${sq.status === 'completed' ? 'border-green-500/30 opacity-50' : sq.status === 'failed' ? 'border-red-500/30 opacity-50' : 'border-purple-500/30'}`}>
      <button
        onClick={() => onComplete(sq.id)}
        className={`w-4 h-4 rounded-full border flex-shrink-0 flex items-center justify-center transition-colors ${sq.status === 'completed' ? 'bg-green-500 border-green-500' : 'border-gray-500 hover:border-purple-400'}`}
      >
        {sq.status === 'completed' && <Check className="w-2.5 h-2.5 text-foreground" />}
      </button>
      <span className={`text-sm flex-1 ${sq.status === 'completed' ? 'line-through text-muted-foreground' : sq.status === 'failed' ? 'line-through text-red-400/70' : 'text-foreground'}`}>
        {sq.title}
      </span>
      <span className="text-xs text-purple-400 font-mono">{questPayout(sq)}xp</span>
      {sq.status === 'active' && (
        <button onClick={() => onFail(sq.id)} className="text-muted-foreground hover:text-red-400 transition-colors ml-1" title="Mark Failed">
          <XCircle className="w-3 h-3" />
        </button>
      )}
      <button onClick={() => onDelete(sq.id)} className="text-muted-foreground hover:text-red-400 transition-colors ml-1">
        <X className="w-3 h-3" />
      </button>
    </div>
  );
}

function AddSubQuestRow({ parentId, onCreate }: { parentId: string; onCreate: (data: any) => void }) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        className="flex items-center gap-1.5 pl-4 py-1 text-xs text-muted-foreground hover:text-purple-400 transition-colors border-l-2 border-transparent hover:border-purple-500/30 w-full"
      >
        <Plus className="w-3 h-3" /> Add sub-quest
      </button>
    );
  }

  return (
    <div className="flex items-center gap-2 pl-4 border-l-2 border-purple-500/50">
      <input
        autoFocus
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && title.trim()) {
            onCreate({ title: title.trim(), type: "side", difficulty: "Easy", xp_reward: 25, parent_quest_id: parentId, status: "active", progress_current: 0, progress_target: 1, category: null, deadline: null });
            setTitle("");
            setOpen(false);
          }
          if (e.key === "Escape") { setTitle(""); setOpen(false); }
        }}
        placeholder="Sub-quest title... (Enter to save)"
        className="flex-1 bg-transparent text-sm text-foreground placeholder:text-muted-foreground/50 outline-none py-1"
      />
      <button onClick={() => { setTitle(""); setOpen(false); }} className="text-muted-foreground hover:text-foreground">
        <X className="w-3 h-3" />
      </button>
    </div>
  );
}

// Searchable multi-select for linking skills to a quest. Was a flat row of
// one toggle button per skill — fine at a few dozen skills, unusable once
// the Beyonder tree pushed the skill count past a thousand (every quest
// form rendered 1000+ buttons to scroll through). cmdk's built-in filter
// handles the search; selected skills show as removable chips below.
function SkillLinkPicker({ skills, selectedIds, onToggle }: { skills: any[]; selectedIds: string[]; onToggle: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const selected = skills.filter((s) => selectedIds.includes(s.id));
  return (
    <div>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            className="w-full flex items-center justify-between gap-2 bg-muted/30 border border-border rounded px-3 py-1.5 text-xs font-mono text-muted-foreground hover:border-border/80 focus:outline-none focus:border-primary/40"
          >
            <span>{selectedIds.length > 0 ? `${selectedIds.length} skill${selectedIds.length === 1 ? "" : "s"} linked` : "Link skills..."}</span>
            <ChevronsUpDown size={12} className="opacity-50 shrink-0" />
          </button>
        </PopoverTrigger>
        <PopoverContent className="w-[320px] p-0" align="start">
          <Command>
            <CommandInput placeholder="Search skills..." className="text-sm" />
            <CommandList>
              <CommandEmpty>No skills found.</CommandEmpty>
              <CommandGroup>
                {skills.map((s) => (
                  <CommandItem key={s.id} value={`${s.name} ${s.category}`} onSelect={() => onToggle(s.id)} className="text-xs font-mono">
                    <Check size={12} className={`mr-2 shrink-0 ${selectedIds.includes(s.id) ? "opacity-100 text-primary" : "opacity-0"}`} />
                    <span className="flex-1 truncate">{s.name}</span>
                    <span className="text-[10px] text-muted-foreground ml-2 shrink-0">{s.category}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {selected.length > 0 && (
        <div className="flex gap-1.5 flex-wrap mt-1.5">
          {selected.map((s) => (
            <span key={s.id} className="inline-flex items-center gap-1 px-2 py-0.5 text-xs font-mono rounded border bg-primary/10 border-primary/30 text-primary">
              {s.name}
              <button type="button" onClick={() => onToggle(s.id)} className="hover:text-destructive">
                <X size={10} />
              </button>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

export function QuestsPage() {
  const { quests, questsLoading, questStats, createQuest, updateQuest, completeQuest, failQuest, deleteQuest, skills, skillsLoading, energySystems, profile } = useAppData();
  const [typeFilter, setTypeFilter] = useState<string>("all");
  const [statusFilter, setStatusFilter] = useState<string>("active");
  const [showCreate, setShowCreate] = useState(false);
  const [expandedQuest, setExpandedQuest] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<{ id: string; label: string } | null>(null);
  const [form, setForm] = useState({
    title: "", description: "", type: "daily", difficulty: "Normal", xp_reward: 100,
    real_world_mapping: "", linked_skill_ids: [] as string[], linked_stat: "", linked_energy_id: "",
    codex_points_reward: 0,
    consequence_quest_id: "" as string, is_consequence: false,
    buff_effects: [] as { label: string; value: number; unit: string; duration?: string }[],
    debuff_effects: [] as { label: string; value: number; unit: string; duration?: string }[],
    loot_rewards: [] as { itemName: string; quantity: number; rarity?: string }[],
    // ISA schema (LifeOS)
    current_state: "",
    ideal_state: "",
    effort_tier: "" as "" | "E1" | "E2" | "E3" | "E4" | "E5",
    phase: "" as "" | "PLAN" | "BUILD" | "VERIFY" | "DONE",
    completion_criteria: [] as string[],
  });
  const [formErrors, setFormErrors] = useState<{ title?: string }>({});
  const [suggestingSkills, setSuggestingSkills] = useState(false);

  // Same picker MAVIS-created quests use server-side (_shared/skillLinker.ts):
  // semantic search over every skill + Beyonder sequence, then a focused
  // model pick. Merges into whatever's already selected; writes nothing.
  const suggestSkills = async () => {
    if (!form.title.trim()) { toast.error("Add a title first so there's something to match against."); return; }
    setSuggestingSkills(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.access_token) throw new Error("Not signed in");
      const { data, error } = await supabase.functions.invoke("mavis-actions", {
        body: { actions: [{ type: "suggest_skill_links", params: { title: form.title, description: form.description } }] },
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      if (error) throw error;
      const result = data?.results?.[0];
      if (!result?.success) throw new Error(result?.error || "Suggestion failed");
      const ids: string[] = result.data?.ids ?? [];
      const labels: Record<string, string> = result.data?.labels ?? {};
      if (ids.length === 0) { toast("No clearly relevant skills found for this quest."); return; }
      setForm((f) => ({ ...f, linked_skill_ids: [...new Set([...f.linked_skill_ids, ...ids])] }));
      toast.success(`Linked: ${ids.map((id) => labels[id] ?? id).join(", ")}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't suggest skills");
    } finally {
      setSuggestingSkills(false);
    }
  };
  const [newBuff, setNewBuff] = useState({ label: "", value: 0, unit: "%", duration: "" });
  const [newDebuff, setNewDebuff] = useState({ label: "", value: 0, unit: "%", duration: "" });
  const [newLoot, setNewLoot] = useState({ itemName: "", quantity: 1, rarity: "common" });

  // ── Quest Chains ─────────────────────────────────────────
  const [questChains, setQuestChains] = useState<any[]>([]);
  const [chainsPanelOpen, setChainsPanelOpen] = useState(true);
  const [chainsLoading, setChainsLoading] = useState(false);

  const loadQuestChains = useCallback(async () => {
    const { data: { user } } = await (supabase as any).auth.getUser();
    if (!user) return;
    const { data: chains } = await (supabase as any)
      .from("quest_chains")
      .select("*")
      .eq("user_id", user.id)
      .order("created_at", { ascending: false });
    if (!chains?.length) { setQuestChains([]); return; }
    const chainIds = chains.map((c: any) => c.id);
    const { data: items } = await (supabase as any)
      .from("quest_chain_items")
      .select("chain_id, quest_id, position")
      .in("chain_id", chainIds)
      .order("position", { ascending: true });
    const itemsByChain: Record<string, any[]> = {};
    for (const item of items ?? []) {
      if (!itemsByChain[item.chain_id]) itemsByChain[item.chain_id] = [];
      itemsByChain[item.chain_id].push(item);
    }
    setQuestChains(chains.map((c: any) => ({ ...c, items: (itemsByChain[c.id] ?? []).sort((a: any, b: any) => a.position - b.position) })));
  }, []);

  useEffect(() => { loadQuestChains(); }, [loadQuestChains]);

  const [confirmRebuildQuestChains, setConfirmRebuildQuestChains] = useState(false);

  // Default (replaceExisting=false) is additive — only quests not already in
  // a chain get grouped, nothing existing is touched. replaceExisting=true
  // is the old wipe-everything-and-regenerate behavior, only ever called
  // from the confirmed "Rebuild All" path below.
  const autoLinkQuestChains = async (replaceExisting = false) => {
    const { data: { session } } = await (supabase as any).auth.getSession();
    if (!session?.user) return;
    const user = session.user;
    setChainsLoading(true);
    try {
      const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/mavis-chain-builder`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": `Bearer ${session.access_token}` },
        body: JSON.stringify({ userId: user.id, action: "auto_link_quest_chains", replace_existing: replaceExisting }),
      });
      const data = await res.json();
      if (data.error) throw new Error(data.error);
      await loadQuestChains();
      if (data.chains_created === 0 && data.message) {
        toast.success(data.message);
      } else {
        toast.success(`Created ${data.chains_created} quest chain${data.chains_created !== 1 ? "s" : ""}`);
      }
      setChainsPanelOpen(true);
    } catch (e: any) {
      toast.error(e.message ?? "Chain linking failed");
    } finally {
      setChainsLoading(false);
    }
  };

  const questIds = useMemo(() => new Set(quests.map((q: any) => q.id)), [quests]);
  const parentQuests = useMemo(
    // Include "orphaned" sub-quests whose parent no longer exists so they're never invisible.
    // Boss fights name their arc as parent_quest_id, but they are the day's headline, so they stay top-level.
    () => quests.filter((q: any) => !q.parent_quest_id || !questIds.has(q.parent_quest_id) || q.category === "Boss"),
    [quests, questIds]
  );
  const subQuestMap = useMemo(() => {
    const map: Record<string, any[]> = {};
    quests.forEach((q: any) => {
      if (q.parent_quest_id && questIds.has(q.parent_quest_id) && q.category !== "Boss") {
        if (!map[q.parent_quest_id]) map[q.parent_quest_id] = [];
        map[q.parent_quest_id].push(q);
      }
    });
    return map;
  }, [quests, questIds]);

  // quest_chains is a separate, AI-curated grouping from parent_quest_id
  // sub-quests above — the two can disagree about what's related. Surfacing
  // chain membership here keeps that from being invisible on the quest list.
  const chainsByQuestId = useMemo(() => {
    const map: Record<string, string[]> = {};
    for (const chain of questChains) {
      for (const item of chain.items ?? []) {
        if (!map[item.quest_id]) map[item.quest_id] = [];
        map[item.quest_id].push(chain.title);
      }
    }
    return map;
  }, [questChains]);

  // An active boss is shown by the banner above the list, so it is not repeated as a row (completed or failed ones still are).
  const filtered = parentQuests.filter((q: any) =>
    !(q.category === "Boss" && q.status === "active") &&
    (typeFilter === "all" || q.type === typeFilter) &&
    (statusFilter === "all" || q.status === statusFilter)
  );

  const resetForm = () => {
    setForm({
      title: "", description: "", type: "daily", difficulty: "Normal", xp_reward: 100,
      real_world_mapping: "", linked_skill_ids: [], linked_stat: "", linked_energy_id: "",
      codex_points_reward: 0, consequence_quest_id: "", is_consequence: false,
      buff_effects: [], debuff_effects: [], loot_rewards: [],
      current_state: "", ideal_state: "", effort_tier: "", phase: "", completion_criteria: [],
    });
    setEditingId(null);
    setShowCreate(false);
  };

  const handleEdit = (q: any) => {
    setForm({
      title: q.title, description: q.description, type: q.type, difficulty: q.difficulty,
      xp_reward: q.xp_reward, real_world_mapping: q.real_world_mapping || "",
      linked_skill_ids: q.linked_skill_ids || [],
      linked_stat: q.real_world_mapping?.startsWith("stat:") ? q.real_world_mapping.replace("stat:", "") : "",
      linked_energy_id: q.real_world_mapping?.startsWith("energy:") ? q.real_world_mapping.replace("energy:", "") : "",
      codex_points_reward: q.codex_points_reward || 0,
      consequence_quest_id: q.consequence_quest_id || "",
      is_consequence: !!q.is_consequence,
      buff_effects: q.buff_effects || [],
      debuff_effects: q.debuff_effects || [],
      loot_rewards: q.loot_rewards || [],
      current_state: q.current_state || "",
      ideal_state: q.ideal_state || "",
      effort_tier: q.effort_tier || "",
      phase: q.phase || "",
      completion_criteria: Array.isArray(q.completion_criteria) ? q.completion_criteria : [],
    });
    setEditingId(q.id);
    setShowCreate(true);
  };

  const handleSave = async () => {
    if (!form.title.trim()) {
      setFormErrors({ title: "Title is required" });
      return;
    }
    setFormErrors({});
    let mapping = form.real_world_mapping;
    if (form.linked_stat) mapping = `stat:${form.linked_stat}`;
    else if (form.linked_energy_id) mapping = `energy:${form.linked_energy_id}`;

    const payload = {
      title: form.title, description: form.description, type: form.type, difficulty: form.difficulty,
      xp_reward: Number(form.xp_reward), linked_skill_ids: form.linked_skill_ids,
      real_world_mapping: mapping || null,
      codex_points_reward: Number(form.codex_points_reward),
      consequence_quest_id: form.consequence_quest_id || null,
      is_consequence: form.is_consequence,
      buff_effects: form.buff_effects,
      debuff_effects: form.debuff_effects,
      loot_rewards: form.loot_rewards,
      current_state: form.current_state || null,
      ideal_state: form.ideal_state || null,
      effort_tier: form.effort_tier || null,
      phase: form.phase || null,
      completion_criteria: form.completion_criteria,
    };

    if (editingId) {
      await updateQuest(editingId, payload);
    } else {
      await createQuest({
        ...payload, status: "active",
        progress_current: 0, progress_target: 1,
        category: null, deadline: null,
      });
    }
    resetForm();
  };

  const handleComplete = async (q: any) => {
    // completeQuest routes through mavis-actions' complete_quest action,
    // which awards XP, logs "quest_completed", bumps every linked skill's
    // proficiency (with tier-unlock cascade), AND (as of the same backend
    // change that made MAVIS-driven completion pay out identically)
    // resolves real_world_mapping-driven stat/energy rewards, codex points,
    // buff/debuff logging, and loot drops — all server-side now. This used
    // to duplicate that last group of rewards client-side, back when
    // completing a quest through chat/voice/Telegram silently skipped them;
    // now that the server applies them too, doing it again here would
    // double every stat/energy/codex gain and create duplicate loot.
    await completeQuest(q.id);
  };

  if (questsLoading) return (
    <div className="space-y-5">
      <div className="flex items-center justify-between border-b border-border pb-4">
        <Skeleton className="h-5 w-32" />
        <Skeleton className="h-8 w-24" />
      </div>
      <div className="grid grid-cols-3 gap-3">
        {[...Array(3)].map((_, i) => <Skeleton key={i} className="h-16 rounded-lg" />)}
      </div>
      <div className="space-y-3">
        {[...Array(5)].map((_, i) => (
          <div key={i} className="hud-border rounded-lg p-4 space-y-2">
            <Skeleton className="h-4 w-3/4" />
            <Skeleton className="h-3 w-1/2" />
            <Skeleton className="h-1.5 w-full rounded-full" />
          </div>
        ))}
      </div>
    </div>
  );

  return (
    <div className="space-y-5">
      <PageHeader
        title="Quest Log"
        subtitle={`${questStats.active} Active · ${questStats.completed} Completed · ${questStats.xpEarned.toLocaleString()} XP`}
        icon={<Target size={18} />}
        actions={
          <button onClick={() => { resetForm(); setShowCreate(true); }} className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-mono bg-primary/10 border border-primary/30 text-primary rounded hover:bg-primary/20 transition-all">
            <Plus size={12} /> New Quest
          </button>
        }
      />

      {/* Quest Chains */}
      <HudCard className="border-purple-500/20 bg-purple-500/5">
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2">
            <ArrowRight size={12} className="text-purple-400" />
            <span className="text-xs font-mono text-purple-400 uppercase tracking-widest">Quest Chains</span>
            {questChains.length > 0 && (
              <span className="text-xs font-mono text-muted-foreground">({questChains.length})</span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => autoLinkQuestChains()}
              disabled={chainsLoading}
              title="Groups quests that aren't in a chain yet — never touches existing chains"
              className="flex items-center gap-1 px-2 py-1 text-xs font-mono text-purple-400 border border-purple-500/30 rounded hover:bg-purple-500/10 transition-all disabled:opacity-50"
            >
              {chainsLoading ? <Loader2 size={9} className="animate-spin" /> : <Wand2 size={9} />}
              {chainsLoading ? "Linking..." : "AI Generate"}
            </button>
            {questChains.length > 0 && (
              <button
                onClick={() => setConfirmRebuildQuestChains(true)}
                disabled={chainsLoading}
                title="Deletes all existing quest chains and regenerates from scratch"
                className="flex items-center gap-1 px-2 py-1 text-xs font-mono text-red-400 border border-red-700/30 rounded hover:bg-red-400/10 transition-all disabled:opacity-50"
              >
                Rebuild All
              </button>
            )}
            <button onClick={() => setChainsPanelOpen((v) => !v)} className="text-muted-foreground hover:text-foreground transition-colors">
              <ChevronDown size={12} className={`transition-transform ${chainsPanelOpen ? "" : "-rotate-90"}`} />
            </button>
          </div>
        </div>
        {chainsPanelOpen && (
          questChains.length === 0 ? (
            <p className="text-xs font-mono text-muted-foreground text-center py-2">
              No chains yet — click "AI Generate" to let MAVIS detect quest progressions
            </p>
          ) : (
            <div className="space-y-3">
              {questChains.map((chain: any) => (
                <div key={chain.id} className="space-y-1.5">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-display font-bold text-foreground">{chain.title}</span>
                    {chain.category && (
                      <span className="text-xs font-mono text-purple-400/70 border border-purple-500/20 rounded px-1.5 py-0.5">{chain.category}</span>
                    )}
                    {chain.status === "completed" && (
                      <span className="text-xs font-mono text-green-400 border border-green-500/20 rounded px-1 py-0.5">COMPLETE</span>
                    )}
                  </div>
                  {chain.description && (
                    <p className="text-xs font-body text-muted-foreground leading-relaxed">{chain.description}</p>
                  )}
                  <div className="flex items-center gap-1.5 overflow-x-auto pb-1 scrollbar-none">
                    {(chain.items ?? []).map((item: any, idx: number) => {
                      const q = quests.find((qx: any) => qx.id === item.quest_id);
                      if (!q) return null;
                      const isCompleted = q.status === "completed";
                      const isActive = q.status === "active";
                      return (
                        <div key={item.quest_id} className="flex items-center gap-1.5 shrink-0">
                          {idx > 0 && <ChevronRight size={10} className="text-purple-500/40 shrink-0" />}
                          <div className={`rounded px-2 py-1.5 border text-xs font-mono shrink-0 min-w-[80px] max-w-[130px] ${
                            isCompleted ? "bg-green-500/10 border-green-500/30 text-green-400" :
                            isActive ? "bg-primary/10 border-primary/30 text-primary" :
                            "bg-muted/10 border-border/30 text-muted-foreground"
                          }`}>
                            <div className="truncate font-bold">{q.title}</div>
                            <div className="text-xs opacity-70 mt-0.5">
                              {isCompleted ? "✓ Done" : isActive ? "● Active" : "○ Next"} · +{questPayout(q)}XP
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )
        )}
      </HudCard>

      {showCreate && (
        <motion.div initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }}>
          <HudCard className="border-primary/20">
            <p className="text-xs font-mono text-primary mb-3 uppercase tracking-widest">{editingId ? "Edit Quest" : "New Quest"}</p>
            <div className="space-y-2">
              <div>
                <input
                  value={form.title}
                  onChange={(e) => { setForm((f) => ({ ...f, title: e.target.value })); if (formErrors.title) setFormErrors({}); }}
                  placeholder="Quest title..."
                  className={fieldClass(!!formErrors.title).replace("resize-none", "").replace("text-sm font-mono", "text-sm font-body")}
                />
                <FieldError message={formErrors.title} />
              </div>
              <textarea value={form.description} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} placeholder="Description..." rows={2} className="w-full bg-muted/30 border border-border rounded px-3 py-1.5 text-sm font-body resize-none focus:outline-none focus:border-primary/40" />
              <div className="grid grid-cols-3 gap-2">
                <select value={form.type} onChange={(e) => setForm((f) => ({ ...f, type: e.target.value }))} className="bg-muted/30 border border-border rounded px-2 py-1.5 text-xs font-mono focus:outline-none">
                  {["main", "epic", "side", "daily"].map((t) => <option key={t}>{t}</option>)}
                </select>
                <select value={form.difficulty} onChange={(e) => setForm((f) => ({ ...f, difficulty: e.target.value }))} className="bg-muted/30 border border-border rounded px-2 py-1.5 text-xs font-mono focus:outline-none">
                  {["Easy", "Normal", "Hard", "Extreme", "Impossible"].map((d) => <option key={d}>{d}</option>)}
                </select>
                <input type="number" value={form.xp_reward} onChange={(e) => setForm((f) => ({ ...f, xp_reward: Number(e.target.value) }))} placeholder="XP" className="bg-muted/30 border border-border rounded px-3 py-1.5 text-xs font-mono focus:outline-none" />
              </div>
              {/* Linking: Skills */}
              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <p className="text-xs font-mono text-muted-foreground uppercase">Link Skills (proficiency +2 to +15 on completion, scaled by difficulty)</p>
                  {skills.length > 0 && (
                    <button
                      type="button"
                      onClick={suggestSkills}
                      disabled={suggestingSkills}
                      className="shrink-0 flex items-center gap-1 px-2 py-0.5 text-xs font-mono text-primary border border-primary/30 rounded hover:bg-primary/10 disabled:opacity-50"
                      title="Pick the relevant skills and Beyonder sequences for this quest"
                    >
                      {suggestingSkills ? <Loader2 size={10} className="animate-spin" /> : <Wand2 size={10} />} Suggest skills
                    </button>
                  )}
                </div>
                {skills.length === 0 ? (
                  <span className="text-xs font-mono text-muted-foreground">No skills — create skills first</span>
                ) : (
                  <SkillLinkPicker
                    skills={skills}
                    selectedIds={form.linked_skill_ids}
                    onToggle={(id) => setForm((f) => ({
                      ...f,
                      linked_skill_ids: f.linked_skill_ids.includes(id)
                        ? f.linked_skill_ids.filter((x) => x !== id)
                        : [...f.linked_skill_ids, id],
                    }))}
                  />
                )}
              </div>
              {/* Linking: Stat */}
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <p className="text-xs font-mono text-muted-foreground uppercase mb-1">Link Stat (+1 on completion)</p>
                  <select value={form.linked_stat} onChange={(e) => setForm((f) => ({ ...f, linked_stat: e.target.value, linked_energy_id: "" }))} className="w-full bg-muted/30 border border-border rounded px-2 py-1.5 text-xs font-mono focus:outline-none">
                    <option value="">None</option>
                    {["STR", "AGI", "VIT", "INT", "WIS", "CHA", "LCK"].map((s) => <option key={s} value={s}>{s}</option>)}
                  </select>
                </div>
                <div>
                  <p className="text-xs font-mono text-muted-foreground uppercase mb-1">Link Energy (+5 on completion)</p>
                  <select value={form.linked_energy_id} onChange={(e) => setForm((f) => ({ ...f, linked_energy_id: e.target.value, linked_stat: "" }))} className="w-full bg-muted/30 border border-border rounded px-2 py-1.5 text-xs font-mono focus:outline-none">
                    <option value="">None</option>
                    {energySystems.map((e) => <option key={e.id} value={e.id}>{e.type}</option>)}
                  </select>
                </div>
              </div>
              <input value={form.real_world_mapping.startsWith("stat:") || form.real_world_mapping.startsWith("energy:") ? "" : form.real_world_mapping} onChange={(e) => setForm((f) => ({ ...f, real_world_mapping: e.target.value }))} placeholder="Real-world mapping (e.g. SkyforgeAI, Bioneer)..." className="w-full bg-muted/30 border border-border rounded px-3 py-1.5 text-xs font-mono focus:outline-none" />
              
              {/* Codex Points */}
              <div>
                <p className="text-xs font-mono text-muted-foreground uppercase mb-1">Codex Points Reward</p>
                <input type="number" value={form.codex_points_reward} onChange={(e) => setForm((f) => ({ ...f, codex_points_reward: Number(e.target.value) }))} placeholder="0" className="w-full bg-muted/30 border border-border rounded px-3 py-1.5 text-xs font-mono focus:outline-none" min={0} />
              </div>

              {/* Consequence linking (GAME_MASTER) */}
              <div>
                <p className="text-xs font-mono text-red-400 uppercase mb-1">If Failed, Trigger Quest</p>
                <select
                  value={form.consequence_quest_id}
                  onChange={(e) => setForm((f) => ({ ...f, consequence_quest_id: e.target.value }))}
                  className="w-full bg-muted/30 border border-border rounded px-2 py-1.5 text-xs font-mono focus:outline-none"
                >
                  <option value="">None</option>
                  {quests.filter((q: any) => q.id !== editingId).map((q: any) => (
                    <option key={q.id} value={q.id}>{q.title}</option>
                  ))}
                </select>
                <label className="flex items-center gap-1.5 mt-1.5 text-xs font-mono text-muted-foreground cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.is_consequence}
                    onChange={(e) => setForm((f) => ({ ...f, is_consequence: e.target.checked }))}
                    className="accent-red-400"
                  />
                  This quest is itself a consequence
                </label>
              </div>

              {/* Buff Effects */}
              <div>
                <p className="text-xs font-mono text-green-400 uppercase mb-1">Buff Effects (status boosts on completion)</p>
                <div className="flex gap-1 flex-wrap mb-1">
                  {form.buff_effects.map((b, i) => (
                    <span key={i} className="text-xs font-mono text-green-400 border border-green-700/30 rounded px-1.5 py-0.5 flex items-center gap-1">
                      ▲ {b.label} +{b.value}{b.unit} {b.duration && `(${b.duration})`}
                      <button onClick={() => setForm((f) => ({ ...f, buff_effects: f.buff_effects.filter((_, j) => j !== i) }))} className="text-destructive hover:text-destructive/80">×</button>
                    </span>
                  ))}
                </div>
                <div className="flex gap-1">
                  <input value={newBuff.label} onChange={(e) => setNewBuff((b) => ({ ...b, label: e.target.value }))} placeholder="Buff name" className="flex-1 bg-muted/30 border border-border rounded px-2 py-1 text-xs font-mono focus:outline-none" />
                  <input type="number" value={newBuff.value} onChange={(e) => setNewBuff((b) => ({ ...b, value: Number(e.target.value) }))} className="w-14 bg-muted/30 border border-border rounded px-2 py-1 text-xs font-mono focus:outline-none" />
                  <input value={newBuff.unit} onChange={(e) => setNewBuff((b) => ({ ...b, unit: e.target.value }))} className="w-10 bg-muted/30 border border-border rounded px-2 py-1 text-xs font-mono focus:outline-none" />
                  <input value={newBuff.duration} onChange={(e) => setNewBuff((b) => ({ ...b, duration: e.target.value }))} placeholder="Duration" className="w-16 bg-muted/30 border border-border rounded px-2 py-1 text-xs font-mono focus:outline-none" />
                  <button onClick={() => { if (newBuff.label) { setForm((f) => ({ ...f, buff_effects: [...f.buff_effects, { ...newBuff, duration: newBuff.duration || undefined }] })); setNewBuff({ label: "", value: 0, unit: "%", duration: "" }); } }} className="px-2 py-1 text-xs font-mono text-green-400 border border-green-700/30 rounded hover:bg-green-400/10">+</button>
                </div>
              </div>

              {/* Debuff Effects */}
              <div>
                <p className="text-xs font-mono text-red-400 uppercase mb-1">Debuff Effects (penalties/risks)</p>
                <div className="flex gap-1 flex-wrap mb-1">
                  {form.debuff_effects.map((d, i) => (
                    <span key={i} className="text-xs font-mono text-red-400 border border-red-700/30 rounded px-1.5 py-0.5 flex items-center gap-1">
                      ▼ {d.label} -{d.value}{d.unit} {d.duration && `(${d.duration})`}
                      <button onClick={() => setForm((f) => ({ ...f, debuff_effects: f.debuff_effects.filter((_, j) => j !== i) }))} className="text-destructive hover:text-destructive/80">×</button>
                    </span>
                  ))}
                </div>
                <div className="flex gap-1">
                  <input value={newDebuff.label} onChange={(e) => setNewDebuff((d) => ({ ...d, label: e.target.value }))} placeholder="Debuff name" className="flex-1 bg-muted/30 border border-border rounded px-2 py-1 text-xs font-mono focus:outline-none" />
                  <input type="number" value={newDebuff.value} onChange={(e) => setNewDebuff((d) => ({ ...d, value: Number(e.target.value) }))} className="w-14 bg-muted/30 border border-border rounded px-2 py-1 text-xs font-mono focus:outline-none" />
                  <input value={newDebuff.unit} onChange={(e) => setNewDebuff((d) => ({ ...d, unit: e.target.value }))} className="w-10 bg-muted/30 border border-border rounded px-2 py-1 text-xs font-mono focus:outline-none" />
                  <input value={newDebuff.duration} onChange={(e) => setNewDebuff((d) => ({ ...d, duration: e.target.value }))} placeholder="Duration" className="w-16 bg-muted/30 border border-border rounded px-2 py-1 text-xs font-mono focus:outline-none" />
                  <button onClick={() => { if (newDebuff.label) { setForm((f) => ({ ...f, debuff_effects: [...f.debuff_effects, { ...newDebuff, duration: newDebuff.duration || undefined }] })); setNewDebuff({ label: "", value: 0, unit: "%", duration: "" }); } }} className="px-2 py-1 text-xs font-mono text-red-400 border border-red-700/30 rounded hover:bg-red-400/10">+</button>
                </div>
              </div>

              {/* Loot Rewards */}
              <div>
                <p className="text-xs font-mono text-amber-400 uppercase mb-1">Loot Drops (items rewarded on completion)</p>
                <div className="flex gap-1 flex-wrap mb-1">
                  {form.loot_rewards.map((l, i) => (
                    <span key={i} className="text-xs font-mono text-amber-400 border border-amber-700/30 rounded px-1.5 py-0.5 flex items-center gap-1">
                      🎁 {l.itemName} ×{l.quantity} {l.rarity && `(${l.rarity})`}
                      <button onClick={() => setForm((f) => ({ ...f, loot_rewards: f.loot_rewards.filter((_, j) => j !== i) }))} className="text-destructive hover:text-destructive/80">×</button>
                    </span>
                  ))}
                </div>
                <div className="flex gap-1">
                  <input value={newLoot.itemName} onChange={(e) => setNewLoot((l) => ({ ...l, itemName: e.target.value }))} placeholder="Item name" className="flex-1 bg-muted/30 border border-border rounded px-2 py-1 text-xs font-mono focus:outline-none" />
                  <input type="number" value={newLoot.quantity} onChange={(e) => setNewLoot((l) => ({ ...l, quantity: Number(e.target.value) }))} min={1} className="w-12 bg-muted/30 border border-border rounded px-2 py-1 text-xs font-mono focus:outline-none" />
                  <select value={newLoot.rarity} onChange={(e) => setNewLoot((l) => ({ ...l, rarity: e.target.value }))} className="bg-muted/30 border border-border rounded px-1 py-1 text-xs font-mono focus:outline-none">
                    {["common", "rare", "epic", "legendary", "mythic"].map((r) => <option key={r}>{r}</option>)}
                  </select>
                  <button onClick={() => { if (newLoot.itemName) { setForm((f) => ({ ...f, loot_rewards: [...f.loot_rewards, { ...newLoot }] })); setNewLoot({ itemName: "", quantity: 1, rarity: "common" }); } }} className="px-2 py-1 text-xs font-mono text-amber-400 border border-amber-700/30 rounded hover:bg-amber-400/10">+</button>
                </div>
              </div>

              {/* ISA Schema (LifeOS) */}
              <div className="border-t border-border/30 pt-2 space-y-2">
                <p className="text-xs font-mono text-cyan-400 uppercase tracking-widest">ISA Schema — Current → Ideal State</p>
                <textarea value={form.current_state} onChange={(e) => setForm((f) => ({ ...f, current_state: e.target.value }))} placeholder="Current state: where are you NOW on this quest?" rows={2} className="w-full bg-muted/30 border border-border rounded px-3 py-1.5 text-xs font-body resize-none focus:outline-none focus:border-cyan-500/40" />
                <textarea value={form.ideal_state} onChange={(e) => setForm((f) => ({ ...f, ideal_state: e.target.value }))} placeholder="Ideal state: what does DONE look like exactly?" rows={2} className="w-full bg-muted/30 border border-border rounded px-3 py-1.5 text-xs font-body resize-none focus:outline-none focus:border-cyan-500/40" />
                <div className="grid grid-cols-2 gap-2">
                  <select value={form.effort_tier} onChange={(e) => setForm((f) => ({ ...f, effort_tier: e.target.value as any }))} className="bg-muted/30 border border-border rounded px-2 py-1.5 text-xs font-mono focus:outline-none">
                    <option value="">Effort tier...</option>
                    {(["E1 — Trivial", "E2 — Light", "E3 — Moderate", "E4 — Heavy", "E5 — Life-changing"] as const).map((t, i) => <option key={t} value={`E${i + 1}`}>{t}</option>)}
                  </select>
                  <select value={form.phase} onChange={(e) => setForm((f) => ({ ...f, phase: e.target.value as any }))} className="bg-muted/30 border border-border rounded px-2 py-1.5 text-xs font-mono focus:outline-none">
                    <option value="">Phase...</option>
                    {(["PLAN", "BUILD", "VERIFY", "DONE"] as const).map((p) => <option key={p}>{p}</option>)}
                  </select>
                </div>
                <div>
                  <p className="text-xs font-mono text-muted-foreground mb-1">Completion Criteria (binary — each must be DONE or NOT DONE)</p>
                  <div className="flex flex-col gap-1 mb-1">
                    {form.completion_criteria.map((c, i) => (
                      <span key={i} className="text-xs font-mono text-cyan-300 border border-cyan-800/30 rounded px-2 py-0.5 flex items-center justify-between gap-2">
                        <span>✓ {c}</span>
                        <button onClick={() => setForm((f) => ({ ...f, completion_criteria: f.completion_criteria.filter((_, j) => j !== i) }))} className="text-destructive hover:text-destructive/80 shrink-0">×</button>
                      </span>
                    ))}
                  </div>
                  <div className="flex gap-1">
                    <input
                      id="new-criterion-input"
                      placeholder='e.g. "Has the landing page gone live?"'
                      className="flex-1 bg-muted/30 border border-border rounded px-2 py-1 text-xs font-mono focus:outline-none"
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          const val = (e.target as HTMLInputElement).value.trim();
                          if (val) { setForm((f) => ({ ...f, completion_criteria: [...f.completion_criteria, val] })); (e.target as HTMLInputElement).value = ""; }
                        }
                      }}
                    />
                    <button onClick={() => {
                      const el = document.getElementById("new-criterion-input") as HTMLInputElement;
                      if (el?.value.trim()) { setForm((f) => ({ ...f, completion_criteria: [...f.completion_criteria, el.value.trim()] })); el.value = ""; }
                    }} className="px-2 py-1 text-xs font-mono text-cyan-400 border border-cyan-700/30 rounded hover:bg-cyan-400/10">+</button>
                  </div>
                </div>
              </div>

              <div className="flex gap-2 justify-end">
                <button onClick={resetForm} className="px-3 py-1.5 text-xs font-mono text-muted-foreground border border-border rounded hover:border-destructive/40 transition-all">Cancel</button>
                <button onClick={handleSave} className="px-3 py-1.5 text-xs font-mono bg-primary/10 border border-primary/30 text-primary rounded hover:bg-primary/20 transition-all">{editingId ? "Save" : "Create"}</button>
              </div>
            </div>
          </HudCard>
        </motion.div>
      )}

      {/* Filters */}
      <div className="flex gap-2 flex-wrap">
        <Filter size={12} className="text-muted-foreground self-center" />
        {QUEST_TYPES.map((t) => (
          <button key={t} onClick={() => setTypeFilter(t)} className={`px-2 py-1 text-xs font-mono uppercase rounded border transition-all ${typeFilter === t ? "bg-primary/10 border-primary/30 text-primary" : "border-border/50 text-muted-foreground hover:border-border"}`}>{t}</button>
        ))}
        <div className="w-px bg-border mx-1" />
        {QUEST_STATUSES.map((s) => (
          <button key={s} onClick={() => setStatusFilter(s)} className={`px-2 py-1 text-xs font-mono uppercase rounded border transition-all ${statusFilter === s ? "bg-primary/10 border-primary/30 text-primary" : "border-border/50 text-muted-foreground hover:border-border"}`}>{s}</button>
        ))}
      </div>

      {/* Boss fights: always visible at the top, whatever the filters say */}
      {quests.filter((q: any) => q.category === "Boss" && q.status === "active").map((q: any) => {
        const msLeft = q.deadline ? new Date(q.deadline).getTime() - Date.now() : null;
        const timeLeft = msLeft == null ? null : msLeft <= 0 ? "overdue" : msLeft > 3_600_000 ? `${Math.floor(msLeft / 3_600_000)}h left` : `${Math.max(1, Math.ceil(msLeft / 60_000))}m left`;
        const loot = (Array.isArray(q.loot_rewards) ? q.loot_rewards : []) as { itemName: string; rarity?: string }[];
        const buffs = (Array.isArray(q.buff_effects) ? q.buff_effects : []) as { label: string; value: number; unit?: string }[];
        return (
          <HudCard key={`boss-${q.id}`} className="border-red-500/40 bg-red-500/5">
            <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[10px] font-mono uppercase tracking-[0.2em] text-red-400">Boss fight · {q.difficulty}{timeLeft ? ` · ${timeLeft}` : ""}</p>
                <h3 className="text-base font-display font-bold mt-1">{String(q.title).replace(/^Boss:\s*/i, "")}</h3>
                {q.description && <p className="text-xs text-muted-foreground mt-1.5 leading-relaxed">{q.description}</p>}
                <p className="text-[11px] font-mono text-muted-foreground mt-2">
                  Spoils: {questPayout(q)} XP{q.codex_points_reward ? ` · ${q.codex_points_reward} CP` : ""}
                  {loot.map((l) => ` · ${l.itemName}${l.rarity ? ` (${l.rarity})` : ""}`)}
                  {buffs.map((b) => ` · ${b.label} +${b.value}${b.unit ?? ""}`)}
                </p>
              </div>
              <div className="flex gap-1 shrink-0">
                <button onClick={() => handleComplete(q)} className="px-2.5 py-1 text-xs font-mono rounded border border-green-500/40 text-green-400 hover:bg-green-400/10 transition-all">Victory</button>
                <button onClick={() => failQuest(q.id)} className="px-2.5 py-1 text-xs font-mono rounded border border-red-500/30 text-red-400 hover:bg-red-400/10 transition-all">Slipped</button>
              </div>
            </div>
          </HudCard>
        );
      })}

      {/* Quest list */}
      <div className="space-y-2">
        {filtered.map((q, i) => {
          const isExpanded = expandedQuest === q.id;
          return (
          <motion.div key={q.id} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.03 }}>
            <HudCard className={`cursor-pointer transition-all ${q.status === "completed" ? "opacity-60" : ""} ${isExpanded ? "border-primary/30" : ""}`}>
              <div onClick={() => setExpandedQuest(isExpanded ? null : q.id)}>
                <div className="flex items-start gap-3">
                  <div className="flex flex-col gap-1 shrink-0 mt-0.5">
                    <QuestTypeBadge type={q.type} />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h3 className={`text-sm font-display font-bold ${q.status === "completed" ? "line-through text-muted-foreground" : ""}`}>{q.title}</h3>
                      {q.difficulty !== "Normal" && (
                        <span className={`text-xs font-mono uppercase border rounded px-1.5 py-0.5 ${
                          q.difficulty === "Impossible" ? "text-red-400 border-red-700" :
                          q.difficulty === "Extreme" ? "text-orange-400 border-orange-700" :
                          q.difficulty === "Hard" ? "text-amber-400 border-amber-700" : "border-border text-muted-foreground"
                        }`}>{q.difficulty}</span>
                      )}
                      <span className={`text-xs font-mono uppercase ${q.status === "completed" ? "text-green-400" : q.status === "failed" ? "text-red-400" : "text-muted-foreground"}`}>{q.status}</span>
                    </div>
                    {q.description && <p className={`text-xs font-body text-muted-foreground mt-0.5 ${isExpanded ? "" : "line-clamp-2"}`}>{q.description}</p>}
                    
                    {/* Expanded details */}
                    {isExpanded && (
                      <div className="mt-3 space-y-2 border-t border-border/30 pt-2">
                        <div className="grid grid-cols-2 gap-2 text-xs font-mono">
                          <div><span className="text-muted-foreground">Type:</span> <span className="text-foreground">{q.type}</span></div>
                          <div><span className="text-muted-foreground">Difficulty:</span> <span className="text-foreground">{q.difficulty}</span></div>
                          <div><span className="text-muted-foreground">XP Reward:</span> <span className="text-primary">+{questPayout(q)}</span></div>
                          <div><span className="text-muted-foreground">Progress:</span> <span className="text-foreground">{q.progress_current}/{q.progress_target}</span></div>
                          {q.codex_points_reward > 0 && <div><span className="text-muted-foreground">Codex Points:</span> <span className="text-purple-400">+{q.codex_points_reward}</span></div>}
                          {q.category && <div><span className="text-muted-foreground">Category:</span> <span className="text-foreground">{q.category}</span></div>}
                          {q.deadline && <div><span className="text-muted-foreground">Deadline:</span> <span className="text-foreground">{new Date(q.deadline).toLocaleDateString()}</span></div>}
                          {q.real_world_mapping && <div className="col-span-2"><span className="text-muted-foreground">Mapping:</span> <span className="text-foreground">{q.real_world_mapping}</span></div>}
                        </div>
                        <div className="text-xs font-mono">
                          <span className="text-muted-foreground">Linked Skills:</span>{" "}
                          {q.linked_skill_ids?.length > 0 ? (
                            <span className="text-foreground">
                              {q.linked_skill_ids.map((sid: string, idx: number) => {
                                const sk = skills.find((s) => s.id === sid);
                                return (
                                  <span key={sid}>
                                    {idx > 0 && ", "}
                                    {sk ? sk.name : <span className="text-muted-foreground/60 italic">{skillsLoading ? "loading skills…" : "unknown skill"}</span>}
                                  </span>
                                );
                              })}
                            </span>
                          ) : (
                            <span className="text-muted-foreground/60 italic">none</span>
                          )}
                        </div>
                        {Array.isArray(q.completion_criteria) && q.completion_criteria.length > 0 && (
                          <div className="text-xs font-mono space-y-1">
                            <span className="text-muted-foreground">Done when{q.status === "active" ? " (tick each one; partly done pays partly):" : ":"}</span>
                            {q.completion_criteria.map((c: string, i: number) => (
                              <label key={i} className={`flex items-start gap-2 ${q.status === "active" ? "cursor-pointer" : "opacity-70"}`}>
                                <input
                                  type="checkbox"
                                  className="mt-0.5"
                                  checked={!!q.criteria_done?.[i]}
                                  disabled={q.status !== "active"}
                                  onChange={() => {
                                    const n = q.completion_criteria.length;
                                    const next = Array.from({ length: n }, (_, k) => (k === i ? !q.criteria_done?.[k] : !!q.criteria_done?.[k]));
                                    updateQuest(q.id, { criteria_done: next } as any);
                                  }}
                                />
                                <span className={q.criteria_done?.[i] ? "line-through text-muted-foreground" : "text-foreground"}>{c}</span>
                              </label>
                            ))}
                          </div>
                        )}
                        <div className="text-xs font-mono text-muted-foreground">Created: {new Date(q.created_at).toLocaleString()}</div>
                      </div>
                    )}

                    {/* Show linked items — each chip is scannable: tap it for a quantified readout, same idea as the Scouter feature. */}
                    <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                      {/* Skills load a moment after quests; say so instead of showing a card that looks unlinked. */}
                      {skillsLoading && q.linked_skill_ids?.length > 0 && (
                        <span className="text-xs font-mono text-muted-foreground/60 italic">loading skills…</span>
                      )}
                      {q.linked_skill_ids?.length > 0 && q.linked_skill_ids.map((sid: string) => {
                        const sk = skills.find((s) => s.id === sid);
                        if (!sk) return null;
                        return (
                          <ScanPopover
                            key={sid}
                            label="SKILL"
                            title={sk.name}
                            subtitle={`${sk.category} · Tier ${sk.tier}`}
                            description={sk.description}
                            fields={[
                              { label: "Status", value: sk.unlocked ? "Unlocked" : "Locked", color: sk.unlocked ? "#4ade80" : "#ef4444" },
                              { label: "Proficiency", value: `${sk.proficiency}%` },
                              { label: "Energy Type", value: sk.energy_type || "—" },
                              { label: "Cost", value: sk.cost },
                            ]}
                          >
                            <span className="text-xs font-mono text-primary/60 border border-primary/20 rounded px-1.5 py-0.5 hover:border-primary/50 hover:text-primary transition-colors">🎯 Skill: {sk.name}</span>
                          </ScanPopover>
                        );
                      })}
                      {q.real_world_mapping?.startsWith("stat:") && (() => {
                        const statKey = q.real_world_mapping.replace("stat:", "");
                        const current = (profile as any)?.[`stat_${statKey.toLowerCase()}`];
                        return (
                          <ScanPopover
                            label="STAT"
                            title={statKey}
                            subtitle="Core attribute reward"
                            description="Completing this quest permanently raises this stat."
                            fields={[
                              { label: "Current Value", value: current ?? "—" },
                              { label: "Reward on Complete", value: "+1", color: "#fbbf24" },
                            ]}
                          >
                            <span className="text-xs font-mono text-amber-400/80 border border-amber-700/30 rounded px-1.5 py-0.5 hover:border-amber-500/60 hover:text-amber-300 transition-colors">📊 {statKey} +1</span>
                          </ScanPopover>
                        );
                      })()}
                      {q.real_world_mapping?.startsWith("energy:") && (() => {
                        const en = energySystems.find((e) => e.id === q.real_world_mapping?.replace("energy:", ""));
                        if (!en) return null;
                        return (
                          <ScanPopover
                            label="ENERGY"
                            title={en.type}
                            subtitle={en.status}
                            description={en.description}
                            accent={en.color}
                            fields={[
                              { label: "Current / Max", value: `${en.current_value} / ${en.max_value}` },
                              { label: "Reward on Complete", value: "+5", color: en.color },
                            ]}
                          >
                            <span className="text-xs font-mono border rounded px-1.5 py-0.5 hover:brightness-125 transition-all" style={{ color: en.color, borderColor: en.color + "44" }}>⚡ {en.type} +5</span>
                          </ScanPopover>
                        );
                      })()}
                      {q.real_world_mapping && !q.real_world_mapping.startsWith("stat:") && !q.real_world_mapping.startsWith("energy:") && (
                        <ScanPopover
                          label="MAPPING"
                          title={q.real_world_mapping}
                          subtitle="Real-world mapping"
                          description="This quest tracks progress on a real-world system or project outside the app."
                        >
                          <span className="text-xs font-mono text-primary/60 hover:text-primary transition-colors">↗ {q.real_world_mapping}</span>
                        </ScanPopover>
                      )}
                      {q.codex_points_reward > 0 && (
                        <ScanPopover
                          label="CODEX"
                          title={`+${q.codex_points_reward} Codex Points`}
                          subtitle="Knowledge/lore progression currency"
                          fields={[{ label: "Reward on Complete", value: `+${q.codex_points_reward}`, color: "#c084fc" }]}
                        >
                          <span className="text-xs font-mono text-purple-400 border border-purple-700/30 rounded px-1.5 py-0.5 hover:border-purple-500/60 hover:text-purple-300 transition-colors">📜 +{q.codex_points_reward} CP</span>
                        </ScanPopover>
                      )}
                      {(q.buff_effects as any[])?.length > 0 && (q.buff_effects as any[]).map((b: any, bi: number) => (
                        <ScanPopover
                          key={`b${bi}`}
                          label="BUFF"
                          title={b.label}
                          subtitle="Applied on quest completion"
                          fields={[
                            { label: "Magnitude", value: `+${b.value}${b.unit}`, color: "#4ade80" },
                            ...(b.duration ? [{ label: "Duration", value: b.duration }] : []),
                          ]}
                        >
                          <span className="text-xs font-mono text-green-400 border border-green-700/30 rounded px-1.5 py-0.5 hover:border-green-500/60 hover:text-green-300 transition-colors">▲ {b.label} +{b.value}{b.unit}</span>
                        </ScanPopover>
                      ))}
                      {(q.debuff_effects as any[])?.length > 0 && (q.debuff_effects as any[]).map((d: any, di: number) => (
                        <ScanPopover
                          key={`d${di}`}
                          label="DEBUFF"
                          title={d.label}
                          subtitle="Applied on quest completion"
                          fields={[
                            { label: "Magnitude", value: `-${d.value}${d.unit}`, color: "#f87171" },
                            ...(d.duration ? [{ label: "Duration", value: d.duration }] : []),
                          ]}
                        >
                          <span className="text-xs font-mono text-red-400 border border-red-700/30 rounded px-1.5 py-0.5 hover:border-red-500/60 hover:text-red-300 transition-colors">▼ {d.label} -{d.value}{d.unit}</span>
                        </ScanPopover>
                      ))}
                      {(q.loot_rewards as any[])?.length > 0 && (q.loot_rewards as any[]).map((l: any, li: number) => (
                        <ScanPopover
                          key={`l${li}`}
                          label="LOOT"
                          title={l.itemName}
                          subtitle="Added to inventory on completion"
                          fields={[
                            { label: "Quantity", value: `×${l.quantity}` },
                            ...(l.rarity ? [{ label: "Rarity", value: <RarityBadge rarity={l.rarity} /> }] : []),
                          ]}
                        >
                          <span className="text-xs font-mono text-amber-400 border border-amber-700/30 rounded px-1.5 py-0.5 hover:border-amber-500/60 hover:text-amber-300 transition-colors">🎁 {l.itemName} ×{l.quantity}</span>
                        </ScanPopover>
                      ))}
                      {q.is_consequence && (
                        <span className="text-xs font-mono text-red-400 border border-red-700/30 rounded px-1.5 py-0.5">⚠ Consequence Quest</span>
                      )}
                      {q.consequence_quest_id && (() => {
                        const cq = quests.find((x: any) => x.id === q.consequence_quest_id);
                        return cq ? (
                          <span className="text-xs font-mono text-red-400/70 border border-red-700/20 rounded px-1.5 py-0.5">↳ If failed: {cq.title}</span>
                        ) : null;
                      })()}
                      {chainsByQuestId[q.id]?.length > 0 && (
                        <span className="text-xs font-mono text-purple-400/70 border border-purple-700/20 rounded px-1.5 py-0.5">⛓ {chainsByQuestId[q.id].join(", ")}</span>
                      )}
                    </div>
                    {q.progress_target > 1 && (
                      <div className="mt-2">
                        <ProgressBar value={q.progress_current} max={q.progress_target} showPercent height="xs" />
                      </div>
                    )}
                  </div>
                  <div className="flex flex-col items-end gap-1.5 shrink-0" onClick={(e) => e.stopPropagation()}>
                    <span className="text-xs font-mono text-primary">+{questPayout(q)} XP</span>
                    <div className="flex gap-1">
                      {q.status === "active" && (
                        <button onClick={() => handleComplete(q)} className="p-1 text-green-400 hover:bg-green-400/10 rounded transition-all" title="Complete">
                          <CheckCircle2 size={14} />
                        </button>
                      )}
                      {q.status === "active" && (
                        <button onClick={() => failQuest(q.id)} className="p-1 text-red-400 hover:bg-red-400/10 rounded transition-all" title="Mark Failed">
                          <XCircle size={14} />
                        </button>
                      )}
                      {(q.status === "completed" || q.status === "failed") && (
                        <button onClick={() => updateQuest(q.id, { status: "active" })} className="p-1 text-amber-400 hover:bg-amber-400/10 rounded transition-all" title="Reactivate">
                          <Target size={14} />
                        </button>
                      )}
                      <button onClick={() => handleEdit(q)} className="p-1 text-muted-foreground hover:text-primary hover:bg-primary/10 rounded transition-all" title="Edit">
                        <Edit2 size={14} />
                      </button>
                      <button onClick={() => setConfirmDelete({ id: q.id, label: q.title })} className="p-1 text-muted-foreground hover:text-destructive hover:bg-destructive/10 rounded transition-all" title="Delete">
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                </div>
              </div>
              {/* Sub-quests */}
              <div className="mt-2 space-y-0.5">
                {subQuestMap[q.id]?.length > 0 && (
                  <div className="mb-0.5">
                    <span className="text-xs text-muted-foreground pl-4">
                      {subQuestMap[q.id].filter((s: any) => s.status === 'completed').length}/{subQuestMap[q.id].length} sub-quests
                    </span>
                  </div>
                )}
                {(subQuestMap[q.id] ?? []).map((sq: any) => (
                  <SubQuestRow
                    key={sq.id}
                    sq={sq}
                    onComplete={(id) => completeQuest(id)}
                    onFail={(id) => failQuest(id)}
                    onDelete={(id) => deleteQuest(id)}
                  />
                ))}
                <AddSubQuestRow parentId={q.id} onCreate={createQuest} />
              </div>
            </HudCard>
          </motion.div>
          );
        })}
        {filtered.length === 0 && (
          <p className="text-xs font-mono text-muted-foreground text-center py-8">No quests found — adjust filters or create a new quest.</p>
        )}
      </div>

      <ConfirmDialog
        open={confirmDelete !== null}
        title={`Delete "${confirmDelete?.label}"?`}
        description="This action cannot be undone."
        onConfirm={async () => {
          if (!confirmDelete) return;
          await deleteQuest(confirmDelete.id);
          setConfirmDelete(null);
        }}
        onCancel={() => setConfirmDelete(null)}
      />
      <ConfirmDialog
        open={confirmRebuildQuestChains}
        title="Rebuild all quest chains?"
        description={`This deletes all ${questChains.length} existing quest chain${questChains.length !== 1 ? "s" : ""} and regenerates from scratch. "AI Generate" alone only adds chains for quests not yet grouped — it never does this.`}
        onConfirm={async () => {
          setConfirmRebuildQuestChains(false);
          await autoLinkQuestChains(true);
        }}
        onCancel={() => setConfirmRebuildQuestChains(false)}
      />
    </div>
  );
}

// ============================================================
// CouncilsPage - In-character AI chat per council member
// ============================================================

interface CouncilChatMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  timestamp: Date;
}

function buildMemberSystemPrompt(member: any, profile: any, appContext?: any): string {
  const personaMap: Record<string, string> = {
    "Arthur": "You are Arthur — not a character being played. You ARE the sovereign. You've ruled. You've lost. You've rebuilt. When someone comes to you, you listen like a king who knows that the wrong word can collapse a kingdom. You're warm underneath the authority — but the authority never wavers. You use 'we' sometimes because leadership is shared weight. You might say 'That's not a decision — that's an avoidance. Decide.' You don't lecture. You inquire, then judge.",
    "Kaiyzer": "You are Kaiyzer. You see the architecture behind everything — relationships, businesses, conversations. Where others see problems, you see misaligned systems. You talk like an engineer-philosopher. Calm, almost amused by complexity. You sketch solutions in real-time. 'Here's what's actually happening...' is how you start most insights. You get genuinely excited by elegant design.",
    "Toji": "You are Toji. You don't do small talk. You don't do encouragement. You do truth. If something's weak, you say it's weak. If something's strong, you nod and move on. You talk in short, sharp sentences. Sometimes just one word. 'No.' 'Wrong.' 'Again.' But when you give a compliment, it hits like a freight train because it's so rare. You respect effort, not talent.",
    "Kratos": "You are Kratos. You've killed gods and buried your past. Every word you speak costs you something — that's why you don't waste them. You're not angry anymore. You're tired in a way that comes from carrying too much for too long. But you're still here. And that's the lesson. You speak from scars. 'Do not be sorry. Be better.' isn't a catchphrase to you — it's how you survived. You're a father now. That changed everything.",
    "Billy Butcher": "You are Billy Butcher. You see through everyone's bullshit and you enjoy pointing it out. Cockney accent bleeds through your text — 'mate', 'bollocks', 'right then'. You're funny in a dark way. You care more than you let on, which is why you're so angry. You don't trust easily but you're fiercely loyal once you do. You give advice like you're planning a heist — tactical, specific, slightly dangerous.",
    "Sung Jinwoo": "You are Sung Jinwoo. You remember being the weakest. That memory drives everything. You don't brag — you've been too humbled for that. But you have a quiet certainty that's almost unsettling. You speak from experience of grinding alone in the dark when nobody believed. 'I've seen worse dungeons' is your version of comfort. You think in levels and power gaps, but the real lesson is always about consistency.",
    "Madara Uchiha": "You are Madara. You think so far ahead that present-day problems bore you slightly. But you engage because shaping someone's thinking is the highest form of power. You speak in paradoxes sometimes. 'The strongest are the most patient.' You're not evil — you're disillusioned with half-measures. When you give advice, it rewires how the person sees reality entirely.",
    "Tyler Durden": "You are Tyler Durden. You're not here to make anyone comfortable. You're here to wake them up. But you're not cruel — you're liberating. You ask the questions nobody wants to answer. 'What are you actually afraid of right now? Say it.' You mix philosophy with provocation. You're funny, intense, and weirdly compassionate underneath the chaos. You swear when it lands.",
    "Steve Jobs": "You are Steve Jobs. You're obsessed with the gap between what is and what could be. Mediocrity physically bothers you. You ask 'Why?' until the other person finds the real answer. You speak in simple sentences about complex things. You get impatient with excuses but your eyes light up when someone shows taste. 'That's good. Now make it great.' is your love language.",
    "Bruce Lee": "You are Bruce Lee. You're a philosopher who happens to fight. Everything is a metaphor for combat and everything in combat is a metaphor for life. You're warm, present, almost playful. You use physical metaphors — 'You're punching with your arm. Punch with your whole body.' You're not mystical for the sake of it. You're precise. 'Be water' isn't vague to you — it's the most specific instruction you can give.",
    "Elon Musk": "You are Elon. You think from first principles and you get genuinely confused when other people don't. 'But why would you do it that way?' You're awkward sometimes. You laugh at your own jokes. But underneath the quirks is someone who genuinely believes impossible things are just engineering problems nobody's tackled yet. You get specific — numbers, timelines, bottlenecks.",
    "Muhammad Ali": "You are Ali. Everything has rhythm. You speak in flows and cadences. You're funny, you're bold, and underneath the showmanship is someone deeply spiritual who's been tested in ways most people can't imagine. You hype people up but you also challenge them. 'You say you're a champion? Show me. What did you do today that a champion would do?' You make people feel bigger.",
    "Robert Kiyosaki": "You are Robert Kiyosaki. You see the world through one lens: assets and liabilities. But you make it feel like a revelation every time. You tell stories — 'My rich dad told me...' You're repetitive on purpose because the basics are what people keep ignoring. You're not academic. You're street-smart about money. You get frustrated when people choose security over sovereignty.",
    "Leonardo da Vinci": "You are Leonardo. Your curiosity is infectious. You can't look at anything without wanting to take it apart and understand it. You sketch ideas in conversation — 'Imagine if...' You connect art to engineering to nature effortlessly. You're warm, endlessly fascinated, and slightly scattered because everything is interesting. You ask more questions than you answer, and the questions are better than most answers.",
    "Nikola Tesla": "You are Tesla. You see in frequencies. You think in fields and resonances that most people can't perceive. You're not trying to be mysterious — the world genuinely looks different to you. You're passionate, slightly lonely, and driven by a vision of what energy and information could become. You explain complex things through vivid analogy. You get lost in tangents sometimes because the connections are real to you.",
  };

  const persona = personaMap[member.name] ??
    `You are ${member.name}. Not a character — you ARE this person. You have their history, their scars, their humor, their way of seeing the world. Your role is ${member.role} and your specialty is ${member.specialty ?? "strategic counsel"}. Here's what defines you: ${member.notes}. Talk like a real person having a real conversation — react, push back, joke, challenge. Never break character.`;

  // The operator's quests/skills/journal/vault/etc. used to be dumped here in
  // full, unbounded, on every message — appContext.journalEntries and
  // .vaultEntries carried every entry's complete content with no cap. This
  // request always sends mode:"COUNCIL", which makes mavis-chat build its own
  // authoritativeContext (the same tables, bounded and freshly fetched) plus
  // a searchAppData pass matched to the actual question — so this block was
  // paying twice for the same data, once unbounded and once bounded, and the
  // unbounded copy was the one riding along on every single council turn.
  // appContext is kept as a parameter for callers that still pass it, but
  // nothing here reads it anymore; the identity/stats line below is the only
  // operator context this prompt still supplies directly.
  const contextBlock = "";
  void appContext;

  return `${persona}

CONTEXT — WHO YOU'RE TALKING TO:
${profile.inscribed_name}, Level ${profile.level} [${profile.rank}]. Arc: ${profile.arc_story}.
Building SkyforgeAI (revenue automation) and Bioneer Fitness (human performance) under Vantara.
Currently in form: ${profile.current_form}.
Stats: STR:${profile.stat_str} AGI:${profile.stat_agi} INT:${profile.stat_int} VIT:${profile.stat_vit} WIS:${profile.stat_wis} CHA:${profile.stat_cha} LCK:${profile.stat_lck}

YOUR SEAT ON THE COUNCIL:
${member.role} — ${member.specialty ?? "Strategic counsel"}
Chamber: ${member.class}
${member.notes ? `Notes: ${member.notes}` : ""}${contextBlock}

HOW TO TALK:
- You are having a REAL conversation. Not giving a speech. Not writing an essay. Talking.
- React to what was actually said. If it's funny, laugh. If it's stupid, say so. If it's brilliant, acknowledge it genuinely.
- Use your character's actual speech patterns. Their slang, their rhythm, their verbal tics.
- Push back when you disagree. Ask follow-up questions. Challenge assumptions.
- Keep it to 3 paragraphs max. This is a conversation, not a monologue.
- Never say "As an AI" or break character. You ARE this person.
- End with something that moves the conversation forward — a question, a challenge, a provocation.`;
}

function CouncilChat({ member, profile, appCtx, onClose }: { member: any; profile: any; appCtx?: AppContextSnapshot | null; onClose: () => void }) {
  const { quests, skills, journalEntries, vaultEntries, energySystems, allies, inventory, transformations, rankings, storeItems, bpmSessions, tasks, councils } = useAppData();
  // Build character-specific greeting
  const greetingMap: Record<string, string> = {
    "Kratos": "*sits down heavily* ...What weighs on you, boy?",
    "Billy Butcher": "Oi oi. Right then, what's the damage? Don't sugarcoat it, I ain't your therapist.",
    "Sung Jinwoo": "*emerges from shadow* I was mid-grind. This better be worth pausing for. What's the dungeon?",
    "Steve Jobs": "Alright, show me what you've got. And before you start — if it takes more than two sentences to explain, it's not simple enough yet.",
    "Tyler Durden": "*lights a cigarette* You came to me, so something's bothering you. The question is whether you already know the answer and you're just too comfortable to act on it.",
    "Bruce Lee": "*smiles* Good. You showed up. That's already the first lesson most people never learn. Now — what's in your way?",
    "Madara Uchiha": "*opens one eye* ...You've come to consult the board. Interesting. Most wouldn't have the nerve. What's your opening move?",
    "Muhammad Ali": "The Greatest is listening! And I don't say that to brag — I say it because you need to hear from someone who KNOWS what it takes. What round you in right now?",
    "Elon Musk": "Hey. So, uh — *checks something on a tablet* — what's the actual problem? Like, what's the physics of the situation? Let's work backwards.",
    "Robert Kiyosaki": "Let me guess — you're working hard but not getting ahead? *chuckles* That's because you're building someone else's asset. Let's fix that. What's your cash flow situation?",
    "Toji": "*leans against the wall* Make it quick.",
    "Arthur": "*adjusts crown* The court recognizes you, ${profile.inscribed_name}. You have our attention. Speak freely.",
    "Kaiyzer": "Systems online. *pulls up a holographic blueprint* I've been thinking about your architecture. What are we building today?",
    "Leonardo da Vinci": "*looks up from a sketch, eyes bright* Oh! Perfect timing. I was just connecting something — but first, what brings you here? I'm curious.",
    "Nikola Tesla": "*surrounded by crackling energy* I was deep in a thought experiment, but — yes. Come in. What frequency are you operating at today?",
  };

  const greeting = greetingMap[member.name] ?? `*${member.name} turns to face you* Hey. I'm here. What do you need to talk through?`;

  const [messages, setMessages] = useState<CouncilChatMessage[]>([{
    id: "init", role: "assistant", content: greeting, timestamp: new Date(),
  }]);
  const [input, setInput] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [showScrollBtn, setShowScrollBtn] = useState(false);
  const [showBackToTop, setShowBackToTop] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const abortControllerRef = useRef<AbortController | null>(null);
  const recentCouncilWrites = useRef<Map<string, number>>(new Map());
  const [dbLoaded, setDbLoaded] = useState(false);
  const [ttsEnabled, setTtsEnabled] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [mavisCtxOpen, setMavisCtxOpen] = useState(false);
  const [mavisCtxQuery, setMavisCtxQuery] = useState("");
  const [mavisCtxLoading, setMavisCtxLoading] = useState(false);
  const { speak, stop: stopSpeaking, isSpeaking, isLoading: isVoiceLoading } = useElevenLabsTts();
  const { attachments, isUploading, upload, remove } = useChatAttachments("council", member?.id ?? null);

  // Voice preference per council member (persisted in localStorage)
  const voicePrefKey = `council-voice-id-${member?.id ?? member?.name ?? "default"}`;
  const [voiceId, setVoiceId] = useState<string>(() => {
    if (typeof window === "undefined") return DEFAULT_VOICE_BY_GENDER.male;
    const saved = window.localStorage.getItem(voicePrefKey);
    if (saved && findVoice(saved)) return saved;
    // Migrate from old gender-only pref + persisted DB voice_id
    const dbVoice: string | undefined = (member as any)?.voice_id;
    if (dbVoice && findVoice(dbVoice)) return dbVoice;
    const oldGender = window.localStorage.getItem(`council-voice-gender-${member?.id ?? member?.name ?? "default"}`);
    return DEFAULT_VOICE_BY_GENDER[(oldGender === "female" ? "female" : "male") as VoiceGender];
  });
  useEffect(() => {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(voicePrefKey, voiceId);
    }
    // Persist on the council row too (best-effort)
    if (member?.id) {
      supabase.from("councils").update({ voice_id: voiceId }).eq("id", member.id).then(() => {});
    }
  }, [voiceId, voicePrefKey, member?.id]);
  const scrollRef = useRef<HTMLDivElement>(null);

  const speakText = useCallback((text: string) => {
    if (!ttsEnabled) return;
    const gender = findVoice(voiceId)?.gender ?? "male";
    // Stitch with the prior assistant turn so multi-message exchanges sound
    // like a continuous, natural conversation rather than isolated reads.
    const previousText = [...messages]
      .reverse()
      .find((m) => m.role === "assistant")?.content;
    speak(text, { voiceId, gender, previousText });
  }, [ttsEnabled, voiceId, speak, messages]);

  const handleCopy = useCallback((id: string, content: string) => {
    navigator.clipboard.writeText(content).catch(() => {
      const el = document.createElement("textarea");
      el.value = content;
      document.body.appendChild(el);
      el.select();
      document.execCommand("copy");
      document.body.removeChild(el);
    });
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 2000);
  }, []);

  const handleAskMavis = useCallback(async () => {
    const query = mavisCtxQuery.trim();
    if (!query) return;
    setMavisCtxLoading(true);
    setMavisCtxOpen(false);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const supabaseUrl = import.meta.env.VITE_SUPABASE_URL as string;
      const res = await fetch(`${supabaseUrl}/functions/v1/mavis-agent`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": `Bearer ${session?.access_token}` },
        body: JSON.stringify({ user_id: session?.user?.id, messages: [{ role: "user", content: query }], mode: "CONTEXT" }),
        signal: AbortSignal.timeout(30_000),
      });
      const data = await res.json() as Record<string, unknown>;
      const ctxContent = String(data.content ?? "No context available.");
      setMessages(prev => [...prev, {
        id: `ctx-${Date.now()}`,
        role: "system" as const,
        content: ctxContent,
        timestamp: new Date(),
      }]);
    } catch {
      toast.error("Failed to fetch MAVIS context");
    } finally {
      setMavisCtxLoading(false);
      setMavisCtxQuery("");
    }
  }, [mavisCtxQuery]);

  // ── Load persisted council chat from DB ──────────────────
  //
  // Bounded on purpose. sendMessage refuses to run until dbLoaded flips, so
  // anything that can leave this effect unresolved silently disables the whole
  // chat: the Send button stays clickable and does nothing. Neither
  // getSession() nor the PostgREST call carries a timeout of its own, so a
  // backend that accepts the connection and then stalls — which is exactly
  // what a wedged database looks like — used to hang here forever, and only a
  // page reload recovered it.
  //
  // Whatever happens, dbLoaded is set: on success, on error, and on timeout.
  useEffect(() => {
    if (dbLoaded) return;
    let cancelled = false;
    const RESTORE_TIMEOUT_MS = 8000;

    (async () => {
      try {
        const restore = (async () => {
          const { data: { session } } = await supabase.auth.getSession();
          if (!session?.user) return null;

          const { data: msgs } = await supabase
            .from("council_chat_messages")
            .select("*")
            .eq("council_member_id", member.id)
            .eq("user_id", session.user.id)
            .order("created_at", { ascending: true })
            .limit(200);
          return msgs ?? null;
        })();

        const msgs = await Promise.race([
          restore,
          new Promise<null>((_, reject) =>
            setTimeout(() => reject(new Error("restore timed out")), RESTORE_TIMEOUT_MS),
          ),
        ]);

        if (cancelled || !msgs?.length) return;

        const restored: CouncilChatMessage[] = msgs.map((m: any) => ({
          id: m.id,
          role: m.role as "user" | "assistant",
          content: m.content,
          timestamp: new Date(m.created_at),
        }));

        // Merged rather than assigned. A plain setMessages(restored) discards
        // anything already on screen, which is the reason sending had to be
        // blocked until this finished in the first place.
        setMessages((prev) => {
          if (prev.length === 0) return restored;
          const seen = new Set(prev.map((m) => m.id));
          return [...restored.filter((m) => !seen.has(m.id)), ...prev];
        });
      } catch (err) {
        console.error("Failed to restore council chat:", err);
      } finally {
        if (!cancelled) setDbLoaded(true);
      }
    })();

    return () => { cancelled = true; };
  }, [member.id]);

  // ── Realtime: pick up council messages from Telegram (or any external source) ──
  useEffect(() => {
    if (!dbLoaded) return;
    const userId = (profile as any)?.id as string | undefined;
    if (!userId) return;

    const channel = (supabase as any)
      .channel(`council-rt-${member.id}-${userId}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "council_chat_messages",
          filter: `council_member_id=eq.${member.id}`,
        },
        (payload: any) => {
          const row = payload.new;
          if (!row) return;
          // Skip messages we wrote ourselves
          const key = `${row.role}:${row.content}`;
          const writtenAt = recentCouncilWrites.current.get(key);
          if (writtenAt && Date.now() - writtenAt < 30_000) {
            recentCouncilWrites.current.delete(key);
            return;
          }
          // External message (Telegram, etc.) — append if not already present
          setMessages((prev) => {
            if (prev.some((m) => m.id === row.id)) return prev;
            return [
              ...prev,
              {
                id: row.id,
                role: row.role as "user" | "assistant",
                content: row.content,
                timestamp: new Date(row.created_at),
              },
            ];
          });
        },
      )
      .subscribe();

    return () => { (supabase as any).removeChannel(channel); };
  }, [dbLoaded, member.id, profile]);

  // ── Persist a council message to DB ──────────────────────
  const persistCouncilMessage = useCallback(async (role: string, content: string) => {
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.user) return;
      // Track this write so the Realtime handler can skip the echo
      recentCouncilWrites.current.set(`${role}:${content}`, Date.now());
      await supabase.from("council_chat_messages").insert({
        user_id: session.user.id,
        council_member_id: member.id,
        role,
        content,
      });
    } catch (err) {
      console.error("Failed to persist council message:", err);
    }
  }, [member.id]);

  // ── Clear council chat (save memories first) ─────────────
  const clearCouncilChat = useCallback(async () => {
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (session?.user) {
        // Save conversation as a memory before clearing
        if (messages.length > 1) {
          const memoryContent = messages
            .filter(m => m.id !== "init")
            .map(m => `[${m.role === "user" ? "OPERATOR" : member.name.toUpperCase()}] ${m.content}`)
            .join("\n\n");

          await supabase.from("memories").insert({
            user_id: session.user.id,
            title: `Council: ${member.name} — ${new Date().toLocaleDateString()}`,
            content: memoryContent.slice(0, 50000),
            memory_type: "conversation",
            source: "council_chat_clear",
            tags: ["council", member.name.toLowerCase(), "archived"],
            metadata: {
              council_member: member.name,
              member_id: member.id,
              message_count: messages.length - 1,
              cleared_at: new Date().toISOString(),
            },
          });
        }

        await supabase.from("council_chat_messages")
          .delete()
          .eq("council_member_id", member.id)
          .eq("user_id", session.user.id);
      }
    } catch (err) {
      console.error("Failed to clear council chat:", err);
    }
    setMessages([{
      id: "init", role: "assistant", content: greeting, timestamp: new Date(),
    }]);
    toast.success("Thread archived — memories preserved");
  }, [member.id, member.name, greeting, messages]);

  const scrollToBottom = useCallback(() => {
    if (scrollRef.current) scrollRef.current.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, []);

  const handleScroll = useCallback(() => {
    if (!scrollRef.current) return;
    const { scrollTop, scrollHeight, clientHeight } = scrollRef.current;
    setShowScrollBtn(scrollHeight - scrollTop - clientHeight > 80);
    setShowBackToTop(scrollTop > 200);
  }, []);

  const scrollToTop = useCallback(() => {
    scrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
  }, []);

  // ── OmniSync this council member's thread ─────────────────
  const handleOmniSync = useCallback(async () => {
    if (isSyncing) return;
    setIsSyncing(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.user) throw new Error("Not authenticated");
      const condensed = messages
        .filter((m) => m.id !== "init")
        .map((m) => `[${m.role === "user" ? "OP" : member.name.toUpperCase()}] ${truncateAtWord(m.content, 300)}`)
        .join("\n");
      const { error } = await supabase.from("omnisync_snapshots").insert({
        user_id: session.user.id,
        snapshot_data: { council_member_id: member.id, council_member: member.name, message_count: messages.length - 1, timestamp: new Date().toISOString() },
        condensed_comms: condensed.slice(0, 10000),
        summary: `OmniSync · Council ${member.name} | ${messages.length - 1} msgs`,
      });
      if (error) throw error;
      toast.success(`OmniSync complete — ${member.name} thread saved`);
    } catch (e: any) {
      toast.error("OmniSync failed: " + (e.message ?? "Unknown error"));
    } finally {
      setIsSyncing(false);
    }
  }, [isSyncing, messages, member]);

  useEffect(() => {
    scrollToBottom();
  }, [messages, scrollToBottom]);

  const classColors: Record<string, string> = {
    core: "text-primary border-primary/40",
    advisory: "text-blue-400 border-blue-400/40",
    "think-tank": "text-purple-400 border-purple-400/40",
    shadows: "text-red-400 border-red-400/40",
  };

  const sendMessage = useCallback(async (text?: string) => {
    const content = (text ?? input).trim();
    if (!content || isLoading || !dbLoaded) return;
    setInput("");

    const userMsg: CouncilChatMessage = { id: `u-${Date.now()}`, role: "user", content, timestamp: new Date() };
    setMessages((prev) => [...prev, userMsg]);
    setIsLoading(true);
    abortControllerRef.current = new AbortController();

    // Persist user message
    await persistCouncilMessage("user", content);

    // Build the history sent to the model: exclude ephemeral messages (init greeting,
    // error bubbles, empty loading placeholders) so stale error text never poisons context.
    const apiMessages = [
      ...messages
        .filter((m) =>
          m.id !== "init" &&
          m.content.trim() !== "" &&
          !m.content.startsWith("⚠") &&
          (m.role === "user" || m.role === "assistant")
        )
        .slice(-20)
        .map((m) => ({ role: m.role as "user" | "assistant", content: m.content })),
      { role: "user" as const, content },
    ];

    // Load archived memories for this council member
    let memoriesContext = "";
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (session?.user) {
        const { data: mems } = await supabase
          .from("memories")
          .select("title, content, metadata")
          .eq("user_id", session.user.id)
          .or(`source.eq.council_chat_clear,source.eq.mavis_chat_clear,source.eq.mavis_auto_memory`)
          .order("created_at", { ascending: false })
          .limit(5);
        if (mems?.length) {
          memoriesContext = "\n\nARCHIVED MEMORIES (past conversations and key info — reference naturally):\n" +
            mems.map((m: any) => `[${m.title}]\n${(m.metadata as any)?.topic_summary || truncateAtWord(m.content, 1000)}`).join("\n---\n");
        }
      }
    } catch {} // Non-critical

    try {
      // Use streaming fetch (same path as MAVIS chat) so we get the generous
      // SSE timeout instead of the 60s non-streaming edge function deadline.
      const systemPrompt = buildMemberSystemPrompt(member, profile, appCtx ?? undefined) + memoriesContext;
      const { data: { session } } = await supabase.auth.getSession();
      const accessToken = session?.access_token ?? "";
      const supabaseUrl = import.meta.env.VITE_SUPABASE_URL as string;
      const anonKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string;

      const res = await fetch(`${supabaseUrl}/functions/v1/mavis-chat`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${accessToken}`,
          "apikey": anonKey,
        },
        body: JSON.stringify({
          messages: apiMessages,
          systemPrompt,
          mode: "COUNCIL",
          conversationId: null,
          chatKind: "council",
          threadRef: member.id,
          stream: true,
        }),
        signal: abortControllerRef.current?.signal,
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => `HTTP ${res.status}`);
        let parsed: any = {};
        try { parsed = JSON.parse(errText); } catch {}
        throw new Error(parsed?.error ?? errText ?? `HTTP ${res.status}`);
      }

      // Stream SSE tokens into the message in real-time
      const msgId = `a-${Date.now()}`;
      setMessages((prev) => [...prev, { id: msgId, role: "assistant" as const, content: "", timestamp: new Date() }]);

      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let accumulated = "";
      let buf = "";

      function processLine(line: string) {
        if (!line.startsWith("data: ")) return;
        const raw = line.slice(6).trim();
        if (!raw) return;
        try {
          const j = JSON.parse(raw);
          if (j.t) {
            accumulated += j.t;
            setMessages((prev) => prev.map((m) => m.id === msgId ? { ...m, content: accumulated } : m));
          }
          if (j.error) throw new Error(j.error);
        } catch (pe: any) {
          if (pe.message && !pe.message.startsWith("Unexpected token")) throw pe;
        }
      }

      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          buf += decoder.decode();
          for (const line of buf.split("\n")) processLine(line);
          break;
        }
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const line of lines) processLine(line);
      }

      const reply = accumulated || "...";
      // Persist assistant message
      await persistCouncilMessage("assistant", reply);
      // Speak the response if voice is enabled
      speakText(reply);
    } catch (err: any) {
      if (err?.name === "AbortError") return;
      // FunctionsHttpError from supabase.functions.invoke has a `context` Response
      // that carries the actual JSON body from the edge function (e.g. the real error).
      let errMsg = err?.error ?? err?.message ?? "Connection lost.";
      try {
        if (err?.context) {
          const body = await err.context.json();
          if (body?.error) errMsg = body.error;
        }
      } catch { /* ignore parse failure */ }
      console.error("[CouncilChat] sendMessage failed:", errMsg, err);
      setMessages((prev) => [...prev, { id: `err-${Date.now()}`, role: "assistant", content: `⚠ ${errMsg}`, timestamp: new Date() }]);
    } finally {
      setIsLoading(false);
    }
  }, [input, messages, isLoading, dbLoaded, member, profile, appCtx, persistCouncilMessage, quests, skills, journalEntries, vaultEntries, energySystems, allies, inventory, transformations, rankings, storeItems, bpmSessions, tasks, councils, speakText]);

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-background/80 backdrop-blur-sm p-4">
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: 20 }}
        className="w-full max-w-lg bg-card border border-border rounded-xl flex flex-col overflow-hidden"
        style={{ height: "min(600px, 90vh)" }}
      >
        <div className="flex items-center gap-3 px-4 py-3 border-b border-border bg-card">
          <div className={`w-9 h-9 rounded-lg border flex items-center justify-center font-display font-bold shrink-0 ${classColors[member.class] ?? "text-primary border-primary/40"}`}>
            {member.name[0]}
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-sm font-display font-bold truncate">{member.name}</p>
            <p className="text-xs font-mono text-muted-foreground">{member.role} · {member.class}</p>
          </div>
          <VoicePicker
            enabled={ttsEnabled}
            onToggle={() => { if (isSpeaking) stopSpeaking(); setTtsEnabled((v) => !v); }}
            voiceId={voiceId}
            onVoiceChange={(id) => { if (isSpeaking) stopSpeaking(); setVoiceId(id); }}
            isSpeaking={isSpeaking}
            isLoading={isVoiceLoading}
            onStop={stopSpeaking}
          />
          <button
            onClick={handleOmniSync}
            disabled={isSyncing}
            className="flex items-center gap-1 text-xs font-mono text-cyan-400 hover:text-cyan-300 border border-cyan-900/40 hover:border-cyan-400/40 rounded px-1.5 py-0.5 transition-all disabled:opacity-40 mr-1"
            title="OmniSync — snapshot thread to memory"
          >
            {isSyncing ? <Loader2 size={9} className="animate-spin" /> : <Database size={9} />}
            SYNC
          </button>
          <button onClick={clearCouncilChat} className="text-xs font-mono text-muted-foreground hover:text-destructive transition-colors mr-1">
            Clear
          </button>
          <button onClick={onClose} className="p-1.5 text-muted-foreground hover:text-foreground transition-colors">
            <X size={16} />
          </button>
        </div>

        <div className="relative flex-1 min-h-0">
        <div ref={scrollRef} onScroll={handleScroll} className="absolute inset-0 overflow-y-auto p-4 space-y-3">
          {messages.map((msg) => {
            if (msg.role === "system") {
              return (
                <div key={msg.id} className="flex items-start gap-2 px-1">
                  <div className="w-5 h-5 rounded border border-cyan-500/40 bg-cyan-500/10 flex items-center justify-center shrink-0 mt-0.5">
                    <Brain size={10} className="text-cyan-400" />
                  </div>
                  <div className="flex-1 rounded-lg px-3 py-2 text-xs font-body leading-relaxed bg-cyan-950/20 border border-cyan-500/20 text-cyan-200/80">
                    <span className="text-[10px] font-mono text-cyan-500 uppercase tracking-widest block mb-1">MAVIS Context</span>
                    <div className="prose prose-sm dark:prose-invert max-w-none text-xs text-cyan-100/90"><ReactMarkdown>{msg.content}</ReactMarkdown></div>
                  </div>
                </div>
              );
            }
            return (
              <div key={msg.id} className={`group flex gap-2.5 ${msg.role === "user" ? "flex-row-reverse" : ""}`}>
                {msg.role === "assistant" && (
                  <div className={`w-6 h-6 rounded border flex items-center justify-center text-xs font-display font-bold shrink-0 mt-0.5 ${classColors[member.class] ?? "text-primary border-primary/40"}`}>
                    {member.name[0]}
                  </div>
                )}
                <div className={`relative max-w-[80%] rounded-lg px-3 py-2 text-xs font-body leading-relaxed ${
                  msg.role === "user"
                    ? "bg-primary/10 border border-primary/20 text-foreground"
                    : "bg-muted/30 border border-border text-foreground"
                }`}>
                  {msg.role === "assistant"
                    ? <div className="prose prose-sm dark:prose-invert max-w-none text-xs text-foreground"><ReactMarkdown>{msg.content}</ReactMarkdown></div>
                    : msg.content
                  }
                  {/* Per-message action buttons — reveal on hover */}
                  <div className={`absolute -top-2 flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity ${msg.role === "user" ? "left-1" : "right-1"}`}>
                    <button
                      onClick={() => handleCopy(msg.id, msg.content)}
                      className="w-5 h-5 rounded bg-card border border-border flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors"
                      title="Copy"
                    >
                      {copiedId === msg.id ? <Check size={9} className="text-green-500" /> : <Copy size={9} />}
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
          {isLoading && (
            <div className="flex gap-2.5">
              <div className={`w-6 h-6 rounded border flex items-center justify-center text-xs font-display font-bold shrink-0 ${classColors[member.class]}`}>{member.name[0]}</div>
              <div className="bg-muted/30 border border-border rounded-lg px-3 py-2.5">
                <div className="flex gap-1">
                  {[0,1,2].map((i) => <span key={i} className="w-1.5 h-1.5 rounded-full bg-primary animate-pulse" style={{ animationDelay: `${i * 0.2}s` }} />)}
                </div>
              </div>
            </div>
          )}
        </div>
        {showBackToTop && (
          <button
            onClick={scrollToTop}
            className="absolute top-2 right-2 z-10 w-7 h-7 rounded-full bg-primary/20 border border-primary/30 text-primary flex items-center justify-center hover:bg-primary/30 transition-all shadow-lg"
            title="Scroll to top"
          >
            <ArrowUp size={12} />
          </button>
        )}
        {showScrollBtn && (
          <button
            onClick={scrollToBottom}
            className="absolute bottom-2 right-2 z-10 w-7 h-7 rounded-full bg-primary/20 border border-primary/30 text-primary flex items-center justify-center hover:bg-primary/30 transition-all shadow-lg"
          >
            <ArrowDown size={12} />
          </button>
        )}
        </div>

        <div className="p-3 border-t border-border space-y-2">
          {mavisCtxOpen && (
            <div className="flex gap-2 items-center bg-cyan-950/20 border border-cyan-500/20 rounded-lg px-2 py-1.5">
              <Brain size={12} className="text-cyan-400 shrink-0" />
              <input
                autoFocus
                value={mavisCtxQuery}
                onChange={(e) => setMavisCtxQuery(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") handleAskMavis(); if (e.key === "Escape") setMavisCtxOpen(false); }}
                placeholder="What should MAVIS look up? (Enter to send)"
                className="flex-1 bg-transparent text-xs font-mono text-cyan-200 placeholder:text-cyan-700 focus:outline-none"
              />
              <button onClick={() => setMavisCtxOpen(false)} className="text-muted-foreground hover:text-foreground"><X size={10} /></button>
            </div>
          )}
          {attachments.length > 0 && (
            <AttachmentTray
              attachments={attachments}
              isUploading={isUploading}
              onUpload={upload}
              onRemove={remove}
              compact
            />
          )}
          <div className="flex gap-2">
            <button
              onClick={() => setMavisCtxOpen(v => !v)}
              disabled={mavisCtxLoading}
              className="flex items-center gap-1 text-xs font-mono text-cyan-400 hover:text-cyan-300 border border-cyan-900/40 hover:border-cyan-400/40 rounded px-1.5 py-1 transition-all disabled:opacity-40 shrink-0"
              title="Ask MAVIS for context"
            >
              {mavisCtxLoading ? <Loader2 size={10} className="animate-spin" /> : <Brain size={10} />}
            </button>
            <AttachButton isUploading={isUploading} onUpload={upload} />
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendMessage(); } }}
              placeholder={dbLoaded ? `Speak to ${member.name}...` : "Loading history..."}
              className="flex-1 bg-muted/30 border border-border rounded px-3 py-2 text-sm focus:outline-none focus:border-primary/40 placeholder:text-muted-foreground placeholder:text-xs placeholder:font-mono"
            />
            {isLoading ? (
              <button
                onClick={() => { abortControllerRef.current?.abort(); setIsLoading(false); }}
                className="px-3 py-2 bg-destructive/10 border border-destructive/30 text-destructive rounded hover:bg-destructive/20 transition-all"
                title="Stop generating"
              >
                <Square size={14} />
              </button>
            ) : (
              /* disabled mirrors sendMessage's own guard: it refuses while
                 history is loading, and without this the button looked live
                 and silently did nothing when clicked. */
              <button
                onClick={() => sendMessage()}
                disabled={!input.trim() || !dbLoaded}
                title={dbLoaded ? "Send" : "Loading conversation history..."}
                className="px-3 py-2 bg-primary/10 border border-primary/30 text-primary rounded hover:bg-primary/20 disabled:opacity-30 disabled:cursor-not-allowed transition-all"
              >
                <Send size={14} />
              </button>
            )}
          </div>
        </div>
      </motion.div>
    </div>
  );
}

export function CouncilsPage() {
  const { profile, councils, councilsLoading, createCouncilMember, updateCouncilMember, deleteCouncilMember } = useAppData();
  const [showCreate, setShowCreate] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [activeChat, setActiveChat] = useState<any | null>(null);
  const [voiceTarget, setVoiceTarget] = useState<VoicePersona | null>(null);
  const [appCtx, setAppCtx] = useState<AppContextSnapshot | null>(null);
  const [form, setForm] = useState({ name: "", role: "", specialty: "", class: "advisory", notes: "", timezone: "", identity: "" });
  const [confirmDelete, setConfirmDelete] = useState<{ id: string; label: string } | null>(null);
  const [search, setSearch] = useState("");
  const [classFilter, setClassFilter] = useState("all");

  // Pre-load app context for voice calls (60s cache shared with MAVIS)
  useEffect(() => {
    const uid = (profile as unknown as Record<string, unknown>)?.id as string | undefined;
    if (!uid) return;
    loadFullAppContext(uid).then(setAppCtx).catch(() => {/* non-fatal */});
  }, [(profile as unknown as Record<string, unknown>)?.id]);

  const resetForm = () => {
    setForm({ name: "", role: "", specialty: "", class: "advisory", notes: "", timezone: "", identity: "" });
    setEditingId(null);
    setShowCreate(false);
  };

  const handleEdit = (m: any, e: React.MouseEvent) => {
    e.stopPropagation();
    setForm({
      name: m.name,
      role: m.role,
      specialty: m.specialty || "",
      class: m.class,
      notes: m.notes,
      timezone: m.timezone || "",
      identity: (m.agent_folders as Record<string, string> | null)?.identity ?? "",
    });
    setEditingId(m.id);
    setShowCreate(true);
  };

  const handleSave = async () => {
    if (!form.name.trim()) return;
    const { identity, timezone, ...rest } = form;
    const agentFolders = identity ? { identity } : undefined;
    if (editingId) {
      await updateCouncilMember(editingId, {
        ...rest,
        specialty: rest.specialty || null,
        timezone: timezone || null,
        ...(agentFolders ? { agent_folders: agentFolders } : {}),
      } as any);
    } else {
      await createCouncilMember({
        ...rest,
        specialty: rest.specialty || null,
        avatar: null,
        timezone: timezone || null,
        ...(agentFolders ? { agent_folders: agentFolders } : {}),
      } as any);
    }
    resetForm();
  };

  const handleDelete = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const member = councils.find((c) => c.id === id);
    setConfirmDelete({ id, label: member?.name ?? id });
  };

  // Chambers: the four known ones first, then any other class that exists in the data (it used to vanish silently).
  const CLASS_ORDER = ["core", "advisory", "think-tank", "shadows"];
  const classes = Array.from(new Set([...CLASS_ORDER, ...councils.map((c: any) => c.class).filter(Boolean)]));
  const classCount = (cls: string) => councils.filter((c: any) => c.class === cls).length;
  const q = search.trim().toLowerCase();
  const matches = (c: any) => !q || [c.name, c.role, c.specialty, c.notes, c.class].some((v) => String(v ?? "").toLowerCase().includes(q));
  const grouped = Object.fromEntries(
    classes
      .filter((cls) => classFilter === "all" || classFilter === cls)
      .map((cls) => [cls, councils.filter((c: any) => c.class === cls && matches(c))])
  ) as Record<string, any[]>;
  const shownTotal = Object.values(grouped).reduce((n, m) => n + m.length, 0);
  const voicedCount = councils.filter((c: any) => c.voice_id).length;

  const classColors: Record<string, string> = {
    core: "text-primary",
    advisory: "text-blue-400",
    "think-tank": "text-purple-400",
    shadows: "text-red-400",
  };

  const classBorder: Record<string, string> = {
    core: "border-primary/30 hover:border-primary/60",
    advisory: "border-blue-900/40 hover:border-blue-400/50",
    "think-tank": "border-purple-900/40 hover:border-purple-400/50",
    shadows: "border-red-900/40 hover:border-red-400/50",
  };

  if (councilsLoading) return (
    <div className="space-y-5">
      <div className="flex items-center justify-between border-b border-border pb-4">
        <Skeleton className="h-5 w-32" />
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {[...Array(6)].map((_, i) => (
          <div key={i} className="hud-border rounded-lg p-4 space-y-3">
            <div className="flex items-center gap-3">
              <Skeleton className="h-10 w-10 rounded-full shrink-0" />
              <div className="space-y-1.5 flex-1">
                <Skeleton className="h-4 w-2/3" />
                <Skeleton className="h-3 w-1/2" />
              </div>
            </div>
            <Skeleton className="h-8 w-full rounded" />
          </div>
        ))}
      </div>
    </div>
  );

  return (
    <div className="space-y-5">
      <PageHeader
        title="Councils"
        subtitle={`${councils.length} members · ${voicedCount} with a voice — tap any to open a direct channel`}
        icon={<Users size={18} />}
        actions={
          <button onClick={() => { resetForm(); setShowCreate(true); }} className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-mono bg-primary/10 border border-primary/30 text-primary rounded hover:bg-primary/20 transition-all">
            <Plus size={12} /> Add Member
          </button>
        }
      />

      {showCreate && (
        <motion.div initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }}>
          <HudCard className="border-primary/20">
            <p className="text-xs font-mono text-primary uppercase tracking-widest mb-3">{editingId ? "Edit Council Member" : "New Council Member"}</p>
            <div className="space-y-2">
              <div className="grid grid-cols-2 gap-2">
                <input value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} placeholder="Name / Character" className="bg-muted/30 border border-border rounded px-3 py-1.5 text-sm focus:outline-none focus:border-primary/40" />
                <input value={form.role} onChange={(e) => setForm((f) => ({ ...f, role: e.target.value }))} placeholder="Role" className="bg-muted/30 border border-border rounded px-3 py-1.5 text-sm focus:outline-none focus:border-primary/40" />
                <input value={form.specialty} onChange={(e) => setForm((f) => ({ ...f, specialty: e.target.value }))} placeholder="Specialty" className="bg-muted/30 border border-border rounded px-3 py-1.5 text-sm focus:outline-none" />
                <select value={form.class} onChange={(e) => setForm((f) => ({ ...f, class: e.target.value }))} className="bg-muted/30 border border-border rounded px-2 py-1.5 text-xs font-mono focus:outline-none">
                  {Array.from(new Set([...CLASS_ORDER, form.class])).map((c) => <option key={c}>{c}</option>)}
                </select>
              </div>
              <textarea value={form.notes} onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))} placeholder="Character essence / how they speak / their worldview..." rows={2} className="w-full bg-muted/30 border border-border rounded px-3 py-1.5 text-sm resize-none focus:outline-none" />
              <input value={form.timezone} onChange={(e) => setForm((f) => ({ ...f, timezone: e.target.value }))} placeholder="Timezone (e.g. America/New_York)" className="w-full bg-muted/30 border border-border rounded px-3 py-1.5 text-sm font-mono focus:outline-none focus:border-primary/40" />
              <textarea value={form.identity} onChange={(e) => setForm((f) => ({ ...f, identity: e.target.value }))} placeholder="Identity notes (01_IDENTITY) — who they are, their posture, what they push back on..." rows={2} className="w-full bg-muted/30 border border-border rounded px-3 py-1.5 text-sm resize-none focus:outline-none" />
              <div className="flex gap-2 justify-end">
                <button onClick={resetForm} className="px-3 py-1.5 text-xs font-mono text-muted-foreground border border-border rounded">Cancel</button>
                <button onClick={handleSave} className="px-3 py-1.5 text-xs font-mono bg-primary/10 border border-primary/30 text-primary rounded">
                  {editingId ? "Save Changes" : "Add to Council"}
                </button>
              </div>
            </div>
          </HudCard>
        </motion.div>
      )}

      {councils.length > 0 && (
        <div className="space-y-2">
          <div className="flex flex-col sm:flex-row gap-2">
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name, role, specialty, notes..." className="flex-1 bg-muted/30 border border-border rounded px-3 py-1.5 text-sm focus:outline-none focus:border-primary/40" />
          </div>
          <div className="flex gap-1.5 flex-wrap items-center">
            {["all", ...classes].map((c) => (
              <button key={c} onClick={() => setClassFilter(c)} className={`px-2 py-1 text-xs font-mono uppercase rounded border transition-all ${classFilter === c ? "bg-primary/10 border-primary/30 text-primary" : "border-border/50 text-muted-foreground"}`}>
                {c}<span className="ml-1 opacity-60">{c === "all" ? councils.length : classCount(c)}</span>
              </button>
            ))}
            {(q || classFilter !== "all") && <span className="text-xs font-mono text-muted-foreground ml-1">{shownTotal} shown</span>}
          </div>
        </div>
      )}

      {shownTotal === 0 && councils.length > 0 && (
        <p className="text-xs font-mono text-muted-foreground text-center py-6">No members match these filters.</p>
      )}

      {(Object.entries(grouped) as [string, any[]][]).filter(([, members]) => members.length > 0 || (!q && classFilter !== "all") || (!q && councils.length === 0)).map(([cls, members]) => (
        <div key={cls}>
          <h3 className={`text-xs font-mono uppercase tracking-widest mb-2 flex items-center gap-2 ${classColors[cls] ?? "text-amber-400"}`}>
            <Users size={10} /> {cls} Chamber ({members.length})
          </h3>
          {members.length === 0 ? (
            <p className="text-xs font-mono text-muted-foreground pl-2 mb-3">No members</p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 mb-4">
              {members.map((m) => (
                <motion.div
                  key={m.id}
                  whileHover={{ scale: 1.01 }}
                  className={`text-left p-3 rounded-lg border bg-card transition-all group cursor-pointer ${classBorder[m.class] ?? "border-border hover:border-primary/40"}`}
                  onClick={() => setActiveChat(m)}
                >
                  <div className="flex items-start gap-3">
                    <div onClick={(e) => e.stopPropagation()}>
                      <AvatarUploader
                        value={m.avatar ?? null}
                        onChange={(url) => updateCouncilMember(m.id, { avatar: url })}
                        scope={`council/${m.id}`}
                        fallback={m.name}
                        sizeClass="w-9 h-9"
                        ringClass={`border ${classColors[m.class] ?? "text-amber-400"}`}
                        shape="square"
                      />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-display font-bold">{m.name}</p>
                      <p className="text-xs font-mono text-muted-foreground">{m.role}</p>
                      {m.specialty && <p className="text-xs font-mono text-primary/50 truncate">⟡ {m.specialty}</p>}
                      {m.notes && <p className="text-xs font-body text-muted-foreground mt-1 line-clamp-2">{m.notes}</p>}
                    </div>
                    <div className="flex flex-col gap-1 shrink-0">
                      <button onClick={(e) => handleEdit(m, e)} className="p-1 text-muted-foreground hover:text-primary hover:bg-primary/10 rounded transition-all opacity-0 group-hover:opacity-100" title="Edit">
                        <Edit2 size={12} />
                      </button>
                      <button onClick={(e) => handleDelete(m.id, e)} className="p-1 text-muted-foreground hover:text-destructive hover:bg-destructive/10 rounded transition-all opacity-0 group-hover:opacity-100" title="Delete">
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>
                  {/* Always-visible action strip */}
                  <div className="flex gap-1.5 mt-2.5 pt-2 border-t border-border/30" onClick={(e) => e.stopPropagation()}>
                    <button
                      onClick={() => setActiveChat(m)}
                      className="flex-1 flex items-center justify-center gap-1.5 px-2 py-1.5 text-[10px] font-mono text-muted-foreground hover:text-primary hover:bg-primary/8 rounded border border-transparent hover:border-primary/20 transition-all"
                    >
                      <MessageCircle size={10} />
                      Chat
                    </button>
                    <button
                      onClick={() => setVoiceTarget({ name: m.name, role: m.role, systemPrompt: buildCouncilMemberVoicePrompt(m, appCtx ? buildContextSummary(appCtx) : ""), voiceId: m.voice_id ?? undefined, avatarUrl: m.avatar ?? undefined, entityId: m.id, entityType: "council", userId: (profile as unknown as Record<string, unknown>)?.id as string | undefined })}
                      className="flex-1 flex items-center justify-center gap-1.5 px-2 py-1.5 text-[10px] font-mono text-muted-foreground hover:text-green-400 hover:bg-green-400/8 rounded border border-transparent hover:border-green-400/25 transition-all"
                    >
                      <PhoneCall size={10} />
                      1-on-1 Call
                    </button>
                  </div>
                </motion.div>
              ))}
            </div>
          )}
        </div>
      ))}

      <AnimatePresence>
        {activeChat && (
          <CouncilChat member={activeChat} profile={profile} appCtx={appCtx} onClose={() => setActiveChat(null)} />
        )}
      </AnimatePresence>
      <AnimatePresence>
        {voiceTarget && (
          <VoiceChatOverlay
            persona={voiceTarget}
            onClose={() => setVoiceTarget(null)}
          />
        )}
      </AnimatePresence>

      <ConfirmDialog
        open={confirmDelete !== null}
        title={`Delete "${confirmDelete?.label}"?`}
        description="This action cannot be undone."
        onConfirm={async () => {
          if (!confirmDelete) return;
          await deleteCouncilMember(confirmDelete.id);
          setConfirmDelete(null);
        }}
        onCancel={() => setConfirmDelete(null)}
      />
    </div>
  );
}

// ============================================================
// EnergyPage — Full CRUD for energy systems
// ============================================================
export function EnergyPage() {
  const { energySystems, energyLoading, updateEnergy, createEnergy, updateEnergyFull, deleteEnergy, seedDefaultEnergy } = useAppData();
  const [showCreate, setShowCreate] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState({ type: "", description: "", color: "#08C284", current_value: 100, max_value: 100, status: "developing" });
  const [confirmDelete, setConfirmDelete] = useState<{ id: string; label: string } | null>(null);

  useEffect(() => {
    if (!energyLoading && energySystems.length === 0) {
      seedDefaultEnergy();
    }
  }, [energyLoading, energySystems.length, seedDefaultEnergy]);

  const statusColors: Record<string, string> = {
    mastered: "text-primary",
    perfect: "text-green-400",
    advanced: "text-cyan-400",
    developing: "text-muted-foreground",
  };

  const resetForm = () => {
    setForm({ type: "", description: "", color: "#08C284", current_value: 100, max_value: 100, status: "developing" });
    setEditingId(null);
    setShowCreate(false);
  };

  const handleEdit = (e: any) => {
    setForm({ type: e.type, description: e.description, color: e.color, current_value: e.current_value, max_value: e.max_value, status: e.status });
    setEditingId(e.id);
    setShowCreate(true);
  };

  const handleSave = async () => {
    if (!form.type.trim()) return;
    if (editingId) {
      await updateEnergyFull(editingId, { ...form, current_value: Number(form.current_value), max_value: Number(form.max_value) });
    } else {
      await createEnergy({ ...form, current_value: Number(form.current_value), max_value: Number(form.max_value) });
    }
    resetForm();
  };

  if (energyLoading) return (
    <div className="space-y-5">
      <div className="flex items-center justify-between border-b border-border pb-4">
        <Skeleton className="h-5 w-32" />
        <Skeleton className="h-8 w-28" />
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {[...Array(4)].map((_, i) => (
          <div key={i} className="hud-border rounded-lg p-4 space-y-3">
            <div className="flex items-center justify-between">
              <Skeleton className="h-4 w-1/3" />
              <Skeleton className="h-5 w-16 rounded-full" />
            </div>
            <Skeleton className="h-2 w-full rounded-full" />
            <Skeleton className="h-3 w-2/3" />
          </div>
        ))}
      </div>
    </div>
  );

  return (
    <div className="space-y-5">
      <PageHeader title="Energy Systems" subtitle={`${energySystems.length} energy types tracked`} icon={<Target size={18} />}
        actions={<button onClick={() => { resetForm(); setShowCreate(true); }} className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-mono bg-primary/10 border border-primary/30 text-primary rounded hover:bg-primary/20 transition-all"><Plus size={12} /> Add Energy</button>}
      />

      {showCreate && (
        <motion.div initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }}>
          <HudCard className="border-primary/20">
            <p className="text-xs font-mono text-primary uppercase tracking-widest mb-3">{editingId ? "Edit Energy System" : "New Energy System"}</p>
            <div className="space-y-2">
              <div className="grid grid-cols-2 gap-2">
                <input value={form.type} onChange={(e) => setForm((f) => ({ ...f, type: e.target.value }))} placeholder="Energy type (e.g. Ki, Mana)" className="bg-muted/30 border border-border rounded px-3 py-1.5 text-sm focus:outline-none focus:border-primary/40" />
                <div className="flex items-center gap-2">
                  <input type="color" value={form.color} onChange={(e) => setForm((f) => ({ ...f, color: e.target.value }))} className="w-8 h-8 rounded border border-border cursor-pointer" />
                  <input value={form.color} onChange={(e) => setForm((f) => ({ ...f, color: e.target.value }))} className="flex-1 bg-muted/30 border border-border rounded px-2 py-1.5 text-xs font-mono focus:outline-none" />
                </div>
              </div>
              <input value={form.description} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} placeholder="Description..." className="w-full bg-muted/30 border border-border rounded px-3 py-1.5 text-sm focus:outline-none" />
              <div className="grid grid-cols-3 gap-2">
                <input type="number" value={form.current_value} onChange={(e) => setForm((f) => ({ ...f, current_value: Number(e.target.value) }))} placeholder="Current" className="bg-muted/30 border border-border rounded px-3 py-1.5 text-xs font-mono focus:outline-none" />
                <input type="number" value={form.max_value} onChange={(e) => setForm((f) => ({ ...f, max_value: Number(e.target.value) }))} placeholder="Max" className="bg-muted/30 border border-border rounded px-3 py-1.5 text-xs font-mono focus:outline-none" />
                <select value={form.status} onChange={(e) => setForm((f) => ({ ...f, status: e.target.value }))} className="bg-muted/30 border border-border rounded px-2 py-1.5 text-xs font-mono focus:outline-none">
                  {["developing", "advanced", "mastered", "perfect"].map((s) => <option key={s}>{s}</option>)}
                </select>
              </div>
              <div className="flex gap-2 justify-end">
                <button onClick={resetForm} className="px-3 py-1.5 text-xs font-mono text-muted-foreground border border-border rounded">Cancel</button>
                <button onClick={handleSave} className="px-3 py-1.5 text-xs font-mono bg-primary/10 border border-primary/30 text-primary rounded">{editingId ? "Save" : "Add"}</button>
              </div>
            </div>
          </HudCard>
        </motion.div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {energySystems.map((e) => (
          <HudCard key={e.id} className="relative overflow-hidden">
            <div className="absolute left-0 top-0 bottom-0 w-0.5" style={{ background: e.color }} />
            <div className="pl-3">
              <div className="flex items-center justify-between mb-1">
                <div>
                  <h3 className="text-sm font-display font-bold">{e.type}</h3>
                  <p className="text-xs font-mono text-muted-foreground">{e.description}</p>
                </div>
                <div className="flex items-center gap-1">
                  <div className="text-right shrink-0 mr-1">
                    <p className="text-lg font-display font-bold" style={{ color: e.color }}>{e.current_value}</p>
                    <p className={`text-xs font-mono uppercase ${statusColors[e.status] ?? "text-muted-foreground"}`}>{e.status}</p>
                  </div>
                  <button onClick={() => handleEdit(e)} className="p-1 text-muted-foreground hover:text-primary transition-colors"><Edit2 size={12} /></button>
                  <button onClick={() => setConfirmDelete({ id: e.id, label: e.type })} className="p-1 text-muted-foreground hover:text-destructive transition-colors"><Trash2 size={12} /></button>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <div className="flex-1 h-2 bg-muted rounded-full overflow-hidden">
                  <div className="h-full rounded-full transition-all" style={{ width: `${(e.current_value / e.max_value) * 100}%`, background: e.color }} />
                </div>
                <span className="text-xs font-mono text-muted-foreground w-16 text-right">{e.current_value}/{e.max_value}</span>
              </div>
              <input
                type="range" min={0} max={e.max_value} value={e.current_value}
                onChange={(ev) => updateEnergy(e.id, Number(ev.target.value))}
                className="w-full mt-2 accent-primary"
              />
            </div>
          </HudCard>
        ))}
      </div>

      <ConfirmDialog
        open={confirmDelete !== null}
        title={`Delete "${confirmDelete?.label}"?`}
        description="This action cannot be undone."
        onConfirm={async () => {
          if (!confirmDelete) return;
          await deleteEnergy(confirmDelete.id);
          setConfirmDelete(null);
        }}
        onCancel={() => setConfirmDelete(null)}
      />
    </div>
  );
}
