/**
 * Song form planner.
 *
 * Lays out a recording plan the way records are actually built: in bars on the
 * beat's own tempo grid, with genre-typical section lengths (16-bar verses, 8-bar
 * hooks, 4-bar pre-choruses...), fitted to how long the beat really is. When the
 * beat audio is available, its per-bar energy is used to find where the intro
 * really ends, where the outro starts, and where the hooks lift.
 *
 * Every section is at least MIN_SECTION_MS long (and at least a few bars), so a
 * Booth/Console recording window can never be a few seconds.
 */

export type FormSectionType = "intro" | "verse" | "pre_chorus" | "chorus" | "bridge" | "outro";
export type GenreFamily = "hiphop" | "afro" | "rnb_pop";

export interface FormSection {
  type: FormSectionType;
  label: string;
  role: string;
  energy: "low" | "medium" | "high";
  start_ms: number;
  end_ms: number;
  start_bar: number;
  bars: number;
  order_index: number;
}

export interface SongForm {
  sections: FormSection[];
  bpm: number;
  barMs: number;
  totalBars: number;
  family: GenreFamily;
  listened: boolean;
  notes: string[];
}

/** No recording window shorter than this (unless the whole beat is shorter). */
export const MIN_SECTION_MS = 10_000;

interface Slot {
  type: FormSectionType;
  label: string;
  role: string;
  energy: "low" | "medium" | "high";
  bars: number;
  minBars: number;
  /** Higher = more essential; lowest is dropped first when the beat is short. */
  keep: number;
}

export function genreFamily(genre?: string | null): GenreFamily {
  const g = (genre || "").toLowerCase();
  if (/(hip|rap|trap|drill|grime|boom ?bap)/.test(g)) return "hiphop";
  if (/(afro|amapiano|highlife|dancehall|reggae|naija|alte|street|fuji)/.test(g)) return "afro";
  return "rnb_pop";
}

/** Fold detected half/double time into a musical range. */
export function normalizeBpm(bpm?: number | null): number {
  let b = Number(bpm);
  if (!Number.isFinite(b) || b <= 0) b = 90;
  while (b < 60) b *= 2;
  while (b > 200) b /= 2;
  return b;
}

export function barMsFor(bpm: number, beatsPerBar = 4): number {
  return (60_000 / bpm) * beatsPerBar;
}

/** Fewest bars (whole 4-bar phrases) that last MIN_SECTION_MS. */
export function minBarsFor(barMs: number): number {
  const n = Math.ceil(MIN_SECTION_MS / barMs);
  return Math.max(4, Math.ceil(n / 4) * 4);
}

/** RMS energy per bar of a mono signal. */
export function energyByBar(mono: Float32Array, sampleRate: number, barMs: number): number[] {
  const barLen = Math.max(1, Math.round((barMs / 1000) * sampleRate));
  const out: number[] = [];
  for (let a = 0; a + barLen * 0.5 <= mono.length; a += barLen) {
    const b = Math.min(mono.length, a + barLen);
    let s = 0;
    for (let i = a; i < b; i++) {
      const v = mono[i] || 0;
      s += v * v;
    }
    out.push(Math.sqrt(s / Math.max(1, b - a)));
  }
  return out;
}

