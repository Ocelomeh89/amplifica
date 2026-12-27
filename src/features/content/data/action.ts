import { revalidatePath } from "next/cache";
import { z } from "zod";

// What the slices' Server Actions share. A plain module: a "use server" file may only export actions.

/** Every page under /content shows ideas or counts that a change can move. */
export const revalidateContent = () => revalidatePath("/content", "layout");

/** A row id from a form, or null when it is missing or not a UUID. */
export const formId = (formData: FormData, name = "id"): string | null => z.string().uuid().safeParse(formData.get(name)).data ?? null;
