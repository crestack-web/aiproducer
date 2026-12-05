-- Song versioning backfill (NOT run automatically by this PR — apply deliberately).
-- Every produce is its own songs row; legacy rows all have version = 1.
-- Renumber per project by created_at (V1..Vn) and store metadata.version_label = 'V<n>'.
-- Idempotent: re-running yields the same numbering and only touches rows that differ.

with ranked as (
  select
    s.id,
    row_number() over (partition by s.project_id order by s.created_at asc, s.id asc) as rn
  from public.songs s
  where s.status in ('ready', 'complete', 'completed')
)
update public.songs s
set
  version = r.rn,
  metadata = coalesce(s.metadata, '{}'::jsonb) || jsonb_build_object('version_label', 'V' || r.rn::text)
from ranked r
where s.id = r.id
  and (
    s.version is distinct from r.rn
    or coalesce(s.metadata ->> 'version_label', '') <> 'V' || r.rn::text
  );

-- Helps the per-project produce count / next-version lookups.
create index if not exists songs_project_status_idx on public.songs (project_id, status);
