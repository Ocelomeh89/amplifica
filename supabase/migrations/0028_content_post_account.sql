-- Which Instagram account a post or a follower reading came from, so two accounts are never compared with each other.
-- Additive: code that does not know the column keeps working. Apply it right before the code that reads it is merged.
-- Everything pulled before this migration came from @amplificawealth, the only account connected until 2026-12-27.

begin;

alter table public.content_posts add column account text not null default '';
update public.content_posts set account = 'amplificawealth' where platform = 'instagram';

alter table public.content_account_stats add column account text not null default '';
update public.content_account_stats set account = 'amplificawealth';

commit;
