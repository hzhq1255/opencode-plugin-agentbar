import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import babel from "@babel/core";
import typescriptPreset from "@babel/preset-typescript";
import solidPreset from "babel-preset-solid";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
for (const filename of ["benchmark.ts", "tui.tsx"]) {
  await build(filename);
}

async function build(filename) {
  const sourcePath = path.join(__dirname, "src", filename);
  const outPath = path.join(__dirname, "dist", filename.replace(/\.tsx?$/, ".js"));

  const source = await fs.readFile(sourcePath, "utf8");
  const transformed = await babel.transformAsync(source, {
    filename: sourcePath,
    configFile: false,
    babelrc: false,
    presets: [[solidPreset, { moduleName: "@opentui/solid", generate: "universal" }], [typescriptPreset]],
  });

  if (!transformed?.code) {
    throw new Error("Babel transform returned empty output");
  }

  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await fs.writeFile(outPath, `${transformed.code}\n`);
  console.log(`built ${path.relative(__dirname, outPath)}`);
}
