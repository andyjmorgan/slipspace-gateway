// Unit tests for the session Timeline's gap-compression scale and tick
// selection (src/lib/timeline-scale.ts). Run with `npm test`.

process.env.TZ = "UTC"

import { test } from "node:test"
import assert from "node:assert/strict"
import {
  MAX_THRESHOLD_S,
  MIN_IDLE_S,
  NICE_STEPS_S,
  buildScale,
  buildTicks,
  findBreaks,
  fmtIdle,
  fmtIdleShort,
  idleGaps,
  idleThreshold,
  layoutBreakLabels,
  type AxisTick,
  type Interval,
} from "../src/lib/timeline-scale.ts"

const MIN = 60
const HOUR = 3600
const DAY = 86400
// 10.5px IBM Plex Mono advances 0.6em per character.
const measure = (s: string) => s.length * 6.3
const T0 = Date.parse("2026-12-08T09:55:57.000Z")

// burst lays n back-to-back 20s requests 5s apart, starting at t.
function burst(t: number, n: number): Interval[] {
  return Array.from({ length: n }, (_, i) => ({ t0: t + i * 25, t1: t + i * 25 + 20 }))
}

// longSession is bursts of requests separated by the given idle hours.
function longSession(idleHours: number[]): Interval[] {
  const out: Interval[] = []
  let t = 0
  for (const h of [0, ...idleHours]) {
    t += h * HOUR
    const b = burst(t, 6)
    out.push(...b)
    t = b[b.length - 1].t1
  }
  return out
}

test("idleGaps is the complement of the union, across overlapping rows", () => {
  const gaps = idleGaps([
    { t0: 0, t1: 10 },
    { t0: 5, t1: 30 },
    { t0: 40, t1: 50 },
    { t0: 45, t1: 48 },
    { t0: 90, t1: 95 },
  ])
  assert.deepEqual(gaps, [
    { t0: 30, t1: 40 },
    { t0: 50, t1: 90 },
  ])
})

test("idleThreshold: floor, median multiple, and cap", () => {
  assert.equal(idleThreshold([]), MIN_IDLE_S)
  // Seconds-apart requests: the floor of a few minutes applies.
  assert.equal(idleThreshold([2, 3, 5, 8, 4000]), MIN_IDLE_S)
  // Requests normally 8 minutes apart: 4x the median, so they stay to scale.
  assert.equal(idleThreshold([6 * MIN, 8 * MIN, 10 * MIN]), 32 * MIN)
  // A sparse session of hours-apart requests still collapses: capped at 1h.
  assert.equal(idleThreshold([4 * HOUR, 4 * HOUR, 5 * HOUR]), MAX_THRESHOLD_S)
})

test("findBreaks leaves a short session unbroken", () => {
  const spans = [...burst(0, 8), ...burst(260, 4), ...burst(600, 3)]
  assert.deepEqual(findBreaks(spans), [])
})

test("findBreaks leaves a slow but steady session unbroken", () => {
  const spans = Array.from({ length: 12 }, (_, i) => ({ t0: i * 8 * MIN, t1: i * 8 * MIN + 30 }))
  assert.deepEqual(findBreaks(spans), [])
})

test("findBreaks collapses long idle stretches and never cuts a request", () => {
  const spans = longSession([14, 3, 30, 0.5])
  // A request in another row that runs straight through one idle stretch.
  const bridge = { t0: spans[5].t1 - 5, t1: spans[6].t0 + 5 }
  const breaks = findBreaks([...spans, bridge])
  assert.equal(breaks.length, 3)
  // The 14h stretch is bridged, so it is not idle; the half hour still is.
  assert.deepEqual(
    breaks.map((b) => +((b.t1 - b.t0) / HOUR).toFixed(1)),
    [3, 30, 0.5],
  )
  for (const b of breaks) {
    for (const s of [...spans, bridge]) {
      assert.ok(s.t1 <= b.t0 || s.t0 >= b.t1, "a request overlaps a break")
    }
  }
})

