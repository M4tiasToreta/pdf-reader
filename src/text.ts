// Pure helpers for page numbers and search. No DOM, so they can be tested directly.

export interface TextItem { str: string; hasEOL: boolean }

/** A page's text, and where each PDF.js text item starts in it. */
export interface PageText { text: string; starts: number[] }

export function pageText(items: TextItem[]): PageText {
  let text = "";
  const starts: number[] = [];
  for (const item of items) {
    starts.push(text.length);
    text += item.str;
    if (item.hasEOL) text += "\n";
  }
  return { text, starts };
}

/** Text simplified for matching, with each character's origin. */
export interface Folded { text: string; from: number[]; to: number[] }

/**
 * Ignores case, accents, ligatures and line breaks, and rejoins words
 * hyphenated across lines, so "definicao" finds "Defini-⏎ção".
 */
export function fold(source: string): Folded {
  let text = "";
  const from: number[] = [];
  const to: number[] = [];
  for (let i = 0; i < source.length; ) {
    const char = String.fromCodePoint(source.codePointAt(i)!);
    const next = i + char.length;
    if (char === "-" && /^\n\p{Ll}/u.test(source.slice(next, next + 3))) {
      i = next + 1;
      continue;
    }
    let out = char.normalize("NFKD").replace(/[\p{M}\u00ad]/gu, "").toLowerCase();
    if (/^\s+$/.test(out)) out = text.endsWith(" ") ? "" : " ";
    for (let k = 0; k < out.length; k++) {
      from.push(i);
      to.push(next);
    }
    text += out;
    i = next;
  }
  return { text, from, to };
}

export interface Match { start: number; end: number }

/** Matches as offsets into the original, unfolded text. */
export function findMatches(page: Folded, query: string): Match[] {
  const needle = fold(query).text.trim();
  const found: Match[] = [];
  if (!needle) return found;
  for (let at = page.text.indexOf(needle); at >= 0; at = page.text.indexOf(needle, at + needle.length)) {
    found.push({ start: page.from[at], end: page.to[at + needle.length - 1] });
  }
  return found;
}

/** Never 100 until every page is read, nor 0 once one is. */
export function percentRead(read: number, count: number): number {
  if (!count || !read) return 0;
  return read >= count ? 100 : Math.min(99, Math.max(1, Math.round((read / count) * 100)));
}

interface Progress { readCount: number; pageCount: number; lastOpenedAt: number | null; inWidget: boolean }

/**
 * The books on the desktop widget: at most three, furthest along first. They
 * come from the ones picked for it or, if none were, from those being read.
 */
export function widgetBooks<T extends Progress>(books: T[]): T[] {
  const share = (b: T) => (b.pageCount ? b.readCount / b.pageCount : 0);
  const picked = books.filter((b) => b.inWidget);
  const from = picked.length ? picked : books.filter((b) => b.lastOpenedAt && share(b) < 1);
  return from.toSorted((a, b) => share(b) - share(a) || (b.lastOpenedAt ?? 0) - (a.lastOpenedAt ?? 0)).slice(0, 3);
}

/** A word on a page: its position in the page's text, and the word itself. */
export interface Word extends Match { word: string }

/** Everything between spaces counts as a word, punctuation included. */
export function wordsIn(text: string): Word[] {
  return [...text.matchAll(/\S+/g)].map((m) => ({ start: m.index, end: m.index + m[0].length, word: m[0] }));
}

/**
 * Where a saved word is now. Normally exactly where it was; if a PDF.js update
 * reads the page slightly differently, the nearest identical word.
 */
export function locateWord(saved: Word, words: Word[]): Word | null {
  let best: Word | null = null;
  for (const w of words) {
    if (w.word === saved.word && (!best || Math.abs(w.start - saved.start) < Math.abs(best.start - saved.start))) best = w;
  }
  return best;
}

/** Joins neighbouring words, so the line under a phrase has no gaps. Expects them in order. */
export function joinWords(words: Match[], text: string): Match[] {
  const runs: Match[] = [];
  for (const { start, end } of words) {
    const last = runs.at(-1);
    if (last && !text.slice(last.end, start).trim()) last.end = end;
    else runs.push({ start, end });
  }
  return runs;
}

/** The pages shown together. In two-page view the cover stands alone, as in a printed book. */
export function spread(page: number, twoPage: boolean, count: number): number[] {
  const p = Math.min(Math.max(1, page), Math.max(1, count));
  if (!twoPage || p === 1) return [p];
  const left = p % 2 === 0 ? p : p - 1;
  return left + 1 <= count ? [left, left + 1] : [left];
}

/**
 * The last page of each contents entry, given in reading order. A chapter runs
 * until the next entry at its own level or above, so it includes its sections.
 */
export function sectionEnds(entries: { page: number; depth: number }[], count: number): number[] {
  return entries.map(({ page, depth }, i) => {
    const next = entries.slice(i + 1).find((e) => e.depth <= depth);
    return Math.max(page, next ? next.page - 1 : count);
  });
}

/**
 * Turns what was typed into a page. The number printed in the book wins over
 * the position in the file, since that is what citations and indexes use.
 */
export function parsePage(input: string, labels: string[] | null, count: number): number | null {
  const typed = input.trim().toLowerCase();
  if (!typed) return null;
  const label = labels?.findIndex((l) => l.toLowerCase() === typed) ?? -1;
  if (label >= 0) return label + 1;
  const n = /^\d+$/.test(typed) ? Number(typed) : NaN;
  return n >= 1 && n <= count ? n : null;
}
