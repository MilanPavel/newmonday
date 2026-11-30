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
  const words = wordsOf(role);
  const t = title.toLowerCase();
  return words.length > 0 && words.every((w) => t.includes(w));
};

/** How a pre-score came about: the words of the title that matched, the rule or role behind them, and the adjustments. */
export type PrescoreWhy = {
  score: number;
  /** "role" (a wanted role), "keywords" (the built-in list) or "none" (nothing matched, so 0). */
  by: "role" | "keywords" | "none";
  /** The wanted role whose words the title holds, when `by` is "role". */
  role: string | null;
  /** The words of the title that matched, lower case, in the order they appear. */
  words: string[];
  /** Adjustments applied after the match, in words: "senior +5", "junior -20", "manager -25". */
  adjust: string[];
};

const wordsOf = (role: string): string[] => role.toLowerCase().split(/[^\p{L}\p{N}+#.]+/u).filter(Boolean);

/** `roles` are the person's wanted roles; without any, a built-in list of software and data titles is used. */
export function explainPrescore(title: string, roles: string[] = []): PrescoreWhy {
  const t = title.toLowerCase();
  let k = 0;
  let by: PrescoreWhy["by"] = "none";
  let role: string | null = null;
  let words: string[] = [];
  if (roles.length) {
    const hit = roles.find((r) => hasRole(t, r));
    if (hit) {
      k = 88;
      by = "role";
      role = hit;
      words = wordsOf(hit);
    }
  } else {
    for (const [rx, score] of KIND) {
      const m = rx.exec(t);
      if (m) {
        k = score;
        by = "keywords";
        words = [m[0]];
        break;
      }
    }
  }
  if (!k) return { score: 0, by: "none", role: null, words: [], adjust: [] };
  const adjust: string[] = [];
  if (/staff|principal|lead|senior|sr\.?\b|head/.test(t)) {
    k += 5;
    adjust.push("senior +5");
  }
  if (/intern|junior|graduate|working student|trainee/.test(t)) {
    k -= 20;
    adjust.push("junior -20");
  }
  if (/manager|sales|recruit|account|marketing|solutions|support|success/.test(t)) {
    k -= 25;
    adjust.push("manager or sales -25");
  }
  return { score: Math.max(k, 0), by, role, words, adjust };
}

export const prescore = (title: string, roles: string[] = []): number => explainPrescore(title, roles).score;

/** The lowest pre-score that counts as "your kind" and the one that counts as a strong match. */
export const KIND_MIN = 60;
export const STRONG_MIN = 84;