test("buildScale without breaks is the plain linear scale", () => {
  const s = buildScale({ d0: 100, d1: 300, breaks: [], x0: 50, width: 1000 })
  assert.equal(s.segments.length, 1)
  assert.equal(s.x(100), 50)
  assert.equal(s.x(200), 550)
  assert.equal(s.x(300), 1050)
  assert.equal(s.t(550), 200)
  // Out-of-window inputs clamp.
  assert.equal(s.x(0), 50)
  assert.equal(s.t(5000), 300)
})

test("buildScale: forward and inverse mapping through breaks", () => {
  const spans = longSession([14, 3, 30])
  const breaks = findBreaks(spans)
  const d1 = spans[spans.length - 1].t1
  const s = buildScale({ d0: 0, d1, breaks, x0: 122, width: 1000 })
  const br = s.segments.filter((g) => g.kind === "break")
  assert.equal(br.length, 3)
  // Breaks are fixed-width whatever they skip; activity shares the rest.
  for (const b of br) assert.equal(Math.round(b.x1 - b.x0), 24)
  const act = s.segments.filter((g) => g.kind === "active")
  for (const a of act) assert.ok(Math.abs(a.x1 - a.x0 - (1000 - 72) / 4) < 1e-6)
  // Segments tile the plot edge to edge.
  assert.equal(s.segments[0].x0, 122)
  assert.equal(s.segments[s.segments.length - 1].x1, 1122)
  for (let i = 1; i < s.segments.length; i++) {
    assert.ok(Math.abs(s.segments[i].x0 - s.segments[i - 1].x1) < 1e-9)
  }
  // Monotonic and continuous forward map.
  let prev = -Infinity
  for (let t = 0; t <= d1; t += d1 / 4000) {
    const x = s.x(t)
    assert.ok(x >= prev, `x not monotonic at t=${t}`)
    prev = x
  }
  // Round trips, inside activity and inside a break.
  for (const span of spans) {
    for (const t of [span.t0, (span.t0 + span.t1) / 2, span.t1]) {
      assert.ok(Math.abs(s.t(s.x(t)) - t) < 1e-3, `round trip at t=${t}`)
    }
  }
  const midBreak = (breaks[0].t0 + breaks[0].t1) / 2
  assert.ok(Math.abs(s.t(s.x(midBreak)) - midBreak) < 1e-3)
  for (let px = 122; px <= 1122; px += 7.3) {
    assert.ok(Math.abs(s.x(s.t(px)) - px) < 1e-6, `round trip at px=${px}`)
  }
  // Every request keeps a positive width and stays clear of the breaks.
  for (const span of spans) {
    const a = s.x(span.t0)
    const b = s.x(span.t1)
    assert.ok(b > a)
    for (const k of br) assert.ok(b <= k.x0 + 1e-9 || a >= k.x1 - 1e-9)
  }
})

test("buildScale clips breaks to the window and drops them when it is all idle", () => {
  const breaks = [{ t0: 1000, t1: 60000 }]
  const edge = buildScale({ d0: 30000, d1: 61000, breaks, x0: 0, width: 800 })
  assert.equal(edge.segments[0].kind, "break")
  assert.equal(edge.segments[0].t0, 30000)
  assert.deepEqual(edge.segments[0].gap, breaks[0])
  assert.equal(edge.segments[1].kind, "active")
  const idle = buildScale({ d0: 2000, d1: 3000, breaks, x0: 0, width: 800 })
  assert.equal(idle.segments.length, 1)
  assert.equal(idle.x(2500), 400)
})

test("buildScale shrinks break markers to fit, and never leaves one to scale", () => {
  const spans = longSession(Array.from({ length: 30 }, (_, i) => 2 + (i % 5)))
  const d1 = spans[spans.length - 1].t1
  for (const width of [1000, 400, 100]) {
    const s = buildScale({ d0: 0, d1, breaks: findBreaks(spans), x0: 0, width })
    const br = s.segments.filter((g) => g.kind === "break")
    assert.equal(br.length, 30)
    for (const b of br) assert.ok(Math.abs(b.x1 - b.x0 - (0.4 * width) / 30) < 1e-6)
    // The 31 bursts are the same length, so they share the rest evenly.
    for (const a of s.segments.filter((g) => g.kind === "active")) {
      assert.ok(Math.abs(a.x1 - a.x0 - (0.6 * width) / 31) < 1e-6)
    }
  }
})

