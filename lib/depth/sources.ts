import { boyneSources } from "./boyne";
import { eastSources } from "./east";
import { powderSources } from "./powder";
import type { DepthSource } from "./types";
import { vailSources } from "./vail";
import { westSources } from "./west";

/** Fixed official reports. Never derive fetch targets from user input or page content. */
export const depthSources: DepthSource[] = [
  ...eastSources,
  ...vailSources,
  ...powderSources,
  ...westSources,
  ...boyneSources,
];
