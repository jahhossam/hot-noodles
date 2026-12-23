# Production capacity monitoring

This runbook is the lightweight operating procedure for the Hot-noodles production project. It uses Supabase's built-in Reports and Usage pages; it does not require a VPS, a third-party monitoring account, a service-role key in the frontend, or a custom metrics scraper.

## Project

- Supabase project: Hot-noodles
- Project reference: `uqtrujlkxkvercdcdwml`
- Region: `eu-central-1` (Frankfurt)
- Current plan at last audit (2026-12-23): Free
- Frontend: GitHub Pages
- Production app: `https://jahhossam.github.io/hot-noodles/`

## Where to monitor

Open the Hot-noodles project in Supabase Studio.

### Reports

Open **Reports** and inspect these report areas:

1. **Database** — CPU, memory, disk I/O, connections, query performance, and database health.
2. **API Gateway** — request volume, 4xx/5xx responses, response latency, and network traffic/egress.
3. **Storage** — object operations, storage traffic, and delivery patterns.
4. **Realtime** — active connections, messages, and service health.
5. **Auth** — sign-ins, token activity, and authentication errors.
6. **Edge Functions** — invocation volume, execution time, and errors.

The Free plan currently exposes short report windows (up to 24 hours); longer historical windows require a higher plan. Use the time-range selector and compare the same period from day to day. Reports are the source of truth for service-level usage; SQL table counts and object metadata are not substitutes for billed usage.

### Usage and billing

Open **Organization → Usage** (or the project's usage/billing view, depending on the Studio navigation) and review the current billing-cycle consumption and plan limits for:

- Database size
- Storage size
- Egress / bandwidth (cached and uncached, where shown)
- Monthly active users
- Edge Function invocations
- Realtime peak connections
- Log event volume, if shown

Record both the used amount and the allowance. Do not estimate monthly egress from database rows or Storage object metadata.

## Operating thresholds

These are Hot-noodles operating guardrails, not Supabase platform limits.

| Signal | Watch | Action | Urgent |
|---|---:|---:|---:|
| Any monthly quota (storage, egress, database, function invocations) | 70% | 85% | 95% |
| API 5xx response rate | Above 1% for 15 min | Above 2% for 15 min | Above 5% for 5 min |
| Database CPU or I/O saturation | Sustained above 70% | Sustained above 80% | Sustained above 90% |
| Database connection/pool waiting | Repeated waiting | Sustained waiting | Requests timing out or failing |
| Edge Function failures | Repeated failures | Above 1% for 15 min | Above 5% for 5 min |
| Realtime connection/message errors | Repeated errors | Sustained growth with user impact | Realtime unavailable |

A single brief spike is not automatically an incident. Check whether the signal is sustained and whether users are affected.

## Response playbook

### Quota reaches 70% (Watch)

- Check which resource is growing and whether the trend is accelerating.
- For egress, inspect image/media delivery and repeat downloads.
- For Storage, inspect upload sizes and image retention.
- For Edge Functions, identify unusually frequent client retries or repeated invocations.
- Record the date, current usage, and billing-cycle reset date.

### Quota reaches 85% (Action)

- Pause nonessential media-heavy experiments and avoid adding large test uploads.
- Investigate the largest source of consumption before changing product behavior.
- Prepare the appropriate Supabase plan upgrade if the growth is legitimate production traffic.
- Do not delete user media or disable features as a blind response.

### Quota reaches 95% (Urgent)

- Treat the service as at risk of quota restriction.
- Confirm the exact resource and billing-cycle reset date in Usage.
- Upgrade the plan or take a deliberate, user-safe mitigation.
- Do not assume deleting files immediately restores quota; some usage is measured over the billing period.

### API, database, or function errors

- Identify the affected service and time window in Reports.
- Check whether errors began after a deployment or a sudden traffic increase.
- Inspect the top failing route/function and the slowest database queries.
- Avoid changing indexes based only on unused-index notices; confirm the actual slow query and query plan first.

## Review cadence

- **Before public growth:** inspect Usage and Reports once per week.
- **During a growth campaign or a rapid increase in signups:** inspect daily.
- **After a production release:** inspect API, Database, Storage, Auth, Realtime, and Edge Function reports within the first day.
- **At month end:** record peak usage, quota percentages, errors, and whether the current plan remains appropriate.

## Baseline from the read-only audit (2026-12-23)

These are point-in-time database observations, not load-test results or proof of 1,000-DAU capacity:

- Project status: `ACTIVE_HEALTHY`
- PostgreSQL: 17
- Database size: approximately 13 MB
- Registered Auth users: 3
- Estimated rows across user tables: 613
- Storage object rows: 21
- Sum of object metadata sizes: approximately 7.63 MB (not the billed Storage usage figure)
- Public tables without RLS: 0 of 12
- Active Edge Functions: `media-url`, `media-finalize`, and `media-upload-url`

The database and object counts are currently small. They do not represent production traffic or media bandwidth under real usage.

## Capacity decision

Do not add a VPS just to reach 1,000 daily active users. Keep GitHub Pages + Supabase while the built-in reports show healthy service behavior and quotas remain comfortably below the action threshold.

Revisit the Supabase plan before a public growth push or when usage approaches the thresholds. Consider a separate backend/VPS only if the product later needs persistent workers, long-running jobs, or services that Supabase Edge Functions cannot reasonably provide.

## Known limitations

- No load test has been run; testing remains deferred.
- Supabase Free Reports provide only short historical windows, so record weekly snapshots if longer trend history is needed.
- This runbook does not create automated alerts or collect metrics into a separate service.
- Do not build a scraper around the Metrics API's Auth or PostgREST series without checking Supabase's latest migration guidance. Supabase announced that some Auth and PostgREST metrics are being removed from the Metrics API endpoints during the early-2027 multi-tenant migration; the Supabase Studio Reports are not affected by that notice.
- No production database, Edge Function, app code, or Supabase settings are changed by this document.
