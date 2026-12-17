// Time scale and axis for the session Timeline (minimap + lanes chart).
//
// Two problems this solves. A session that runs for days is mostly idle, so a
// linear axis squeezes every request into a sliver; and a tick step picked
// from the time span alone stacks labels on top of each other once the span
// outgrows the step ladder. So:
//
//   - findBreaks picks the idle stretches worth collapsing, and buildScale
//     maps time to pixels with each of them drawn as a fixed-width break;
//   - buildTicks picks a nice step per stretch of activity from the pixels it
//     actually has, and only keeps labels that fit.
//
// Everything here is pure and DOM-free: times are session-relative seconds,
// text width comes from an injected measure function.

// Interval is a closed time range in session-relative seconds.
export type Interval = { t0: number; t1: number }

// MIN_IDLE_S is the shortest idle stretch that can ever become a break: below
// a few minutes a pause is part of the session's rhythm.
export const MIN_IDLE_S = 300
// MEDIAN_FACTOR scales the median idle gap into the threshold, so a session
// whose requests are normally minutes apart keeps those gaps to scale.
export const MEDIAN_FACTOR = 4
// MAX_THRESHOLD_S caps the threshold. No request runs for an hour, so an idle
// hour is never rhythm, however sparse the session.
export const MAX_THRESHOLD_S = 3600

// idleGaps returns the stretches inside the intervals' overall extent where no
// interval is in flight, in time order.
export function idleGaps(intervals: Interval[]): Interval[] {
  const sorted = intervals.filter((i) => i.t1 >= i.t0).sort((a, b) => a.t0 - b.t0)
  const gaps: Interval[] = []
  let end = -Infinity
  for (const i of sorted) {
    if (end !== -Infinity && i.t0 > end) gaps.push({ t0: end, t1: i.t0 })
    end = Math.max(end, i.t1)
  }
  return gaps
}

// idleThreshold is the idle duration from which a gap is collapsed: a few
// times the median gap, never under MIN_IDLE_S nor over MAX_THRESHOLD_S.
export function idleThreshold(gapDurations: number[]): number {
  if (!gapDurations.length) return MIN_IDLE_S
  const s = [...gapDurations].sort((a, b) => a - b)
  const median = s[Math.floor(s.length / 2)]
  return Math.max(MIN_IDLE_S, Math.min(MAX_THRESHOLD_S, MEDIAN_FACTOR * median))
}

// findBreaks returns the idle gaps to collapse. They are gaps in the union of
// every interval, so no interval ever overlaps a break.
export function findBreaks(intervals: Interval[]): Interval[] {
  const gaps = idleGaps(intervals)
  const threshold = idleThreshold(gaps.map((g) => g.t1 - g.t0))
  return gaps.filter((g) => g.t1 - g.t0 >= threshold)
}

// Segment is one piece of the scale: a stretch of activity drawn to scale, or
// an idle break drawn at a fixed width. gap is the whole idle stretch a break
// belongs to, which is longer than [t0, t1] when the window clips it.
export type Segment = {
  kind: "active" | "break"
  t0: number
  t1: number
  x0: number
  x1: number
  gap?: Interval
}

// BrokenScale maps the window [d0, d1] onto [x0, x0 + width]. x and t are
// continuous, monotonic inverses of each other; both clamp to the window.
export type BrokenScale = {
  d0: number
  d1: number
  x0: number
  x1: number
  segments: Segment[]
  x: (t: number) => number
  t: (px: number) => number
}

export type ScaleOptions = {
  d0: number
  d1: number
  breaks: Interval[]
  x0: number
  width: number
  // Break markers are maxBreakPx wide until together they would take more
  // than maxBreakFrac of the width; past that they all shrink to fit.
  maxBreakPx?: number
  maxBreakFrac?: number
  // minSegPx keeps a lone short request visible next to a long busy stretch.
  minSegPx?: number
}

