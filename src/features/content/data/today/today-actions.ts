"use server";

import { waitUntil } from "@vercel/functions";
import { z } from "zod";
import { createAdminClient } from "@/shared/supabase/admin";
import { formId, revalidateContent } from "../action";
import { toolCaller } from "../claude";
import { requireContentOwner } from "../owner";
import { supabaseTodayDb } from "./supabase-today-db";
import { makeNow, runDaily, runMoment, runSwap, skipBrief, startMoment, swapTest } from "./today";

// Today, from the page. Each action opens with the owner gate and validates its input.
// Generation runs after the response with waitUntil, written through the admin client
// with every query filtered by the owner's id, as Recreate does.

export type TodayActionResult = { error: string | null; message?: string };

const momentSchema = z.object({ moment: z.string().trim().min(1, "Say what is happening today.").max(500, "Keep it under 500 characters.") });

const adminDb = (userId: string) => supabaseTodayDb(createAdminClient(), userId);

export async function submitMoment(formData: FormData): Promise<TodayActionResult> {
  const { supabase, user } = await requireContentOwner();
  const input = momentSchema.safeParse({ moment: formData.get("moment") });
  if (!input.success) return { error: input.error.issues[0].message };
  const made = toolCaller();
  if ("error" in made) return { error: made.error };
  const now = new Date();
  const started = await startMoment(supabaseTodayDb(supabase, user.id), input.data.moment, now);
  if (!started.ok) return { error: started.error };
  waitUntil(runMoment(adminDb(user.id), made.caller, started.runId, input.data.moment, now));
  revalidateContent();
  return { error: null, message: "Your brief is on the way. This takes a few minutes." };
}

export async function swapBrief(formData: FormData): Promise<TodayActionResult> {
  const { supabase, user } = await requireContentOwner();
  const id = formId(formData);
  if (!id) return { error: "Pick a brief." };
  const made = toolCaller();
  if ("error" in made) return { error: made.error };
  const now = new Date();
  const started = await swapTest(supabaseTodayDb(supabase, user.id), id, now);
  if (!started.ok) return { error: started.error };
  waitUntil(runSwap(adminDb(user.id), made.caller, started.runId, id, now));
  revalidateContent();
  return { error: null, message: "A new test is on the way." };
}

export async function skipBriefAction(formData: FormData): Promise<TodayActionResult> {
  const { supabase, user } = await requireContentOwner();
  const id = formId(formData);
  if (!id) return { error: "Pick a brief." };
  const r = await skipBrief(supabaseTodayDb(supabase, user.id), id);
  if (r.error) return { error: r.error };
  revalidateContent();
  return { error: null };
}

export async function makeBriefsNow(): Promise<TodayActionResult> {
  const { supabase, user } = await requireContentOwner();
  const made = toolCaller();
  if ("error" in made) return { error: made.error };
  const now = new Date();
  const started = await makeNow(supabaseTodayDb(supabase, user.id), now);
  if (!started.ok) return { error: started.error };
  waitUntil(runDaily(adminDb(user.id), made.caller, started.runId, now));
  revalidateContent();
  return { error: null, message: "Your briefs are on the way. This takes a few minutes." };
}
