-- Applied on 24.12.2026 to both servers (Frankfurt, live, and Sydney, frozen). From the walk over the management screens.
--
-- An agent who left keeps reading the orders of his former customers.
--
-- "ביטול הרשאת סוכן" on /admin/customers makes the account a customer again (profiles.role). The customers he had stay
-- written on him (profiles.agent_user_id) until the manager gives them to somebody else. profiles_select asks for both
-- (is_agent() and agent_user_id), so he does not see their cards any more. But the policies orders_select and
-- order_items_select ask is_my_customer(), and that one looked only at agent_user_id: their orders, with names, phones,
-- addresses in the notes and prices, stayed open to him, and his own page "ההזמנות שלי" listed them.
--
-- WHAT CHANGES: one function, one more condition: the caller has to be an agent or a manager now. Nothing else: the same
-- signature, language, search_path, rights and owner as in 2026-10-agent-customers.sql. For a working agent, a manager
-- and a customer every answer stays the same (a manager is let in by is_manager() before this is asked).
--
-- TESTED on a local Postgres 16 with the schema of production (scripts/move/test/platform.sql and old-side.sql), before
-- and after: supabase/tests/walk-owner.test.sql. Safe to run twice.
--
-- ROLLBACK: run the "Is this profile a customer assigned to the caller?" part of 2026-10-agent-customers.sql again.

-- Is this profile a customer assigned to the caller, who is an agent (or the manager) today? Used by RLS on orders.
create or replace function public.is_my_customer(p uuid)
returns boolean language sql stable security definer set search_path to 'public' as $$
  select exists (
    select 1 from public.profiles c
      join public.profiles me on me.id = c.agent_user_id and me.role in ('agent', 'manager')
     where c.id = p and c.agent_user_id = auth.uid() and auth.uid() is not null)
$$;
revoke execute on function public.is_my_customer(uuid) from public, anon;
grant execute on function public.is_my_customer(uuid) to authenticated;
