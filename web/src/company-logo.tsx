import { useState } from "react";
import { initialOf, logoUrl } from "./logo-dom.ts";
import { logoKey } from "./map-data.ts";

/** A company's logo as a small square: its initial until the picture is in, and when there is none. `has` false asks for no picture; unknown (undefined) tries it. */
export function CompanyLogo(p: { name: string; has?: boolean | undefined; big?: boolean }) {
  // keyed by the company: a row that shows another company starts over with its initial
  return <Square key={logoKey(p.name)} {...p} />;
}

function Square({ name, has, big = false }: { name: string; has?: boolean | undefined; big?: boolean }) {
  const key = logoKey(name);
  const [ok, setOk] = useState(false);
  const [bad, setBad] = useState(false);
  return (
    <i className={`lg${big ? " l" : ""}${ok ? " ok" : ""}`} aria-hidden="true">
      {initialOf(name)}
      {has !== false && key && !bad ? <img src={logoUrl(key)} alt="" decoding="async" loading="lazy" onLoad={() => setOk(true)} onError={() => setBad(true)} /> : null}
    </i>
  );
}
