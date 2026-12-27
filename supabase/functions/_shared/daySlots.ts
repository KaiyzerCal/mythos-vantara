/** Free one-hour slots today between 7 AM and 9 PM, from busy [start, end) minutes after midnight. */
export function freeHours(busy: [number, number][], want: number, fromHour = 7, toHour = 21): number[] {
  const taken = [...busy];
  const out: number[] = [];
  for (let h = fromHour; h < toHour && out.length < want; h++) {
    const s = h * 60, e = s + 60;
    if (taken.some(([a, b]) => a < e && b > s)) continue;
    out.push(h);
    taken.push([s, e + 120]); // leave room between blocks
  }
  return out;
}
