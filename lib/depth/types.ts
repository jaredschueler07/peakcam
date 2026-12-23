export interface ParsedDepth {
  minIn: number;
  maxIn: number;
  observedAt: string; // ISO instant with timezone, preferably UTC. Source report update time, never check time.
  label: string; // human readable e.g. "Base", "Main Lodge", "Mid-mountain"
}
export interface DepthSource {
  slug: string;
  url: string; // human readable official HTTPS report link
  feedUrl?: string; // alternate public data URL where needed
  parse: (body: string, fetchedAt?: Date) => ParsedDepth | null;
}
