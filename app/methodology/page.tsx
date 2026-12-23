import { serializeJsonLd } from "@/lib/json-ld";
import type { Metadata } from "next";
import Link from "next/link";
import { RATING_RULE_COPY, RATING_THRESHOLDS } from "@/lib/conditions-engine";
import { PCT_OF_NORMAL_MAX, PCT_OF_NORMAL_MIN, PCT_OF_NORMAL_MIN_SWE_IN } from "@/lib/resort-copy";
import { THIN_BASE_IN, THIN_BASE_MAX_SCORE } from "@/lib/score";
import { SITE_URL } from "@/lib/site";

const PAGE_URL = `${SITE_URL}/methodology`;
// The rating's numbers are read from the engine, never retyped, so this page
// cannot state a threshold the code no longer uses.
const RATING = RATING_THRESHOLDS;

export const metadata: Metadata = {
  title: "How PeakCam Measures Snow — Data & Methodology",
  description:
    "Where PeakCam's snow numbers come from: NRCS SNOTEL/SCAN telemetry synced every six hours, quality-control checks, 30-year normals, weather-model estimates where no sensor exists, and how user reports are weighted.",
  alternates: { canonical: PAGE_URL },
  openGraph: {
    type: "article",
    url: PAGE_URL,
    title: "How PeakCam Measures Snow",
    description:
      "SNOTEL telemetry, quality control, 30-year normals, and honest limits — the full data pipeline behind every snow number on PeakCam.",
    siteName: "PeakCam",
    images: [{ url: `${SITE_URL}/opengraph-image`, width: 1200, height: 630, alt: "How PeakCam Measures Snow" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "How PeakCam Measures Snow",
    description:
      "SNOTEL telemetry, quality control, 30-year normals, and honest limits — the full data pipeline behind every snow number on PeakCam.",
    images: [`${SITE_URL}/opengraph-image`],
  },
};

const articleLd = {
  "@context": "https://schema.org",
  "@type": "Article",
  headline: "How PeakCam Measures Snow",
  url: PAGE_URL,
  author: { "@type": "Organization", name: "PeakCam", url: SITE_URL },
  publisher: { "@type": "Organization", name: "PeakCam", url: SITE_URL },
  about: [
    { "@type": "Thing", name: "SNOTEL" },
    { "@type": "Thing", name: "Snow telemetry" },
    { "@type": "Thing", name: "Snow water equivalent" },
  ],
};

function H2({ id, children }: { id: string; children: React.ReactNode }) {
  return (
    <h2
      id={id}
      className="font-display font-black text-[26px] leading-tight tracking-[-0.02em] text-ink mt-12 mb-4"
    >
      {children}
    </h2>
  );
}

export default function MethodologyPage() {
  return (
    <main id="main-content" className="bg-cream-50 min-h-screen">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: serializeJsonLd(articleLd) }}
      />
      <article className="max-w-3xl mx-auto px-6 py-16 text-[15.5px] leading-relaxed text-ink">
        <p className="font-mono font-bold text-[11px] text-bark uppercase tracking-[0.18em] mb-3">
          Data &amp; Methodology
        </p>
        <h1 className="font-display font-black text-[40px] leading-[0.95] tracking-[-0.02em] text-ink mb-6">
          How PeakCam Measures Snow
        </h1>

        <p className="mb-4">
          Most snow reports online repeat what a resort&apos;s marketing department publishes.
          PeakCam reads from government sensors where they exist, uses a weather model where
          they don&apos;t, and tells you which is which. This page documents each step,
          including the parts that are imperfect, so you can judge the numbers yourself.
        </p>

        <H2 id="headline">Which rating leads</H2>
        <p className="mb-4">
          PeakCam rates a resort two ways, and both use the words great, good, fair and poor. The
          one it leads with is the{" "}
          <a href="#score" className="underline underline-offset-2 hover:text-ink">
            Snow Score
          </a>
          : one number from 0 to 100 that counts today&apos;s snowpack, the last seven days of snow,
          the next seven days of forecast and whether the lifts are turning. It sets the chip on a
          resort&apos;s card, the color of a cluster on the map and what the rating filters keep. The
          other is the{" "}
          <a href="#conditions" className="underline underline-offset-2 hover:text-ink">
            conditions rating
          </a>
          , which reads today&apos;s snow report alone. Beside a Snow Score it is a line of plain
          text, &ldquo;Conditions today: Fair,&rdquo; or a column with that name.
        </p>
        <p className="mb-4">
          Every chip is captioned with the rating it shows: &ldquo;Snow Score&rdquo; or
          &ldquo;Conditions.&rdquo; A resort falls back to the conditions rating when it has no
          usable Snow Score, meaning none from the last three days that was computed with a snow
          report to read. A score can be high before a mountain opens, so the caption adds
          &ldquo;Pre-season&rdquo; or &ldquo;Closed for the season&rdquo; when the score counted one
          of those. In the resort&apos;s local warm half of the year an off-season chip replaces
          both.
        </p>
        <p className="mb-4">
          The score is computed at about 7:45 a.m. U.S. Central and again at about 7:45 p.m., and
          the evening score replaces the morning&apos;s. Snow that arrives in between shows first
          in the new-snow numbers and in &ldquo;Conditions today.&rdquo;
        </p>
        <p className="mb-4">
          In the API, <code className="font-mono text-[13px]">headline</code> says which rating
          leads for a resort and carries its word. The Snow Score is{" "}
          <code className="font-mono text-[13px]">score</code>; the conditions rating is{" "}
          <code className="font-mono text-[13px]">rating</code> on a list row and{" "}
          <code className="font-mono text-[13px]">snow.rating</code> on the resort document.
        </p>

        <H2 id="snotel">The sensors: NRCS SNOTEL and SCAN</H2>
        <p className="mb-4">
          SNOTEL (&ldquo;snow telemetry&rdquo;) is a network of over 900 automated stations
          run by the USDA&apos;s Natural Resources Conservation Service across the western
          United States, with sister SCAN stations elsewhere. Each station weighs the
          snowpack sitting on a fluid-filled pillow to derive{" "}
          <strong>snow water equivalent (SWE)</strong> — how much water the snow would melt
          into — and measures depth with an ultrasonic sensor, plus temperature and
          precipitation. Where a resort has an NRCS station assigned, PeakCam pulls that
          station through the AWDB API every six hours. Resorts without one are covered in
          the &ldquo;limits&rdquo; section below.
        </p>
        <p className="mb-4">
          A sensor is honest but literal: it reports one fixed patch of ground at one
          elevation, all winter. When PeakCam and a resort disagree, the usual reasons are
          location (one pillow versus the most flattering slope on the mountain),
          snowmaking the sensor cannot see, and resorts quoting storm totals rather than a
          change in settled depth.
        </p>

        <H2 id="qc">Quality control</H2>
        <p className="mb-4">
          Raw telemetry misbehaves: sensors drift, ice fools the ultrasonic reading, and a
          snow-laden branch falling on the pillow can report as a ten-inch storm. PeakCam
          runs range checks (values a mountain cannot physically produce) and spike checks
          (jumps too large for the elapsed time). A reading that fails is replaced with the
          previous valid value and flagged in the internal record; a silent station carries
          its last good reading forward. One honest caveat: the public page does not yet
          label carried-forward values — a depth that has not moved in days deserves your
          suspicion.
        </p>

        <H2 id="normals">Thirty-year normals</H2>
        <p className="mb-4">
          A 60-inch base means one thing in Vermont and another in Utah. For context,
          PeakCam compares each station&apos;s current SWE against that same station&apos;s
          1991&ndash;2020 median for the exact day of the water year (which begins October
          1). That is the &ldquo;% of normal&rdquo; figure — 100% means the snowpack sits at
          its own historical median, not a regional average. Early and late in the season
          the median approaches zero and the percentage becomes meaningless, so PeakCam
          prints it only once the station holds at least {PCT_OF_NORMAL_MIN_SWE_IN} inches of
          snow water equivalent and the figure sits between {PCT_OF_NORMAL_MIN}% and{" "}
          {PCT_OF_NORMAL_MAX}%; otherwise the snow report says why the number is missing
          rather than print &ldquo;400% of nothing.&rdquo;
        </p>

        <H2 id="history">History and normals</H2>
        <p className="mb-4">
          Each resort&apos;s history page (<code>/resorts/&#123;slug&#125;/history</code>) is built from
          PeakCam&apos;s own daily station record: ten water years of SNOTEL depth, SWE and
          temperature pulled once from the NRCS archive and run through the same quality control
          as the live sync, then one row a day from the sync onward. Daily new snow is the
          positive change in snow depth from the previous day. Settling, wind and melt make that
          a floor on what fell, never a ceiling, so a season total here reads lower than a
          resort&apos;s own snowfall figure and is labelled &ldquo;measured&rdquo; rather than
          &ldquo;snowfall.&rdquo; A snow day is one inch or more; a powder day is eight inches or
          more in a day, the same threshold as the powder alerts.
        </p>
        <p className="mb-4">
          The normal band on the season curve is the station&apos;s own: the mean and the middle
          half (25th to 75th percentile) of cumulative new snow by day of the water year over the
          thirty most recent complete winters with a usable record (at least 200 depth readings
          between October and June; fewer than twenty-five qualifying winters is noted). A second
          line uses only the ten most recent winters. Season-to-date percent of normal is quoted
          against both, and when the two baselines differ by more than ten percent the page says
          so instead of choosing one. This is a different number from the resort page&apos;s
          &ldquo;% of normal,&rdquo; which compares snow water equivalent with the 1991&ndash;2020
          median. Monthly climatology (average snowfall, snow days, depth and the biggest run of
          consecutive snow days per month) uses the same two windows. The ENSO column on the
          past-seasons table is NOAA&apos;s Oceanic Ni&ntilde;o Index for December&ndash;February,
          El Ni&ntilde;o at +0.5&nbsp;&deg;C and above, La Ni&ntilde;a at &minus;0.5 and below.
          Resorts without a station show the season curve from weather-model daily values and no
          band. Normals are refreshed each October once the previous water year is complete.
        </p>

        <H2 id="conditions">Ratings, trends, and outlook</H2>
        <p className="mb-4">
          The conditions rating is a fixed function of the day&apos;s numbers, not editorial
          judgment. The tests run in this order and the first one that passes wins.{" "}
          <strong>Great</strong> is {RATING_RULE_COPY.great}. <strong>Good</strong> is{" "}
          {RATING_RULE_COPY.good}. <strong>Fair</strong> is {RATING_RULE_COPY.fair}.{" "}
          <strong>Poor</strong> is {RATING_RULE_COPY.poor}. Before{" "}
          <a href="#user-reports" className="underline underline-offset-2 hover:text-ink">on-mountain reports</a>{" "}
          are blended in, a deep base on its own never
          rates above Fair, however far above normal it sits: Good and Great both need new
          snow, and the Snow Score below is where depth against normal is counted.
        </p>
        <p className="mb-4">
          Percent of normal enters the rating in that one place, as a veto: at a station
          below {RATING.fair.pctOfNormal}% of its 1991&ndash;2020 median for the date, a base
          of {RATING.fair.minDepth} inches or more that would have rated Fair on depth alone
          rates Poor. Where there is no percentage to check (every weather-model resort, a
          station that reports no snow water equivalent, a station with no usable
          1991&ndash;2020 median for the date), that base rates Fair. The rating reads the
          station&apos;s percentage whenever one exists, including on days when the figure
          is withheld from the page as too unstable to print. Temperature does not move the
          rating, and neither does the calendar or the lift status: a mountain closed for
          the summer still computes a rating from whatever base it holds, so the site shows
          an off-season chip in place of the rating during the local warm half of the year,
          while the API&apos;s rating field carries the computed value.
        </p>
        <p className="mb-4">
          For resorts on the weather model, depth and new snow are stored and shown to the
          nearest whole inch, but the rating is computed from the model&apos;s
          tenth-of-an-inch values before rounding. A model resort can therefore show{" "}
          {RATING.great.newSnow24h} inches of new snow and not rate Great, because the model
          estimate was {RATING.great.newSnow24h - 0.5}. Station depth arrives in whole inches
          and station new snow is rounded before it is rated, so this gap is specific to
          model resorts. The 7-day trend arrow tracks whether the station&apos;s SWE is
          building or shrinking (modelled depth where there is no station). The outlook
          label combines that trend with the next 48 hours of forecast snowfall and high
          temperature: National Weather Service forecasts where a station feeds the report,
          Open-Meteo for weather-model resorts.
        </p>

        <H2 id="instruments">Nearby instruments by elevation</H2>
        <p className="mb-4">
          One pillow at one elevation cannot say what the summit is doing. Each resort page
          therefore carries a &ldquo;What the instruments say&rdquo; table: up to three stations
          within 25&nbsp;km, sorted into summit, mid-mountain and base bands by their elevation
          against the resort&apos;s own vertical, each row naming its network, elevation, distance
          and the age of the reading. The networks are the USDA NRCS SNOTEL/SCAN pillows (daily
          depth and water equivalent), NOAA NCEI&apos;s GHCN-Daily cooperative observers (daily
          depth and new snow, published a day late), hourly National Weather Service surface
          observations from airports and mountain mesonet sensors (temperature and wind, no depth),
          and in Canada the BC River Forecast Centre&apos;s automated snow stations and Environment
          and Climate Change Canada&apos;s hourly observations. Where a SNOTEL station exists it is
          always one of the three and remains the base-depth figure in the snow report; the other
          rows add context, they never overwrite it.
        </p>
        <p className="mb-4">
          An hourly row that is days old means the sensor has gone quiet (many mountain sensors are
          seasonal), and PeakCam shows the age rather than hiding the row. Daily values are stamped
          at the end of their day. Nothing here is a mountain average: every number describes the
          one spot the instrument sits on. Attribution for each network is printed under the table
          and carried in the public API as <code>measuredNow[].attribution</code>.
        </p>

        <H2 id="status">Status and freshness</H2>
        <p className="mb-4">
          Every number on a resort page, and every field in the conditions document the API
          serves (<code className="font-mono text-[13px]">/api/v1/resorts/&#123;slug&#125;/conditions</code>),
          carries four things beside its value: where it came from, when it was observed or last checked, how
          much to trust it, and a freshness tier. Sources are the resort&apos;s NRCS station, a
          nearby station of another network, the operator&apos;s own published report, a weather
          model, a static catalogue fact, or a value PeakCam derived from others. The tiers are
          fixed thresholds, not opinions: <em>live</em> is a reading under three hours old from a
          source that publishes at least hourly; <em>recent</em> is under thirty hours, which is
          where a daily station pillow inside its cadence sits; <em>estimated</em> is a model
          value; <em>stale</em> is anything older than thirty hours; <em>unknown</em> means
          nothing is on file. Confidence starts from the source (a quality-controlled SNOTEL
          reading highest, a model estimate lowest) and halves when a value goes stale.
        </p>
        <p className="mb-4">
          The open / closed chip is derived the same way and never defaults to open. A resort
          reads <em>open</em> only when its operator&apos;s own lift-status page, read every half
          hour during the day with the open-source Liftie parsers, shows lifts open, or when
          its season has started: the resort confirmed an opening date that has passed on the
          resort&apos;s own calendar day, the feed itself showed a sustained day of lifts
          running earlier this season, or the only date on file is a published closing date
          that is still ahead (the Southern-hemisphere resorts). Lifts the feed only lists as scheduled open the day once
          the season has started, not before. Every lift closed inside the season reads{" "}
          <em>closed today</em>; a confirmed or projected date still ahead reads{" "}
          <em>pre-season</em>; a closing date behind reads <em>off season</em>; a projected date
          that passes without confirmation reads <em>opening unconfirmed</em>, with the date
          shown, and counts as an unknown status; anything else is <em>status unknown</em>, and
          the page says so rather than guessing from the calendar. The reasons behind the status are printed
          with it. When the station&apos;s measured base and the operator&apos;s own figure differ by
          more than thirty percent, both are shown and the measured value leads: a pillow sits at
          one elevation, an operator picks its deepest stake.
        </p>
        <p className="mb-4">
          The same API document carries a yes-or-no check,{" "}
          <code className="font-mono text-[13px]">recommendableToday</code>. It reads the status, a
          current base depth and the conditions rating, never the Snow Score, so it can say no on a
          day the score is good; its reasons are listed with it.
        </p>

        <H2 id="score">The Snow Score</H2>
        <p className="mb-4">
          The PeakCam Snow Score is one number from 0 to 100 per resort per day, set by a fixed
          formula and computed twice a day, the evening score replacing the morning&apos;s. It is
          algorithmic: no editor touches it, and every score row and API
          document says so (<code className="font-mono text-[13px]">scoredBy: &quot;algorithmic&quot;</code>).
          Five components add up to it, up to the thin-base limit below, and each one carries the points it earned, its maximum, a
          one-line basis you can quote and the source it rests on, so &ldquo;why 72&rdquo; is always
          answerable on the resort page and in the API (
          <code className="font-mono text-[13px]">/api/v1/resorts/&#123;slug&#125;/score-components</code>).
        </p>
        <ul className="mb-4 list-disc space-y-2 pl-6">
          <li>
            <strong>Depth vs normal, 30 points.</strong> The station&apos;s snow water equivalent against its
            own 1991&ndash;2020 median for today&apos;s date: {RATING.fair.pctOfNormal}% of normal (below
            which the rating withholds a base-only Fair) is half marks, 100% (the station&apos;s own median)
            is 24, 125% and above is full. A resort with no publishable percent of normal (no station, a
            station without a 1991&ndash;2020 median, or a day when the figure is withheld) is scored on
            base depth instead, {RATING.fair.minDepth} and {RATING.good.minDepth} inches anchoring the
            scale, and can earn at most 27 of 30 because nothing says whether that base is normal.
          </li>
          <li>
            <strong>New snow over 7 days, 25 points.</strong> Daily new snow from the station record (the
            positive change in depth, a floor on what fell) summed over the last week; 6 inches is 10
            points, 12 inches is 17, 24 inches is full. Resorts on the weather model use the model&apos;s
            daily values, labelled as such.
          </li>
          <li>
            <strong>Forecast over 7 days, 20 points.</strong> The blended forecast&apos;s next-seven-day total
            (the median across the models, from the run stored that day): 6 inches is half, 20 inches is
            full. No stored run, no points.
          </li>
          <li>
            <strong>Snow quality, 15 points.</strong> Three factors multiplied: days since the last snow day
            (one inch or more: within a day is 1.0, falling to 0.3 after a month), the highest daily high
            over the last three days (freezing or below is 1.0, 50&nbsp;&deg;F is 0.6, 60&nbsp;&deg;F is
            0.4; the station&apos;s own thermometer, else the blend&apos;s first-day high), and the engine&apos;s
            surface tags (&ldquo;rain at base&rdquo; halves it, &ldquo;icy&rdquo; is 0.6, &ldquo;spring
            skiing&rdquo; 0.75; a &ldquo;powder day&rdquo; keeps the freshness factor at 0.9 or better).
          </li>
          <li>
            <strong>Operating status, 10 points.</strong> The derived status from the section above: open
            is full, pre-season and closed today are half, off season and unknown are none. A closed
            resort with a deep base can still score in the forties; the status component and its basis
            say why it is not higher.
          </li>
        </ul>
        <p className="mb-4">
          <strong>The thin-base limit.</strong> A base under {THIN_BASE_IN} inches holds the score at{" "}
          {THIN_BASE_MAX_SCORE}, the top of fair, at most, however much more the components add up to. Percent of normal
          compares a date with the same date in other years, so in early December a resort can be well
          ahead of normal with very little snow on the ground; the limit keeps that from reading as good
          skiing. A storm is no exception: a day the conditions rating calls great can still read fair
          here while the base is thin. The components keep their points, and the resort page and the API
          both say when the limit lowered the score. Where a resort has no station the base is the weather
          model&apos;s, and the reason says so; the score still uses a raw modelled zero here, whereas public
          pages always hide it (fresh operator readings, where available, are shown separately). A resort with no base depth on file is not limited.
        </p>
        <p className="mb-4">
          The score&apos;s four-tier label uses the same words as the conditions rating, cut at fixed
          points: <strong>great</strong> at 75 and above, <strong>good</strong> at 55, <strong>fair</strong> at 35,
          otherwise <strong>poor</strong>. The two can disagree on a given day, on purpose: the rating
          reads today&apos;s snow report alone, the score also counts the week behind, the week ahead and
          whether the lifts turn. Each is always shown under its own name, and{" "}
          <a href="#headline" className="underline underline-offset-2 hover:text-ink">
            the Snow Score leads
          </a>
          . The snow and depth anchors above ({RATING.great.newSnow24h} and {RATING.great.newSnow48h} inches of new
          snow, {RATING.fair.minDepth} and {RATING.good.minDepth} inches of base,{" "}
          {RATING.fair.pctOfNormal}% of normal) are the rating&apos;s own thresholds, so the two agree
          on what counts as a lot of snow. Each day&apos;s score is kept, so a resort page shows the last
          thirty days as a sparkline and the API returns the history; a formula change bumps the
          version and re-scores the window from the stored rows rather than mixing formulas.
        </p>

        <H2 id="user-reports">On-mountain reports</H2>
        <p className="mb-4">
          Skiers standing on the snow see what a pillow cannot: wind effect, crust, how the
          groomers held up. Signed-in users can file condition reports. Once a resort has
          at least two unflagged reports within 24 hours, they are blended into the rating
          at 30% weight against the sensor&apos;s 70%, capped at moving it one tier. A lone
          report never moves the number, and no report ever changes a measured depth. In
          practice two or more reports can lift a Poor to Fair or a Fair to Good, or pull a
          Great down to Good; they cannot lower a Fair or a Good, or raise a Good to Great.
        </p>

        <H2 id="freshness">Freshness</H2>
        <p className="mb-4">
          Sensor syncs run every six hours. Pages rebuild on a rolling hourly window, so
          what you see can be up to an hour older than the database; forecasts are fetched
          when a page regenerates, not on every visit. Each resort page&apos;s structured
          data carries the time PeakCam last synced its snow report. A SNOTEL station publishes
          one reading a day, and the page names that reading&apos;s day. A dead feed currently pages the
          operators — it does not yet put a warning banner on the resort page.
        </p>
        <p className="mb-4">
          Webcams are probed once a day; a cam&apos;s &ldquo;live&rdquo; label is the result of that
          probe, and a still&apos;s age is known only for frames PeakCam captured itself.
        </p>

        <H2 id="forecast">Forecast models and verification</H2>
        <p className="mb-4">
          The snow forecast on every resort page is a blend, not one model&apos;s opinion. Every six
          hours PeakCam asks Open-Meteo for the same fourteen days from up to nine numerical weather
          models at two elevations per resort, summit and base: ECMWF IFS, NOAA GFS, Environment
          Canada GEM, DWD ICON, JMA, Météo-France ARPEGE/AROME and the UK Met Office, plus NOAA&apos;s
          NBM and HRRR for U.S. resorts. Each day&apos;s snowfall is the median across the models that
          reach that day; the band around it is the 25th to 75th percentile, so a wide band means
          the models disagree. The model count is shown per day because it falls with lead time:
          HRRR covers two days, Météo-France four, ICON and UKMO seven, GEM ten, JMA and NBM eleven,
          and only ECMWF and GFS reach day fourteen. A far-out day with two models deserves less
          trust than tomorrow with nine, and the page says so.
        </p>
        <p className="mb-4">
          The models are graded, every day, against what actually fell. For each resort with a SNOTEL
          station, the 24-hour new snow is the day-over-day change in measured depth, clipped at
          zero (a pillow settles, so this is a floor, not an exact total). For every measured day in
          the trailing 90 days, the forecast each model issued one, three and seven days earlier is
          compared with that value; the mean absolute error at each lead, a bias ratio (total forecast
          over total measured; above one means the model over-forecasts snow) and a rank are
          published per model and per resort, and the blend itself is graded by the same rule. Where
          a resort has no measured series the accuracy page says so rather than scoring against a
          model. The whole thing is in the open API:{" "}
          <code className="font-mono text-[13px]">/api/v1/resorts/&#123;slug&#125;/forecast</code> and{" "}
          <code className="font-mono text-[13px]">/forecast-accuracy</code>. Weather data by{" "}
          <a href="https://open-meteo.com" target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-ink">
            Open-Meteo.com
          </a>{" "}
          (CC BY 4.0). The U.S. National Weather Service text forecast still supplies the narrative,
          temperatures and wind on U.S. resort pages; only its snow amounts are replaced by the blend.
        </p>

        <H2 id="limits">What PeakCam does not measure</H2>
        <p className="mb-4">
          Resorts outside the NRCS network — Canada, most of the eastern U.S., and the
          South American mountains — have no pillow telemetry. Their depth and new-snow
          figures are weather-model estimates (Open-Meteo) updated every six hours, and
          those pages show no percent-of-normal figure because there is no station history
          to compare against. Lift and trail counts, where shown, are resort-reported, not
          sensed. Webcams are the resorts&apos; own cameras: some live video, some stills on
          a refresh timer, some links out to the resort&apos;s page.
        </p>

        <p className="mt-10 pt-6 border-t border-dashed border-bark/60 text-[14px] text-bark">
          Questions about the data? Start at the{" "}
          <Link href="/about" className="underline underline-offset-2 hover:text-ink">
            about page
          </Link>{" "}
          or the live{" "}
          <Link href="/snow-report" className="underline underline-offset-2 hover:text-ink">
            snow report
          </Link>
          .
        </p>
      </article>
    </main>
  );
}
