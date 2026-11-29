// The 9x6 figure from packages/web/src/ui/pixel-golem.tsx (copied, not imported). b is body, d is an eye.
const ART = ["...bbb...", "..bdbdb..", "bbbbbbbbb", "b.bbbbb.b", "b.bbbbb.b", "..bb.bb.."] as const;

const CELLS = ART.flatMap((row, y) =>
  [...row].flatMap((char, x) => (char === "b" || char === "d" ? [{ x, y, eye: char === "d" }] : [])),
);

export function GolemBadge() {
  return (
    <div className="gbadge" role="img" aria-label="run by golem">
      <svg className="pg" viewBox="0 0 9 6" shapeRendering="crispEdges" aria-hidden="true">
        {CELLS.map(({ x, y, eye }) => (
          <rect key={`${x}-${y}`} x={x} y={y} width={1.02} height={1.02} className={eye ? "e" : "b"} />
        ))}
      </svg>
      <span aria-hidden="true">
        <small>run by</small>
        <b>golem</b>
      </span>
    </div>
  );
}
