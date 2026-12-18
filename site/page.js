(() => {
"use strict";
const E = window.EUROPE, $ = (s) => document.querySelector(s), $$ = (s) => [...document.querySelectorAll(s)];
const still = matchMedia("(prefers-reduced-motion: reduce)");
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const span = (v, a, b) => clamp((v - a) / (b - a));
const ease = (t) => t * t * (3 - 2 * t);
const mix = (a, b, t) => a + (b - a) * t;

/* ---------- colour: night, the blue hour, sunrise, paper ---------- */
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const ramp = (stops) => { const s = stops.map(([t, c]) => [t, hex(c)]); return (t) => {
  let i = 1; while (i < s.length - 1 && t > s[i][0]) i++;
  const [a, ca] = s[i - 1], [b, cb] = s[i], k = span(t, a, b); return ca.map((v, j) => Math.round(mix(v, cb[j], k))); }; };
const ground = ramp([[0, "#0d1033"], [.3, "#1d2490"], [.5, "#313ce9"], [.68, "#8ea0f4"], [.82, "#f4d9c0"], [1, "#ecece8"]]);
const letter = ramp([[0, "#8f99f0"], [.3, "#a9b3ff"], [.54, "#e4e8ff"], [.64, "#1a2070"], [1, "#111311"]]);

const wave = ramp([[0, "#dfe3ff"], [.54, "#ffffff"], [.64, "#1a35bd"], [1, "#2747e6"]]); // the remote ads

/* ---------- the map ---------- */
const CW = 6, RH = 13, EM = 10; // one letter, one line, in map units
const cv = $("#map"), g = cv.getContext("2d"), night = $("#night"), stage = $(".stage");
const best = E.scored[0], A = { x: (best.col + best.text.length / 2) * CW, y: best.row * RH + 8 };
const lines = E.rows.map((r) => r.map(([c, s]) => [c, [...s]]));
const textAt = (row, col, len) => { for (const [c, s] of lines[row]) if (col >= c && col + len <= c + s.length) return s.slice(col - c, col - c + len).join(""); return ""; };
const fresh = E.fresh.map(([r, c, n]) => ({ r, c, s: textAt(r, c, n) }));
// what the golem walks past on its first line
const heroAds = []; { const row = lines[best.row]; for (const [c, s] of row) { let at = 0; for (const part of s.join("").split(" · ")) { const n = [...part].length, col = c + at; if (col < best.col && col > best.col - 70) heroAds.push({ c: col, n }); at += n + 3; } } }
const names = ["Senior Data Engineer<small>Harbor Labs, Prague</small>", "Analytics Engineer<small>Birch &amp; Co, remote</small>", "Data Platform Engineer<small>Northwind Works, Lyon</small>"];
$("#pins").innerHTML = names.map((n, i) => `<div><b>${E.scored[i].score}</b><span>${n}</span></div>`).join("");
const pins = $$("#pins div"), says = $$(".say").map((el) => ({ el, a: +el.dataset.from, b: +el.dataset.to }));
const ART = ["...bbb...", "..bdbdb..", "bbbbbbbbb", "b.bbbbb.b", "b.bbbbb.b", "..bb.bb.."];

const seenAt = ({ a, b }, p) => Math.min(a < 0 ? 1 : span(p, a, a + .025), b > 1 ? 1 : 1 - span(p, b, b + .025));
let words = []; // boxes of the words over the map, in stage pixels
function measure() {
  const o = stage.getBoundingClientRect(), box = (el, say) => { const r = el.getBoundingClientRect(); return { x0: r.left - o.left, x1: r.right - o.left, y0: r.top - o.top, y1: r.bottom - o.top, say }; };
  words = [...$$(".bar .wm, .bar nav").map((el) => box(el)), ...says.flatMap((s) => [...s.el.querySelectorAll("h1 span, h2, p, .go")].map((el) => { const b = box(el, s); if (s.a < 0 && el.matches("p")) b.y1 += 28; if (el.matches("h2")) b.y1 += 24; return b; }))];
  ask();
}
let W = 0, H = 0, D = 1, narrow = false, seen = true, queued = 0;
function size() {
  W = stage.clientWidth; H = stage.clientHeight; D = Math.min(2, devicePixelRatio || 1); narrow = W <= 860;
  cv.width = W * D; cv.height = H * D; measure();
}
function golem(x, y, px, step, a) { // x, y: between its feet
  g.setTransform(D, 0, 0, D, 0, 0); g.globalAlpha = a;
  const X = Math.round(x - 4.5 * px), Y = Math.round(y - 6 * px);
  ART.forEach((row, j) => [...row].forEach((ch, i) => {
    if (ch === ".") return;
    let up = 0; if (j === 5 && step >= 0) up = (i < 4) === (step % 2 === 0) ? px * .5 : 0;
    g.fillStyle = ch === "d" ? "#1b0c04" : "#d8894a"; g.fillRect(X + i * px, Y + j * px - (j === 5 ? 0 : 0), px + .4, px + .4 - up);
  }));
  g.globalAlpha = 1;
}

function draw(now) {
  queued = 0;
  const box = night.getBoundingClientRect(), p = clamp(-box.top / (box.height - H));
  const calm = still.matches;
  const z = calm ? 1 : ease(span(p, .04, .2));
  const s1 = narrow ? Math.min(W / 1130, H / 1500) : H / 1390, s0 = narrow ? 1.75 : clamp(W / 560, 2, 3.1);
  const s = Math.exp(mix(Math.log(s0), Math.log(s1), z));
  const ax = mix(narrow ? .5 : .62, narrow ? .56 : .63, z) * W, ay = mix(narrow ? .86 : .845, narrow ? .36 : .6, z) * H;
  const ox = ax - A.x * s, oy = ay - A.y * s;
  const read = span(p, .36, .56), pick = span(p, .585, .63), score = span(p, .62, .67), dawn = span(p, .74, .93);
  const at = (x) => clamp(dawn * 1.7 - (1 - x / W) * .7); // the light comes from the east

  // ground
  g.setTransform(D, 0, 0, D, 0, 0); g.globalAlpha = 1;
  const grad = (fn, x0, x1) => { const q = g.createLinearGradient(x0, 0, x1, 0); for (let i = 0; i <= 16; i++) q.addColorStop(i / 16, `rgb(${fn(at((i / 16) * W))})`); return q; };
  const moving = dawn > 0 && dawn < 1;
  g.fillStyle = moving ? grad(ground, 0, W) : `rgb(${ground(dawn)})`; g.fillRect(0, 0, W, H);

  // sun
  if (dawn > .15) {
    const r = Math.min(W * .3, H * .27), up = ease(span(dawn, .2, 1));
    g.fillStyle = "#f9be45"; g.beginPath(); g.arc(W * (narrow ? .78 : .85), mix(H + r, H * (narrow ? .25 : .34), up), r, 0, 7); g.fill();
  }

  // the ads
  g.setTransform(D * s, 0, 0, D * s, D * ox, D * oy);
  g.font = `400 ${EM}px "Geist Mono", monospace`; g.textBaseline = "alphabetic";
  const col0 = Math.floor(-ox / s / CW) - 1, col1 = Math.ceil((W - ox) / s / CW) + 1;
  const row0 = Math.max(0, Math.floor(-oy / s / RH) - 1), row1 = Math.min(lines.length - 1, Math.ceil((H - oy) / s / RH));
  const top = 8, bottom = 112, now_ = mix(top, bottom, read), reading = read > 0 && read < 1;
  g.fillStyle = moving ? grad(letter, -ox / s, (W - ox) / s) : `rgb(${letter(dawn)})`;
  const ink = g.fillStyle, base = mix(.42, .62, z), rest = mix(base, .3, pick), dayRest = mix(rest, .42, dawn);
  for (let r = row0; r <= row1; r++) {
    const d = now_ - r;
    g.globalAlpha = !reading ? (read ? dayRest : base) : d < 0 ? base : d < 5 ? mix(1, .3, d / 5) : .3;
    if (read === 1 && pick < 1) g.globalAlpha = .3;
    for (const [c, str] of lines[r]) {
      const a = Math.max(c, col0), b = Math.min(c + str.length, col1);
      if (b > a) g.fillText(str.slice(a - c, b - c).join(""), a * CW, r * RH + 10);
    }
  }

  // remote ads belong to no city: they drift a little as you scroll
  const adrift = E.remote.map(([r, c, t], i) => ({ r, t, i, x: c + (calm ? 0 : (p - .35) * (i % 2 ? 9 : -9)) })).filter((a) => a.r >= row0 && a.r <= row1);
  g.fillStyle = moving ? grad(wave, -ox / s, (W - ox) / s) : `rgb(${wave(dawn)})`;
  for (const a of adrift) { g.globalAlpha = read > 0 && a.r <= now_ ? mix(.5, .75, dawn) : mix(.55, .95, z); g.fillText(a.t, a.x * CW, a.r * RH + 10); }

  // tonight's new ones light up as the line passes
  if (read > 0 && pick < 1) {
    g.fillStyle = "#fff"; g.font = `700 ${EM}px "Geist Mono", monospace`;
    for (const f of fresh) if (f.r <= now_) { g.globalAlpha = 1 - pick; g.fillText(f.s, f.c * CW, f.r * RH + 10); }
    for (const a of adrift) if (a.i < 18 && a.r <= now_) { g.globalAlpha = 1 - pick; g.fillText(a.t, a.x * CW, a.r * RH + 10); }
  }
  // clear whole lines and letters behind the words, so no ad is ever cut in half
  const lh = RH * s, cw = CW * s, clear = (b, a, pad) => {
    const x0 = ox + Math.floor((b.x0 - pad - ox) / cw) * cw, x1 = ox + Math.ceil((b.x1 + pad - ox) / cw) * cw, y0 = oy + Math.floor((b.y0 - oy) / lh) * lh, y1 = oy + Math.ceil((b.y1 - oy) / lh) * lh;
    g.globalAlpha = a; g.fillRect(x0, y0, x1 - x0, y1 - y0);
  };
  g.setTransform(D, 0, 0, D, 0, 0); g.fillStyle = moving ? grad(ground, 0, W) : `rgb(${ground(dawn)})`;
  for (const w of words) { const o = w.say ? seenAt(w.say, p) : 1; if (o > 0) clear(w, o, 10); }
  { const n = $("#clock"), bx = n.parentNode.offsetLeft + p * (n.parentNode.clientWidth - n.offsetWidth), by = n.parentNode.offsetTop; clear({ x0: bx, x1: bx + n.offsetWidth, y0: by + 2, y1: by + n.offsetHeight }, dawn > 0 ? 0 : 1, 6); }
  g.setTransform(D * s, 0, 0, D * s, D * ox, D * oy);

  // the twelve
  if (read > 0) E.scored.forEach((m, i) => {
    if (m.row > now_) return;
    const keep = i < 3 ? 1 : 1 - span(dawn, 0, .14);
    if (!keep) return;
    g.setTransform(D * s, 0, 0, D * s, D * ox, D * oy); g.globalAlpha = keep;
    g.font = `700 ${EM}px "Geist Mono", monospace`;
    const lit = at(ox + (m.col + m.text.length / 2) * CW * s) > .6;
    g.fillStyle = i < 3 && lit ? "#1a35bd" : pick > 0 ? "#f9be45" : "#fff";
    g.fillText(m.text, m.col * CW, m.row * RH + 10);
    if (score > 0 && !(i < 3 && dawn > .6)) {
      const k = clamp(score * 2.2 - i * .1), px = narrow ? 15 : i < 3 ? 34 : 22;
      g.setTransform(D, 0, 0, D, 0, 0); g.globalAlpha = keep * k;
      g.font = `800 ${px}px "Geist Mono", monospace`;
      const x = ox + (m.col + m.text.length / 2) * CW * s, y = oy + m.row * RH * s - 2, w = g.measureText(m.score).width;
      g.fillStyle = `rgb(${ground(at(x))})`; g.fillRect(x - w / 2 - 5, y - px * .84, w + 10, px * .96);
      g.fillStyle = lit ? "#111311" : "#f9be45"; g.fillText(Math.round(m.score * k), x - w / 2, y - px * .06);
    }
  });

  // hero: the golem works along one line
  const heroA = calm ? 0 : 1 - span(p, .04, .12);
  if (heroA > 0) {
    const from = best.col - (narrow ? 14 : 34), end = best.col + 3, T = ((now || 0) / 1000) % 15, k = clamp(T / 10.5), col = mix(from, end, k), done = k === 1;
    const y = best.row * RH + 10, scr = (c) => ox + c * CW * s;
    g.setTransform(D * s, 0, 0, D * s, D * ox, D * oy);
    g.globalAlpha = heroA * .95; g.fillStyle = "#e4e8ff";
    for (const a of heroAds) if (col > a.c + a.n * .5) g.fillRect(a.c * CW, y - 3.4, Math.min(a.n, (col - a.c - a.n * .5) * 3) * CW, .9);
    if (done) {
      g.globalAlpha = heroA; g.fillStyle = "#f9be45"; g.fillRect((best.col - .6) * CW, y - 9.4, (best.text.length + 1.2) * CW, 12.6);
      g.fillStyle = "#0d1033"; g.font = `700 ${EM}px "Geist Mono", monospace`; g.fillText(best.text, best.col * CW, y);
    }
    const hop = done ? Math.abs(Math.sin((T - 10.5) * 7)) * 14 * clamp(1 - (T - 10.5) / .9) : 0;
    g.setTransform(D, 0, 0, D, 0, 0); g.fillStyle = "#0d1033"; const gx = scr(col), gp = narrow ? 5 : 8, foot = oy + best.row * lh; clear({ x0: gx - 4.5 * gp, x1: gx + 4.5 * gp, y0: foot - 6 * gp, y1: foot - 1 }, heroA, 4);
    golem(scr(col), oy + (best.row * RH + .4) * s - hop, narrow ? 5 : 8, done ? -1 : Math.floor(T * 5), heroA);
  }
  // the night shift: it rides the reading line south
  const shift = span(p, .335, .36) * (1 - span(p, .56, .585));
  if (shift > 0) {
    const y = oy + now_ * RH * s + 2, x = mix(narrow ? .2 : .5, narrow ? .85 : .9, read) * W;
    g.setTransform(D, 0, 0, D, 0, 0); g.globalAlpha = shift; g.fillStyle = "#d8894a"; g.fillRect(narrow ? 0 : W * .36, y, W, 2);
    const gp = narrow ? 4 : 7; g.fillStyle = "#0d1033"; clear({ x0: x - 4.5 * gp, x1: x + 4.5 * gp, y0: y - 6 * gp, y1: y - 1 }, shift, 3);
    g.fillStyle = "#d8894a"; g.globalAlpha = shift; g.fillRect(narrow ? 0 : W * .36, y, W, 2);
    golem(x, y, narrow ? 4 : 7, Math.floor(p * 900), shift);
  }
  g.globalAlpha = 1;

  // words, pins, clock
  for (const { el, a, b } of says) {
    const o = seenAt({ a, b }, p);
    el.style.opacity = o; el.style.visibility = o > .02 ? "visible" : "hidden";
  }
  pins.forEach((el, i) => {
    const m = E.scored[i], o = span(dawn, .55 + i * .08, .7 + i * .08), x = ox + (m.col + m.text.length / 2) * CW * s, y = oy + m.row * RH * s;
    el.style.opacity = o; el.style.transform = `translate(${Math.min(x - 24, W - el.offsetWidth - 16)}px,${y - el.offsetHeight - 6 + (1 - o) * 14}px)`;
  });
  stage.classList.toggle("day-l", at(W * .15) > .62); stage.classList.toggle("day-r", at(W * .85) > .62);
  const min = p < .36 ? mix(-120, 120, p / .36) : p < .74 ? mix(120, 200, span(p, .36, .74)) : mix(200, 420, dawn), m = Math.round((min + 1440) % 1440), c = $("#clock");
  c.textContent = `${min < 0 ? "Sunday" : "Monday"} ${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  const bar = c.parentNode.clientWidth - c.offsetWidth; stage.classList.toggle("day-c", at(c.parentNode.offsetLeft + p * bar + c.offsetWidth / 2) > .6); c.style.transform = `translateX(${p * bar}px)`;
  if (heroA > 0 && seen && !calm) ask();
}
const ask = () => { if (!queued) queued = requestAnimationFrame(draw); };
new IntersectionObserver(([e]) => { seen = e.isIntersecting; if (seen) ask(); }).observe(stage);
addEventListener("scroll", ask, { passive: true }); addEventListener("resize", size); still.addEventListener("change", ask);
size();
Promise.all(["400", "700", "800"].flatMap((w) => ["a", "ě", "Ж"].map((ch) => document.fonts.load(`${w} 10px "Geist Mono"`, ch)))).then(ask);
document.fonts.ready.then(measure);
$("[data-jump]").addEventListener("click", (e) => { e.preventDefault(); scrollTo({ top: night.offsetTop + (night.offsetHeight - H) * +e.target.dataset.jump, behavior: still.matches ? "auto" : "smooth" }); });

/* ---------- Monday: the brief ---------- */
const WHY = [
  [["y", "SQL and Python are the daily work."], ["y", "It is in your city."], ["n", "They ask for Kafka. Your CV does not mention it."]],
  [["y", "dbt every day, and you have three years of it."], ["y", "Remote, and open to people in Czechia."], ["n", "They want Looker. You have used Tableau."]],
  [["y", "You would own the data platform, as you wanted."], ["y", "A small team of four engineers."], ["n", "Two days a week in the office, in Lyon."]],
];
const rows = $$(".brief button"), show = (i) => { rows.forEach((b, j) => b.setAttribute("aria-pressed", String(i === j))); $("#why").innerHTML = WHY[i].map(([k, t]) => `<p class="${k}">${t}</p>`).join(""); };
rows.forEach((b, i) => b.addEventListener("click", () => show(i))); show(0);

/* ---------- Tuesday: the draft waits for you ---------- */
const SAY = { keep: "Kept. It sits on the card as “draft ready” until you apply.", change: "Write what to change in one line, and you get a new draft.", drop: "Dropped. Your CV stays as it was." };
$$("#draft [data-a]").forEach((b) => b.addEventListener("click", () => { $("#draft .res").textContent = SAY[b.dataset.a]; }));

/* ---------- the golem and its torn edge ---------- */
$("#big").innerHTML = ART.flatMap((r, y) => [...r].map((c, x) => (c === "." ? "" : `<rect class="${c === "d" ? "e" : "b"}" x="${x}" y="${y}" width="1.01" height="1.01"/>`))).join("");
{ let sd = 7; const rnd = () => ((sd = (sd * 16807) % 2147483647) / 2147483647); let d = "M0 46"; for (let x = 0; x <= 1600; x += 13) d += `L${x} ${(14 + rnd() * 20 + Math.sin(x / 170) * 8).toFixed(1)}`;
  const t = $("#torn"); t.setAttribute("viewBox", "0 0 1600 46"); t.innerHTML = `<path d="${d}L1600 46Z" fill="#1b0c04"/>`; }

/* ---------- tonight ---------- */
if (location.protocol === "file:") $$('a[href="login/"]').forEach((a) => { a.href += "index.html"; }); // opened from disk, a folder has no index
const hour = $("#hour"); hour.innerHTML = Array.from({ length: 24 }, (_, h) => `<option value="${h}">${String(h).padStart(2, "0")}:00</option>`).join(""); hour.value = "6";
function left() {
  const n = new Date(), t = new Date(n); t.setHours(+hour.value, 0, 0, 0); if (t <= n) t.setDate(t.getDate() + 1);
  const m = Math.ceil((t - n) / 60000), text = `The next run would start in ${Math.floor(m / 60)} h ${m % 60} min, and then every day at the same time.`;
  if ($("#left").textContent !== text) $("#left").textContent = text;
}
left(); hour.addEventListener("change", left); setInterval(left, 10000);
$("#copy").addEventListener("click", async (e) => { try { await navigator.clipboard.writeText($("#cmds").textContent); e.target.textContent = "Copied"; } catch { getSelection().selectAllChildren($("#cmds")); e.target.textContent = "Press ⌘C"; } setTimeout(() => (e.target.textContent = "Copy"), 1800); });
})();
