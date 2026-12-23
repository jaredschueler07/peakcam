import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  BIG_WHITE_PAGE,
  bigWhiteKey,
  isBigWhiteKey,
  parseBigWhiteFrames,
} from "./big-white.mjs";

const STEM_ABOUT_ENTRIES: ReadonlyArray<readonly [string, string]> = [
  ["village", "village-centre"],
  ["happyvalley", "happy-valley-2"],
  ["powpow", "pow"],
  ["cliff", "cliff"],
  ["bullet", "bullet"],
  ["snowghost", "snow-ghost-2"],
  ["blackforest", "black-forest"],
  ["hwy33", "easy-street-3"],
  ["teluspark", "telus-park-2"],
  ["gemlake", "gem-lake-top"],
  ["westridge", "westridge"],
  ["tubepark", "tube-park-0"],
];

function renderArticle(aboutSuffix: string, innerHtml: string, className = "webcam-panel"): string {
  return `<article id="node-1" about="/mountain-conditions/webcams/${aboutSuffix}" class="${className}">${innerHtml}</article>`;
}

function renderPanel(aboutSuffix: string, stem: string, digits: string, useAbsolute = false): string {
  const src = useAbsolute
    ? `https://www.bigwhite.com/sites/default/files/${stem}_${digits}.jpg`
    : `/sites/default/files/${stem}_${digits}.jpg`;
  return renderArticle(
    aboutSuffix,
    `<h2 class="node-title">${stem}</h2><div><a href="http://www.bigwhite.com/sites/default/files/${stem}_999999.jpg" data-colorbox-gallery="gallery-field_webcam_image"><img id="colorbox-abc" src="${src}" width="1920" height="1080" loading="lazy" typeof="foaf:Image" /></a></div>`,
  );
}

describe("BIG_WHITE_PAGE", () => {
  it("matches the official Big White webcams page", () => {
    assert.strictEqual(BIG_WHITE_PAGE, "https://www.bigwhite.com/mountain-conditions/webcams");
  });
});

describe("isBigWhiteKey", () => {
  it("accepts all 12 reviewed stems including hwy33", () => {
    assert.strictEqual(STEM_ABOUT_ENTRIES.length, 12);
    for (const [stem] of STEM_ABOUT_ENTRIES) {
      assert.strictEqual(isBigWhiteKey(stem), true, `expected ${stem} to be valid`);
    }
  });

  it("rejects unknown, suffix, uppercase, filename, whitespace, and prototype keys", () => {
    const invalid = [
      "",
      "Village",
      "HWY33",
      " village",
      "village ",
      "village-centre",
      "easy-street-3",
      "village_549",
      "village_549.jpg",
      "alpine",
      "unknown",
      "__proto__",
      "constructor",
      "toString",
      "valueOf",
      "hasOwnProperty",
    ];
    for (const value of invalid) {
      assert.strictEqual(isBigWhiteKey(value), false, `expected ${JSON.stringify(value)} to be invalid`);
    }
  });
});