// buildScale lays the window out as active segments separated by breaks.
// Every break in the window is collapsed, however many there are: one left to
// scale would take the width back from the activity around it.
export function buildScale(o: ScaleOptions): BrokenScale {
  const { d0, x0, width } = o
  const d1 = Math.max(o.d1, d0 + 1e-6)
  const maxBreakPx = o.maxBreakPx ?? 24
  const maxBreakFrac = o.maxBreakFrac ?? 0.4
  const minSegPx = o.minSegPx ?? 6

  let kept = o.breaks
    .map((b) => ({ t0: Math.max(b.t0, d0), t1: Math.min(b.t1, d1), gap: b }))
    .filter((b) => b.t1 > b.t0)
    .sort((a, b) => a.t0 - b.t0)
  // A window that is all idle has nothing to compress.
  if (kept.some((b) => b.t0 <= d0 && b.t1 >= d1)) kept = []
  const breakPx = kept.length ? Math.min(maxBreakPx, (maxBreakFrac * width) / kept.length) : 0

  const parts: { kind: "active" | "break"; t0: number; t1: number; gap?: Interval }[] = []
  let cur = d0
  for (const b of kept) {
    if (b.t0 > cur) parts.push({ kind: "active", t0: cur, t1: b.t0 })
    parts.push({ kind: "break", t0: b.t0, t1: b.t1, gap: b.gap })
    cur = b.t1
  }
  if (d1 > cur) parts.push({ kind: "active", t0: cur, t1: d1 })

  // Active segments share what the breaks leave, in proportion to their
  // duration, with the ones that would fall under minSegPx raised to it.
  const active = parts.filter((p) => p.kind === "active")
  const avail = width - kept.length * breakPx
  const floor = active.length ? Math.min(minSegPx, avail / active.length) : 0
  const pinned = new Set<number>()
  for (;;) {
    const free = active.filter((_, i) => !pinned.has(i))
    const total = free.reduce((a, p) => a + (p.t1 - p.t0), 0)
    const rest = avail - pinned.size * floor
    let grew = false
    active.forEach((p, i) => {
      if (!pinned.has(i) && ((p.t1 - p.t0) / total) * rest < floor) {
        pinned.add(i)
        grew = true
      }
    })
    if (!grew || pinned.size === active.length) break
  }
  const freeTotal = active.reduce((a, p, i) => a + (pinned.has(i) ? 0 : p.t1 - p.t0), 0)
  const freePx = avail - pinned.size * floor

  const segments: Segment[] = []
  let x = x0
  let ai = 0
  for (const p of parts) {
    let w = breakPx
    if (p.kind === "active") {
      w = pinned.has(ai) ? floor : ((p.t1 - p.t0) / freeTotal) * freePx
      ai++
    }
    segments.push({ ...p, x0: x, x1: x + w })
    x += w
  }
  const last = segments[segments.length - 1]
  last.x1 = x0 + width

  const find = (v: number, lo: "t0" | "x0", hi: "t1" | "x1"): Segment => {
    let a = 0
    let b = segments.length - 1
    while (a < b) {
      const m = (a + b) >> 1
      if (v > segments[m][hi]) a = m + 1
      else b = m
    }
    return v < segments[a][lo] && a > 0 ? segments[a - 1] : segments[a]
  }
  return {
    d0,
    d1,
    x0,
    x1: x0 + width,
    segments,
    x: (t) => {
      const v = Math.max(d0, Math.min(d1, t))
      const s = find(v, "t0", "t1")
      return s.x0 + ((v - s.t0) / (s.t1 - s.t0)) * (s.x1 - s.x0)
    },
    t: (px) => {
      const v = Math.max(x0, Math.min(x0 + width, px))
      const s = find(v, "x0", "x1")
      return s.x1 > s.x0 ? s.t0 + ((v - s.x0) / (s.x1 - s.x0)) * (s.t1 - s.t0) : s.t0
    },
  }
}

// ─────────────────────────────────────────────────────────────────────────
// Axis ticks
// ─────────────────────────────────────────────────────────────────────────

const DAY_S = 86400

// NICE_STEPS_S is the tick step ladder, in seconds: seconds, minutes, hours,
// then whole days.
export const NICE_STEPS_S = [
  1, 2, 5, 10, 15, 30,
  60, 120, 300, 600, 900, 1800,
  3600, 7200, 10800, 21600, 43200,
  DAY_S, 2 * DAY_S, 7 * DAY_S, 14 * DAY_S, 30 * DAY_S, 90 * DAY_S, 365 * DAY_S,
]

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
const p2 = (n: number) => String(n).padStart(2, "0")

