import type { DepthSource } from "./types";
import { rockyReportSources } from "./rocky-reports";
import { northeastReportSources } from "./northeast-reports";
import { easternRangeSources } from "./eastern-ranges";
import { westReportSources } from "./west-reports";
import { canadianSnowPlots } from "./canadian-snow-plots";
import { rockiesSources } from "./rockies";
import { northwestSources } from "./northwest";
import { divideSources } from "./divide";
import { pacificRangeSources } from "./pacific-ranges";
import { operatorStations } from "./operator-stations";
import { mountainReportSources } from "./mountain-reports";
import { bigRockSource } from "./bigrock";
import { antelopeSource } from "./antelope";
import { revelstokeSource } from "./revelstoke";
import { beechSource } from "./beech";
import { hoodooSource } from "./hoodoo";
import { smuggsSource } from "./smuggs";
import { regionalSources } from "./regional";
import { canadianBaseSources } from "./canadian-base";
import { canadianLodgesSources } from "./canadian-lodges";
import { albertaSources } from "./alberta";
import { boyneSources } from "./boyne";
import { canadaSources } from "./canada";
import { eastSources } from "./east";
import { loupSources } from "./loup";
import { midwestSources } from "./midwest";
import { northeastSources } from "./northeast";
import { rcrSources } from "./rcr";
import { powderSources } from "./powder";
import { southSources } from "./south";
import { vailSources } from "./vail";
import { westSources } from "./west";

/** Fixed official reports. Never derive fetch targets from user input or page content. */
export const depthSources: DepthSource[] = [
  ...eastSources,
  ...vailSources,
  ...rcrSources,
  ...powderSources,
  ...westSources,
  ...boyneSources,
  ...canadaSources,
  ...canadianBaseSources,
  ...canadianLodgesSources,
  ...albertaSources,
  ...loupSources,
  ...midwestSources,
  ...northeastSources,
  ...rockyReportSources,
  ...northeastReportSources,
  ...easternRangeSources,
  ...westReportSources,
  ...canadianSnowPlots,
  ...rockiesSources,
  ...northwestSources,
  ...divideSources,
  ...pacificRangeSources,
  ...operatorStations,
  ...mountainReportSources,
  bigRockSource,
  antelopeSource,
  revelstokeSource,
  beechSource,
  hoodooSource,
  smuggsSource,
  ...regionalSources,
  ...southSources,
];
