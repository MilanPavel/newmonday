import { expect, test } from "bun:test";
import { REMOVED, stripContacts } from "./strip.ts";

const gone = (text: string, ...secrets: string[]) => {
  const out = stripContacts(text);
  for (const secret of secrets) expect(out).not.toContain(secret);
  expect(out).toContain(REMOVED);
  return out;
};

test("an email address goes", () => {
  gone("Contact: jana.novakova+jobs@example.co.uk now", "jana.novakova", "@example");
});

test("phone numbers go in the forms people write them", () => {
  gone("Tel: +420 602 123 456", "602", "123 456");
  gone("Phone (0044) 20 7946 0958", "7946");
  gone("mobil 602123456", "602123456");
  gone("call 602-123-456 today", "123-456");
});

test("links go, plain words stay", () => {
  gone("https://example.com/jana and www.jana.dev", "example.com", "jana.dev");
  gone("see linkedin.com/in/jana-novakova", "jana-novakova");
});

test("a street with a house number goes", () => {
  gone("Main Street 12, Brno", "Main Street");
  gone("lives at 12 Baker Street", "Baker Street");
  gone("Hlavní 12/3, 602 00 Brno", "Hlavní", "602 00");
  gone("Bahnhofstrasse 4", "Bahnhofstrasse");
  gone("Address: anything at all\nrest", "anything at all");
});

test("the town stays, the profile needs it", () => {
  const out = stripContacts("Home: Brno, Czechia");
  expect(out).toBe("Home: Brno, Czechia");
});

test("years, ranges, versions and counts are not contact details", () => {
  const cv = [
    "2018 - 2022 Backend developer at Acme",
    "2018-2022 Studies",
    "12.03.2020 started",
    "Python 3 and Java 17, 120000 users, 4500000 rows",
    "Led a team of 12 at Dlouhá Corp",
  ].join("\n");
  expect(stripContacts(cv)).toBe(cv);
});

test("text with no contact details is returned as it is", () => {
  const cv = "Six years of Python and SQL.\nSpeaks English and Czech.";
  expect(stripContacts(cv)).toBe(cv);
});

test("a whole CV header is cleaned and the rest is kept", () => {
  const out = stripContacts(
    ["Jana Nováková", "jana@example.com | +420 602 123 456", "Dlouhá 7, 602 00 Brno", "", "Backend developer, 6 years"].join("\n"),
  );
  expect(out).toContain("Jana Nováková");
  expect(out).toContain("Backend developer, 6 years");
  for (const secret of ["jana@", "602 123", "Dlouhá", "602 00"]) expect(out).not.toContain(secret);
});
