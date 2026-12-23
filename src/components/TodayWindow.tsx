import { useMemo } from "react";
import { Link } from "react-router-dom";
import { Sunrise, Flame } from "lucide-react";
import { HudCard } from "@/components/SharedUI";
import { buildToday, type TodayQuest, type TodaySkill } from "../../supabase/functions/_shared/todayWindow";
import { completionDaysOf, localDay } from "@/lib/completionDays";
import { DigestingBanner } from "@/components/DigestingBanner";

const left = (h: number) => (h >= 24 ? `${Math.round(h / 24)}d` : `${h}h`);

// One glance at what matters today. Same rules MAVIS and the backend use (supabase/functions/_shared/todayWindow.ts).
export function TodayWindow({ quests, skills }: { quests: TodayQuest[]; skills: TodaySkill[] }) {
  const t = useMemo(() => buildToday({ quests, skills, completionDays: completionDaysOf(quests as Array<{ status: string; updated_at?: string | null }>), today: localDay(new Date()) }), [quests, skills]);
  const empty = !t.commitments.length && !t.dailies.length && !t.due_soon.length && !t.rituals.length && !t.decay_watch.length && !t.overdue;

  return (
    <HudCard className="border-primary/30">
      <div className="flex items-center gap-2 mb-2">
        <Sunrise size={14} className="text-primary" />
        <span className="text-xs font-mono uppercase tracking-widest text-primary">Today</span>
        {t.streak > 0 && <span className="inline-flex items-center gap-1 text-[11px] font-mono text-amber-400"><Flame size={11} />{t.streak}-day streak</span>}
        <Link to="/quests" className="ml-auto text-[11px] font-mono text-muted-foreground hover:text-foreground">All quests</Link>
      </div>
      <p className="text-sm font-body text-foreground mb-3">{t.next}</p>
      <DigestingBanner className="mb-3" />
      {!empty && (
        <div className="grid gap-3 sm:grid-cols-2">
          {t.commitments.length > 0 && (
            <Section title="Commitments">{t.commitments.slice(0, 4).map((c) => <Row key={c.id} text={c.title} tail={c.hours_left < 0 ? "past due" : `in ${left(c.hours_left)}`} warn={c.hours_left < 0} />)}</Section>
          )}
          {t.rituals.length > 0 && (
            <Section title="Ritual ready">{t.rituals.map((r) => <Row key={r.id} text={r.title} />)}</Section>
          )}
          {t.dailies.length > 0 && (
            <Section title="System quests">{t.dailies.map((d) => <Row key={d.id} text={d.title} tail={`${left(d.hours_left)} left`} />)}</Section>
          )}
          {(t.due_soon.length > 0 || t.overdue > 0) && (
            <Section title="Due">
              {t.overdue > 0 && <Row text={`${t.overdue} past deadline`} tail="overdue" warn />}
              {t.due_soon.slice(0, 4).map((d) => <Row key={d.id} text={d.title} tail={`in ${left(d.hours_left)}`} />)}
            </Section>
          )}
          {t.decay_watch.length > 0 && (
            <Section title="Decay watch">{t.decay_watch.slice(0, 3).map((d) => <Row key={d.name} text={`${d.name} · ${d.proficiency}%`} tail={d.days_until_decay === 0 ? "decaying" : `${d.days_until_decay}d`} warn={d.days_until_decay <= 2} />)}</Section>
          )}
        </div>
      )}
      {t.neglected_count > 0 && (
        <Link to="/skills" className="mt-3 block text-[11px] font-mono text-muted-foreground hover:text-foreground">
          {t.neglected_count} neglected skills, such as {t.neglected_top.join(", ")}. Tap to train.
        </Link>
      )}
    </HudCard>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return <div><div className="text-[11px] font-mono uppercase tracking-wide text-muted-foreground mb-1">{title}</div><div className="space-y-1">{children}</div></div>;
}
function Row({ text, tail, warn }: { text: string; tail?: string; warn?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-2 text-xs font-mono">
      <span className="truncate text-foreground">{text}</span>
      {tail && <span className={`shrink-0 ${warn ? "text-amber-400" : "text-muted-foreground"}`}>{tail}</span>}
    </div>
  );
}
