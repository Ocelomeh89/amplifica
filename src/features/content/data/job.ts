export const MINUTE = 60_000;
export const DAY = 86_400_000;

/** What a failed background job stores on its row, for the card to show. */
export const messageOf = (e: unknown): string => (e instanceof Error && e.message ? e.message : "Something went wrong.");
