// Render vector assets from the existing developer illustrations and brand glyph.
import { chromium } from "playwright";
import fs from "node:fs/promises";
import { catalog } from "../../apps/client/catalog.js";
const root = new URL("../../apps/client/", import.meta.url);
const gallery = await fs.readFile(new URL("gallery.html", root), "utf8");
const developers = Array.from(
  gallery.matchAll(/<svg[\s\S]*?<\/svg>/g),
  (m) => m[0],
);
const brand = await fs.readFile(new URL("mark.svg", root), "utf8");
const glyph = brand.match(/<path id="letters"[\s\S]*?\/>/)[0];
await fs.mkdir(new URL("ton-art/", root), { recursive: true });
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 480, height: 480 } });
  for (const item of catalog) {
    const i = item.index,
      hue = (195 + (i % 10) * 31) % 360;
    const badge =
      item.group === "names"
        ? '<text x="240" y="255" fill="white" font-size="' +
          Math.min(129, 650 / item.name.length) +
          '" letter-spacing="-2">' +
          item.name +
          "</text>"
        : '<g transform="translate(111 76) scale(.25)" fill="url(#foil)">' +
          glyph +
          "</g>";
    const art =
      item.group === "developer"
        ? developers[i]
        : `<svg viewBox="0 0 480 480" font-family="DejaVu Sans" font-weight="bold" text-anchor="middle">
 <defs><radialGradient id="depth" cx=".1" cy=".1" r="1.15"><stop stop-color="hsl(${hue} 78% 39%)"/><stop offset="1" stop-color="#060b17"/></radialGradient>
 <linearGradient id="foil" x2=".8" y2="1"><stop stop-color="white"/><stop offset=".5" stop-color="hsl(${hue} 95% 74%)"/><stop offset="1" stop-color="white"/></linearGradient></defs>
 <rect width="480" height="480" fill="url(#depth)"/>
 <g fill="none" stroke="#fff" opacity=".19" transform="rotate(${i * 13} 240 240)">${Array.from({ length: 18 }, (_, k) => '<ellipse cx="240" cy="240" rx="' + (109 + 10 * k) + '" ry="' + (173 + 6 * k) + '" transform="rotate(' + k * 5 + ' 240 240)"/>').join("")}</g>
 <text x="240" y="54" letter-spacing="6" fill="white" font-size="16">GYERT</text>
 ${badge}
 <text x="240" y="388" fill="white" font-size="25">${item.group === "names" ? "FREQUENCY" : item.name}</text>
 <text x="240" y="426" fill="white" opacity=".66" font-size="14" letter-spacing="4">TON · SANDBOX</text></svg>`;
    await page.setContent(
      "<style>body{margin:0}svg{display:block;width:100%}</style>" + art,
    );
    await page.screenshot({
      path: new URL("ton-art/" + item.id + ".png", root).pathname,
    });
  }
} finally {
  await browser.close();
}
