/** Debug helper: load a page in headless Chromium and print console errors / page errors. Usage: node page-errors.mjs <url> */
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const url = process.argv[2] || "http://127.0.0.1:8080/modern/";
const browser = await chromium.launch();
const page = await browser.newPage();
page.on("pageerror", (e) => console.log("PAGEERROR", String(e.stack || e)));
page.on("console", (m) => console.log("CONSOLE", m.type(), m.text().slice(0, 300)));
page.on("requestfailed", (r) => console.log("REQFAILED", r.url(), r.failure()?.errorText));
await page.goto(url, { waitUntil: "load" });
await page.waitForTimeout(3000);
console.log("login options:", await page.locator("#login-user option").count());
await browser.close();
