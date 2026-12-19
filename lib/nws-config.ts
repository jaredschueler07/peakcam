export const NWS_USER_AGENT = "PeakCam/1.0 (contact@peakcam.io)"; // NWS requires a UA string

// Aborts a stuck NWS call after 5s so a slow/hung upstream can't hang the
// page render — the caller's try/catch turns the abort into the same
// `null` result as any other NWS failure, which callers already render
// around gracefully.
export const NWS_TIMEOUT_MS = 5_000;
