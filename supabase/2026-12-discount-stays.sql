-- NOT APPLIED YET: waits for the owner's yes. For both servers (Frankfurt, live, and Sydney, frozen) as long as Sydney is kept.
--
-- A discount that the manager set by hand stays until the card in Rivhit itself changes.
--
-- Every night rivhit-sync writes all cards of Rivhit again, also those that did not change. The trigger on
-- public.customers fired "after update of discount_percent", and in Postgres that means: whenever the column is NAMED in
-- the update. So every night the discount of the card went over the one that was set on the site, and a 20% that the
-- manager gave in "לקוחות" was 0% again the next morning, with nothing in the log.
--
-- WHAT CHANGES: the same function, called only when it has something to say.
--   * the discount of a card changes in Rivhit: from the next update on it goes to the account that is linked to the
--     card, as before, also over one that was set by hand (the screen of the customers says so);
--   * the card is written again with the same discount: nothing happens to the account (this is the change);
--   * a card comes for the first time: as before;
--   * an account is linked to a card: it takes the discount of the card, as before (trg_pull_discount_on_link).
-- Empty and 0 are the same thing: no discount. "By hand" is the manager, and also an agent for a customer of his, up to his
-- ceiling: that one stays too.
--
-- TESTED on a local Postgres 16 with the schema of production: supabase/tests/discount-stays.test.sql. Safe to run twice.
--
-- ROLLBACK: drop both triggers and run the end of part 4 of discount-setup.sql again.

drop trigger if exists trg_propagate_customer_discount on public.customers;
create trigger trg_propagate_customer_discount
  after update of discount_percent on public.customers
  for each row when (coalesce(old.discount_percent, 0) is distinct from coalesce(new.discount_percent, 0))
  execute function public.propagate_customer_discount();

drop trigger if exists trg_propagate_new_card_discount on public.customers;
create trigger trg_propagate_new_card_discount
  after insert on public.customers
  for each row execute function public.propagate_customer_discount();
