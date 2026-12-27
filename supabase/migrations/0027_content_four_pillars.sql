-- Four pillars (Miguel's content strategy of 2026-12-06; topic homes from the vault note Brand Content Pillars).
-- The Freedom Paradox, Expensive Tuition and Life by Design are retired; Space to Think and Still in the Game are new.
-- Retired slugs stay valid on content_posts.message, so a post with no topic keeps its history as tagged.
-- Not applied by the build: apply it right before the code that needs it is merged.

begin;

alter table public.content_posts drop constraint content_posts_message_check,
  add constraint content_posts_message_check
    check (message in ('', 'none', 'w2-advantage', 'physics-of-wealth', 'space-to-think', 'still-in-the-game', 'freedom-paradox', 'expensive-tuition', 'life-by-design', 'scoreboard', 'velocity', 'dollars-not-yourself', 'debt-efficiency', 'credit-ladder', 'system-over-willpower', 'forced-sale'));

alter table public.content_topics drop constraint content_topics_pillar_check;

-- Topics that do not follow their old pillar's default home.
update public.content_topics set pillar = 'still-in-the-game'
  where slug in ('adaptability-over-certainty', 'money-and-anxiety', 'rebuilding-after-transitions');
update public.content_topics set pillar = 'w2-advantage' where slug = 'everyday-optionality';

-- The rest, including topics the tagging routine added: each retired pillar's default home.
update public.content_topics set pillar = case pillar
    when 'freedom-paradox' then 'w2-advantage'
    when 'expensive-tuition' then 'still-in-the-game'
    when 'life-by-design' then 'space-to-think'
  end
  where pillar in ('freedom-paradox', 'expensive-tuition', 'life-by-design');

alter table public.content_topics add constraint content_topics_pillar_check
  check (pillar in ('w2-advantage', 'physics-of-wealth', 'space-to-think', 'still-in-the-game'));

insert into public.content_topics (user_id, slug, label, pillar)
select u.user_id, v.slug, v.label, v.pillar
from (select distinct user_id from public.content_topics) u
cross join (values
    ('time-blocks-and-routines', 'Time blocks and weekly routines', 'space-to-think'),
    ('focus-when-distracted', 'Focus when you''re easily distracted', 'space-to-think'),
    ('ai-gives-time-back', 'How AI gives time back in a normal week', 'space-to-think')
) as v(slug, label, pillar)
on conflict (user_id, slug) do nothing;

-- A post follows its topic. A post with no topic keeps its retired pillar as history.
update public.content_posts p set message = t.pillar
from public.content_topics t
where t.user_id = p.user_id and t.slug = p.topic
  and p.message in ('freedom-paradox', 'expensive-tuition', 'life-by-design');

-- An idea follows its topic, else the default home, in both places it stores its pillar.
update public.content_ideas i set pillar = coalesce(
    (select t.pillar from public.content_topics t where t.user_id = i.user_id and t.slug = i.topic),
    case i.pillar
      when 'freedom-paradox' then 'w2-advantage'
      when 'expensive-tuition' then 'still-in-the-game'
      when 'life-by-design' then 'space-to-think'
    end)
where i.pillar in ('freedom-paradox', 'expensive-tuition', 'life-by-design');

update public.content_ideas set gate = jsonb_set(gate, '{result,pillar}', to_jsonb(pillar))
where gate #>> '{result,pillar}' in ('freedom-paradox', 'expensive-tuition', 'life-by-design')
  and pillar in ('w2-advantage', 'physics-of-wealth', 'space-to-think', 'still-in-the-game');

commit;
