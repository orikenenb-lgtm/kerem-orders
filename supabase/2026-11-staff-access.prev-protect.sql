-- ROLLBACK helper for 2026-11-staff-access.sql: the protect_privileged_profile_cols
-- that was live before it (identical to supabase/2026-10-agent-customers.sql).

create or replace function public.protect_privileged_profile_cols()
returns trigger language plpgsql security definer set search_path to 'public' as $function$
declare
  actor uuid := auth.uid();
begin
  if actor is null then
    return new; -- server context (service role / SQL editor / edge functions)
  end if;
  if exists (select 1 from public.profiles where id = actor and role = 'manager') then
    return new; -- managers may set these
  end if;
  if tg_op = 'INSERT' then
    new.role := 'customer';
    new.discount_percent := 0;
    new.rivhit_customer_id := null;
    new.max_discount_percent := 15;
    new.rivhit_agent_id := null;
    new.agent_user_id := null;
    new.agent_source := null;
    new.agent_assigned_at := null;
  else
    new.role := old.role;
    new.max_discount_percent := old.max_discount_percent;
    new.rivhit_agent_id := old.rivhit_agent_id;
    -- Discounts move only through set_customer_discount(), which raises this
    -- transaction-local flag around its own write. A client cannot set it.
    if coalesce(current_setting('app.discount_rpc', true), '') <> '1' then
      new.discount_percent := old.discount_percent;
    end if;
    -- Assignment (and the Rivhit link an agent may make for his own card)
    -- moves only through claim_customer(), under its own flag.
    if coalesce(current_setting('app.agent_rpc', true), '') <> '1' then
      new.rivhit_customer_id := old.rivhit_customer_id;
      new.agent_user_id := old.agent_user_id;
      new.agent_source := old.agent_source;
      new.agent_assigned_at := old.agent_assigned_at;
    end if;
  end if;
  return new;
end
$function$;
