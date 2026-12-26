import assert from "node:assert/strict";
import { test } from "node:test";
import { findMatches, fold, joinWords, locateWord, pageText, parsePage, percentRead, sectionEnds, spread, widgetBooks, wordsIn } from "./text.ts";

const find = (text: string, query: string) =>
  findMatches(fold(text), query).map((m) => text.slice(m.start, m.end));

test("search ignores case and accents", () => {
  assert.deepEqual(find("A Definição e a definicao", "DEFINICAO"), ["Definição", "definicao"]);
  assert.deepEqual(find("uma definicao", "definição"), ["definicao"]);
});

test("search handles ligatures and combining accents", () => {
  assert.deepEqual(find("the ﬁeld", "field"), ["ﬁeld"]);
  assert.deepEqual(find("cafe\u0301s", "cafés"), ["cafe\u0301s"]);
});

test("search crosses line breaks", () => {
  assert.deepEqual(find("open\nset", "open set"), ["open\nset"]);
  assert.deepEqual(find("a compu-\nter runs", "computer"), ["compu-\nter"]);
  assert.deepEqual(find("pages 3-4", "3-4"), ["3-4"]);
});

test("search finds nothing for blank queries", () => {
  assert.deepEqual(find("abc", "  "), []);
});

test("page text records where each item starts", () => {
  const page = pageText([{ str: "ab", hasEOL: false }, { str: "", hasEOL: true }, { str: "cd", hasEOL: false }]);
  assert.deepEqual(page, { text: "ab\ncd", starts: [0, 2, 3] });
});

test("words are split at spaces and line breaks", () => {
  assert.deepEqual(wordsIn("Seja C,\n fechado").map((w) => w.word), ["Seja", "C,", "fechado"]);
  assert.deepEqual(wordsIn("ab cd")[1], { start: 3, end: 5, word: "cd" });
});

test("a saved word is found again if the text shifts", () => {
  const words = wordsIn("x a cover of a cover");
  assert.equal(locateWord({ start: 4, end: 9, word: "cover" }, words)?.start, 4);
  assert.equal(locateWord({ start: 13, end: 18, word: "cover" }, words)?.start, 15);
  assert.equal(locateWord({ start: 0, end: 4, word: "gone" }, words), null);
});

test("neighbouring words share one line", () => {
  const text = "um dois\ntrês quatro";
  const [a, b, c, d] = wordsIn(text);
  assert.deepEqual(joinWords([a, b, c], text), [{ start: 0, end: 12 }]);
  assert.deepEqual(joinWords([a, d], text), [{ start: a.start, end: a.end }, { start: d.start, end: d.end }]);
});

test("percentage is honest at both ends", () => {
  assert.deepEqual([percentRead(0, 900), percentRead(1, 900), percentRead(899, 900), percentRead(900, 900), percentRead(0, 0)], [0, 1, 99, 100, 0]);
});

test("the widget shows the three books furthest along", () => {
  const book = (id: number, readCount: number, inWidget = false, lastOpenedAt: number | null = id) => ({ id, readCount, pageCount: 100, inWidget, lastOpenedAt });
  const ids = (...books: ReturnType<typeof book>[]) => widgetBooks(books).map((b) => b.id);
  assert.deepEqual(ids(book(1, 10), book(2, 50), book(3, 30), book(4, 70)), [4, 2, 3]);
  // Finished and never opened books aren't being read.
  assert.deepEqual(ids(book(1, 100), book(2, 5), book(3, 0, false, null)), [2]);
  assert.deepEqual(ids(book(1, 0), book(2, 0)), [2, 1]);
  // A choice wins, whatever state the books are in.
  assert.deepEqual(ids(book(1, 90), book(2, 5, true), book(3, 100, true)), [3, 2]);
  assert.deepEqual(ids(book(1, 1, true), book(2, 2, true), book(3, 3, true), book(4, 4, true)), [4, 3, 2]);
});

test("two-page view keeps the cover alone and pairs the rest", () => {
  assert.deepEqual(spread(1, true, 6), [1]);
  assert.deepEqual(spread(2, true, 6), [2, 3]);
  assert.deepEqual(spread(3, true, 6), [2, 3]);
  assert.deepEqual(spread(6, true, 6), [6]);
  assert.deepEqual(spread(3, false, 6), [3]);
  assert.deepEqual(spread(99, false, 6), [6]);
});

test("a chapter covers its sections and ends where the next one starts", () => {
  const entries = [{ page: 1, depth: 0 }, { page: 3, depth: 1 }, { page: 5, depth: 1 }, { page: 9, depth: 0 }, { page: 9, depth: 0 }];
  assert.deepEqual(sectionEnds(entries, 12), [8, 4, 8, 9, 12]);
});

test("printed page numbers win over file positions", () => {
  const labels = ["i", "ii", "1", "2", "3"];
  assert.equal(parsePage("2", labels, 5), 4);
  assert.equal(parsePage("II", labels, 5), 2);
  assert.equal(parsePage("5", labels, 5), 5);
  assert.equal(parsePage("5", null, 5), 5);
  assert.equal(parsePage("6", null, 5), null);
  assert.equal(parsePage("x", labels, 5), null);
});
