/**
 * A keyword pre-score from a title (0 to about 100). It is a cheap filter for what golem will score later,
 * from the whole text; it is not a judgement of fit and the screen says so.
 */
const KIND: [RegExp, number][] = [
  [/datov|data engineer|analytik dat/i, 88],
  [/vývojář|programátor|softwar/i, 62],
  [/data platform|data infrastructure|streaming/i, 92],
  [/data engineer|analytics engineer|dataops|etl|data warehouse/i, 88],
  [/engineer.*\bdata\b|\bdata\b.*engineer/i, 84],
  [/platform engineer|infrastructure engineer|\bsre\b|site reliability|devops/i, 74],
  [/machine learning engineer|ml engineer|mlops|data scien|data architect|analytics/i, 70],
  [/backend|back-end|software engineer|developer/i, 62],
];

/** Does the title hold every word of a wanted role (a role is a few words: "data engineer")? */
const hasRole = (title: string, role: string): boolean => {
  const words = role.toLowerCase().split(/[^\p{L}\p{N}+#.]+/u).filter(Boolean);
  const t = title.toLowerCase();
  return words.length > 0 && words.every((w) => t.includes(w));
};

/** `roles` are the person's wanted roles; without any, a built-in list of software and data titles is used. */
export function prescore(title: string, roles: string[] = []): number {
  const t = title.toLowerCase();
  let k = 0;
  if (roles.length) k = roles.some((r) => hasRole(t, r)) ? 88 : 0;
  else for (const [rx, score] of KIND) if (rx.test(t)) { k = score; break; }
  if (!k) return 0;
  if (/staff|principal|lead|senior|sr\.?\b|head/.test(t)) k += 5;
  if (/intern|junior|graduate|working student|trainee/.test(t)) k -= 20;
  if (/manager|sales|recruit|account|marketing|solutions|support|success/.test(t)) k -= 25;
  return Math.max(k, 0);
}

/** The lowest pre-score that counts as "your kind" and the one that counts as a strong match. */
export const KIND_MIN = 60;
export const STRONG_MIN = 84;
