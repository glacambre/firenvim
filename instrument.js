// Instruments webpack's bundles in place, so that running them collects
// coverage data.
// Usage: node instrument.js target/firefox
const fs = require("fs");
const path = require("path");
const { createInstrumenter } = require("istanbul-lib-instrument");

const SOURCE_MAP = /\/\/# sourceMappingURL=data:application\/json;[^,]*base64,(\S+)\s*$/;

const dir = process.argv[2];
if (dir === undefined) {
  throw new Error("Usage: node instrument.js <directory>");
}
const files = fs.readdirSync(dir).filter(file => file.endsWith(".js"));
if (files.length === 0) {
  throw new Error(`No javascript files to instrument in ${dir}.`);
}

for (const file of files) {
  const filePath = path.resolve(dir, file);
  const code = fs.readFileSync(filePath, "utf8");
  // Without webpack's source map, coverage data would be about the bundles
  // rather than about the typescript files.
  const match = code.match(SOURCE_MAP);
  if (match === null) {
    throw new Error(`${filePath} doesn't have an inline source map.`);
  }
  const sourceMap = JSON.parse(Buffer.from(match[1], "base64").toString());
  const instrumenter = createInstrumenter({
    compact: true,
    esModules: false,
    preserveComments: true,
    produceSourceMap: true,
  });
  const instrumented = instrumenter.instrumentSync(code.slice(0, match.index), filePath, sourceMap);
  // Instrumenting moves code around, so the source map has to be replaced.
  const newMap = Buffer.from(JSON.stringify(instrumenter.lastSourceMap())).toString("base64");
  fs.writeFileSync(filePath, `${instrumented}\n//# sourceMappingURL=data:application/json;charset=utf-8;base64,${newMap}\n`);
}
