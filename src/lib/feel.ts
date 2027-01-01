// Reward moments: a short synthesised chime, a phone vibration, and the event the reward overlay listens for.
export interface Reward { title: string; xp: number; essence: number; level: number; levelUp: boolean; rankUp: string | null }

const MUTE = "vantara.mute";
export const isMuted = () => { try { return localStorage.getItem(MUTE) === "1"; } catch { return false; } };
export const setMuted = (m: boolean) => { try { localStorage.setItem(MUTE, m ? "1" : "0"); } catch { /* private mode */ } };

let ctx: AudioContext | null = null;
export function feel(kind: "done" | "level") {
  if (isMuted()) return;
  try { navigator.vibrate?.(kind === "level" ? [60, 60, 60, 60, 160] : 40); } catch { /* not a phone */ }
  try {
    ctx ??= new AudioContext();
    void ctx.resume();
    const notes = kind === "level" ? [392, 523, 659, 784, 1047] : [660, 880];
    notes.forEach((hz, i) => {
      const at = ctx!.currentTime + i * 0.09;
      const osc = ctx!.createOscillator();
      const vol = ctx!.createGain();
      osc.type = "triangle";
      osc.frequency.value = hz;
      vol.gain.setValueAtTime(0.0001, at);
      vol.gain.exponentialRampToValueAtTime(0.12, at + 0.02);
      vol.gain.exponentialRampToValueAtTime(0.0001, at + 0.28);
      osc.connect(vol).connect(ctx!.destination);
      osc.start(at);
      osc.stop(at + 0.3);
    });
  } catch { /* sound is a bonus */ }
}

export const REWARD_EVENT = "vantara:reward";
export const announce = (reward: Reward) => window.dispatchEvent(new CustomEvent<Reward>(REWARD_EVENT, { detail: reward }));
