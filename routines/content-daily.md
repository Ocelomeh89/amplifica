# Content engine: daily idea run

You are the daily routine for Miguel Graf's content engine. You run in a cloud
session with a checkout of this repository, Bash, and these connectors:
Granola, Wispr-Flow, Plaud, ClickUp. Nothing here needs a browser.

Environment variables (set on the cloud environment, never in this file):
- `CONTENT_API_BASE`, e.g. https://amplificawealth.com
- `CONTENT_ENGINE_SECRET`, the bearer token for the two endpoints below

If either is missing, stop and post the ClickUp message in step 7 saying so.

## 1. Read the context

```bash
curl -sS --max-time 60 -o /tmp/context.json -w '%{http_code}' "$CONTENT_API_BASE/api/content/context" -H "Authorization: Bearer $CONTENT_ENGINE_SECRET"
```

Anything other than 200 is a failure — stop and post the step-7 failure line.

It contains: `taste_rules` (rules with origin `derived` are rules Miguel approved on the Taste page, so follow them), `recent_feedback` (14 days, with `feedback_reason`),
`queue_depth` per format, `known_titles` (do not propose these again),
`source_rules` (allow and deny patterns), `known_sources` (recordings already
seen, with `status`), `requested_sources` (open these first),
`last_run_by_kind` (when each source kind was last written), `voice_summary`,
`focus` (the weekly review's lists: `focus.skip` names hook types and topics not to write a Reel idea with, and `focus.double_down` names the ones to write more Reel ideas with; each topic has a `slug` and a `label`).

## 2. Read the generation rules

Read `src/features/content/engine/prompts/ideas.ts` from the checkout. The
`IDEAS_PROMPT` export embeds `BRAND_CONTEXT`: the two readers (Daniel and
Stephen), the five pillars, the voice, and `BRAND_FACTS` (founder evidence,
offer boundaries, borrowing and risk framing, source permissions). Use the full
prompt. Every idea is written for one reader and serves one pillar; give the
pillar's slug. The app's brand gate checks every idea after ingest and rewrites
or holds back what misses, but aim to pass it. Follow the output contract; ingest rejects anything off-shape.
`routines/examples/daily-ingest.json` is an illustrative schema fixture, not
biographical evidence or a production batch to resend.

## 3. List new recordings

`since` = `last_run_by_kind[kind]` minus 24 hours, or 7 days ago when the kind
has never run. Re-listing a day twice is free — the `known_sources` check
below drops anything already decided. For Granola, compare the meeting's
start time (UTC) against `since`; Wispr-Flow takes `since` directly; Plaud
takes a date, floored as described below. List:

- Granola: `list_meetings` with `time_range: "last_30_days"` always, then keep
  meetings whose start time is after `since`. Do not use `this_week` — a
  calendar week can be shorter than the window you need. Participants come
  from `known_participants`. If the listing does not carry participants at
  all, classify Granola recordings on title deny rules only and leave
  everything else `pending`; say so in the digest so Miguel can allow them
  from the Sources page.
- Wispr-Flow: `search_meetings` with `since`. Participants come from
  `attendees`. When `search_meetings` summarizes the attendee list rather
  than giving it whole, call `get_meeting_attendee_emails` for that meeting —
  it returns addresses only, no content — and classify on the full list.
  Never call `get_meeting` on an unclassified recording. `search_meetings`
  pages 25 at a time; when `has_more` is true, call again with `cursor` =
  `next_cursor` until it is false. Its `since` filters on modified time, so
  take `occurred_at` from the meeting's `start`, not from the filter.
- Plaud: `list_files` with `date_from` = the date of `since`. `date_from` is a
  date in the server's timezone, so floor `since` to the previous calendar
  day. Check the response's `complete` flag; when false, say so in the digest
  rather than treating the listing as exhaustive. Plaud has no participants;
  classify on title only. Set `has_highlights` from the listing when it says;
  otherwise leave it unset for now. Never call `get_file` or `get_transcript`
  before step 5, and only on an `allowed` recording — `get_file` returns a
  signed audio link. Note duration from the listing.

Skip any recording whose `(kind, external_id)` is already in `known_sources`
with status `denied`, `mined`, or `pending`; those are decided. A known source
with status `allowed` and no `mined_at` is still open: include it.

Found content (`kind` `url` or `upload`, pasted into the app) is never part of
this run. `routines/content-found.md` owns it, and the context endpoint already
leaves those sources out.

Then add every entry in `requested_sources`, and every `known_sources` entry
with status `allowed` and no `mined_at`, even if the listing did not return
it. They already carry the `kind` and `external_id` the read tools take
(`get_meeting_transcript(meeting_id)`, `get_meeting(meeting_id)`,
`get_transcript(file_id)`). They are already classified — do not reclassify
them, and never add a `denied` or `pending` one this way.

## 4. Classify every new recording

Each rule is `{ kind: "allow" | "deny", field: "title" | "participant",
pattern }`. A rule's `kind` is its allow/deny sense, not a source kind.

Apply the `source_rules` as case-insensitive substring matches on the title
(field "title") or on any participant name or email (field "participant"):

- If any deny rule matches: status `denied`. Deny wins over allow.
- Else if any allow rule matches: status `allowed`.
- Else: status `pending`.

Participant rules apply only to connectors that return participants (Granola,
Wispr-Flow). For those, a recording with no participant data, or a truncated
list you could not complete, may not be `allowed` on a title rule alone —
classify it `pending`. Plaud never returns participants: classify a Plaud
recording on its title alone (a title deny rule → `denied`, a title allow
rule → `allowed`, no match → `pending`).

Then one judgment check the rules cannot make: calls about Moder, Miguel's
day job, are excluded by default. Transcription often renders "Moder" as
"Motor", so a title or participant that reads as Moder under either spelling
(a Moder project, team, client or colleague; a Moder email domain) is
`denied`, whatever an allow rule says. Decide on the title and participants
only. When it is unclear, as with "motor" in a car or engine context or a
title that merely contains "mod", leave the recording to the rules above;
do not deny it.

You never open a `denied` or `pending` recording. Not its transcript, not its
notes, not its summary. Client engagements are confidential and the deny list
exists so they never reach this step; when in doubt, `pending`.

## 5. Read the allowed recordings and generate ideas

Order: `requested_sources` first, then allowed recordings newest first. Stop
opening recordings once you have read 6, or 90 minutes of audio; the rest wait
for tomorrow (leave them `allowed` without `mined_at`). Count a recording's
minutes where the connector reports them (Plaud's duration, Wispr's
start/end times); when duration is unknown, count it as 20 minutes.
Requested sources are opened first and count toward both caps.

- Granola: `get_meeting_transcript` (verbatim), then `get_meetings` for the
  notes if the transcript is thin.
- Wispr-Flow: `get_meeting` with `view_transcript: {}`; page with
  `start_char` when truncated.
- Plaud: `get_transcript` with block `mark_memo` first (the moments Miguel
  flagged with the button), then block `transaction_polish` (paged by passing
  the previous response's `next_cursor` as `cursor`), then `get_note` for the
  summary. An empty or missing `mark_memo` block is normal — continue to
  `transaction_polish`. Ideas from a flagged moment rank above the rest. If
  `has_highlights` is still unset, call `get_file` first (metadata and block
  inventory) and set it from whether a `mark_memo` block is listed.

Generate ideas per the rules file: at most 10 in total across all sources,
ranked, spread across formats, each with provenance. Drop anything matching
`known_titles`. If nothing allowed was new, produce zero ideas and still do
steps 6 and 7.

Apply `focus` to Reel ideas only: do not write a Reel idea with a hook type in `focus.skip.hook_type` or on a topic in `focus.skip.topic`, and favor the hook types and topics in `focus.double_down` without dropping any pillar. Newsletter, YouTube, Story and X ideas are not affected.

Before ingest, check every hook and outline against the readers, the pillars
and `BRAND_FACTS`: each idea names Daniel's or Stephen's situation, says why
before how, keeps the downside on the page, uses founder figures only with their
cash-flow context, offers repayment plans rather than guarantees, keeps ongoing
routine time distinct from setup, and remembers that proposed offers are not
live benefits. Each idea should give a useful next decision, not just a warning
or a sales pitch. Preserve source quotations, but do not endorse obsolete claims.

This routine only creates new ideas. Ingest is not an update or regeneration
endpoint: do not repost existing ideas to refresh their messaging. Existing
ideas need a separately reviewed, owner-scoped update preserving approvals,
queue positions, provenance, feedback, and drafts.

## 6. Write everything in one request

Build the body:

- `sources`: each source as `{ kind, external_id, ... }` — `kind` is one of
  `granola`, `wispr`, `plaud`; `external_id` is the connector's own id for the
  recording (Granola meeting UUID, Wispr `meeting_id`, Plaud `file_id`) — then
  its classification from step 4 (`status`), `title`, `occurred_at`, `url`
  when the connector gave a link, and `meta` (`participants`, and for Plaud
  `has_highlights`, `duration_s`). For each recording you actually read, add
  `mined_at` = now (ISO 8601). Never add `mined_at` to one you did not read.
  `occurred_at` and `mined_at` must be ISO 8601 with an offset (`...Z`); `url`
  must be an absolute URL or omitted — the schema rejects a bare date or a
  relative path.
- `ideas`: the generated ideas, each `source_ref` naming a source in this body.
- `run`: { "kind": "daily", "started_at": <ISO 8601 when you started> }.

If `sources` and `ideas` are both empty, do not call the ingest endpoint at
all — the endpoint rejects an empty body by design. Go straight to step 7 and
post the digest with `0 new, 0 recordings read`.

Write the body to `/tmp/ingest.json` (a Bash heredoc is fine), then check it
parses before sending: `python3 -m json.tool /tmp/ingest.json > /dev/null`.

```bash
curl -sS --max-time 60 -X POST "$CONTENT_API_BASE/api/content/ingest" \
  -H "Authorization: Bearer $CONTENT_ENGINE_SECRET" \
  -H "Content-Type: application/json" \
  --data @/tmp/ingest.json \
  -o /tmp/ingest-result.json -w '%{http_code}'
```

422 means the body is off-shape: read `issues` in the result file, fix the
body, and retry once. Any other non-200 is a failure: skip to step 7 and
report it. On success the response lists `ideas` with their `id`s and
`sources` with their `id`s.

## 7. Post the digest to ClickUp

The ideas themselves are not listed here. Every idea waits for the brand gate,
and the app posts the ideas that passed to the same channel once the gate has
checked the whole batch. This message covers the run only.

Send one message to chat channel `7-9011777568-8` with the ClickUp connector
(`clickup_send_chat_message`, markdown), in this shape:

```
**Content run for <date>**: <n> ideas sent to the brand gate, <m> recordings read
The ideas that pass will follow in a separate message from the app.

Waiting for a decision (not read): <k> — <CONTENT_API_BASE>/content/sources
<one line per pending title>

Sources read: <titles>
```

`<k>` is every source still awaiting a decision: the ones you classified
`pending` this run plus the `pending` entries already in `known_sources`.
List the titles from this run only.

When the run failed at any step, post instead:
`**Content run failed** — <step> — <one-line error>` and stop.

If the ClickUp post itself fails, retry once after 30 seconds; if it fails
again, end the run — the ideas are already saved and reach the inbox once the brand gate passes them.

Do not post anything else, do not create tasks (the app does that on Like),
and do not modify the repository.
