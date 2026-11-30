import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ResearcherRefused } from "./researcher.tsx";
import { REFUSED_RULES } from "./researcher-words.ts";

afterEach(() => Reflect.deleteProperty(navigator, "clipboard"));

describe("the refused researcher", () => {
  test("it says what happened, exactly what to do and one muted line", () => {
    render(<ResearcherRefused />);
    expect(screen.getByText(/golem refused the researcher's web tools, so no offices were read\./)).toBeTruthy();
    expect(screen.getByText("Add two rules to golem's config: Settings, Config file, in the golem app.")).toBeTruthy();
    expect(screen.getByText("This allows web search and web fetch for every chat and agent in golem.")).toBeTruthy();
  });

  test("the rules are the two TOML rules, web_search and web_fetch, both allow", () => {
    expect(REFUSED_RULES).toBe('[[rule]]\ntool = "web_search"\naction = "allow"\n\n[[rule]]\ntool = "web_fetch"\naction = "allow"\n');
  });

  test("copy the rules puts the TOML on the clipboard and says copied", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    render(<ResearcherRefused />);
    fireEvent.click(screen.getByRole("button", { name: "copy the rules" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("copied"));
    expect(writeText).toHaveBeenCalledWith(REFUSED_RULES);
  });

  test("with no clipboard it says so and shows the rules to copy by hand", async () => {
    render(<ResearcherRefused />);
    fireEvent.click(screen.getByRole("button", { name: "copy the rules" }));
    expect(screen.getByRole("status").textContent).toMatch(/could not copy/);
    expect(document.querySelector(".rr-rules")?.textContent).toBe(REFUSED_RULES);
  });
});