function form(family: GenreFamily, bpm: number, genre: string): Slot[] {
  if (family === "hiphop") {
    return [
      { type: "intro", label: "Intro", role: "Let the beat breathe; ad-libs or a tag", energy: "low", bars: 4, minBars: 2, keep: 1 },
      { type: "verse", label: "Verse 1", role: "16 bars: set the scene", energy: "medium", bars: 16, minBars: 8, keep: 8 },
      { type: "chorus", label: "Hook", role: "8 bars: the line everyone repeats", energy: "high", bars: 8, minBars: 4, keep: 10 },
      { type: "verse", label: "Verse 2", role: "16 bars: switch the flow, raise the stakes", energy: "medium", bars: 16, minBars: 8, keep: 5 },
      { type: "chorus", label: "Hook", role: "Hook again", energy: "high", bars: 8, minBars: 4, keep: 6 },
      { type: "outro", label: "Outro", role: "Ride the beat out", energy: "low", bars: 4, minBars: 2, keep: 2 },
    ];
  }
  if (family === "afro") {
    const amapiano = genre.includes("amapiano");
    return [
      { type: "intro", label: "Intro", role: "Set the groove", energy: "low", bars: amapiano ? 8 : 4, minBars: 2, keep: 1 },
      { type: "verse", label: "Verse 1", role: "Tell the story over the groove", energy: "medium", bars: 16, minBars: 8, keep: 8 },
      { type: "chorus", label: "Chorus", role: "8 bars: the hook", energy: "high", bars: 8, minBars: 4, keep: 10 },
      { type: "verse", label: "Verse 2", role: "Continue the story", energy: "medium", bars: 16, minBars: 8, keep: 5 },
      { type: "chorus", label: "Chorus", role: "Hook again", energy: "high", bars: 8, minBars: 4, keep: 6 },
      { type: "bridge", label: "Bridge", role: "Breakdown: call-and-response or a new chant", energy: "medium", bars: 8, minBars: 4, keep: 3 },
      { type: "chorus", label: "Final Chorus", role: "Hook out", energy: "high", bars: 8, minBars: 4, keep: 4 },
      { type: "outro", label: "Outro", role: "Let the groove play out", energy: "low", bars: amapiano ? 8 : 4, minBars: 2, keep: 2 },
    ];
  }
  // R&B / pop: slower songs use 8-bar verses, faster ones 16.
  const verse = bpm >= 100 ? 16 : 8;
  return [
    { type: "intro", label: "Intro", role: "Set the mood", energy: "low", bars: 4, minBars: 2, keep: 1 },
    { type: "verse", label: "Verse 1", role: "Tell your story; keep it relaxed", energy: "medium", bars: verse, minBars: 8, keep: 8 },
    { type: "pre_chorus", label: "Pre-Chorus", role: "Build into the hook", energy: "medium", bars: 4, minBars: 4, keep: 4 },
    { type: "chorus", label: "Chorus", role: "Your strongest melody", energy: "high", bars: 8, minBars: 4, keep: 10 },
    { type: "verse", label: "Verse 2", role: "Second verse", energy: "medium", bars: verse, minBars: 8, keep: 6 },
    { type: "pre_chorus", label: "Pre-Chorus", role: "Build again", energy: "medium", bars: 4, minBars: 4, keep: 3 },
    { type: "chorus", label: "Chorus", role: "Hook again", energy: "high", bars: 8, minBars: 4, keep: 7 },
    { type: "bridge", label: "Bridge", role: "Something different", energy: "medium", bars: 8, minBars: 4, keep: 2.5 },
    { type: "chorus", label: "Final Chorus", role: "Big finish", energy: "high", bars: 8, minBars: 4, keep: 5 },
    { type: "outro", label: "Outro", role: "Soft landing", energy: "low", bars: 4, minBars: 2, keep: 2 },
  ];
}

const sum = (s: Slot[]) => s.reduce((n, x) => n + x.bars, 0);
const mean = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);

