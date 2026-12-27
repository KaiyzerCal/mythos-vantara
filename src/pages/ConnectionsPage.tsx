// Every outside service in one list: what works, what needs you, and the button that fixes it.
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Loader2, Plug, RefreshCw } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { PageHeader, HudCard } from "@/components/SharedUI";
import type { Connection, State } from "../../supabase/functions/_shared/connections";

const LABEL: Record<State, { text: string; color: string }> = {
  fix: { text: "Broken", color: "text-red-400 border-red-400/40" },
  setup: { text: "Not set up", color: "text-amber-400 border-amber-400/40" },
  saved: { text: "Untested", color: "text-sky-400 border-sky-400/40" },
  ok: { text: "Working", color: "text-neon-green border-neon-green/40" },
};
const SECTIONS: Array<{ title: string; states: State[] }> = [
  { title: "Needs fixing", states: ["fix"] },
  { title: "Not set up yet", states: ["setup"] },
  { title: "Working", states: ["ok"] },
  { title: "Key saved, not tested", states: ["saved"] },
];
const button = "inline-flex items-center min-h-10 px-3 rounded-lg border border-primary/40 text-primary text-xs font-mono active:bg-primary/20 disabled:opacity-40";

function Row({ c }: { c: Connection }) {
  const [busy, setBusy] = useState(false);
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");

  const connect = async () => {
    setBusy(true); setError("");
    const { data, error: failed } = await supabase.functions.invoke("mavis-composio-agent", { body: { action: "connect", toolkit_slug: c.connect } });
    if (failed || !data?.connect_url) setError(data?.error ?? failed?.message ?? "No sign-in link came back.");
    else setUrl(data.connect_url);
    setBusy(false);
  };

  return (
    <HudCard>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm text-foreground">{c.name}</p>
          <p className="text-xs font-mono text-muted-foreground">{c.detail}</p>
        </div>
        <span className={`shrink-0 px-2 py-0.5 rounded border text-[10px] font-mono uppercase ${LABEL[c.state].color}`}>{LABEL[c.state].text}</span>
      </div>
      {c.state !== "ok" && c.steps && <p className="text-xs text-muted-foreground mt-2 break-words">{c.steps}</p>}
      {c.state !== "ok" && (c.connect || c.link) && (
        <div className="flex flex-wrap gap-2 mt-2">
          {c.connect && (url
            ? <a className={button} href={url} target="_blank" rel="noreferrer">Open sign-in</a>
            : <button className={button} disabled={busy} onClick={connect}>{busy ? "Getting link…" : c.state === "fix" ? "Reconnect" : "Connect"}</button>)}
          {c.link && (c.link.url.startsWith("/")
            ? <Link className={button} to={c.link.url}>{c.link.label}</Link>
            : <a className={button} href={c.link.url} target="_blank" rel="noreferrer">{c.link.label}</a>)}
        </div>
      )}
      {error && <p className="text-xs text-red-400 mt-2">{error}</p>}
    </HudCard>
  );
}

export default function ConnectionsPage() {
  const [data, setData] = useState<{ connections: Connection[]; note: string; secrets_url: string } | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true); setError("");
    const { data: res, error: failed } = await supabase.functions.invoke("mavis-connections", { body: {} });
    if (failed || !res?.connections) setError(res?.error ?? failed?.message ?? "Could not check your connections.");
    else setData(res);
    setLoading(false);
  }, []);
  useEffect(() => { void load(); }, [load]);

  return (
    <div className="space-y-5">
      <PageHeader title="Connections" subtitle="What works, what needs you, and how to fix it" icon={<Plug size={18} />}
        actions={<button className={button} disabled={loading} onClick={load}><RefreshCw size={12} className="mr-1.5" />Check again</button>} />
      {loading && !data && <div className="flex justify-center py-10"><Loader2 className="animate-spin text-primary" size={22} /></div>}
      {error && <p className="text-sm text-red-400">{error}</p>}
      {data?.note && <p className="text-sm text-amber-400">{data.note}</p>}
      {data && (
        <p className="text-xs font-mono text-muted-foreground">
          Keys are saved in <a className="text-primary underline" href={data.secrets_url} target="_blank" rel="noreferrer">Lovable</a> under Cloud, Secrets. After you finish a step, tap Check again.
        </p>
      )}
      {data && SECTIONS.map(({ title, states }) => {
        const rows = data.connections.filter((c) => states.includes(c.state));
        return rows.length > 0 && (
          <section key={title} className="space-y-2">
            <h2 className="text-xs font-mono uppercase tracking-widest text-primary">{title} ({rows.length})</h2>
            {rows.map((c) => <Row key={c.id} c={c} />)}
          </section>
        );
      })}
    </div>
  );
}
