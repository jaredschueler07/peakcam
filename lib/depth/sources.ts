import type { DepthSource } from "./types";
import { boyneSources } from "./boyne";
import { canadaSources } from "./canada";
import { eastSources } from "./east";
import { loupSources } from "./loup";
import { midwestSources } from "./midwest";
import { northeastSources } from "./northeast";
import { powderSources } from "./powder";
import { southSources } from "./south";
import { vailSources } from "./vail";
import { westSources } from "./west";

/** Fixed official reports. Never derive fetch targets from user input or page content. */
export const depthSources: DepthSource[] = [
  ...eastSources,
  ...vailSources,
  ...powderSources,
  ...westSources,
  ...boyneSources,
  ...canadaSources,
  ...loupSources,
  ...midwestSources,
  ...northeastSources,
  ...southSources,
];
