// Turns the coverage data collected by `npm run test-firefox` into an html
// report, written to coverage/index.html.
const fs = require("fs");
const path = require("path");
const { createCoverageMap } = require("istanbul-lib-coverage");
const { createContext } = require("istanbul-lib-report");
const { createSourceMapStore } = require("istanbul-lib-source-maps");
const reports = require("istanbul-reports");

async function main() {
  const results = path.join(__dirname, ".nyc_output", "results");
  const bundleCoverage = createCoverageMap(JSON.parse(fs.readFileSync(results, "utf8")));
  const coverageMap = await createSourceMapStore().transformCoverage(bundleCoverage);
  // Ignore webpack's runtime and node_modules.
  const src = path.join(__dirname, "src") + path.sep;
  coverageMap.filter(file => file.startsWith(src));
  const context = createContext({ dir: path.join(__dirname, "coverage"), coverageMap });
  reports.create("html").execute(context);
  reports.create("text-summary").execute(context);
}

main().catch(e => {
  console.error(e.message);
  process.exitCode = 1;
});
