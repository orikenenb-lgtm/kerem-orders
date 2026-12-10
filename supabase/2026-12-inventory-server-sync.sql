-- Stock count: the server finishes sending an approved count to Rivhit by
-- itself — no browser has to stay open. Every 2 minutes pg_cron calls the
-- inventory-sync edge function (sync_count) for each count that still has lines
-- waiting (pending / sent / in_progress). The call is authenticated by a random
-- secret that lives only in this database (header x-inventory-cron); the edge
-- function allows that secret ONLY to continue an already-approved count
-- (plain sync_count — never include_unknown / retry_failed / item edits).
-- Same engine, same conditional claims as the browser runner, so a browser and
-- the server running at the same time never send a line twice.
--
-- ROLLBACK: select cron.unschedule('inventory-server-sync');
--           drop function public.inv_cron_sync(); drop function public._get_inventory_cron_secret();
--           drop table public.inventory_cron_secret;

create table if not exists public.inventory_cron_secret (
  id     integer primary key default 1 check (id = 1),
  secret text not null
);
alter table public.inventory_cron_secret enable row level security;
revoke all on public.inventory_cron_secret from public, anon, authenticated;
insert into public.inventory_cron_secret (id, secret)
values (1, encode(extensions.gen_random_bytes(32), 'hex'))
on conflict (id) do nothing;

create or replace function public._get_inventory_cron_secret()
returns text language sql security definer set search_path to 'public'
as $$ select secret from public.inventory_cron_secret where id = 1 $$;
revoke all on function public._get_inventory_cron_secret() from public, anon, authenticated;
grant execute on function public._get_inventory_cron_secret() to service_role;

create or replace function public.inv_cron_sync()
returns integer language plpgsql security definer set search_path to 'public'
as $$
declare
  v_secret text := public._get_inventory_cron_secret();
  v_id uuid;
  n integer := 0;
begin
  for v_id in
    select c.id from public.inventory_counts c
    where c.status in ('approved', 'syncing', 'needs_attention')
      and exists (select 1 from public.inventory_count_lines l
                  where l.count_id = c.id and l.sync_status in ('pending', 'sent', 'in_progress'))
  loop
    perform net.http_post(
      url := 'https://mcdchalyzeqjkkgfeznd.supabase.co/functions/v1/inventory-sync',
      body := jsonb_build_object('action', 'sync_count', 'count_id', v_id),
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        -- public anon key: only to pass the gateway's JWT check; the secret is what authorizes
        'Authorization', 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im1jZGNoYWx5emVxamtrZ2Zlem5kIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODAxMTg4NDMsImV4cCI6MjA5NTY5NDg0M30.nvmCWN5UrD0Uq0jAtsfLIScZQm95RY5z5IZwAn0Oars',
        'x-inventory-cron', v_secret),
      timeout_milliseconds := 150000);
    n := n + 1;
  end loop;
  return n;
end;
$$;
revoke all on function public.inv_cron_sync() from public, anon, authenticated;

select cron.schedule('inventory-server-sync', '*/2 * * * *', 'select public.inv_cron_sync()');
