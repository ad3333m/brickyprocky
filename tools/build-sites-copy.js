// Builds the Google Sites copy of Glitch Alley: the arcade page as one file to
// paste into Sites (Insert > Embed > Embed code). Google hosts the page itself;
// games, covers and the catalog still load from glitchalley.pages.dev.
// The proxy can't run inside Sites (no service worker there), so WEB PROXY
// opens glitchalley.pages.dev in a new tab instead.
// Usage: node tools/build-sites-copy.js  ->  .cache/glitchalley-sites.html
import fs from "node:fs";
import path from "node:path";
const __dirname = import.meta.dirname;
const HOST = "https://glitchalley.pages.dev/";
let s = fs.readFileSync(path.join(__dirname, "../docs/arcade/index.html"), "utf8");
const swap = (a, b) => {
  if (!s.includes(a)) throw new Error("build-sites-copy: page changed, can't find: " + a.slice(0, 60));
  s = s.replace(a, b);
};
swap(`var ROOT = new URL("../", location.href).pathname;`, `var ROOT = "${HOST}";`);
swap(`        if ((m = h.match(/^browse\\/(.+)$/))) return browse(m[1]);`,
  `        if (h === "web" || /^browse\\//.test(h)) { window.open("${HOST}#" + location.hash.slice(1), "_blank"); location.hash = ""; return; }`);
const out = path.join(__dirname, "../.cache/glitchalley-sites.html");
fs.writeFileSync(out, s);
console.log("built", out, s.length, "bytes");
