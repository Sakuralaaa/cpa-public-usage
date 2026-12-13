// Smoke test: open the page and save screenshots, then report layout problems
// (body scroll on desktop, horizontal overflow, truncated text, theme applied before paint).
// Needs `playwright` resolvable from this file's location and a running server on BASE_URL.
//   SCENARIO=rich|sparse  (prefix for file names)   THEMES=light,dark   SIZES=1440x900,1920x1080,1280x720,390x844
import { chromium } from "playwright";
const base = process.env.BASE_URL ?? "http://127.0.0.1:3000";
const out = process.env.OUT_DIR ?? "shots";
const scenario = process.env.SCENARIO ?? "rich";
const themes = (process.env.THEMES ?? "light,dark").split(",");
const sizes = (process.env.SIZES ?? "1440x900,1920x1080,1280x720,390x844").split(",");
const browser = await chromium.launch();
for (const theme of themes) {
  for (const size of sizes) {
    const [width, height] = size.split("x").map(Number);
    const mobile = width < 600;
    const page = await browser.newPage({
      viewport: { width, height },
      deviceScaleFactor: mobile ? 2 : 1,
      isMobile: mobile,
      hasTouch: mobile,
      colorScheme: theme === "dark" ? "dark" : "light",
      locale: "zh-CN",
      timezoneId: "America/New_York", // deliberately not the display zone: labels must follow TIME_ZONE
    });
    const errors = [];
    page.on("console", (m) => m.type() === "error" && errors.push(m.text().slice(0, 160)));
    page.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));
    await page.goto(base, { waitUntil: "networkidle" });
    await page.waitForTimeout(400);
    const name = `${out}/${scenario}-${theme}-${width}.png`;
    await page.screenshot({ path: name });
    if (mobile) await page.screenshot({ path: name.replace(".png", "-full.png"), fullPage: true });
    const report = await page.evaluate(() => {
      const docW = document.documentElement.clientWidth;
      const overflow = [...document.querySelectorAll("body *")]
        .filter((el) => el.getBoundingClientRect().right > docW + 1)
        .map((el) => el.tagName + "." + String(el.className).slice(0, 40));
      const clipped = [...document.querySelectorAll(".truncate")].filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent);
      return { theme: document.documentElement.dataset.theme, scrollHeight: document.documentElement.scrollHeight, innerHeight: window.innerHeight, overflow: overflow.slice(0, 10), clipped: clipped.slice(0, 10) };
    });
    console.log(name, JSON.stringify({ ...report, errors }));
    if (process.env.RANGES && !mobile) {
      for (const r of ["7d", "30d"]) {
        await page.getByRole("button", { name: r, exact: true }).first().click();
        await page.waitForTimeout(300);
        await page.screenshot({ path: name.replace(".png", `-${r}.png`) });
      }
    }
    await page.close();
  }
}
await browser.close();
