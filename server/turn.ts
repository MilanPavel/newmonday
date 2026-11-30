/**
 * One outside turn at a time (22.29.2). The places worker and the employers worker both go to the network in the background; they take
 * turns instead of running side by side. A worker takes the turn for one tick and gives it back; a worker that was refused is "waiting",
 * and the other one, if it held the turn last, lets it go first, so neither starves the other. A wish lapses after a minute, so a worker
 * that was paused cannot hold the other back.
 */
export type Who = "places" | "employers";

const WISH_MS = 60_000;

export class Turn {
  private holder: Who | null = null;
  private last: Who | null = null;
  private readonly wish = new Map<Who, number>();

  constructor(private readonly now: () => number = Date.now) {}

  private other(who: Who): Who {
    return who === "places" ? "employers" : "places";
  }

  /** True and held when the turn is free and the other worker does not wait with its turn due. */
  take(who: Who): boolean {
    const at = this.now();
    const wished = this.wish.get(this.other(who));
    const otherWaits = wished !== undefined && at - wished < WISH_MS;
    if (this.holder !== null || (otherWaits && this.last === who)) {
      this.wish.set(who, at);
      return false;
    }
    this.holder = who;
    this.last = who;
    this.wish.delete(who);
    return true;
  }

  give(who: Who): void {
    if (this.holder === who) this.holder = null;
  }

  /** Who holds the turn now. */
  heldBy(): Who | null {
    return this.holder;
  }
}
