const { buildSync } = require('esbuild');
const fs = require('fs');
const path = require('path');

const folder = path.join(__dirname, '../src/instagram');
const output = path.join(folder, 'page-script.generated.mjs');

/** Bundles `page-script.ts` into a string that the app can put into the web page. */
function buildPageScript() {
  const { outputFiles } = buildSync({
    entryPoints: [path.join(folder, 'page-script.ts')],
    bundle: true,
    write: false,
    format: 'iife',
    globalName: 'TouchGrass',
    // The oldest iOS version that the app supports, and an Android System WebView of similar age.
    target: ['safari16.4', 'chrome105'],
  });
  const code = `// Generated from page-script.ts by scripts/build-page-script.js. Do not edit.
export const PAGE_SCRIPT = ${JSON.stringify(outputFiles[0].text)};
`;
  if (fs.existsSync(output) && fs.readFileSync(output, 'utf8') === code) return;
  // Replace the file in one step, as another command may be reading it.
  const temporary = `${output}.${process.pid}`;
  fs.writeFileSync(temporary, code);
  fs.renameSync(temporary, output);
}

module.exports = { buildPageScript };

if (require.main === module) buildPageScript();
