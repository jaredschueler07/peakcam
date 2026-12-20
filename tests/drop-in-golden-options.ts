// Only the explicitly marked Apple Silicon floating-point fixtures are
// platform sensitive. Never filter all tests by words in their titles.
export const goldenOptions = {
  skip: process.env.GITHUB_ACTIONS === "true" && process.platform === "linux" && process.arch === "x64"
    ? "Apple Silicon golden trace differs on Linux x64"
    : false,
};
