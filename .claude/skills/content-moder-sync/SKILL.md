---
name: content-moder-sync
description: Turn the vault's knowledge of Moder (Miguel's day job) into content-engine deny rules, so the daily routine never mines a Moder call. Use when Miguel says "/content-moder-sync", "sync Moder rules", "update the Moder deny list", or after /update-brain adds new Moder people or clients.
---

# Sync Moder deny rules from the vault

The daily routine (`routines/content-daily.md`) runs in the cloud and cannot
read the vault, so Moder calls are recognized only by `content_source_rules`.
This skill copies the vault's knowledge of who and what belongs to Moder into
those rules. "Moder" is often transcribed as "Motor": treat both as Moder.

**Rule of thumb: when in doubt, leave it out.** A wrong deny rule hides a
recording from the engine for good; a missed one only leaves the call
`pending` or lets the routine's own Moder check catch it.

## 1. Find Moder entities

Vault: `~/Documents/Mig's Notes`. In `0 - Entities/`, list the notes that
mention Moder or Motor:

```bash
cd "$HOME/Documents/Mig's Notes/0 - Entities" && grep -liE 'moder|motor\.ai' *.md
```

For each, read the frontmatter `type` and the first line of the body (the
one-line "who this is"). Read more of the note only when that line is unclear.

## 2. Decide which are Moder's

Keep an entity only when the first line places it **at or with Moder**:
a Moder colleague, a Moder client or prospect, a Moder product, project or
internal team. Skip it when:

- Moder is mentioned only in passing (someone Miguel told about the new job,
  a Synpulse colleague, a recruiter from the job search).
- It also belongs to Amplifica, the content work, coaching, family, or any
  personal contact (e.g. it links to Amplifica Wealth or Action Academy).
- It is a broad name that appears outside Moder: Palantir, a big public
  company, a technology, a generic concept. Moder-specific products and
  project names are fine.
- The name is a first name only (e.g. "Igor", "Becky"). Participant rules are
  substring matches, so they need a full name or an email address.

## 3. Turn kept entities into rules

- **Person** → `deny` / `participant` with the full name as written in the
  note title (strip any "(Moder)" qualifier). Add their email too when the note
  gives one.
- **Client, product, project, team** → `deny` / `title` with its most
  distinctive name, only if that name would not plausibly appear in a
  non-Moder title. Avoid ones shorter than 5 characters.

## 4. Show Miguel, then write

Read the current rules and drop any candidate that is already a pattern
(case-insensitive):

```sql
select kind, field, pattern from content_source_rules order by kind, field, pattern;
```

Show Miguel the new candidates in two short lists (participants, titles) plus
a line of notable skips with the reason, and ask once before writing. Then
insert them with the Supabase connector (project `swqkbfoafurumepfnxhm`),
reusing `user_id` from an existing rule:

```sql
insert into content_source_rules (user_id, kind, field, pattern)
select r.user_id, 'deny', v.field, v.pattern
from (select user_id from content_source_rules limit 1) r,
     (values ('participant','<Full Name>'), ('title','<Product>')) v(field, pattern)
where not exists (
  select 1 from content_source_rules x where lower(x.pattern) = lower(v.pattern)
);
```

This skill only adds rules. It never deletes or edits one: Miguel removes
rules on the Sources page (`/content/sources`). Report how many were added.
