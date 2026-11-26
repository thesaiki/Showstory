/** All money is integer cents. Floats never hold currency. */
export type Cents = number;

export const dollars = (d: number): Cents => Math.round(d * 100);

/** Multiply cents by a rate given in basis points (1 bp = 0.01 %), rounding half up to the cent. */
export const applyBps = (amount: Cents, bps: number): Cents => Math.round((amount * bps) / 10_000);
