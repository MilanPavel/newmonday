import { describe, expect, test } from "bun:test";
import { leftWords, paceFrom, spanWords } from "./progress.ts";

describe("the pace", () => {
  test("the mean of the finished days with tries; today's count only when there is nothing else and it is big enough", () => {
    expect(paceFrom([100, 0, 50], 7)).toBe(75);
    expect(paceFrom([1, 2, 3, 4, 5, 6, 7, 1000], 0)).toBe(4);
    expect(paceFrom([], 25)).toBe(25);
    expect(paceFrom([], 19)).toBeNull();
    expect(paceFrom([0, 0], 0)).toBeNull();
  });
});

describe("the words", () => {
  test("spans", () => {
    expect(spanWords(1)).toBe("about a day");
    expect(spanWords(9)).toBe("about 9 days");
    expect(spanWords(22)).toBe("about 3 weeks");
    expect(spanWords(120)).toBe("about 4 months");
  });
  test("the sentence", () => {
    expect(leftWords(0, 300)).toBe("Nothing is waiting.");
    expect(leftWords(10, null)).toBe("Not enough tries yet to say how long the rest takes.");
    expect(leftWords(6700, 300)).toBe("At about 300 a day, the rest takes about 3 weeks.");
    expect(leftWords(250, 300)).toBe("At about 300 a day, the rest takes about a day.");
  });
});
