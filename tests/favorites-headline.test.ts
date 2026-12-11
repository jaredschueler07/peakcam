// /favorites gives each saved resort's card the Snow Score the home page gives
// it: the page loads the light score index on the server and the client
// component hands every card its own entry.
//
// The card itself is tested with the home page. Here it is replaced by one
// that records its props, and the favorites hook (which reads the session in
// an effect a static render never runs) by a signed-in user with two saved
// resorts.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { ReactElement } from "react";
import { headlineRating, type HeadlineScoreInput } from "../lib/headline-rating";
import type { ResortScoreRow, ResortWithData } from "../lib/types";
import { loadRoute, replaceModule } from "./helpers/load-route";
import { renderWithRouter } from "./helpers/render-with-router";

interface CardProps {
  resort: ResortWithData;
  score?: HeadlineScoreInput | null;
  favorited?: boolean;
}

const cards: CardProps[] = [];
const reads: { scores: () => Promise<Record<string, ResortScoreRow>> } = { scores: async () => ({}) };
const resort = (slug: string) => ({ id: `id-${slug}`, slug, name: slug, state: "UT", lat: 40.6, cond_rating: "fair", cams: [], snow_report: null }) as unknown as ResortWithData;
const SAVED = new Set(["id-snowbird", "id-brian-head"]);

replaceModule("./lib/supabase.ts", {
  getAllResorts: async () => [resort("alta"), resort("brian-head"), resort("snowbird")],
  getLatestScoresIndex: () => reads.scores(),
});
replaceModule("./lib/useFavorites.ts", {
  useFavorites: () => ({ user: { id: "u1" }, loaded: true, favorites: SAVED, isFavorite: (id: string) => SAVED.has(id), toggle: async () => ({}) }),
});
replaceModule("./components/browse/SummitResortCard.tsx", {
  SummitResortCard: (props: CardProps) => {
    cards.push(props);
    return null;
  },
});
const FavoritesRoute = loadRoute<Record<string, never>>("app/favorites/page.tsx");

/** A stored score row, with its components, as the index read returns it. */
const stored = (slug: string, score: number, rating: string) =>
  ({ resort_id: `id-${slug}`, date: "2026-12-09", score, rating, components: { operatingStatus: { points: 10, max: 10, basis: "open (operator feed)", source: "operator" } }, scored_by: "algorithmic" }) as unknown as ResortScoreRow;

async function favoriteCards(scores: () => Promise<Record<string, ResortScoreRow>>): Promise<CardProps[]> {
  cards.length = 0;
  reads.scores = scores;
  renderWithRouter((await FavoritesRoute({})) as ReactElement);
  return [...cards];
}

test("each favourite's card gets its own light score", async () => {
  const rendered = await favoriteCards(async () => ({ "id-snowbird": stored("snowbird", 81, "great"), "id-alta": stored("alta", 72, "good") }));
  // Saved resorts only, each with its own entry; Brian Head has none.
  assert.deepEqual(
    rendered.map((card) => [card.resort.slug, card.score, card.favorited]),
    [
      ["brian-head", undefined, true],
      // Light: the stored row's components never reach the browser.
      ["snowbird", { date: "2026-12-09", score: 81, rating: "great" }, true],
    ],
  );
  assert.deepEqual(
    rendered.map((card) => headlineRating(card.resort, card.score)?.kind),
    ["conditions", "score"],
  );
});

test("an unreadable score index leaves the cards on the conditions rating, not the page on an error", async (t) => {
  const logged = t.mock.method(console, "error", () => {});
  const rendered = await favoriteCards(async () => {
    throw new Error("fetch failed");
  });
  assert.deepEqual(rendered.map((card) => [card.resort.slug, card.score]), [["brian-head", undefined], ["snowbird", undefined]]);
  assert.equal(logged.mock.callCount(), 1);
});
