// The moment after a quest: a small card for XP, a full screen for a level. Rank ups have their own ceremony.
import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { REWARD_EVENT, feel, type Reward } from "@/lib/feel";

export default function RewardLayer() {
  const [reward, setReward] = useState<Reward | null>(null);

  useEffect(() => {
    let timer = 0;
    const show = (e: Event) => {
      const r = (e as CustomEvent<Reward>).detail;
      setReward(r);
      feel(r.levelUp ? "level" : "done");
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setReward(null), r.levelUp ? 4500 : 2600);
    };
    window.addEventListener(REWARD_EVENT, show);
    return () => { window.removeEventListener(REWARD_EVENT, show); window.clearTimeout(timer); };
  }, []);

  return (
    <AnimatePresence>
      {reward && (
        <motion.button
          type="button" onClick={() => setReward(null)} aria-live="polite"
          initial={{ opacity: 0, scale: 0.7, y: 30 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, y: -30 }}
          transition={{ type: "spring", stiffness: 260, damping: 18 }}
          className={reward.levelUp
            ? "fixed inset-0 z-[90] flex flex-col items-center justify-center bg-black/85 px-6 text-center"
            : "fixed inset-x-0 mx-auto bottom-24 z-[90] w-[min(90vw,22rem)] rounded-xl border border-primary/50 bg-background/95 px-5 py-4 text-center shadow-2xl"}
        >
          {reward.levelUp && <span className="text-xs font-mono uppercase tracking-[0.4em] text-muted-foreground">Level up</span>}
          {reward.levelUp && <span className="mt-2 text-8xl font-bold font-mono text-primary" style={{ textShadow: "0 0 48px currentColor" }}>{reward.level}</span>}
          <span className="block text-2xl font-bold font-mono text-primary">+{reward.xp} XP</span>
          <span className="block text-xs font-mono text-foreground mt-1 truncate max-w-full">{reward.title}</span>
          <span className="block text-[11px] font-mono text-muted-foreground mt-1">+{reward.essence} essence for your city</span>
        </motion.button>
      )}
    </AnimatePresence>
  );
}