function median(a: number[]): number {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** Leading / trailing low-energy bars (intro/outro the producer built into the beat). */
function quietRun(energy: number[], fromEnd: boolean): number {
  if (energy.length < 8) return 0;
  const ref = median(energy);
  if (ref <= 0) return 0;
  const seq = fromEnd ? [...energy].reverse() : energy;
  let n = 0;
  while (n < seq.length && seq[n]! < ref * 0.6) n++;
  if (n < 2) return 0;
  // Round to the phrase grid producers use (2, 4, 8, 12, 16).
  const grid = [2, 4, 8, 12, 16];
  return grid.reduce((best, g) => (Math.abs(g - n) < Math.abs(best - n) ? g : best), grid[0]!);
}

export function planSongForm(input: {
  genre?: string | null;
  bpm?: number | null;
  durationMs: number;
  /** RMS per bar from the beat audio, aligned to bar 0 = start of the file. */
  barEnergy?: number[] | null;
}): SongForm {
  const genre = (input.genre || "").toLowerCase();
  const family = genreFamily(genre);
  const bpm = normalizeBpm(input.bpm);
  const barMs = barMsFor(bpm);
  const durationMs = Math.max(1000, Math.round(input.durationMs));
  const totalBars = Math.max(1, Math.floor(durationMs / barMs + 0.25));
  const minBars = minBarsFor(barMs);
  const energy = input.barEnergy && input.barEnergy.length >= 4 ? input.barEnergy : null;
  const notes: string[] = [];

  // Whole beat too short for more than one section: one hook over the whole thing.
  if (durationMs < 40_000 || totalBars < Math.max(12, minBars * 2)) {
    notes.push(
      `Beat is ${Math.round(durationMs / 1000)}s (${totalBars} bars at ${Math.round(bpm)} BPM): long enough for one hook, not a full song.`
    );
    const hookLabel = family === "hiphop" ? "Hook" : "Chorus";
    return {
      sections: [
        { type: "chorus", label: hookLabel, role: "The beat is a short loop: record your hook over all of it", energy: "high", start_ms: 0, end_ms: durationMs, start_bar: 0, bars: totalBars, order_index: 0 },
      ],
      bpm, barMs, totalBars, family, listened: Boolean(energy), notes,
    };
  }

  let slots = form(family, bpm, genre).map((s) => ({
    ...s,
    // Every vocal window must be long enough to actually perform in.
    bars: Math.max(s.bars, minBars),
    minBars: Math.max(s.minBars, minBars),
  }));

  // Listen: use the intro/outro the beat actually has.
  if (energy) {
    const introBars = quietRun(energy, false);
    const outroBars = quietRun(energy, true);
    const intro = slots.find((s) => s.type === "intro");
    const outro = slots.find((s) => s.type === "outro");
    if (intro) {
      if (introBars === 0) slots = slots.filter((s) => s !== intro);
      else intro.bars = Math.max(introBars, minBars);
    }
    if (outro) {
      if (outroBars === 0) slots = slots.filter((s) => s !== outro);
      else outro.bars = Math.max(outroBars, minBars);
    }
    notes.push(`Listened to the beat: intro ${introBars} bars, outro ${outroBars} bars at ${Math.round(bpm)} BPM.`);
  }

  // Too long for the beat: drop the least essential sections first, then tighten.
  while (sum(slots) > totalBars && slots.length > 2) {
    let drop = -1;
    slots.forEach((s, i) => {
      if (s.keep < 8 && (drop < 0 || s.keep < slots[drop]!.keep)) drop = i;
    });
    if (drop < 0) break;
    slots.splice(drop, 1);
  }
  for (const s of slots) {
    if (sum(slots) <= totalBars) break;
    if (s.type === "verse" || s.type === "chorus") s.bars = Math.max(s.minBars, s.bars - Math.min(s.bars - s.minBars, sum(slots) - totalBars));
  }
  while (sum(slots) > totalBars && slots.length > 1) {
    // Keep the hook; drop whatever else is least essential.
    let drop = -1;
    slots.forEach((s, i) => {
      if (s.type !== "chorus" && (drop < 0 || s.keep < slots[drop]!.keep)) drop = i;
    });
    if (drop < 0) break;
    slots.splice(drop, 1);
  }

  // Two hooks back to back read as a mistake on a short beat: keep the first.
  for (let i = slots.length - 1; i > 0; i--) {
    if (slots[i]!.type === "chorus" && slots[i - 1]!.type === "chorus") slots.splice(i, 1);
  }

  // Longer than the form: add more verse/hook cycles, like a real long record.
  const verseTpl = slots.find((s) => s.type === "verse");
  const hookTpl = slots.find((s) => s.type === "chorus");
  let verseCount = slots.filter((s) => s.type === "verse").length;
  while (verseTpl && hookTpl && totalBars - sum(slots) >= verseTpl.bars + hookTpl.bars && verseCount < 4) {
    verseCount += 1;
    const at = slots.findIndex((s) => s.type === "outro");
    const ins: Slot[] = [
      { ...verseTpl, label: `Verse ${verseCount}`, role: "Another verse: new angle, same story", keep: 4 },
      { ...hookTpl, label: hookTpl.label.replace(/^Final /, ""), role: "Hook again", keep: 4 },
    ];
    slots.splice(at < 0 ? slots.length : at, 0, ...ins);
  }
  // Still a long tail: one more hook to ride out on, before the outro.
  if (hookTpl && totalBars - sum(slots) >= hookTpl.bars + minBars) {
    const at = slots.findIndex((s) => s.type === "outro");
    const prev = slots[(at < 0 ? slots.length : at) - 1];
    if (prev && prev.type !== "chorus") {
      slots.splice(at < 0 ? slots.length : at, 0, { ...hookTpl, label: hookTpl.label.replace(/^Final /, ""), role: "Hook out", keep: 3 });
    } else if (prev) {
      prev.bars += hookTpl.bars;
    }
  }
  // Make the last hook the final one.
  const hooks = slots.filter((s) => s.type === "chorus");
  hooks.forEach((h) => { if (h.label === "Final Chorus") h.label = "Chorus"; });
  if (hooks.length > 1 && family !== "hiphop") hooks[hooks.length - 1]!.label = "Final Chorus";

  // Layout on the bar grid; when we heard the beat, start each hook where it lifts.
  const out: FormSection[] = [];
  let cursor = 0;
  for (let i = 0; i < slots.length; i++) {
    const s = slots[i]!;
    let start = cursor;
    if (energy && s.type === "chorus" && out.length > 0) {
      const prev = out[out.length - 1]!;
      const lift = (b: number) => mean(energy.slice(b, b + 4)) - mean(energy.slice(Math.max(0, b - 4), b));
      let best = 0;
      let bestScore = lift(start);
      for (const d of [-4, -2, 2, 4]) {
        const b = start + d;
        if (prev.bars + d < Math.max(minBars, 4) || b + s.bars > totalBars) continue;
        const sc = lift(b);
        if (sc > bestScore + median(energy) * 0.08) { best = d; bestScore = sc; }
      }
      if (best !== 0) {
        prev.bars += best;
        start += best;
      }
    }
    out.push({
      type: s.type, label: s.label, role: s.role, energy: s.energy,
      start_ms: 0, end_ms: 0, start_bar: start, bars: s.bars, order_index: i,
    });
    cursor = start + s.bars;
  }

  // Leftover bars: extend the outro (or add one); never leave a stub.
  const used = cursor;
  const left = totalBars - used;
  const last = out[out.length - 1]!;
  if (left > 0) {
    if (last.type === "outro" || left < minBars) last.bars += left;
    else out.push({ type: "outro", label: "Outro", role: "Let the beat play out", energy: "low", start_ms: 0, end_ms: 0, start_bar: used, bars: left, order_index: out.length });
  }

  // Re-chain bars after nudges and convert to ms; the last section ends with the beat.
  let bar = 0;
  for (let i = 0; i < out.length; i++) {
    const s = out[i]!;
    s.start_bar = bar;
    s.start_ms = Math.round(bar * barMs);
    bar += s.bars;
    s.end_ms = i === out.length - 1 ? durationMs : Math.round(bar * barMs);
    s.order_index = i;
  }
  // Safety net: merge anything still under the minimum into its neighbour.
  for (let i = out.length - 1; i >= 0 && out.length > 1; i--) {
    const s = out[i]!;
    if (s.end_ms - s.start_ms >= MIN_SECTION_MS) continue;
    if (i > 0) {
      const p = out[i - 1]!;
      p.end_ms = s.end_ms; p.bars += s.bars;
    } else {
      const n = out[1]!;
      n.start_ms = s.start_ms; n.start_bar = s.start_bar; n.bars += s.bars;
    }
    out.splice(i, 1);
  }
  out.forEach((s, i) => (s.order_index = i));

  notes.push(
    `Form (${family}, ${Math.round(bpm)} BPM, ${totalBars} bars): ` +
      out.map((s) => `${s.label} ${s.bars}`).join(" / ")
  );
  return { sections: out, bpm, barMs, totalBars, family, listened: Boolean(energy), notes };
}
