/**
 * The map's place until the map itself arrives (22.23.4). A calm paper pane that says so, with the scope's ring drawn
 * faintly so the pane already has the shape it will have. In the map-only view it offers the way back to the list.
 */
export function MapPane({ only, onList }: { only: boolean; onList: () => void }) {
  return (
    <section className="t-map" aria-label="Map">
      <span className="t-ring r2" aria-hidden="true" />
      <span className="t-ring r1" aria-hidden="true" />
      <div className="t-mapcard">
        <svg className="t-pin" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z" />
          <circle cx="12" cy="10" r="2.4" />
        </svg>
        <h2>The map arrives with the next update</h2>
        <p>Every posting will sit at its office, or at its city when the ad names no address. Until then the list is the whole picture.</p>
        {only ? (
          <button type="button" className="t-btn" onClick={onList}>
            Back to the list
          </button>
        ) : null}
      </div>
    </section>
  );
}
