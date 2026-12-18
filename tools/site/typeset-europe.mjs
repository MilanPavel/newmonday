// Typesets Europe from job ads: every ad is put near a real city from newMonday's gazetteer.
// node typeset-europe.mjs <land-50m.json> <topojson-client dir> <cities.tsv> <out.js>
// Inputs: land-50m.json from the npm package world-atlas@2 (Natural Earth, public domain),
// the npm package topojson-client@3, and server/feeds/data/cities.tsv.
// From the repo root:
//   npm install --prefix /tmp/nm-geo world-atlas@2 topojson-client@3
//   node tools/site/typeset-europe.mjs /tmp/nm-geo/node_modules/world-atlas/land-50m.json /tmp/nm-geo/node_modules/topojson-client server/feeds/data/cities.tsv site/europe.js
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
const [landFile, topoDir, citiesFile, out] = process.argv.slice(2);
const { feature } = createRequire(import.meta.url)(topoDir + "/dist/topojson-client.js");
const topo = JSON.parse(readFileSync(landFile, "utf8"));

const CW = 17.6, RH = 38, X0 = -2850, Y0 = 2330, COLS = 400, ROWS = 120; // km
const rad = Math.PI / 180, L0 = 15 * rad, P0 = 52 * rad, R = 6371;
function project(lon, lat) {
  const l = lon * rad - L0, p = lat * rad;
  const c = 1 + Math.sin(P0) * Math.sin(p) + Math.cos(P0) * Math.cos(p) * Math.cos(l);
  const k = Math.sqrt(2 / Math.max(c, 1e-6));
  return [R * k * Math.cos(p) * Math.sin(l), R * k * (Math.cos(P0) * Math.sin(p) - Math.sin(P0) * Math.cos(p) * Math.cos(l))];
}
const toCell = (lon, lat) => { const [x, y] = project(lon, lat); return [(x - X0) / CW, (Y0 - y) / RH]; };

// land mask by scanline over projected rings
const geo = feature(topo, topo.objects.land);
const polys = (geo.features ?? [geo]).flatMap((f) => f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.coordinates);
const mask = Array.from({ length: ROWS }, () => new Float32Array(COLS));
const SUB = 4;
const edges = [];
for (const poly of polys) for (const ring of poly) {
  const pts = ring.map(([lo, la]) => toCell(lo, la));
  for (let i = 1; i < pts.length; i++) {
    const lo = ring[i][0], la = ring[i][1];
    if (la < 10 || lo < -70 || lo > 120) { /* far away: keep the edge, it only matters off the sheet */ }
    edges.push([...pts[i - 1], ...pts[i]]);
  }
}
for (let r = 0; r < ROWS; r++) for (let s = 0; s < SUB; s++) {
  const y = r + (s + 0.5) / SUB, xs = [];
  for (const [ax, ay, bx, by] of edges) if (ay <= y !== by <= y) xs.push(ax + ((y - ay) / (by - ay)) * (bx - ax));
  xs.sort((a, b) => a - b);
  for (let i = 0; i + 1 < xs.length; i += 2) for (let c = Math.max(0, Math.ceil(xs[i] - 0.5)); c < Math.min(COLS, xs[i + 1] - 0.5); c++) mask[r][c] += 1 / SUB;
}

