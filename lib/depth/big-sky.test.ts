import assert from "node:assert/strict";
import test from "node:test";
import { bigSkySource } from "./big-sky";
import { freshOfficialDepth } from "./public";

const STATION_META: Record<string, string> = {
  andesite: "Andesite",
  bavaria: "Bavaria",
  lobo: "Lobo",
  lookoutridge: "Lookout Ridge",
  libertybowl: "Liberty Bowl",
};

const st = (name: string, snowDepth: unknown, updateDate: unknown, extra: object = {}) => ({
  Name: name,
  DisplayName: STATION_META[name] ?? name,
  CurrentData: { updateDate, ...(snowDepth === undefined ? {} : { snowDepth }) },
  ...extra,
});

const wrap = (payload: string) =>
  `<!doctype html><html><head><title>Big Sky</title></head><body>` +
  `<script>(self.__next_f=self.__next_f||[]).push([0])</script>` +
  `<script>self.__next_f.push(${JSON.stringify([1, payload])})</script></body></html>`;

const html = (stations: unknown[], children: unknown[] = [{ stations: "$4:props:children:0:props:stations" }]) =>
  wrap(`4:${JSON.stringify(["$", "$Lf", null, { stations, children }])}\n`);

test("bigSkySource uses fixed Azure snow stake feedUrl and human Big Sky url", () => {
  assert.equal(bigSkySource.slug, "big-sky");
  assert.equal(bigSkySource.url, "https://www.bigskyresort.com/current-conditions");
  assert.equal(bigSkySource.feedUrl, "https://app-int-eus-bsr-snowdepth-dev.azurewebsites.net/");
});

test("computes span across active stakes, excludes offline, converts America/Denver, uses oldest timestamp", () => {
  const body = html([
    st("andesite", 24, "2026-12-23T11:00:00"),
    st("bavaria", 42, "2026-12-23T12:00:00"),
    st("libertybowl", 99, "2026-04-26T08:00:00", { Error: true, ErrorMessage: "This station is offline." }),
    st("lobo", 35, "2026-12-23T12:00:00"),
    st("lookoutridge", 34, "2026-12-23T12:00:00"),
  ]);
  const parsed = bigSkySource.parse(body);
  assert.deepEqual(parsed, {
    minIn: 24,
    maxIn: 42,
    observedAt: "2026-12-23T18:00:00.000Z",
    label: "4 resort snow stakes",
  });
  assert.deepEqual(
    freshOfficialDepth({ official_depth: { ...parsed!, url: bigSkySource.url } }, new Date("2026-12-23T19:00:00Z")),
    { ...parsed!, url: bigSkySource.url },
  );
  assert.equal(
    freshOfficialDepth({ official_depth: { ...parsed!, url: bigSkySource.url } }, new Date("2026-12-25T06:00:01Z")),
    null,
  );
});

test("includes Liberty Bowl when online and handles equal depths, DST, and <=2h vs >2h spread", () => {
  const five = bigSkySource.parse(html([
    st("andesite", 24, "2026-12-23T10:00:00"),
    st("bavaria", 42, "2026-12-23T12:00:00"),
    st("libertybowl", 50, "2026-12-23T12:00:00", { Error: false }),
    st("lobo", 35, "2026-12-23T12:00:00"),
    st("lookoutridge", 34, "2026-12-23T12:00:00"),
  ]));
  assert.deepEqual(five, {
    minIn: 24,
    maxIn: 50,
    observedAt: "2026-12-23T17:00:00.000Z",
    label: "5 resort snow stakes",
  });

  const droppedStale = bigSkySource.parse(html([
    st("andesite", 10, "2026-12-23T09:59:59"),
    st("bavaria", 42, "2026-12-23T12:00:00"),
    st("lobo", 35, "2026-12-23T12:00:00"),
    st("lookoutridge", 34, "2026-12-23T12:00:00"),
  ]));
  assert.deepEqual(droppedStale, {
    minIn: 34,
    maxIn: 42,
    observedAt: "2026-12-23T19:00:00.000Z",
    label: "3 resort snow stakes",
  });

  const equalPair = bigSkySource.parse(html([
    st("bavaria", 35, "2026-07-01T12:00:00"),
    st("lobo", 35, "2026-07-01T12:00:00"),
    st("andesite", 0, "2026-07-01T12:00:00"),
    st("lookoutridge", undefined, "2026-07-01T12:00:00"),
  ]));
  assert.deepEqual(equalPair, {
    minIn: 35,
    maxIn: 35,
    observedAt: "2026-07-01T18:00:00.000Z",
    label: "2 resort snow stakes",
  });
});

