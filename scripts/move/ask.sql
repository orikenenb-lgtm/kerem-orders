-- Questions about the old project (Sydney) that the repo cannot answer.
-- READ ONLY. Run them one by one (the SQL tool shows only the last answer).
-- What each answer decides: docs/performance/MOVE-TO-FRANKFURT.md, part 2.
-- Nothing here prints a secret: names, counts and hosts only. Keep it so.

-- Q1 server ------------------------------------------------------------------
select version(), pg_size_pretty(pg_database_size(current_database())) as size, d.datcollate, d.datctype, d.datlocprovider,
       current_setting('TimeZone') as timezone, current_setting('statement_timeout') as time_limit, current_user as runs_as
from pg_database d where d.datname = current_database();

-- Q2 extensions and their schema ----------------------------------------------
select e.extname, e.extversion, n.nspname as in_schema from pg_extension e join pg_namespace n on n.oid = e.extnamespace order by 1;

-- Q3 schemas: is there anything of ours outside `public`? -----------------------
select n.nspname, pg_get_userbyid(n.nspowner) as owner,
       (select count(*) from pg_class c where c.relnamespace = n.oid and c.relkind in ('r', 'p', 'v', 'm', 'f')) as tables_and_views,
       (select count(*) from pg_proc p where p.pronamespace = n.oid) as functions
from pg_namespace n where n.nspname !~ '^pg_' and n.nspname <> 'information_schema' order by 1;

-- Q4 tables: how big, and who still uses them -----------------------------------
select s.relname, c.reltuples::bigint as about_rows, pg_size_pretty(pg_total_relation_size(s.relid)) as size,
       s.n_tup_ins as inserted, s.n_tup_upd as updated, s.n_tup_del as deleted, greatest(s.last_seq_scan, s.last_idx_scan) as last_read,
       (select x.stats_reset from pg_stat_database x where x.datname = current_database()) as counted_since
from pg_stat_user_tables s join pg_class c on c.oid = s.relid where s.schemaname = 'public' order by pg_total_relation_size(s.relid) desc;

-- Q5 who is connected to the database itself -------------------------------------
select a.usename, a.application_name, count(*) as connections, max(a.backend_start) as newest
from pg_stat_activity a where a.datname = current_database() and a.pid <> pg_backend_pid() group by 1, 2 order by 3 desc;

-- Q6 addresses and keys written into functions, cron jobs and triggers (names and hosts only) --
with t as (
  select 'function ' || p.oid::regprocedure as what, p.prosrc as txt from pg_proc p where p.pronamespace = 'public'::regnamespace
  union all select 'cron job ' || coalesce(j.jobname, j.jobid::text), j.command from cron.job j
  union all select 'trigger ' || g.tgname || ' on ' || g.tgrelid::regclass, pg_get_triggerdef(g.oid) from pg_trigger g where not g.tgisinternal
)
select t.what, (select string_agg(distinct m[1], ' ') from regexp_matches(t.txt, 'https?://([a-zA-Z0-9.-]+)', 'g') m) as hosts,
       t.txt ~ 'eyJ[A-Za-z0-9_-]{20,}' as holds_a_jwt, t.txt ~ 'sb_secret_' as holds_a_secret_key
from t where t.txt ~ 'https?://|eyJ[A-Za-z0-9_-]{20,}|sb_secret_' order by 1;

