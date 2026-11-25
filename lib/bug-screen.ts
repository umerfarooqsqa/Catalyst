/**
 * Screens (migration 0079): the app screen a bug happens on, per project.
 *
 * - nameKey: the same rule as screens.name_key in SQL and aktrade's dev_knowledge._norm
 *   (lowercase, every run of non-word characters becomes one space), so names from the
 *   runner's screen maps, phone captures and people land on the same screen.
 * - suggestScreen: a best guess from a bug's text; a tie gives nothing (no guess beats a wrong one).
 * - matchCapture: the screen a phone capture ("Capture where it happens") was taken on.
 */

export type ScreenOption = {
  id: string;
  name: string;
  name_key: string;
  keywords: string[];
  match_ids: string[];
  reference_path: string | null;
  description: string | null;
  sort_order: number;
};

/** The columns a screen list needs (select string for supabase). */
export const SCREEN_SELECT = "id, name, name_key, keywords, match_ids, reference_path, description, sort_order";

export function nameKey(name: string): string {
  return name.toLowerCase().replace(/[^\p{L}\p{N}_]+/gu, " ").trim();
}

/** Screens in their set order, then by name. */
export function sortScreens<T extends { sort_order: number; name: string }>(list: T[]): T[] {
  return [...list].sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name));
}

// Words that say nothing about which screen it is.
const GENERIC = new Set([
  "screen", "screens", "tab", "tabs", "page", "pages", "detail", "details", "view", "list", "lists",
  "dialog", "popup", "sheet", "section", "the", "and", "of", "a", "an", "in", "on", "to", "for", "with",
]);

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Does the (already key-normalised) text contain this phrase as whole words? */
function has(text: string, phrase: string): boolean {
  const p = nameKey(phrase);
  if (!p) return false;
  return new RegExp(`(^| )${escape(p)}($| )`, "u").test(text);
}

/** The phrases a screen is recognised by, each with its weight. */
function cues(s: Pick<ScreenOption, "name" | "keywords">): { phrase: string; weight: number }[] {
  const out = new Map<string, number>();
  const add = (phrase: string, weight: number) => {
    const p = nameKey(phrase);
    if (!p || (!p.includes(" ") && (GENERIC.has(p) || p.length < 3))) return;
    out.set(p, Math.max(out.get(p) ?? 0, weight));
  };
  add(s.name, 3); // the whole name
  for (const part of s.name.split(/\s+[-–—/|>:]\s+|\s*[()]\s*/)) add(part, 2); // "Symbol detail - Market Depth" -> "market depth"
  for (const w of nameKey(s.name).split(" ")) add(w, 1);
  for (const k of s.keywords ?? []) add(k, nameKey(k).includes(" ") ? 2 : 1);
  return [...out.entries()].map(([phrase, weight]) => ({ phrase, weight }));
}

/** Best-guess screen for a bug's text (title, description, steps), or null. */
export function suggestScreen<T extends Pick<ScreenOption, "id" | "name" | "keywords">>(
  text: string,
  screens: T[],
): { screen: T; matched: string[] } | null {
  const haystack = nameKey(text);
  if (!haystack) return null;
  let best = 0;
  let top: { screen: T; matched: string[] }[] = [];
  for (const s of screens) {
    const matched: string[] = [];
    let score = 0;
    for (const c of cues(s)) {
      if (has(haystack, c.phrase)) {
        score += c.weight;
        matched.push(c.phrase);
      }
    }
    // every meaningful word of the name is there: the more specific the name, the bigger the
    // bonus, so "Dashboard candle chart" beats "Dashboard" and "Watchlist tab" beats
    // "Watchlist market lists" when the text says only "watchlist"
    const words = nameKey(s.name).split(" ").filter((w) => w.length >= 3 && !GENERIC.has(w));
    if (words.length && words.every((w) => has(haystack, w))) score += 2 * words.length;
    if (score > best) {
      best = score;
      top = [{ screen: s, matched }];
    } else if (score === best && score > 0) {
      top.push({ screen: s, matched });
    }
  }
  return best > 0 && top.length === 1 ? top[0] : null;
}

/** What the phone helper reports about the screen it captured (aktrade utils/bug_context.py). */
export type CaptureContext = {
  screen?: string | null;
  activity?: string | null;
};

/**
 * The screen a capture was taken on: its screen name equals a screen's name, else its activity
 * belongs to exactly one screen. An activity several screens share (HomeActivity hosts the
 * bottom tabs) never guesses.
 */
export function matchCapture<T extends Pick<ScreenOption, "name_key" | "match_ids">>(
  ctx: CaptureContext | null | undefined,
  screens: T[],
): T | null {
  if (!ctx) return null;
  const key = ctx.screen ? nameKey(ctx.screen) : "";
  if (key) {
    const byName = screens.find((s) => s.name_key === key);
    if (byName) return byName;
  }
  const ids = [ctx.activity, ctx.screen].filter((v): v is string => !!v).map((v) => v.trim().toLowerCase());
  for (const id of ids) {
    const owners = screens.filter((s) => (s.match_ids ?? []).some((m) => m.trim().toLowerCase() === id));
    if (owners.length === 1) return owners[0];
    if (owners.length > 1) return null;
  }
  return null;
}