describe("bigWhiteKey", () => {
  it("extracts stems from exact approved HTTPS image URLs for all 12 stems", () => {
    for (const [stem] of STEM_ABOUT_ENTRIES) {
      const url = `https://www.bigwhite.com/sites/default/files/${stem}_505.jpg`;
      assert.strictEqual(bigWhiteKey(url), stem);
    }
    assert.strictEqual(
      bigWhiteKey("https://www.bigwhite.com/sites/default/files/blackforest_505.jpg"),
      "blackforest",
    );
    assert.strictEqual(
      bigWhiteKey("https://www.bigwhite.com/sites/default/files/hwy33_0.jpg"),
      "hwy33",
    );
    assert.strictEqual(
      bigWhiteKey("https://www.bigwhite.com/sites/default/files/hwy33_007.jpg"),
      "hwy33",
    );
    assert.strictEqual(
      bigWhiteKey("https://www.bigwhite.com/sites/default/files/village_123456789.jpg"),
      "village",
    );
  });

  it("rejects nullish, non-exact, non-HTTPS, query, fragment, credentials, wrong paths, and bad digits", () => {
    const invalid: Array<string | null | undefined> = [
      null,
      undefined,
      "",
      "http://www.bigwhite.com/sites/default/files/village_549.jpg",
      "HTTPS://www.bigwhite.com/sites/default/files/village_549.jpg",
      "https://WWW.BIGWHITE.COM/sites/default/files/village_549.jpg",
      "https://www.bigwhite.com:443/sites/default/files/village_549.jpg",
      "https://user@www.bigwhite.com/sites/default/files/village_549.jpg",
      "https://user:pass@www.bigwhite.com/sites/default/files/village_549.jpg",
      "https://bigwhite.com/sites/default/files/village_549.jpg",
      "https://www.bigwhite.com.evil.com/sites/default/files/village_549.jpg",
      "https://evil.com/sites/default/files/village_549.jpg",
      "/sites/default/files/village_549.jpg",
      "https://www.bigwhite.com/sites/other/files/village_549.jpg",
      "https://www.bigwhite.com/sites/default/files/sub/village_549.jpg",
      "https://www.bigwhite.com/sites/default/files//village_549.jpg",
      "https://www.bigwhite.com/sites/default/files/../files/village_549.jpg",
      "https://www.bigwhite.com/sites/default/files/%76illage_549.jpg",
      "https://www.bigwhite.com/sites/default/files/village_549.jpg?itok=abc",
      "https://www.bigwhite.com/sites/default/files/village_549.jpg?",
      "https://www.bigwhite.com/sites/default/files/village_549.jpg#top",
      "https://www.bigwhite.com/sites/default/files/village_549.jpg#",
      " https://www.bigwhite.com/sites/default/files/village_549.jpg",
      "https://www.bigwhite.com/sites/default/files/village_549.jpg ",
      "https://www.bigwhite.com/sites/default/files/village_549.jpg\n",
      "https://www.bigwhite.com/sites/default/files/village_.jpg",
      "https://www.bigwhite.com/sites/default/files/village.jpg",
      "https://www.bigwhite.com/sites/default/files/village_1234567890.jpg",
      "https://www.bigwhite.com/sites/default/files/village_-1.jpg",
      "https://www.bigwhite.com/sites/default/files/village_٥٤٩.jpg",
      "https://www.bigwhite.com/sites/default/files/village_549.JPG",
      "https://www.bigwhite.com/sites/default/files/village_549.jpeg",
      "https://www.bigwhite.com/sites/default/files/village_549.png",
      "https://www.bigwhite.com/sites/default/files/village_549.jpg.webp",
      "https://www.bigwhite.com/sites/default/files/unknown_549.jpg",
      "https://www.bigwhite.com/sites/default/files/easy-street-3_549.jpg",
    ];
    for (const raw of invalid) {
      assert.strictEqual(bigWhiteKey(raw), null, `expected ${JSON.stringify(raw)} to return null`);
    }
  });
});