test("buildScale keeps a lone short request visible", () => {
  const spans = [...burst(0, 200), { t0: 20 * HOUR, t1: 20 * HOUR + 2 }, ...burst(40 * HOUR, 200)]
  const d1 = spans[spans.length - 1].t1
  const s = buildScale({ d0: 0, d1, breaks: findBreaks(spans), x0: 0, width: 1000 })
  const lone = s.segments.filter((g) => g.kind === "active")[1]
  assert.ok(lone.x1 - lone.x0 >= 6 - 1e-9)
})

// assertReadable checks the labelled ticks: in order, inside the bounds, and
// never closer than their widths plus padding.
function assertReadable(ticks: AxisTick[], lo: number, hi: number, pad: number, what: string) {
  const labelled = ticks.filter((k) => k.label != null).sort((a, b) => a.lx - b.lx)
  assert.ok(labelled.length >= 2, `${what}: expected at least two labels, got ${labelled.length}`)
  for (const k of labelled) {
    assert.ok(k.w >= measure(k.label!), `${what}: label wider than its box`)
    if (k.date) assert.ok(k.w >= measure(k.date), `${what}: date wider than its box`)
    assert.ok(k.lx - k.w / 2 >= lo - 1e-9 && k.lx + k.w / 2 <= hi + 1e-9, `${what}: label out of bounds`)
  }
  for (let i = 1; i < labelled.length; i++) {
    const a = labelled[i - 1]
    const b = labelled[i]
    assert.ok(
      b.lx - b.w / 2 - (a.lx + a.w / 2) >= pad - 1e-9,
      `${what}: "${a.label}" and "${b.label}" overlap`,
    )
  }
}

// stepOf returns the spacing between consecutive round ticks.
function stepOf(ticks: AxisTick[]): number {
  const round = ticks.filter((k) => !k.anchor)
  return Math.round(round[1].t - round[0].t)
}

const SPANS: [string, number, number][] = [
  ["10 minutes", 10 * MIN, 60],
  ["3 hours", 3 * HOUR, 600],
  ["8 days", 8 * DAY + 2 * HOUR, 12 * HOUR],
  ["30 days", 30 * DAY, 2 * DAY],
]

for (const [name, span, wantStep] of SPANS) {
  test(`ticks do not overlap over ${name}, linear`, () => {
    for (const width of [854, 1200, 1800]) {
      const s = buildScale({ d0: 0, d1: span, breaks: [], x0: 122, width })
      const o = { t0ms: T0, measure, pad: 10, showDates: span > DAY, lo: 60, hi: 122 + width + 24 }
      const ticks = buildTicks(s, o)
      assertReadable(ticks, o.lo, o.hi, 10, `${name} @${width}`)
      assert.ok(NICE_STEPS_S.includes(stepOf(ticks)), `${name} @${width}: step not in the nice set`)
      // Every round tick is labelled: the step was chosen so they all fit.
      assert.ok(ticks.every((k) => k.label != null))
    }
    const s = buildScale({ d0: 0, d1: span, breaks: [], x0: 122, width: 1200 })
    const ticks = buildTicks(s, { t0ms: T0, measure, showDates: span > DAY, lo: 60, hi: 1346 })
    assert.equal(stepOf(ticks), wantStep)
  })

  test(`ticks do not overlap over ${name}, with idle breaks`, () => {
    // Bursts spread over the span with idle time between them.
    const n = 12
    const spans: Interval[] = []
    for (let i = 0; i < n; i++) spans.push(...burst((i / (n - 1)) * (span - 150), 6))
    const breaks = findBreaks(spans)
    for (const width of [854, 1200, 1800]) {
      const s = buildScale({ d0: 0, d1: span, breaks, x0: 122, width })
      const o = { t0ms: T0, measure, pad: 10, showDates: span > DAY, lo: 60, hi: 122 + width + 24 }
      assertReadable(buildTicks(s, o), o.lo, o.hi, 10, `${name} @${width} broken`)
      const labels = layoutBreakLabels(s, { measure, pad: 8, lo: 122, hi: 122 + width })
      for (let i = 1; i < labels.length; i++) {
        const gap = labels[i].x - labels[i].w / 2 - (labels[i - 1].x + labels[i - 1].w / 2)
        assert.ok(gap >= 8 - 1e-9, `${name} @${width}: break labels overlap`)
      }
    }
  })
}

