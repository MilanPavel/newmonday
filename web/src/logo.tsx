/** The wordmark: "new" in ink, "Monday" in Monday blue, and the "o" is the sun of the mark. Sized by `size` (16 to 56 px). */
export function Wordmark({ size = 22 }: { size?: number }) {
  return (
    <span className="wm" style={{ fontSize: `${Math.min(56, Math.max(16, size))}px` }} role="img" aria-label="newMonday">
      <span aria-hidden="true">
        new
        <b>
          M
          <span className="o">
            <svg viewBox="-8 -10 40 40" focusable="false">
              <g stroke="#ffc845" strokeWidth="2.6" strokeLinecap="round">
                <path d="M12-6.5v-3M1.4-2.6-.9-4.9M22.6-2.6l2.3-2.3" />
              </g>
              <circle cx="12" cy="12" r="11.5" fill="#ffc845" />
            </svg>
          </span>
          nday
        </b>
      </span>
    </span>
  );
}

/** The mark: the sunrise in a cup, from /newmonday.svg (the pixel-tuned /newmonday-16.svg is the favicon). */
export function Mark({ size = 26 }: { size?: number }) {
  return <img className="mark" src="/newmonday.svg" alt="" width={size} height={size} />;
}
