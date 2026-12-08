-- Gives chats their whole name back.
--
-- Chats used to be named after the first 47 characters of the first message, cut with "…"
-- ("Project: Premium website redesign — what your d…"). New chats now keep the whole first
-- line (up to 120 characters). This renames the older chats the same way, but ONLY when the
-- name is still exactly that automatic cut: a chat somebody renamed is left alone.
-- The "last updated" time isn't changed, so the chat list keeps its order.
-- Safe to run more than once (a repaired name no longer matches the old cut).

-- First line of a message without markdown marks, spaces tidied (matches src/lib/chat/title.ts)
create or replace function pg_temp.title_line(body text) returns text
language sql immutable as $$
  select line
  from (
    select btrim(regexp_replace(
             regexp_replace(
               regexp_replace(l, '^\s*(#{1,6}\s+|>\s*|[-*+]\s+|[0-9]+[.)]\s+)*', ''),
               '\*\*|__|`', '', 'g'),
             '\s+', ' ', 'g')) as line, n
    from regexp_split_to_table(body, E'\n') with ordinality as t(l, n)
  ) lines
  where line <> ''
  order by n
  limit 1
$$;

-- Whole when it fits in 120 characters, otherwise cut at a word with "…"
create or replace function pg_temp.full_title(line text) returns text
language sql immutable as $$
  select case
    when char_length(line) <= 120 then line
    when char_length(regexp_replace(left(line, 120), '\s+\S*$', '')) > 60
      then regexp_replace(regexp_replace(left(line, 120), '\s+\S*$', ''), '[\s,;:.(–—-]+$', '') || '…'
    else regexp_replace(left(line, 120), '[\s,;:.(–—-]+$', '') || '…'
  end
$$;

alter table public.conversations disable trigger conversations_updated_at;

with firsts as (
  select distinct on (i.conversation_id) i.conversation_id, i.data ->> 'text' as body
  from public.conversation_items i
  where i.type = 'user' and coalesce(i.data ->> 'text', '') <> ''
  order by i.conversation_id, i.position
),
named as (
  select f.conversation_id,
         case when char_length(f.body) > 48 then left(f.body, 47) || '…' else f.body end as old_title,
         pg_temp.full_title(pg_temp.title_line(f.body)) as new_title
  from firsts f
)
update public.conversations c
set title = n.new_title
from named n
where c.id = n.conversation_id
  and c.title like '%…'
  and c.title = n.old_title
  and n.new_title is not null
  and n.new_title <> ''
  and n.new_title <> c.title;

alter table public.conversations enable trigger conversations_updated_at;
