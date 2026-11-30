/** The square for a company: its initial, with the logo laid over it once that has arrived (no logo, or one that fails, leaves the initial). The size never changes. */
export function logoSquare(key: string, name: string, has: boolean, big = false): HTMLElement {
  const sq = document.createElement("i");
  sq.className = big ? "lg l" : "lg";
  sq.textContent = initialOf(name);
  sq.setAttribute("aria-hidden", "true");
  if (has && key) {
    const img = document.createElement("img");
    img.alt = "";
    img.decoding = "async";
    img.loading = "lazy";
    img.addEventListener("load", () => sq.classList.add("ok"));
    img.addEventListener("error", () => img.remove());
    img.src = logoUrl(key);
    sq.appendChild(img);
  }
  return sq;
}

/** Where the app serves a company's logo from: its own server, never a third party. */
export const logoUrl = (key: string): string => `/api/logo/${encodeURIComponent(key)}`;

export const initialOf = (name: string): string => (/[\p{L}\p{N}]/u.exec(name)?.[0] ?? "?").toUpperCase();
