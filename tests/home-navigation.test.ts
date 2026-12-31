import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_FILTERS, PAGE_SIZE, readBrowseFilters, readBrowsePosition, rememberBrowseFilters } from "../components/browse/browse-history";

const home = new URL("http://localhost:3118/?keep=yes#conditions");

test("an expanded grid belongs to this history entry and resets on the next filter edit", () => {
  const route = { route: ["home"], unrelated: "keep" };
  const history = {
    state: route as typeof route & { peakcamPosition?: unknown },
    replaceState(state: typeof route) { this.state = state; },
  };
  const position = { count: 72, anchor: "big-white" };
  rememberBrowseFilters(history, home, DEFAULT_FILTERS, position);
  assert.deepEqual(readBrowsePosition(history.state.peakcamPosition, 318), position);
  assert.deepEqual(readBrowsePosition(position, 64), { ...position, count: 64 });
  rememberBrowseFilters(history, home, { ...DEFAULT_FILTERS, search: "Alta" });
  assert.deepEqual(history.state, { ...route, peakcamBrowse: { ...DEFAULT_FILTERS, search: "Alta" } });
  assert.equal(readBrowsePosition({ count: Infinity }, 318).count, PAGE_SIZE);
  assert.equal(readBrowsePosition({ count: 72, anchor: "not a slug" }, 318).anchor, undefined);
});

test("a guest can revisit each home entry with its own public filters and no extra history entries", () => {
  const choices = {
    search: "Vail",
    stateFilter: "CO",
    condFilter: "goods",
    hasLiveCams: true,
    freshSnow: true,
    sort: "snow",
    searchSort: "name",
  } as const;
  const route = { route: ["home"], unrelated: "keep" };
  const history = {
    state: route as typeof route & { peakcamBrowse?: unknown },
    replaceState(state: typeof route, _title: string, url?: URL | string | null) {
      assert.equal(url, undefined);
      this.state = state;
    },
  };
  rememberBrowseFilters(history, home, choices);
  assert.deepEqual(history.state, { ...route, peakcamBrowse: choices });
  assert.deepEqual(readBrowseFilters(home, history.state.peakcamBrowse, ["CO"]), choices);
  assert.deepEqual(readBrowseFilters(home, undefined, ["CO"]), DEFAULT_FILTERS);
});

test("a header search wins over saved text and its URL survives until the visitor edits the search", () => {
  const link = new URL("/?q=Winter+Park&keep=yes#conditions", home);
  const restored = readBrowseFilters(link, { search: "Vail", hasLiveCams: true }, ["CO"]);
  assert.deepEqual(restored, { ...DEFAULT_FILTERS, search: "Winter Park", hasLiveCams: true });
  const history = {
    state: null,
    replaceState(_state: unknown, _title: string, url?: URL | string | null) {
      if (url) link.href = String(url);
    },
  };
  rememberBrowseFilters(history, new URL(link), restored);
  assert.equal(link.searchParams.get("q"), "Winter Park");
  rememberBrowseFilters(history, new URL(link), { ...restored, search: "" });
  assert.equal(link.href, home.href);
});

test("stale or malformed history cannot hide the catalog or restore another account's favorites", () => {
  const stale = {
    search: 17, stateFilter: "OR", condFilter: "old", sort: "toString",
    hasLiveCams: "false", freshSnow: 1, showFavoritesOnly: true,
  };
  assert.deepEqual(readBrowseFilters(home, stale, ["CO"]), DEFAULT_FILTERS);
});