test("ignores non-RSC scripts and external script tags without evaluation", () => {
  const withNoise =
    `<script src="https://example.invalid/app.js"></script>` +
    `<script type="application/ld+json">{"stations":[]}</script>` +
    `<script>throw new Error("must not execute");</script>` +
    `<script>self.__next_f.push([1,"1:HL[\\"/a.css\\",\\"style\\"]\\n"])</script>` +
    html([
      st("bavaria", 40, "2026-12-23T12:00:00", { ErrorMessage: "" }),
      st("lobo", 36, "2026-12-23T12:00:00"),
    ]);
  assert.deepEqual(bigSkySource.parse(withNoise), {
    minIn: 36,
    maxIn: 40,
    observedAt: "2026-12-23T19:00:00.000Z",
    label: "2 resort snow stakes",
  });
});

test("rejects missing, single-active, duplicate, unknown, ambiguous, stale, DST-ambiguous, and malformed payloads", () => {
  const dupKey = wrap(`4:${`{"stations":[{"Name":"bavaria","DisplayName":"Bavaria","CurrentData":{"updateDate":"2026-12-23T12:00:00","snowDepth":42}},{"Name":"lobo","DisplayName":"Lobo","CurrentData":{"updateDate":"2026-12-23T12:00:00","snowDepth":35}}],"stations":[]}`}\n`);
  const twoChunks =
    wrap(`4:${JSON.stringify({ stations: [st("bavaria", 42, "2026-12-23T12:00:00"), st("lobo", 35, "2026-12-23T12:00:00")] })}\n`) +
    wrap(`5:${JSON.stringify({ stations: [st("bavaria", 42, "2026-12-23T12:00:00"), st("lobo", 35, "2026-12-23T12:00:00")] })}\n`);
  const badRef = html(
    [st("bavaria", 42, "2026-12-23T12:00:00"), st("lobo", 35, "2026-12-23T12:00:00")],
    [{ stations: "$notaref" }],
  );
  const bad: string[] = [
    "",
    " ".repeat(1_000_001),
    "<html><body>no data</body></html>",
    JSON.stringify({ name: "Big Sky", units: "USC", updated: "2026-12-23T18:00:00Z" }),
    wrap(`4:["$","$Lf",null,{"stations":[`),
    `<script>self.__next_f.push([1,"broken")</script>`,
    `<script>self.__next_f.push([1,"4:{\\"stations\\":[]}"])`,
    dupKey,
    twoChunks,
    badRef,
    wrap(`4:{"stations":null}\n`),
    html([st("bavaria", 42, "2026-12-23T12:00:00")]),
    html([
      st("bavaria", 42, "2026-12-23T12:00:00"),
      st("lobo", 35, "2026-12-23T09:00:00"),
    ]),
    html([
      st("bavaria", 42, "2026-12-23T12:00:00"),
      st("bavaria", 35, "2026-12-23T12:00:00"),
    ]),
    html([
      st("bavaria", 42, "2026-12-23T12:00:00"),
      st("lobo", 35, "2026-12-23T12:00:00"),
      { Name: "lonepeak", DisplayName: "Lone Peak", CurrentData: { updateDate: "2026-12-23T12:00:00", snowDepth: 60 } },
    ]),
    html([
      st("bavaria", 42, "2026-12-23T12:00:00", { DisplayName: "Wrong" }),
      st("lobo", 35, "2026-12-23T12:00:00"),
    ]),
    html([
      st("bavaria", 42, "2026-12-23T12:00:00", { Error: "true" }),
      st("lobo", 35, "2026-12-23T12:00:00"),
    ]),
    html([
      st("bavaria", 42, "2026-12-23T12:00:00", { ErrorMessage: "Sensor fault" }),
      st("lobo", 35, "2026-12-23T12:00:00"),
    ]),
    html([
      st("bavaria", 42.5, "2026-12-23T12:00:00"),
      st("lobo", 35, "2026-12-23T12:00:00"),
    ]),
    html([
      st("bavaria", "42", "2026-12-23T12:00:00"),
      st("lobo", 35, "2026-12-23T12:00:00"),
    ]),
    html([
      st("bavaria", -1, "2026-12-23T12:00:00"),
      st("lobo", 35, "2026-12-23T12:00:00"),
    ]),
    html([
      st("bavaria", 601, "2026-12-23T12:00:00"),
      st("lobo", 35, "2026-12-23T12:00:00"),
    ]),
    html([
      st("bavaria", 42, "2026-12-23T12:00:00Z"),
      st("lobo", 35, "2026-12-23T12:00:00"),
    ]),
    html([
      st("bavaria", 42, "2026-11-01T01:30:00"),
      st("lobo", 35, "2026-11-01T02:00:00"),
    ]),
    html([
      st("bavaria", 42, "2026-03-08T02:30:00"),
      st("lobo", 35, "2026-03-08T03:00:00"),
    ]),
    html([
      st("bavaria", 42, "2026-12-23T12:00:00", { CurrentData: null }),
      st("lobo", 35, "2026-12-23T12:00:00"),
    ]),
  ];
  for (const body of bad) assert.equal(bigSkySource.parse(body), null, body.slice(0, 120));
});
