/** The wordmark: "new" light in ink, "Monday" heavy in logo blue (Inter Tight). Sized by `size` (16 to 56 px). */
export function Wordmark({ size = 22 }: { size?: number }) {
  return (
    <span className="wm" style={{ fontSize: `${Math.min(56, Math.max(16, size))}px` }} role="img" aria-label="newMonday">
      <span aria-hidden="true">
        <span className="n">new</span>
        <b>Monday</b>
      </span>
    </span>
  );
}

/** The mark: a white m with a spark on logo blue, from /newmonday.svg (the pixel-tuned /newmonday-16.svg is the favicon). */
export function Mark({ size = 26 }: { size?: number }) {
  return <img className="mark" src="/newmonday.svg" alt="" width={size} height={size} />;
}
