// Browser-level test for the session Timeline's idle breaks and time axis.
//
// Spawns the telemetry vite dev server, drives it with headless Chromium, and
// mocks /api/** with two sessions: the bundled short fixture (no idle breaks
// expected) and a synthetic 8-day session whose requests sit in short bursts
// separated by hours of idle time. Asserts on the real rendered text boxes
// that no two axis labels overlap, on the minimap and on the lanes chart.
//
// Run with `npm run test:e2e` (needs a Playwright Chromium:
// `npx playwright install chromium` once). E2E_SCREENSHOT_DIR opts into PNGs
// of the Timeline panel for visual review.

import { after, before, test } from "node:test"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { createServer } from "node:net"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { chromium } from "playwright"

const webDir = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
const { SESSION_SPANS_FIXTURE, FIXTURE_SESSION_ID } = await import(
  resolve(webDir, "src/telemetry/mock/session-spans-fixture.ts")
)

const LONG_SID = "fixture-session-long-idle"
const AUTH = "Basic " + Buffer.from("operator:correct").toString("base64")

// longIdleSession builds a deterministic 8-day-2-hour session: 44 bursts of a
// few back-to-back requests on the main conversation, twelve of them fanning
// out to a one-off sub-agent, with hours of idle time between bursts.
function longIdleSession() {
  let seed = 7
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    return seed / 0x7fffffff
  }
  const t0 = Date.parse("2026-12-08T09:55:57.000Z")
  const total = (8 * 24 + 2) * 3600 * 1000
  const bursts = 44
  const spans = []
  let n = 0
  const add = (conv, at, latency) => {
    spans.push({
      cid: `long-${++n}`,
      at: new Date(at).toISOString(),
      latency_ms: latency,
      ttfc_ms: Math.round(latency * 0.2),
      status: 200,
      model: "demo-model-large",
      finish_reason: "end_turn",
      session_id: LONG_SID,
      conversation_id: conv,
      parent_conversation_id: conv === LONG_SID ? null : LONG_SID,
      usage: { input: 1200, output: 200, cache_read: 0, cache_creation: 0 },
      output_parts: [{ type: "text", chars: 100 }],
      input_parts: [{ type: "text", chars: 40 }],
    })
  }
  for (let b = 0; b < bursts; b++) {
    // Burst starts spread across the window with jitter; the last burst is
    // pinned so the session ends exactly 8d 2h after it starts.
    const frac = b === 0 ? 0 : b === bursts - 1 ? 1 : (b + rnd() * 0.6) / bursts
    let at = t0 + Math.round(frac * (total - 240_000))
    const reqs = 2 + Math.floor(rnd() * 5)
    for (let r = 0; r < reqs; r++) {
      const latency = 4000 + Math.floor(rnd() * 30000)
      add(LONG_SID, at, latency)
      if (r === 1 && b % 4 === 1) add(`long-agent-${b}`, at + 1500, 6000 + Math.floor(rnd() * 20000))
      at += latency + 800 + Math.floor(rnd() * 9000)
    }
  }
  return spans
}

const SESSIONS = new Map([
  [FIXTURE_SESSION_ID, SESSION_SPANS_FIXTURE],
  [LONG_SID, longIdleSession()],
])

function freePort() {
  return new Promise((res, rej) => {
    const srv = createServer()
    srv.once("error", rej)
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address()
      srv.close(() => res(port))
    })
  })
}

let vite
let browser
let baseURL

before(async () => {
  const port = await freePort()
  baseURL = `http://127.0.0.1:${port}`
  vite = spawn(
    process.execPath,
    [resolve(webDir, "node_modules/vite/bin/vite.js"), "--config", "vite.telemetry.config.ts", "--host", "127.0.0.1", "--port", String(port), "--strictPort"],
    { cwd: webDir, stdio: ["ignore", "pipe", "pipe"] },
  )
  let log = ""
  vite.stdout.on("data", (d) => (log += d))
  vite.stderr.on("data", (d) => (log += d))
  const deadline = Date.now() + 60_000
  for (;;) {
    try {
      const r = await fetch(baseURL + "/", { headers: { accept: "text/html" } })
      if (r.ok) break
    } catch {
      /* not up yet */
    }
    if (Date.now() > deadline) throw new Error("vite dev server did not start:\n" + log)
    await new Promise((r) => setTimeout(r, 250))
  }
  browser = await chromium.launch({ headless: true })
})

after(async () => {
  await browser?.close()
  vite?.kill()
})

// openSession signs in through sessionStorage and lands on a session page
// whose /api/** is served from SESSIONS. UTC keeps the axis labels stable.
async function openSession(sid, width) {
  const ctx = await browser.newContext({
    viewport: { width, height: 1100 },
    deviceScaleFactor: 2,
    timezoneId: "UTC",
  })
  const page = await ctx.newPage()
  await page.addInitScript((v) => sessionStorage.setItem("slipspace.basic", v), AUTH.slice("Basic ".length))
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url())
    for (const [id, spans] of SESSIONS) {
      const prefix = `/api/v1/sessions/${encodeURIComponent(id)}/spans`
      if (url.pathname === prefix) return route.fulfill({ json: { spans, next_cursor: "" } })
      if (url.pathname.startsWith(prefix + "/")) {
        const cid = decodeURIComponent(url.pathname.slice(prefix.length + 1))
        const span = spans.find((s) => s.cid === cid)
        return span ? route.fulfill({ json: span }) : route.fulfill({ status: 404, body: "{}" })
      }
    }
    return route.fulfill({ status: 404, contentType: "application/json", body: "{}" })
  })
  await page.goto(`${baseURL}/sessions/${sid}`)
  await page.locator('svg[aria-label^="Timeline minimap"]').waitFor({ state: "visible", timeout: 20_000 })
  await page.evaluate(() => document.fonts.ready)
  await page.waitForLoadState("networkidle")
  return page
}

