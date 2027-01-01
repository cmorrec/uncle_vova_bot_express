const esbuild = require("esbuild");
const env = "lambda";

esbuild
  .build({
    entryPoints: [`./src/${env}.ts`],
    outfile: `./index.js`,
    bundle: true,
    platform: "node",
    target: "node22",
    format: "cjs",
    // path aliases are resolved by esbuild itself
    tsconfig: "./tsconfig.json",
  })
  .catch(() => process.exit(1));
