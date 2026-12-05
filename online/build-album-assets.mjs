// Vendor only the pinned browser libraries and their public decoder/font resources.
import { createHash } from "node:crypto";
import { copyFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url)), files = [];
async function copy(source, destination) {
  const target = join(root, destination); await mkdir(dirname(target), { recursive: true }); await copyFile(source, target);
  files.push(destination.replaceAll("\\", "/"));
}
async function tree(source, destination) {
  for (const item of await readdir(source, { withFileTypes: true })) {
    if (item.isDirectory()) await tree(join(source, item.name), destination + "/" + item.name);
    else if (item.isFile() && !item.name.endsWith(".map")) await copy(join(source, item.name), destination + "/" + item.name);
  }
}
const flip = join(root, "node_modules/page-flip"), pdf = join(root, "node_modules/pdfjs-dist");
const flipPackage = JSON.parse(await readFile(join(flip, "package.json"), "utf8")), pdfPackage = JSON.parse(await readFile(join(pdf, "package.json"), "utf8"));
if (flipPackage.version !== "2.0.7" || pdfPackage.version !== "6.5.438") throw new Error("Re-review vendor files before changing the pinned album libraries.");
await copy(join(flip, "dist/js/page-flip.browser.js"), "vendor/page-flip/page-flip.browser.js");
await copy(join(flip, "LICENSE"), "vendor/page-flip/LICENSE");
for (const name of ["pdf.mjs", "pdf.worker.mjs", "pdf.renderer.mjs"]) await copy(join(pdf, "legacy/build", name), "vendor/pdfjs/" + name);
await copy(join(pdf, "LICENSE"), "vendor/pdfjs/LICENSE");
for (const directory of ["cmaps", "standard_fonts", "wasm", "iccs"]) await tree(join(pdf, directory), "vendor/pdfjs/" + directory);
const hashes = Object.fromEntries(await Promise.all(files.map(async name => [name, createHash("sha256").update(await readFile(join(root, name))).digest("hex")])));
await writeFile(join(root, "vendor/album-vendor.json"), JSON.stringify({ libraries: { "page-flip": flipPackage.version, "pdfjs-dist": pdfPackage.version }, files: files.sort(), sha256: hashes }, null, 2) + "\n");
console.log(`Prepared ${files.length} local open-source album assets.`);
