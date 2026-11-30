import { decode } from "./text.ts";

/**
 * A small XML reader for the one format we need (Personio's job feed), not a general parser. It reads
 * elements, text, CDATA and character references, and skips the prolog, comments, processing
 * instructions, a DOCTYPE and attributes. It never fetches or expands anything (no external entities).
 * Anything that is not well formed (a tag left open, a wrong closing tag, no root) throws XmlError,
 * so a broken answer is a feed error and not a half-read list.
 */
export type XmlNode = {
  name: string;
  children: XmlNode[];
  /** The element's own text, CDATA included, in order; the text of its children is not in it. */
  text: string;
};

export class XmlError extends Error {}

const NAME = /^[A-Za-z_:][\w:.-]*/;

/** The index of the `>` that ends the tag starting at `from`, quotes in attributes respected; -1 when none. */
function tagEnd(s: string, from: number): number {
  let quote = "";
  for (let i = from; i < s.length; i++) {
    const c = s[i] as string;
    if (quote) {
      if (c === quote) quote = "";
    } else if (c === '"' || c === "'") quote = c;
    else if (c === ">") return i;
  }
  return -1;
}

/** The root element of a document. Throws XmlError when the document is not well formed. */
export function parseXml(src: string): XmlNode {
  const s = src.replace(/^﻿/, "");
  const top: XmlNode = { name: "", children: [], text: "" };
  const stack: XmlNode[] = [top];
  const here = () => stack[stack.length - 1] as XmlNode;
  let i = 0;
  while (i < s.length) {
    const lt = s.indexOf("<", i);
    const end = lt < 0 ? s.length : lt;
    if (end > i) here().text += decode(s.slice(i, end));
    if (lt < 0) break;
    i = lt;
    const skipTo = (close: string, from: number, what: string): number => {
      const at = s.indexOf(close, from);
      if (at < 0) throw new XmlError(`${what} is not closed`);
      return at + close.length;
    };
    if (s.startsWith("<!--", i)) i = skipTo("-->", i + 4, "a comment");
    else if (s.startsWith("<![CDATA[", i)) {
      const at = skipTo("]]>", i + 9, "a CDATA section");
      here().text += s.slice(i + 9, at - 3);
      i = at;
    } else if (s.startsWith("<?", i)) i = skipTo("?>", i + 2, "a processing instruction");
    else if (s.startsWith("<!", i)) {
      const at = tagEnd(s, i + 2);
      if (at < 0) throw new XmlError("a declaration is not closed");
      i = at + 1;
    } else if (s.startsWith("</", i)) {
      const at = s.indexOf(">", i);
      if (at < 0) throw new XmlError("a closing tag is not closed");
      const name = s.slice(i + 2, at).trim();
      if (stack.length < 2 || here().name !== name) throw new XmlError(`unexpected </${name}>`);
      stack.pop();
      i = at + 1;
    } else {
      const m = NAME.exec(s.slice(i + 1, i + 200));
      const at = tagEnd(s, i + 1);
      if (!m || at < 0) throw new XmlError("a tag is not well formed");
      const node: XmlNode = { name: m[0], children: [], text: "" };
      here().children.push(node);
      if (s[at - 1] !== "/") stack.push(node);
      i = at + 1;
    }
  }
  if (stack.length > 1) throw new XmlError(`<${here().name}> is not closed`);
  if (top.children.length !== 1) throw new XmlError("a document has one root element");
  return top.children[0] as XmlNode;
}

/** The child elements with this name (none, one or many). */
export const kids = (n: XmlNode | undefined, name: string): XmlNode[] => (n ? n.children.filter((c) => c.name === name) : []);

/** The trimmed text of the first child with this name, or "" when there is none. */
export const textOf = (n: XmlNode | undefined, name: string): string => kids(n, name)[0]?.text.trim() ?? "";
