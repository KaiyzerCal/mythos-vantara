import { Link, useLocation } from "react-router-dom";
import { Check, ChevronDown, ChevronRight, Eye, EyeOff, LogOut, PanelLeftClose, SlidersHorizontal } from "lucide-react";
import { useState, useContext, useRef, useEffect, useCallback } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { useAuth } from "@/contexts/AuthContext";
import { AppDataContext } from "@/contexts/AppDataContext";
import { RANK_COLORS } from "@/types/rpg";
import { NotificationBell } from "@/components/NotificationBell";
import { useIsMobile } from "@/hooks/use-mobile";
import { SpotifyWidget } from "@/components/SpotifyWidget";
import { HUBS, hubOf, visiblePages, type Hub } from "@/lib/navHubs";
import { useHiddenTabs } from "@/hooks/useHiddenTabs";

// One section of the menu: its name opens a list of its pages, with a switch to hide or bring back any of them.
function HubMenu({ hub, open, onToggle }: { hub: Hub; open: boolean; onToggle: () => void }) {
  const { pathname } = useLocation();
  const { hidden, toggle } = useHiddenTabs();
  const [editing, setEditing] = useState(false);
  const current = useRef<HTMLAnchorElement>(null);
  const isActive = hubOf(pathname)?.id === hub.id;
  const Icon = hub.icon;
  const row = "w-full flex items-center gap-2 pl-9 pr-3 py-2 rounded text-xs font-mono transition-colors";

  useEffect(() => {
    if (open) current.current?.scrollIntoView({ block: "nearest" });
    else setEditing(false);
  }, [open, pathname]);

  return (
    <div>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className={`w-full flex items-center gap-3 px-3 py-3 rounded text-sm font-medium transition-all border ${
          isActive
            ? "bg-primary/10 text-primary border-primary/20 glow-subtle"
            : "text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground border-transparent"
        }`}
      >
        <Icon size={16} className={`shrink-0 ${isActive ? "text-primary" : ""}`} />
        <span className="whitespace-nowrap font-body flex-1 text-left">{hub.label}</span>
        <ChevronDown size={14} className={`shrink-0 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div className="py-0.5">
          {editing
            ? hub.pages.map((p) => {
                const off = hidden.includes(p.to);
                return (
                  <button key={p.to} type="button" onClick={() => toggle(p.to)} aria-pressed={!off}
                    className={`${row} ${off ? "text-muted-foreground opacity-50" : "text-primary"}`}>
                    {off ? <EyeOff size={12} /> : <Eye size={12} />}{p.label}
                  </button>
                );
              })
            : visiblePages(hub, hidden, pathname).map((p) => {
                const here = p.to === pathname;
                return (
                  <Link key={p.to} to={p.to} ref={here ? current : undefined} aria-current={here ? "page" : undefined}
                    className={`${row} ${here ? "bg-primary/10 text-primary" : "text-muted-foreground hover:text-primary hover:bg-sidebar-accent"}`}>
                    <p.icon size={12} className="shrink-0" />{p.label}
                  </Link>
                );
              })}
          <button type="button" onClick={() => setEditing((e) => !e)} className={`${row} text-muted-foreground/70 hover:text-primary`}>
            {editing ? <Check size={12} /> : <SlidersHorizontal size={12} />}{editing ? "Done" : "Hide or show pages"}
          </button>
        </div>
      )}
    </div>
  );
}

const TOGGLE_Y_KEY = "vantara-sidebar-toggle-y2";
const TOGGLE_SIZE = 32; // px — matches w-8 h-8

function useDraggableY(storageKey: string, defaultY: number) {
  const [y, setY] = useState<number>(() => {
    const stored = localStorage.getItem(storageKey);
    return stored !== null ? Number(stored) : defaultY;
  });

  const dragging = useRef(false);
  const didMove = useRef(false);
  const startPointerY = useRef(0);
  const startY = useRef(0);

  const clamp = useCallback((val: number) =>
    Math.max(8, Math.min(val, window.innerHeight - TOGGLE_SIZE - 8)), []);

  const onPointerDown = useCallback((e: React.PointerEvent) => {
    dragging.current = true;
    didMove.current = false;
    startPointerY.current = e.clientY;
    startY.current = y;
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    e.preventDefault();
  }, [y]);

  const onPointerMove = useCallback((e: React.PointerEvent) => {
    if (!dragging.current) return;
    const delta = e.clientY - startPointerY.current;
    if (Math.abs(delta) > 4) didMove.current = true;
    const next = clamp(startY.current + delta);
    setY(next);
  }, [clamp]);

  const onPointerUp = useCallback((e: React.PointerEvent) => {
    if (!dragging.current) return;
    dragging.current = false;
    const delta = e.clientY - startPointerY.current;
    const next = clamp(startY.current + delta);
    localStorage.setItem(storageKey, String(next));
  }, [clamp, storageKey]);

  // Keep within bounds on window resize
  useEffect(() => {
    const onResize = () => {
      setY(prev => {
        const clamped = Math.max(8, Math.min(prev, window.innerHeight - TOGGLE_SIZE - 8));
        localStorage.setItem(storageKey, String(clamped));
        return clamped;
      });
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [storageKey]);

  return { y, didMove, onPointerDown, onPointerMove, onPointerUp };
}

export default function AppSidebar() {
  const isMobile = useIsMobile();
  const [open, setOpen] = useState(true);
  const { signOut } = useAuth();

  const { pathname } = useLocation();
  // The section you are in starts open; tapping another opens it instead.
  const [openHub, setOpenHub] = useState<string | null>(hubOf(pathname)?.id ?? null);
  useEffect(() => { setOpenHub(hubOf(pathname)?.id ?? null); }, [pathname]);

  // Collapsed on phones, and closes again once a section is picked.
  useEffect(() => {
    if (isMobile) setOpen(false);
  }, [isMobile, pathname]);
  const appData = useContext(AppDataContext);
  const { y, didMove, onPointerDown, onPointerMove, onPointerUp } = useDraggableY(TOGGLE_Y_KEY, 8);

  // The page makes room for the floating button while the menu is closed.
  useEffect(() => {
    document.documentElement.toggleAttribute("data-nav-closed", !open);
  }, [open]);

  if (!appData) return null;
  const { profile } = appData;

  const rankColor = RANK_COLORS[profile.rank as keyof typeof RANK_COLORS] ?? "#666";

  return (
    <>
      {/* Floating open button — draggable vertically, only visible when sidebar is hidden */}
      <AnimatePresence>
        {!open && (
          <motion.button
            initial={{ opacity: 0, x: -16 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -16 }}
            transition={{ duration: 0.18 }}
            style={{ top: y, touchAction: "none" }}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onClick={() => { if (!didMove.current) setOpen(true); }}
            className="fixed left-4 z-50 w-8 h-8 rounded border border-border bg-sidebar shadow-lg flex items-center justify-center text-muted-foreground hover:text-primary hover:border-primary/30 transition-colors cursor-grab active:cursor-grabbing select-none"
            title="Drag to reposition · Click to open"
          >
            <ChevronRight size={14} />
          </motion.button>
        )}
      </AnimatePresence>

      {/* Sidebar panel */}
      <AnimatePresence initial={false}>
        {open && (
          <motion.aside
            key="sidebar"
            initial={{ width: 0, opacity: 0 }}
            animate={{ width: 224, opacity: 1 }}
            exit={{ width: 0, opacity: 0 }}
            transition={{ duration: 0.2, ease: "easeInOut" }}
            className="h-full flex flex-col border-r border-border bg-sidebar overflow-hidden shrink-0"
          >
            {/* Logo / Identity */}
            <div className="p-3 flex items-center gap-2.5 border-b border-border min-h-[60px]">
              <div className="w-8 h-8 rounded bg-primary/15 border border-primary/30 flex items-center justify-center glow-subtle shrink-0">
                <span className="font-display text-primary text-xs font-bold">V</span>
              </div>
              <div className="overflow-hidden flex-1">
                <h1 className="font-display text-primary text-xs font-bold tracking-widest text-glow-gold whitespace-nowrap">
                  VANTARA.EXE
                </h1>
                <p className="text-muted-foreground text-xs font-mono whitespace-nowrap">
                  MAVIS-PRIME // CODEXOS
                </p>
              </div>
              <NotificationBell />
              <button
                onClick={() => setOpen(false)}
                title="Hide navigation"
                className="w-7 h-7 rounded border border-border/50 text-muted-foreground hover:text-primary hover:border-primary/30 transition-colors flex items-center justify-center shrink-0"
              >
                <PanelLeftClose size={14} />
              </button>
            </div>

            {/* Operator status strip */}
            <div className="px-3 py-2 border-b border-border/50 bg-muted/30">
              <p className="text-xs font-mono text-muted-foreground">OPERATOR</p>
              <p className="text-xs font-display truncate" style={{ color: rankColor }}>
                {profile.inscribed_name}
              </p>
              <div className="flex items-center gap-1.5 mt-0.5">
                <span className="text-xs font-mono" style={{ color: rankColor }}>
                  LV.{profile.level}
                </span>
                <span className="text-xs font-mono text-muted-foreground">
                  [{profile.rank}]
                </span>
                <span className="text-xs font-mono text-muted-foreground ml-auto">
                  {profile.full_cowl_sync}% SYNC
                </span>
              </div>
              <div className="mt-1 h-0.5 bg-muted rounded-full overflow-hidden">
                <div
                  className="h-full bg-primary transition-all"
                  style={{ width: `${Math.round((profile.xp / profile.xp_to_next_level) * 100)}%` }}
                />
              </div>
            </div>

            {/* Search / Navigate */}
            <button
              onClick={() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true }))}
              className="mx-2 mt-2 mb-1 px-3 py-1.5 rounded border border-border/50 text-muted-foreground hover:text-primary hover:border-primary/30 transition-all flex items-center justify-between"
            >
              <span className="text-xs font-mono">Search / Navigate</span>
              <span className="text-xs font-mono bg-muted px-1.5 py-0.5 rounded">⌘K</span>
            </button>

            {/* Nav */}
            <nav className="flex-1 p-2 space-y-0.5 overflow-y-auto scrollbar-thin">
              {HUBS.map((hub) => (
                <HubMenu key={hub.id} hub={hub} open={openHub === hub.id} onToggle={() => setOpenHub(openHub === hub.id ? null : hub.id)} />
              ))}
            </nav>

            {/* Spotify now-playing */}
            <SpotifyWidget />

            {/* Sign out */}
            <button
              onClick={signOut}
              className="mx-2 mb-1 px-3 py-2 rounded text-sm font-medium text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors flex items-center gap-3 border border-transparent"
            >
              <LogOut size={16} className="shrink-0" />
              <span className="whitespace-nowrap font-body text-xs">Sign Out</span>
            </button>

          </motion.aside>
        )}
      </AnimatePresence>
    </>
  );
}