let seed = 20261214;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const pick = (a) => a[Math.floor(rnd() * a.length)];
const T = {
  cs: ["Účetní", "Zdravotní sestra", "Programátorka", "Řidič autobusu", "Učitel fyziky", "Pekařka", "Projektant", "Svářeč", "Lékárník", "Kuchařka", "Správce sítě"],
  de: ["Pflegefachkraft", "Softwareentwickler", "Bäckerin", "Elektroniker", "Lokführerin", "Buchhalter", "Bauleiterin", "Tischler", "Erzieherin", "Datenanalyst", "Koch"],
  fr: ["Boulanger", "Infirmière", "Développeuse web", "Comptable", "Chef de projet", "Électricien", "Professeure de maths", "Soudeur", "Pharmacienne", "Cuisinier"],
  es: ["Enfermera", "Camarero", "Arquitecta", "Desarrollador", "Contable", "Maestra", "Electricista", "Jefe de obra", "Analista de datos", "Cocinera"],
  it: ["Infermiere", "Cuoca", "Sviluppatore", "Contabile", "Architetta", "Falegname", "Insegnante", "Elettricista", "Farmacista", "Grafica"],
  pl: ["Pielęgniarka", "Programista", "Księgowa", "Kierowca", "Spawacz", "Nauczycielka", "Elektryk", "Piekarz", "Analityczka danych", "Kucharz"],
  pt: ["Enfermeiro", "Programadora", "Padeiro", "Contabilista", "Professora", "Eletricista", "Cozinheira", "Motorista"],
  nl: ["Verpleegkundige", "Timmerman", "Docent wiskunde", "Boekhouder", "Data-analist", "Kok", "Monteur"],
  da: ["Sygeplejerske", "Tømrer", "Udvikler", "Bager", "Lærer", "Elektriker"],
  sv: ["Sjuksköterska", "Snickare", "Utvecklare", "Lärare", "Bagare", "Elektriker", "Systemarkitekt", "Kock"],
  no: ["Sykepleier", "Tømrer", "Utvikler", "Lærer", "Baker", "Elektriker", "Skipsfører", "Kokk"],
  fi: ["Sairaanhoitaja", "Kirvesmies", "Ohjelmoija", "Opettaja", "Leipuri", "Sähköasentaja", "Kokki"],
  hu: ["Ápoló", "Könyvelő", "Fejlesztő", "Villanyszerelő", "Tanár", "Pék"],
  ro: ["Asistentă medicală", "Contabil", "Programator", "Electrician", "Profesoară", "Brutar"],
  tr: ["Hemşire", "Yazılımcı", "Muhasebeci", "Öğretmen", "Aşçı", "Elektrikçi", "Mimar"],
  uk: ["Медсестра", "Бухгалтер", "Програмістка", "Вчитель", "Електрик", "Пекар", "Архітекторка"],
  en: ["Nurse", "Bus driver", "Software engineer", "Bookkeeper", "Physics teacher", "Baker", "Site manager", "Welder", "Pharmacist", "Cook", "Network engineer", "Night porter", "Product designer", "Joiner", "Data analyst", "Train driver"],
};
const LANG = { CZ: "cs", SK: "cs", DE: "de", AT: "de", CH: "de", FR: "fr", BE: "fr", LU: "fr", MA: "fr", DZ: "fr", TN: "fr", ES: "es", IT: "it", PL: "pl", PT: "pt", NL: "nl", DK: "da", SE: "sv", NO: "no", FI: "fi", HU: "hu", RO: "ro", MD: "ro", TR: "tr", UA: "uk" };
const cities = readFileSync(citiesFile, "utf8").split("\n").filter(Boolean).map((l) => l.split("\t")).map((f) => ({ name: /^[ -ſ]+$/.test(f[1]) ? f[1] : f[2], cc: f[3], lat: +f[4], lon: +f[5], pop: +f[6] }))
  .filter((c) => c.lat > 28 && c.lat < 74 && c.lon > -30 && c.lon < 85 && c.name.length < 18 && (c.pop > 50000 || (c.cc === "CZ" && c.pop > 9000)))
  .map((c) => { const [x, y] = toCell(c.lon, c.lat); return { ...c, x, y }; });
function nearCity(col, row) {
  const best = [];
  for (const c of cities) { const d = ((c.x - col) * CW) ** 2 + ((c.y - row) * RH) ** 2; if (best.length < 5 || d < best[4][0]) { best.push([d, c]); best.sort((a, b) => a[0] - b[0]); best.length = Math.min(5, best.length); } }
  const ok = best.filter((b) => b[0] < best[0][0] * 4 + 3600);
  return pick(ok)[1];
}

// the twelve that get scored; the first three stand out
const SCORED = [
  ["Senior Data Engineer, Prague", 91, 14.42, 50.09], ["Analytics Engineer, remote", 84, 2.2, 56.6], ["Data Platform Engineer, Lyon", 83, 4.83, 45.76],
  ["Data Engineer, Berlin", 72, 13.4, 52.9], ["Data Engineer, Madrid", 64, -3.7, 40.4], ["BI Engineer, Dublin", 58, -7.4, 53.3], ["Data Engineer, Stockholm", 61, 16.5, 59.6],
  ["Analytics Lead, Milan", 55, 9.19, 44.4], ["Data Engineer, remote", 64, -7.6, 46.2], ["ETL Developer, Warsaw", 52, 21.0, 52.2], ["Data Engineer, Helsinki", 47, 25.5, 61.4], ["Data Analyst, remote", 44, 31.5, 43.4],
].map(([text, score, lon, lat], i) => { const [x, y] = toCell(lon, lat); return { text, score, row: Math.floor(y), col: Math.round(x - 3), i }; });