test("ticks: HH:mm within a day, seconds when zoomed in, dates on day changes", () => {
  const lin = (span: number, showDates: boolean) =>
    buildTicks(buildScale({ d0: 0, d1: span, breaks: [], x0: 122, width: 1200 }), {
      t0ms: T0,
      measure,
      showDates,
      lo: 60,
      hi: 1346,
    })
  const hours = lin(3 * HOUR, false)
  assert.deepEqual(hours.slice(0, 3).map((k) => k.label), ["10:00", "10:10", "10:20"])
  assert.ok(hours.every((k) => k.date == null))
  const secs = lin(90, false)
  assert.match(secs[0].label!, /^09:5\d:\d\d$/)
  // 8 days: the first label and each midnight carry the date.
  const days = lin(8 * DAY + 2 * HOUR, true)
  assert.equal(days[0].label, "12:00")
  assert.equal(days[0].date, "8 Dec")
  const dated = days.filter((k) => k.date)
  assert.deepEqual(dated.map((k) => k.date).slice(0, 3), ["8 Dec", "9 Dec", "10 Dec"])
  assert.ok(dated.slice(1).every((k) => k.label === "00:00"))
  // 30 days: whole-day ticks are labelled with the date itself.
  const month = lin(30 * DAY, true)
  assert.match(month[0].label!, /^\d+ Dec$/)
  assert.ok(month.every((k) => k.date == null))
})

test("ticks restart after each break with the segment's start time", () => {
  const spans = longSession([14, 30])
  const d1 = spans[spans.length - 1].t1
  const s = buildScale({ d0: 0, d1, breaks: findBreaks(spans), x0: 122, width: 1200 })
  const ticks = buildTicks(s, { t0ms: T0, measure, showDates: true, lo: 60, hi: 1346 })
  const anchors = ticks.filter((k) => k.anchor)
  const active = s.segments.filter((g) => g.kind === "active")
  assert.deepEqual(anchors.map((k) => k.t), active.slice(1).map((g) => g.t0))
  assert.ok(anchors.every((k) => k.label != null))
  // 09:55:57 + 145s burst + 14h idle, then the next day after 30h more.
  assert.equal(anchors[0].label, "23:58:22")
  assert.equal(anchors[0].date, null)
  assert.equal(anchors[1].date, "10 Dec")
  // No tick falls inside a break.
  for (const k of ticks) {
    for (const g of s.segments) {
      if (g.kind === "break") assert.ok(k.t <= g.t0 || k.t >= g.t1)
    }
  }
})

test("idle durations", () => {
  assert.equal(fmtIdle(14 * HOUR), "14h")
  assert.equal(fmtIdle(14 * HOUR + 20 * MIN), "14h")
  assert.equal(fmtIdle(90 * MIN), "1h 30m")
  assert.equal(fmtIdle(3 * DAY + 2 * HOUR), "3d 2h")
  assert.equal(fmtIdle(7 * MIN), "7m")
  assert.equal(fmtIdleShort(3 * DAY + 2 * HOUR), "3d")
  assert.equal(fmtIdleShort(90 * MIN), "2h")
  assert.equal(fmtIdleShort(7 * MIN), "7m")
})
