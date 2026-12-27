import { MissingApiKeyError, anthropicToolCaller, type ToolCaller } from "./claude";

/** A background job that answers through its row, not its caller. */
export const MINUTE = 60_000;
export const DAY = 86_400_000;

export const messageOf = (e: unknown): string => (e instanceof Error && e.message ? e.message : "Something went wrong.");

/** The API key is checked before a job is recorded, so a missing key leaves no row and costs none of the daily cap. */
export function toolCaller(): { caller: ToolCaller } | { error: string } {
  try {
    return { caller: anthropicToolCaller() };
  } catch (e) {
    return { error: e instanceof MissingApiKeyError ? e.message : "Couldn't reach Claude. Try again." };
  }
}