function timelinePanel(page) {
  return page.locator("div.flex.flex-col.gap-2", { has: page.locator('svg[aria-label^="Timeline minimap"]') }).last()
}

async function shot(page, name) {
  if (!process.env.E2E_SCREENSHOT_DIR) return
  await timelinePanel(page).screenshot({ path: resolve(process.env.E2E_SCREENSHOT_DIR, name), animations: "disabled" })
}

// overlaps returns every pair of axis labels in the svg whose rendered boxes
// intersect, as "a | b" strings. Labels on different rows never collide.
async function overlaps(page, svgSelector) {
  return page.locator(svgSelector).evaluate((svg) => {
    const boxes = [...svg.querySelectorAll("[data-axis-label]")].map((el) => {
      const r = el.getBoundingClientRect()
      return { text: el.textContent, l: r.left, r: r.right, t: r.top, b: r.bottom }
    })
    const out = []
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i]
        const b = boxes[j]
        if (a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b) out.push(`${a.text} | ${b.text}`)
      }
    }
    return { count: boxes.length, out }
  })
}

const MINI = 'svg[aria-label^="Timeline minimap"]'
const CHART = 'svg[aria-label="Per-conversation request timeline"]'

test("a short session keeps a continuous axis with no idle breaks", async () => {
  const page = await openSession(FIXTURE_SESSION_ID, 1600)
  await shot(page, "timeline-short.png")
  assert.equal(await page.locator("[data-idle-break]").count(), 0)
  for (const sel of [MINI, CHART]) {
    const r = await overlaps(page, sel)
    assert.ok(r.count >= 2, `${sel}: expected axis labels, got ${r.count}`)
    assert.deepEqual(r.out, [], `${sel}: overlapping labels`)
  }
  await page.context().close()
})

test("an 8-day session collapses idle time and keeps axis labels apart", async () => {
  for (const width of [1600, 1100]) {
    const page = await openSession(LONG_SID, width)
    await shot(page, `timeline-8d-${width}.png`)
    for (const sel of [MINI, CHART]) {
      assert.ok((await page.locator(`${sel} [data-idle-break]`).count()) > 0, `${sel}: expected idle breaks`)
      const r = await overlaps(page, sel)
      assert.ok(r.count >= 4, `${sel}: expected axis labels, got ${r.count}`)
      assert.deepEqual(r.out, [], `${sel}: overlapping labels at ${width}px`)
    }
    assert.match(await page.locator(CHART).textContent(), /idle \d/)
    await page.context().close()
  }
})

test("slicing and hover map through the compressed scale", async () => {
  const page = await openSession(LONG_SID, 1600)
  const mini = page.locator(MINI)
  const box = await mini.boundingBox()
  // Drag a slice across the middle third of the minimap.
  const y = box.y + box.height - 20
  await page.mouse.move(box.x + box.width * 0.4, y)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.6, y, { steps: 8 })
  await page.mouse.up()
  await page.getByRole("button", { name: "reset" }).waitFor()
  await shot(page, "timeline-8d-sliced.png")
  const r = await overlaps(page, CHART)
  assert.deepEqual(r.out, [], "overlapping labels in the sliced chart")

  // Every visible bar stays inside the plot and off the break markers.
  const clash = await page.locator(CHART).evaluate((svg) => {
    const breaks = [...svg.querySelectorAll("[data-idle-break]")].map((el) => el.getBoundingClientRect())
    let n = 0
    for (const bar of svg.querySelectorAll("rect.cursor-pointer")) {
      const b = bar.getBoundingClientRect()
      const mid = (b.left + b.right) / 2
      if (breaks.some((k) => mid > k.left + 1 && mid < k.right - 1)) n++
    }
    return n
  })
  assert.equal(clash, 0, "request bars drawn inside an idle break")

  // Hovering a bar shows the tooltip for that request.
  const bar = page.locator(`${CHART} rect.cursor-pointer`).first()
  await bar.hover()
  await page.getByText("click for detail").waitFor({ timeout: 5000 })

  // Over a break the crosshair names the idle stretch instead of an instant.
  const brk = await page.locator(`${CHART} [data-idle-break] rect`).first().boundingBox()
  await page.mouse.move(brk.x + brk.width / 2, brk.y + brk.height / 2)
  await page.locator(`${CHART} g[pointer-events="none"] text`).filter({ hasText: /^idle \d/ }).waitFor({ timeout: 5000 })

  // Ctrl-wheel zooms about the cursor: out to the whole session, then back in.
  const readout = page.locator("span.mono.tnum.font-semibold", { hasText: "→" }).last()
  const chart = await page.locator(CHART).boundingBox()
  await page.mouse.move(chart.x + chart.width / 2, chart.y + chart.height / 2)
  await page.keyboard.down("Control")
  for (let i = 0; i < 40; i++) {
    await page.mouse.wheel(0, 120)
    await page.waitForTimeout(20)
  }
  await page.waitForFunction((el) => !el.textContent.startsWith("slice"), await readout.elementHandle())
  assert.equal(await page.getByRole("button", { name: "reset" }).count(), 0)
  for (let i = 0; i < 6; i++) {
    await page.mouse.wheel(0, -120)
    await page.waitForTimeout(20)
  }
  await page.keyboard.up("Control")
  await page.getByRole("button", { name: "reset" }).waitFor()
  assert.deepEqual((await overlaps(page, CHART)).out, [], "overlapping labels after zooming")
  await page.context().close()
})
