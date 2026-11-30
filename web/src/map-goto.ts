/** Where Today's map should open next: set by a screen that sends the person there (the Places tab), read once by the map. */
export type Goto = { lat: number; lon: number; zoom: number };
let next: Goto | null = null;
export const setGoto = (g: Goto): void => void (next = g);
export const takeGoto = (): Goto | null => {
  const g = next;
  next = null;
  return g;
};
