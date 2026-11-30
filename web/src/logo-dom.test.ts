import { describe, expect, test } from "vitest";
import { initialOf, logoSquare, logoUrl } from "./logo-dom.ts";

describe("a company's logo square", () => {
  test("shows the initial and asks the app's own server for a picture only when one exists", () => {
    const none = logoSquare("birch works", "Birch Works", false);
    expect(none.textContent).toBe("B");
    expect(none.querySelector("img")).toBeNull();
    const has = logoSquare("birch works", "Birch Works", true, true);
    expect(has.className).toBe("lg l");
    expect(has.querySelector("img")!.getAttribute("src")).toBe("/api/logo/birch%20works");
    expect(logoUrl("a b")).toBe("/api/logo/a%20b");
  });
  test("the initial skips marks and falls back to a question mark", () => {
    expect(initialOf("  (acme)")).toBe("A");
    expect(initialOf("???")).toBe("?");
  });
});
