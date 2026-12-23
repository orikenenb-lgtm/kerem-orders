-- Takes scripts/move/move.sql out again: the triggers, the read-only login, the
-- schema. For the side that stays, after the last day on which you may still
-- want to go back. It refuses on a frozen side: that would open it for writes.
-- (The old project is not cleaned. It stays frozen until it is paused or deleted.)
do $$
begin
  set local lock_timeout = '5s';      -- busy: nothing happened, run it again
  if exists (select 1 from move.side where frozen or drained_at is not null) then
    raise exception 'this side is not the live one: nothing is removed here';
  end if;
  drop schema move cascade;
  if exists (select 1 from pg_roles where rolname = 'move_reader') then drop role move_reader; end if;
  begin
    drop extension if exists dblink;
  exception when others then raise notice 'dblink stays: %', sqlerrm; end;
end $$;
