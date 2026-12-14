-- Two-person approval (January 2027). Safe to run again.
--
-- workspace_controls.two_person  which risky steps need an OK from a second owner or admin
--                                (Settings → Workspace; any of 'live', 'remove', 'bulk'; empty = off)
-- tool_approvals.requested_by    the person whose chat asked for the step (null for automatic runs)
-- tool_approvals.second_person   set when the step needs a second person: its kind ('live', 'remove', 'bulk')
--
-- Only Baba's server writes these. Before this update the setting can't be saved and every step
-- works as before (one OK from anyone in the chat).

alter table public.workspace_controls
  add column if not exists two_person text[] not null default '{}';

alter table public.workspace_controls drop constraint if exists workspace_controls_two_person_check;
alter table public.workspace_controls
  add constraint workspace_controls_two_person_check check (two_person <@ array['live', 'remove', 'bulk']::text[]);

alter table public.tool_approvals
  add column if not exists requested_by uuid references auth.users (id) on delete set null,
  add column if not exists second_person text check (second_person is null or second_person in ('live', 'remove', 'bulk'));