// fmtClock renders a local wall-clock time, HH:mm or HH:mm:ss.
export function fmtClock(ms: number, seconds: boolean): string {
  const d = new Date(ms)
  return `${p2(d.getHours())}:${p2(d.getMinutes())}${seconds ? ":" + p2(d.getSeconds()) : ""}`
}

// fmtDay renders a local date as "8 Dec".
export function fmtDay(ms: number): string {
  const d = new Date(ms)
  return `${d.getDate()} ${MONTHS[d.getMonth()]}`
}

// sameLocalDay reports whether two instants fall on one local calendar day.
export function sameLocalDay(aMs: number, bMs: number): boolean {
  const a = new Date(aMs)
  const b = new Date(bMs)
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
}

// fmtIdle renders an idle duration with its two largest units ("3d 2h",
// "1h 30m", "14h"); fmtIdleShort rounds it to one ("3d", "14h", "45m").
export function fmtIdle(sec: number): string {
  const m = Math.round(sec / 60)
  const d = Math.floor(m / 1440)
  const h = Math.floor((m % 1440) / 60)
  const mm = m % 60
  if (d > 0) return h ? `${d}d ${h}h` : `${d}d`
  if (h > 0) return mm && h < 10 ? `${h}h ${mm}m` : `${h}h`
  return `${Math.max(1, mm)}m`
}
export function fmtIdleShort(sec: number): string {
  if (sec >= DAY_S) return `${Math.round(sec / DAY_S)}d`
  if (sec >= 3600) return `${Math.round(sec / 3600)}h`
  return `${Math.max(1, Math.round(sec / 60))}m`
}

// AxisTick is one tick on the time axis. x is where its gridline goes; a tick
// that opens a segment after a break (anchor) has no gridline of its own. A
// null label means the tick did not fit and is drawn as a gridline only. lx is
// the label's centre, nudged off x where the label would leave the bounds.
// date is set on the first label of each local day when dates are shown.
export type AxisTick = {
  t: number
  x: number
  anchor: boolean
  label: string | null
  lx: number
  w: number
  date: string | null
}

export type TickOptions = {
  // t0ms is the wall-clock time of session second 0.
  t0ms: number
  measure: (text: string) => number
  // pad is the least clear space between two labels.
  pad?: number
  // showDates adds the date to the first label and to each label that starts
  // a new local day. Set for sessions that cross a day boundary.
  showDates: boolean
  // lo/hi bound the label boxes (the gutters either side of the plot).
  lo: number
  hi: number
}

// stepFor picks the smallest nice step whose labels, at this pixel density,
// sit at least their own width plus padding apart. Null when no step is
// coarse enough.
function stepFor(seg: Segment, o: TickOptions, pad: number): number | null {
  const pxPerSec = (seg.x1 - seg.x0) / (seg.t1 - seg.t0)
  const mid = o.t0ms + ((seg.t0 + seg.t1) / 2) * 1000
  for (const step of NICE_STEPS_S) {
    const sample = step >= DAY_S ? fmtDay(mid) : fmtClock(mid, step < 60)
    const w = Math.max(o.measure(sample), o.showDates && step < DAY_S ? o.measure(fmtDay(mid)) : 0)
    if (step * pxPerSec >= w + pad) return step
  }
  return null
}

// tickTimes lists the wall-clock multiples of step inside the segment, aligned
// in local time (whole days start at local midnight).
function tickTimes(seg: Segment, step: number, t0ms: number): number[] {
  const startMs = t0ms + seg.t0 * 1000
  const endMs = t0ms + seg.t1 * 1000
  const out: number[] = []
  if (step >= DAY_S) {
    const days = step / DAY_S
    const d = new Date(startMs)
    d.setHours(0, 0, 0, 0)
    for (; d.getTime() <= endMs; d.setDate(d.getDate() + 1)) {
      const ms = d.getTime()
      const index = Math.round((ms - d.getTimezoneOffset() * 60000) / (DAY_S * 1000))
      if (ms >= startMs && index % days === 0) out.push((ms - t0ms) / 1000)
    }
    return out
  }
  const off = -new Date(startMs).getTimezoneOffset() * 60000
  const stepMs = step * 1000
  for (let ms = Math.ceil((startMs + off) / stepMs) * stepMs - off; ms <= endMs; ms += stepMs) {
    out.push((ms - t0ms) / 1000)
  }
  return out
}

