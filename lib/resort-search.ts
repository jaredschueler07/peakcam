import { resortAliases } from "./ask/aliases";
import { STATE_NAMES } from "./hubs";
import { editDistance, normalizeText } from "./mcp/catalog";

interface SearchableResort {
  name: string;
  slug?: string | null;
  state?: string | null;
  region?: string | null;
  country?: string | null;
}

// These are multi-resort destinations, not alternative names for a single
// resort. Only Bear Mountain and Snow Summit are in Big Bear Lake.
const destinations = [
  { names: ["big bear", "big bear mountain resort", "big bear resort", "bbmr"], slugs: ["bear-mountain", "snow-summit", "snow-valley"] },
  { names: ["big bear lake"], slugs: ["bear-mountain", "snow-summit"] },
];
const countries: Record<string, string[]> = {
  US: ["us", "usa", "united states"], CA: ["canada"], CL: ["cl", "chile"], AR: ["ar", "argentina"],
};
const stateCodes = new Map<string, string>();
for (const [code, name] of Object.entries(STATE_NAMES)) {
  stateCodes.set(code.toLowerCase(), code);
  stateCodes.set(normalizeText(name), code);
}

function indexResort(resort: SearchableResort) {
  const name = normalizeText(resort.name);
  const slug = resort.slug || name.replaceAll(" ", "-");
  const names = new Set([name, normalizeText(slug), ...resortAliases({ name, slug })]);
  const places = [
    normalizeText(resort.region ?? ""), normalizeText(resort.state ?? ""),
    normalizeText(STATE_NAMES[resort.state ?? ""] ?? ""), ...(countries[resort.country ?? ""] ?? []),
  ];
  return { name, slug, names: [...names], places };
}

type Entry = ReturnType<typeof indexResort>;
const compact = (s: string) => s.replaceAll(" ", "");
const WORDS_OUT_OF_ORDER = 10;
const MIXED_FIELDS = 11;
const matchesTerms = (words: string[], terms: string[]) => terms.every(term =>
  words.some(word => word === term || (term.length > 2 && word.startsWith(term))));

function literalRank({ name, names, slug, places }: Entry, query: string, raw: string): number | null {
  // Prefer an explicit URL slug in the rare case that two resorts share
  // the same words (Crystal Mountain in Michigan and Washington).
  if (slug === raw && raw.includes("-")) return 0;
  if (name === query) return 1;
  if (normalizeText(slug) === query) return 2;
  if (names.includes(query)) return name.startsWith(query) ? 3 : 4;

  const terms = query.split(" ");
  const joined = compact(query);
  const locationWords = places.join(" ").split(" ");
  const label = terms.filter(term => !locationWords.includes(term)).join("");
  for (const group of destinations) {
    const order = group.slugs.indexOf(slug);
    if (order === -1) continue;
    if (label.length >= 4 && group.names.some(alias => compact(alias).startsWith(label))) return 5 + order;
  }
  if (names.some(alias => alias.startsWith(query) || compact(alias).startsWith(joined))) return 8;
  if (places.includes(query)) return 9;
  if (names.some(alias => matchesTerms(alias.split(" "), terms))) return WORDS_OUT_OF_ORDER;
  if (matchesTerms([...names.join(" ").split(" "), ...locationWords], terms)) return MIXED_FIELDS;
  return null;
}

function searchQuery(input: string) {
  const raw = input.trim().toLowerCase();
  const query = normalizeText(raw);
  // CA means California. Search for "Canada" to include all its provinces.
  const state = stateCodes.get(query);
  const country = Object.keys(countries).find(code => countries[code].includes(query));
  const rank = (resort: SearchableResort) => {
    if (!raw) return 0;
    if (!query) return null;
    if (state) return resort.state === state ? 0 : null;
    if (country) return resort.country === country || normalizeText(resort.state ?? "") === query ? 0 : null;
    return literalRank(indexResort(resort), query, raw);
  };
  return { query, rank };
}

export function matchesResortSearch(resort: SearchableResort, input: string): boolean {
  return searchQuery(input).rank(resort) !== null;
}

/** Preserve caller order for ties, including when an explicit table sort follows. */
export function searchResorts<T extends SearchableResort>(resorts: readonly T[], input: string): T[] {
  if (!input.trim()) return [...resorts];
  const { query, rank } = searchQuery(input);
  const hits: { resort: T; rank: number }[] = [];
  for (const resort of resorts) {
    const score = rank(resort);
    if (score !== null) hits.push({ resort, rank: score });
  }
  // Only consider near spellings when there is no literal match. Bound the
  // edit-distance work even when someone pastes a paragraph into search.
  const hasLocation = query.split(" ").some(term => stateCodes.has(term));
  if (!hits.length && !hasLocation && query.length >= 4 && query.length <= 48) {
    const target = compact(query);
    const limit = target.length >= 9 ? 2 : 1;
    const distance = (candidate: string) => {
      const text = compact(candidate);
      return Math.abs(text.length - target.length) <= limit ? editDistance(target, text) : Infinity;
    };
    for (const resort of resorts) {
      const { names, slug } = indexResort(resort);
      const score = Math.min(...names.map(distance));
      if (score <= limit) hits.push({ resort, rank: score });
      else {
        const group = destinations.find(g => g.slugs.includes(slug) && g.names.some(label => distance(label) <= limit));
        if (group) hits.push({ resort, rank: limit + group.slugs.indexOf(slug) });
      }
    }
  }
  // A full phrase beats scattered words. “Bear Mountain” should not also
  // surface Bear Valley Mountain Resort or mountains in the Bear River Range.
  const fullPhrase = query.includes(" ") && hits.some(hit => hit.rank < WORDS_OUT_OF_ORDER);
  const results = fullPhrase ? hits.filter(hit => hit.rank < WORDS_OUT_OF_ORDER) : hits;
  return results.sort((a, b) => a.rank - b.rank).map(hit => hit.resort);
}