describe("parseBigWhiteFrames", () => {
  it("parses the exact recorded village-centre article and ignores the http wrapper href", () => {
    const recorded =
      '<article id="node-8137" data-history-node-id="8137" about="/mountain-conditions/webcams/village-centre" class="webcam-panel"><h2 class="node-title">Village Centre</h2><div><a href="http://www.bigwhite.com/sites/default/files/village_549.jpg" data-colorbox-gallery="gallery-field_webcam_image"><img id="colorbox-y0azFKvg8k8" src="/sites/default/files/village_549.jpg" width="1920" height="1080" loading="lazy" typeof="foaf:Image" /></a></div></article>';
    assert.deepStrictEqual(parseBigWhiteFrames(recorded), {
      village: "https://www.bigwhite.com/sites/default/files/village_549.jpg",
    });
  });

  it("parses all 12 stems including hwy33, mixing relative and exact HTTPS img src values", () => {
    const html = STEM_ABOUT_ENTRIES.map(([stem, suffix], index) =>
      renderPanel(suffix, stem, String(500 + index), index % 2 === 1),
    ).join("\n");

    const expected: Record<string, string> = {};
    for (const [index, [stem]] of STEM_ABOUT_ENTRIES.entries()) {
      expected[stem] = `https://www.bigwhite.com/sites/default/files/${stem}_${500 + index}.jpg`;
    }
    assert.deepStrictEqual(parseBigWhiteFrames(html), expected);
  });

  it("tracks rotated filenames cleanly across independent calls with no global state", () => {
    const first = renderPanel("black-forest", "blackforest", "505") + renderPanel("easy-street-3", "hwy33", "12");
    const second =
      renderPanel("black-forest", "blackforest", "612", true) +
      renderPanel("easy-street-3", "hwy33", "987654321");

    assert.deepStrictEqual(parseBigWhiteFrames(first), {
      blackforest: "https://www.bigwhite.com/sites/default/files/blackforest_505.jpg",
      hwy33: "https://www.bigwhite.com/sites/default/files/hwy33_12.jpg",
    });
    assert.deepStrictEqual(parseBigWhiteFrames(second), {
      blackforest: "https://www.bigwhite.com/sites/default/files/blackforest_612.jpg",
      hwy33: "https://www.bigwhite.com/sites/default/files/hwy33_987654321.jpg",
    });
    assert.deepStrictEqual(parseBigWhiteFrames(""), {});
  });

  it("omits absent cameras and resolves ambiguous duplicate conflicts by omitting the conflicted key", () => {
    const sameArticleConflict = renderArticle(
      "village-centre",
      '<img src="/sites/default/files/village_549.jpg" /><img src="/sites/default/files/village_550.jpg" />',
    );
    const crossArticleConflict =
      renderPanel("bullet", "bullet", "100") +
      renderPanel("bullet", "bullet", "101") +
      renderPanel("bullet", "bullet", "100");
    const leadingZeroConflict = renderArticle(
      "cliff",
      '<img src="/sites/default/files/cliff_0549.jpg" /><img src="/sites/default/files/cliff_549.jpg" />',
    );
    const identicalDuplicate =
      renderPanel("pow", "powpow", "77", false) + renderPanel("pow", "powpow", "77", true);
    const singleValid = renderPanel("tube-park-0", "tubepark", "88");

    assert.deepStrictEqual(
      parseBigWhiteFrames(
        sameArticleConflict + crossArticleConflict + leadingZeroConflict + identicalDuplicate + singleValid,
      ),
      {
        powpow: "https://www.bigwhite.com/sites/default/files/powpow_77.jpg",
        tubepark: "https://www.bigwhite.com/sites/default/files/tubepark_88.jpg",
      },
    );
  });

  it("ignores wrong about suffixes, missing webcam-panel class, stem mismatches, and http wrapper hrefs", () => {
    const html = [
      renderPanel("village", "village", "1"),
      renderPanel("easy-street", "hwy33", "2"),
      renderPanel("village-centre/", "village", "3"),
      renderPanel("VILLAGE-CENTRE", "village", "4"),
      '<article about="https://www.bigwhite.com/mountain-conditions/webcams/village-centre" class="webcam-panel"><img src="/sites/default/files/village_5.jpg" /></article>',
      renderPanel("village-centre", "village", "6", false).replace('class="webcam-panel"', 'class="teaser"'),
      renderPanel("village-centre", "village", "7", false).replace(
        'class="webcam-panel"',
        'class="webcam-panel-archive"',
      ),
      renderPanel("village-centre", "village", "8", false).replace(
        'class="webcam-panel"',
        'class="not-webcam-panel"',
      ),
      renderArticle("village-centre", '<img src="/sites/default/files/bullet_9.jpg" />'),
      renderArticle("cliff", '<a href="http://www.bigwhite.com/sites/default/files/cliff_10.jpg">View</a>'),
      renderArticle(
        "gem-lake-top",
        '<a href="https://www.bigwhite.com/sites/default/files/gemlake_11.jpg">View</a><img data-src="/sites/default/files/gemlake_12.jpg" srcset="/sites/default/files/gemlake_13.jpg 1x" />',
      ),
      renderArticle("westridge", '<img src="/sites/default/files/westridge_14.jpg" />', "node webcam-panel featured"),
    ].join("\n");

    assert.deepStrictEqual(parseBigWhiteFrames(html), {
      westridge: "https://www.bigwhite.com/sites/default/files/westridge_14.jpg",
    });
  });

  it("ignores malformed img src URLs and non-img tags", () => {
    const html = [
      renderArticle("village-centre", '<img src="http://www.bigwhite.com/sites/default/files/village_1.jpg" />'),
      renderArticle(
        "happy-valley-2",
        '<img src="https://www.bigwhite.com:443/sites/default/files/happyvalley_2.jpg" />',
      ),
      renderArticle(
        "pow",
        '<img src="https://user@www.bigwhite.com/sites/default/files/powpow_3.jpg" />',
      ),
      renderArticle("cliff", '<img src="/sites/default/files/cliff_4.jpg?v=1" />'),
      renderArticle("bullet", '<img src="/sites/default/files/bullet_5.jpg#hash" />'),
      renderArticle("snow-ghost-2", '<img src="/sites/default/files/snowghost_1234567890.jpg" />'),
      renderArticle("black-forest", '<img src="/sites/default/files/blackforest_.jpg" />'),
      renderArticle("easy-street-3", '<img src="/sites/default/files/hwy33_6.JPG" />'),
      renderArticle("telus-park-2", '<img src="/sites/default/files/teluspark_7&#x2e;jpg" />'),
      renderArticle("gem-lake-top", '<img src=" /sites/default/files/gemlake_8.jpg " />'),
      renderArticle("westridge", '<image src="/sites/default/files/westridge_9.jpg" />'),
      renderArticle("tube-park-0", '<img src="/sites/default/files/tubepark_10.jpg" src="/sites/default/files/tubepark_11.jpg" />'),
      renderArticle("village-centre", '<img src="/sites/default/files/village_12.jpg" src="/sites/default/files/village_12.jpg" />'),
      '<article about="/mountain-conditions/webcams/bullet" about="/mountain-conditions/webcams/cliff" class="webcam-panel"><img src="/sites/default/files/bullet_13.jpg" /></article>',
      '<article about="/mountain-conditions/webcams/bullet" class="other" class="webcam-panel"><img src="/sites/default/files/bullet_14.jpg" /></article>',
      '<article about="/mountain-conditions/webcams/bullet" class="webcam-panel"><img src="/sites/default/files/bullet_15.jpg" />',
    ].join("\n");

    assert.deepStrictEqual(parseBigWhiteFrames(html), {});
  });

  it("ignores HTML comments, scripts, styles, noscript, template, textarea, and title content", () => {
    const html = [
      `<!-- ${renderPanel("village-centre", "village", "1")} -->`,
      `<script>const fake = '${renderPanel("happy-valley-2", "happyvalley", "2")}';</script>`,
      `<style>/* ${renderPanel("pow", "powpow", "3")} */</style>`,
      `<noscript>${renderPanel("cliff", "cliff", "4")}</noscript>`,
      `<template><template>${renderPanel("bullet", "bullet", "5")}</template>${renderPanel("snow-ghost-2", "snowghost", "6")}</template>`,
      `<textarea>${renderPanel("black-forest", "blackforest", "7")}</textarea>`,
      `<title>${renderPanel("easy-street-3", "hwy33", "8")}</title>`,
      `<article about="/mountain-conditions/webcams/telus-park-2" class="webcam-panel"><!-- <img src="/sites/default/files/teluspark_99.jpg" /> --><img src="/sites/default/files/teluspark_100.jpg" /></article>`,
      `<script>const close = "</noscript>";</script>${renderPanel("gem-lake-top", "gemlake", "200")}`,
      `<template><script>const fake = "</template>";</script>${renderPanel("westridge", "westridge", "300")}</template>`,
    ].join("\n");

    assert.deepStrictEqual(parseBigWhiteFrames(html), {
      teluspark: "https://www.bigwhite.com/sites/default/files/teluspark_100.jpg",
      gemlake: "https://www.bigwhite.com/sites/default/files/gemlake_200.jpg",
    });
  });

  it("handles quoted '>' characters, single/unquoted attributes, nested articles, and Unicode length expansion", () => {
    const html = [
      "<!-- İİİİİİİİİİ -->",
      "<div>İİİİİ</div>",
      '<article class="page-wrapper">',
      `<article about="/mountain-conditions/webcams/village-centre" title="a > b" class="webcam-panel"><article class="related"><img src="/sites/default/files/village_999.jpg" /></article><img alt="View > East" src="/sites/default/files/village_549.jpg" /></article>`,
      "</article>",
      `<article about='/mountain-conditions/webcams/cliff' class='webcam-panel'><img src='/sites/default/files/cliff_42.jpg' /></article>`,
      `<article about=/mountain-conditions/webcams/bullet class=webcam-panel><img src=/sites/default/files/bullet_43.jpg /></article>`,
      `<article about=/mountain-conditions/webcams/pow class=webcam-panel><img src=/sites/default/files/powpow_44.jpg/></article>`,
      `<article about="/mountain-conditions/webcams/easy-street-3" class="webcam-panel"><img src="/sites/default/files/hwy33_55.jpg" /><article about="/mountain-conditions/webcams/tube-park-0" class="webcam-panel"><img src="/sites/default/files/tubepark_66.jpg" /></article></article>`,
    ].join("\n");

    assert.deepStrictEqual(parseBigWhiteFrames(html), {
      village: "https://www.bigwhite.com/sites/default/files/village_549.jpg",
      cliff: "https://www.bigwhite.com/sites/default/files/cliff_42.jpg",
      bullet: "https://www.bigwhite.com/sites/default/files/bullet_43.jpg",
      hwy33: "https://www.bigwhite.com/sites/default/files/hwy33_55.jpg",
      tubepark: "https://www.bigwhite.com/sites/default/files/tubepark_66.jpg",
    });
  });

  it("handles oversized and adversarial markup in bounded linear time", () => {
    const oversized = "a".repeat(2_000_001);
    assert.deepStrictEqual(parseBigWhiteFrames(oversized), {});

    const nestedOpen = '<article about="/mountain-conditions/webcams/village-centre" class="webcam-panel">'.repeat(200);
    const nestedClose = "</article>".repeat(200);
    assert.deepStrictEqual(parseBigWhiteFrames(nestedOpen + nestedClose), {});

    const malformed = "<article ".repeat(5000) + "<!-- unclosed comment";
    assert.deepStrictEqual(parseBigWhiteFrames(malformed), {});

    const openQuote = '<article about="/mountain-conditions/webcams/village-centre" class="webcam-panel" title="unclosed';
    assert.deepStrictEqual(parseBigWhiteFrames(openQuote), {});

    const degeneratedComments = "<!--><!-->--->" + renderPanel("cliff", "cliff", "9");
    assert.deepStrictEqual(parseBigWhiteFrames(degeneratedComments), {
      cliff: "https://www.bigwhite.com/sites/default/files/cliff_9.jpg",
    });
  });
});