-- Q7 cron jobs. Long texts and everything that looks like a key are hidden --------------
select j.jobid, j.jobname, j.schedule, j.active, j.username,
       (select string_agg(case when m[1] like '''%' and length(m[1]) > 20 then '''…''' else regexp_replace(m[1], '[A-Za-z0-9_+/=-]{32,}', '…', 'g') end, '' order by o)
        from regexp_matches(j.command, '(''[^'']*''|[^'']+)', 'g') with ordinality x(m, o)) as command
from cron.job j order by j.jobid;

-- Q8 did they run, and how -------------------------------------------------------
select coalesce(j.jobname, j.jobid::text) as job, d.status, count(*), max(d.start_time) as last from cron.job_run_details d join cron.job j using (jobid)
where d.start_time > now() - interval '2 days' group by 1, 2 order by 1, 2;

-- Q9 the names in the vault ------------------------------------------------------
select s.name, s.description, s.created_at from vault.secrets s order by s.name;

-- Q10 the other secrets, and where the functions look for the Rivhit token ----------
select s.key, length(s.value) as characters from public.secret_store s order by 1;

-- Q11
select p.oid::regprocedure as function, (select string_agg(case when m[1] like '''%' and length(m[1]) > 32 then '''…''' else m[1] end, '' order by o) from regexp_matches(p.prosrc, '(''[^'']*''|[^'']+)', 'g') with ordinality x(m, o)) as body
from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('_get_rivhit_token', '_get_sync_secret', '_get_inventory_cron_secret');

-- Q12 users: will the passwords work elsewhere? ------------------------------------
select count(*) as users, count(*) filter (where u.encrypted_password ~ '^\$2[aby]\$') as bcrypt, count(*) filter (where coalesce(u.encrypted_password, '') = '') as without_password,
       count(*) filter (where u.is_sso_user) as sso, count(*) filter (where u.is_anonymous) as anonymous,
       count(*) filter (where u.last_sign_in_at > now() - interval '30 days') as signed_in_last_30_days, max(u.last_sign_in_at) as last_sign_in from auth.users u;

-- Q13
select i.provider, count(*) from auth.identities i group by 1;

-- Q14 triggers on Supabase's own tables ----------------------------------------------
select g.tgrelid::regclass as on_table, g.tgname, g.tgfoid::regproc as calls, g.tgenabled from pg_trigger g join pg_class c on c.oid = g.tgrelid join pg_namespace n on n.oid = c.relnamespace
where not g.tgisinternal and n.nspname in ('auth', 'storage', 'realtime') order by 1, 2;

-- Q15 settings per role and database. Values only for names that cannot be secrets -----
select coalesce(r.rolname, '(every role)') as role, coalesce(d.datname, '(every database)') as database,
       case when c.setting ~ '^(statement_timeout|lock_timeout|idle_in_transaction_session_timeout|search_path|pgrst\.(db_schemas|db_max_rows|db_extra_search_path|openapi_mode)|role|log_statement|session_preload_libraries|default_transaction_read_only)=' then c.setting
            else split_part(c.setting, '=', 1) || ' = (hidden)' end as setting
from pg_db_role_setting s left join pg_roles r on r.oid = s.setrole left join pg_database d on d.oid = s.setdatabase cross join lateral unnest(s.setconfig) c(setting) order by 1, 3;

-- Q16 files ---------------------------------------------------------------------------
select b.id as bucket, b.public, b.file_size_limit, b.allowed_mime_types, o.name as file, o.metadata->>'size' as bytes, o.metadata->>'mimetype' as type
from storage.buckets b left join storage.objects o on o.bucket_id = b.id order by 1, 5;

-- Q17 in which columns is the address of this project written? ------------------------------
select * from (
  select c.table_name, c.column_name, (xpath('/row/n/text()', query_to_xml(format('select count(*) as n from public.%I where %I::text like %L', c.table_name, c.column_name, '%mcdchalyzeqjkkgfeznd%'), false, true, '')))[1]::text::int as rows
  from information_schema.columns c join information_schema.tables t using (table_schema, table_name)
  where c.table_schema = 'public' and t.table_type = 'BASE TABLE' and c.data_type in ('text', 'character varying', 'json', 'jsonb', 'ARRAY') and c.table_name <> 'image_sheets') x
where x.rows > 0 order by 1, 2;

-- Q18 the tables that look like other projects: what is in them, and does anything here use them? --
select c.relname as table_name, (xpath('/row/n/text()', query_to_xml(format('select count(*) as n from public.%I', c.relname), false, true, '')))[1]::text::int as rows,
       (select string_agg(a.attname, ', ' order by a.attnum) from pg_attribute a where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped) as columns,
       (select string_agg(p.oid::regprocedure::text, ', ') from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prosrc ~ ('\m' || c.relname || '\M')) as named_in
from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname ~ '^(wa_|trades$|setups$|news$|price_cache$)' order by 1;

-- Q19 realtime: does anything listen? ------------------------------------------------------
select p.pubname, p.schemaname, p.tablename from pg_publication_tables p order by 1, 2, 3;

-- Q20 what waits for Rivhit right now (all of it must be finished before the move) ------------
select 'correction' as what, q.status, count(*) from public.quote_corrections q where q.status not in ('done', 'cancelled', 'rejected') group by 2
union all select 'stock count', i.status, count(*) from public.inventory_counts i where i.status not in ('done', 'cancelled') group by 2
union all select 'count line', l.sync_status, count(*) from public.inventory_count_lines l where l.sync_status not in ('done', 'no_change', 'skipped') group by 2
union all select 'item edit', r.status, count(*) from public.product_edit_requests r where r.status not in ('done', 'cancelled', 'failed') group by 2
union all select 'order without a Rivhit number', o.status, count(*) from public.orders o where o.rivhit_doc_id is null group by 2
order by 1, 2;
