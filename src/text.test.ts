import assert from "node:assert/strict";
import { test } from "node:test";
import { findMatches, fold, pageText, parsePage, sectionEnds, spread } from "./text.ts";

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