// buildTicks lays out the axis for a scale. Ticks restart in every active
// segment: each picks its own step, and a segment that follows a break opens
// with a label of its exact start time. Labels are only kept where they clear
// every other label by pad; the anchors go first, then the round ticks.
export function buildTicks(scale: BrokenScale, o: TickOptions): AxisTick[] {
  const pad = o.pad ?? 10
  const ticks: AxisTick[] = []
  const width = (label: string, ms: number) =>
    Math.max(o.measure(label), o.showDates ? o.measure(fmtDay(ms)) : 0)
  const centre = (x: number, w: number) => Math.max(o.lo + w / 2, Math.min(o.hi - w / 2, x))

  scale.segments.forEach((seg, i) => {
    if (seg.kind !== "active") return
    const step = stepFor(seg, o, pad)
    const times = step == null ? [] : tickTimes(seg, step, o.t0ms)
    const afterBreak = i > 0
    if (afterBreak || !times.length) {
      const ms = o.t0ms + seg.t0 * 1000
      const label = fmtClock(ms, step != null && step < 60)
      const w = width(label, ms)
      ticks.push({ t: seg.t0, x: seg.x0, anchor: true, label, lx: centre(seg.x0, w), w, date: null })
    }
    for (const t of times) {
      // A round tick on the segment's opening instant is the anchor already.
      if (afterBreak && t <= seg.t0) continue
      const ms = o.t0ms + t * 1000
      const label = step! >= DAY_S ? fmtDay(ms) : fmtClock(ms, step! < 60)
      const w = step! >= DAY_S ? o.measure(label) : width(label, ms)
      const x = scale.x(t)
      ticks.push({ t, x, anchor: false, label, lx: centre(x, w), w, date: null })
    }
  })

  const placed: AxisTick[] = []
  const fits = (k: AxisTick) => placed.every((p) => Math.abs(p.lx - k.lx) >= (p.w + k.w) / 2 + pad)
  for (const pass of [true, false]) {
    for (const k of ticks) {
      if (k.anchor !== pass) continue
      if (fits(k)) placed.push(k)
      else k.label = null
    }
  }

  if (o.showDates) {
    let prev: number | null = null
    for (const k of ticks) {
      if (k.label == null) continue
      const ms = o.t0ms + k.t * 1000
      // A day-step label is the date already.
      if (k.label !== fmtDay(ms) && (prev == null || !sameLocalDay(prev, ms))) k.date = fmtDay(ms)
      prev = ms
    }
  }
  return ticks
}

// BreakLabel is the duration caption under one idle break.
export type BreakLabel = { x: number; w: number; text: string }

// layoutBreakLabels captions each break with its idle duration, longest gaps
// first: "idle 14h" where it fits, "14h" where only that fits, nothing where
// neither clears its neighbours.
export function layoutBreakLabels(
  scale: BrokenScale,
  o: { measure: (text: string) => number; pad?: number; lo: number; hi: number },
): BreakLabel[] {
  const pad = o.pad ?? 8
  const breaks = scale.segments
    .filter((s) => s.kind === "break")
    .sort((a, b) => b.gap!.t1 - b.gap!.t0 - (a.gap!.t1 - a.gap!.t0))
  const placed: BreakLabel[] = []
  for (const s of breaks) {
    const dur = s.gap!.t1 - s.gap!.t0
    for (const text of ["idle " + fmtIdle(dur), fmtIdleShort(dur)]) {
      const w = o.measure(text)
      const x = Math.max(o.lo + w / 2, Math.min(o.hi - w / 2, (s.x0 + s.x1) / 2))
      if (placed.every((p) => Math.abs(p.x - x) >= (p.w + w) / 2 + pad)) {
        placed.push({ x, w, text })
        break
      }
    }
  }
  return placed.sort((a, b) => a.x - b.x)
}
