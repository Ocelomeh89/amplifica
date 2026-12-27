"use server";

import { formId, revalidateContent } from "../action";
import { requireContentOwner } from "../owner";
import { supabaseTasteDb } from "./supabase-taste-db";
import { addManualRule, approveRule, rejectRule, setRuleOn } from "./taste";
import { startProposalInBackground } from "./taste-run";
import { str } from "@/shared/forms";

// The Taste page. Each action opens with the owner gate and validates its input. Rule
// changes go through the user's own client, so RLS applies on top of the adapter's filter.

export type TasteActionResult = { error: string | null };

export async function proposeRulesAction(): Promise<TasteActionResult> {
  const { user } = await requireContentOwner();
  const r = await startProposalInBackground(user.id, "manual");
  revalidateContent();
  return r;
}

export async function approveRuleAction(formData: FormData): Promise<TasteActionResult> {
  const { supabase, user } = await requireContentOwner();
  const id = formId(formData);
  if (!id) return { error: "That rule was not found." };
  const edited = formData.get("rule");
  const r = await approveRule(supabaseTasteDb(supabase, user.id), id, typeof edited === "string" ? edited : undefined);
  revalidateContent();
  return r;
}

export async function rejectRuleAction(formData: FormData): Promise<TasteActionResult> {
  const { supabase, user } = await requireContentOwner();
  const id = formId(formData);
  if (!id) return { error: "That rule was not found." };
  const r = await rejectRule(supabaseTasteDb(supabase, user.id), id);
  revalidateContent();
  return r;
}

export async function setRuleOnAction(formData: FormData): Promise<TasteActionResult> {
  const { supabase, user } = await requireContentOwner();
  const id = formId(formData);
  if (!id) return { error: "That rule was not found." };
  const r = await setRuleOn(supabaseTasteDb(supabase, user.id), id, formData.get("on") === "true");
  revalidateContent();
  return r;
}

export async function addRuleAction(formData: FormData): Promise<TasteActionResult> {
  const { supabase, user } = await requireContentOwner();
  const r = await addManualRule(supabaseTasteDb(supabase, user.id), str(formData, "rule"));
  revalidateContent();
  return r;
}