const rows = [], ads = [];
for (let r = 0; r < ROWS; r++) {
  const line = Array(COLS).fill(" "), free = [...mask[r]].map((v) => v >= 0.5);
  const fixed = SCORED.filter((s) => s.row === r);
  for (const s of fixed) { for (let k = -3; k < s.text.length + 3; k++) { if ((k === -2 || k === s.text.length + 1) && free[s.col + k]) line[s.col + k] = "·"; free[s.col + k] = false; } [...s.text].forEach((ch, k) => (line[s.col + k] = ch)); }
  for (let c = 0; c < COLS; c++) {
    if (!free[c]) continue;
    let e = c; while (e < COLS && free[e]) e++;
    const afterFixed = fixed.some((s) => c === s.col + s.text.length + 3), beforeFixed = fixed.some((s) => e === s.col - 3);
    let at = c - (c === 0 || afterFixed ? 0 : Math.floor(rnd() * 12)); // an ad may start "under water", like a clipped column
    while (at < e) {
      let city, text, tries = 0;
      do { city = nearCity(Math.max(at, c), r); text = `${pick(T[LANG[city.cc] ?? "en"])}, ${city.name}`; } while (beforeFixed && at + text.length > e && ++tries < 40);
      if (tries === 40) { if (line[at - 2] === "·") line[at - 2] = " "; break; } // never cut an ad in front of a match
      [...text].forEach((ch, k) => { if (at + k >= c && at + k < e) line[at + k] = ch; });
      if (at >= c && at + text.length <= e) ads.push([r, at, text.length]);
      at += text.length;
      if (at + 1 < e) line[at + 1] = "·";
      at += 3;
    }
    c = e;
  }
  const s = line.join(""), segs = [];
  for (const m of s.matchAll(/\S(?:.*?\S)?(?= {4,}|\s*$)/g)) segs.push([m.index, m[0]]);
  rows.push(segs);
}
// remote ads have no city, so they float at sea, clear of every coast and of each other
const REMOTE = ["Backend developer", "Support lead", "Copywriter", "Product designer", "QA engineer", "Translator", "Data analyst", "Recruiter", "iOS developer", "Technical writer", "Accountant", "Project manager", "Security engineer", "Illustrator", "Customer success", "Researcher"];
const remote = [];
for (let n = 0; n < 60000 && remote.length < 90; n++) {
  const text = `${pick(REMOTE)}, remote`, r = 4 + Math.floor(rnd() * 108), c = 12 + Math.floor(rnd() * 300), L = text.length;
  let ok = remote.every(([r2, c2, t2]) => Math.abs(r2 - r) > 2 || c2 > c + L + 14 || c > c2 + t2.length + 14) && SCORED.every((s) => Math.abs(s.row - r) > 5 || s.col > c + L + 10 || c > s.col + s.text.length + 10);
  for (let y = r - 1; ok && y <= r + 1; y++) for (let x = c - 7; ok && x < c + L + 7; x++) if (mask[y]?.[x] >= 0.25) ok = false;
  if (ok) remote.push([r, c, text]);
}
remote.sort(() => rnd() - 0.5);
// 131 new = 101 others on land, 18 at sea, and the twelve
const inView = ads.filter(([r, c]) => c > 45 && c < 290 && r > 8 && r < 112);
const fresh = []; while (fresh.length < 101) { const [a] = inView.splice(Math.floor(rnd() * inView.length), 1); fresh.push(a); }
writeFileSync(out, "// Made by build/typeset-europe.mjs. Coastline: Natural Earth (public domain). Cities: GeoNames, CC BY 4.0.\nwindow.EUROPE=" + JSON.stringify({ cols: COLS, rows, fresh, remote, scored: SCORED }) + ";\n");
console.log({ remote: remote.length, ads: ads.length, chars: rows.flat().reduce((n, s) => n + s[1].length, 0) });
for (let r = 0; r < ROWS; r += 3) console.log(mask[r].reduce((s, v, i) => (i % 3 ? s : s + (v >= 0.5 ? "#" : " ")), ""));
