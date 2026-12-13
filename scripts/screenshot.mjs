// Smoke test: open the page, save viewport screenshots (desktop 1440x900, mobile 390x844) plus a
// full-page mobile shot, and report layout problems (body scroll on desktop, horizontal overflow).
// Needs `playwright` resolvable from this file's location and a running server on BASE_URL.
import { chromium } from "playwright";
const base = process.env.BASE_URL ?? "http://127.0.0.1:3000";
const out = process.env.OUT_DIR ?? "shots";
const browser = await chromium.launch();
for (const [name, viewport, mobile] of [["desktop", { width: 1440, height: 900 }, false], ["mobile", { width: 390, height: 844 }, true]]) {
  const page = await browser.newPage({ viewport, deviceScaleFactor: 2, isMobile: mobile, hasTouch: mobile, colorScheme: "light", locale: "zh-CN", timezoneId: "Asia/Shanghai" });
  await page.goto(base, { waitUntil: "networkidle" });
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${out}/${name}.png` });
  if (mobile) await page.screenshot({ path: `${out}/${name}-full.png`, fullPage: true });
  const report = await page.evaluate(() => {
    const docW = document.documentElement.clientWidth;
    const overflow = [...document.querySelectorAll("body *")]
      .filter((el) => el.getBoundingClientRect().right > docW + 1)
      .map((el) => el.tagName + "." + String(el.className).slice(0, 40));
    const clipped = [...document.querySelectorAll(".truncate")].filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent);
    return { scrollHeight: document.documentElement.scrollHeight, innerHeight: window.innerHeight, overflow: overflow.slice(0, 10), clipped: clipped.slice(0, 10) };
  });
  console.log(name, JSON.stringify(report));
  await page.close();
}
const res = await fetch(`${base}/api/public`);
console.log("api/public", res.status, (await res.text()).length, "bytes");
await browser.close();
