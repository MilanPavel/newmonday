/**
 * A posting's text is data from the web. It is kept as plain text, at most MAX_TEXT characters, and the
 * page shows it as text only. This is a small strip, not an HTML parser: it drops what cannot be read as
 * text (scripts, styles, comments), turns the block tags into line breaks, drops every other tag and
 * decodes the character references. Whatever it leaves is never put into the page as HTML.
 */

export const MAX_TEXT = 8000;

const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…", bull: "•",
  lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", copy: "©", reg: "®", trade: "™", euro: "€", middot: "·",
};

export function decode(s: string): string {
  return s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (all, ref: string) => {
    if (ref.startsWith("#")) {
      const code = ref[1] === "x" || ref[1] === "X" ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : "";
    }
    return NAMED[ref.toLowerCase()] ?? all;
  });
}

/** Plain text from HTML (or from text that is already plain), at most `max` characters. */
export function toPlainText(input: unknown, max = MAX_TEXT): string {
  if (typeof input !== "string" || !input.trim()) return "";
  let s = input;
  // Some feeds (Greenhouse) send the HTML with its angle brackets escaped: unescape once, then strip.
  if (!/<[a-z/!]/i.test(s) && /&lt;[a-z/]/i.test(s)) s = decode(s);
  s = s
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|head|svg|iframe)\b[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<\/(p|h[1-6]|blockquote)\s*>/gi, "\n\n")
    .replace(/<br\s*\/?>|<\/(div|ul|ol|tr|table|section|article)\s*>/gi, "\n")
    .replace(/<\/?[a-z][^>]*>/gi, " ");
  s = decode(s)
    // controls other than newline and tab; zero-width and bidirectional marks
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t\f\u00a0]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (s.length <= max) return s;
  // Cut at a space, not inside a word, when one is near.
  const cut = s.slice(0, max);
  const at = cut.lastIndexOf(" ");
  return (at > max - 80 ? cut.slice(0, at) : cut).trimEnd();
}
