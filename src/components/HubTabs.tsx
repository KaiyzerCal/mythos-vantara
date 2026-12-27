// The row of pages inside the current hub, with a switch to hide or bring back any of them.
import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { Eye, EyeOff, SlidersHorizontal, Check } from "lucide-react";
import { hubOf, visiblePages } from "@/lib/navHubs";
import { lastTabKey, useHiddenTabs } from "@/hooks/useHiddenTabs";

export default function HubTabs() {
  const { pathname } = useLocation();
  const { hidden, toggle } = useHiddenTabs();
  const [editing, setEditing] = useState(false);
  const current = useRef<HTMLAnchorElement>(null);
  const hub = hubOf(pathname);

  useEffect(() => {
    setEditing(false);
    if (hub) localStorage.setItem(lastTabKey(hub.id), pathname);
    current.current?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [pathname, hub]);

  if (!hub) return null;
  const tab = "shrink-0 flex items-center gap-1.5 px-2.5 py-1.5 rounded border text-xs font-mono whitespace-nowrap transition-colors";

  return (
    <nav aria-label={`${hub.label} pages`} className="shrink-0 flex items-start gap-2 border-b border-border bg-sidebar/60 px-3 py-2 [[data-nav-closed]_&]:pl-14">
      <div className={`flex-1 min-w-0 flex gap-1 ${editing ? "flex-wrap max-h-[50vh] overflow-y-auto" : "overflow-x-auto"}`}>
        {editing
          ? hub.pages.map((p) => {
              const off = hidden.includes(p.to);
              return (
                <button key={p.to} onClick={() => toggle(p.to)} aria-pressed={!off}
                  className={`${tab} ${off ? "border-border/50 text-muted-foreground opacity-50" : "border-primary/30 text-primary"}`}>
                  {off ? <EyeOff size={12} /> : <Eye size={12} />}{p.label}
                </button>
              );
            })
          : visiblePages(hub, hidden, pathname).map((p) => {
              const active = p.to === pathname;
              return (
                <Link key={p.to} to={p.to} ref={active ? current : undefined} aria-current={active ? "page" : undefined}
                  className={`${tab} ${active ? "bg-primary/10 text-primary border-primary/30" : "border-transparent text-muted-foreground hover:text-primary"}`}>
                  <p.icon size={12} />{p.label}
                </Link>
              );
            })}
      </div>
      <button onClick={() => setEditing((e) => !e)} title={editing ? "Done" : "Hide or show pages"} aria-label={editing ? "Done" : "Hide or show pages"}
        className={`${tab} border-border/50 text-muted-foreground hover:text-primary`}>
        {editing ? <Check size={12} /> : <SlidersHorizontal size={12} />}
      </button>
    </nav>
  );
}
