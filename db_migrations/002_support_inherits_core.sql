-- ============================================================================
-- Migration: 002_support_inherits_core.sql
-- Description: Fix actual_task to respect REMOVED_FROM_SUPPORT actions
-- Issue: Carson Ryan was REMOVED_FROM_SUPPORT but actual_task still shows
--        the tail because it falls back to planned_core via COALESCE
-- ============================================================================

-- ============================================================================
-- BUSINESS RULE CHANGE
-- ============================================================================
--
-- BEFORE (Current):
-- actual_task = COALESCE(ea.task, planned_core-planned_support combo, ...)
-- Problem: Falls back to planned_core even when employee was explicitly
--          REMOVED_FROM_SUPPORT - this is incorrect because planned_core
--          should only appear in planned_core column, not actual_task
--
-- AFTER (Fixed):
-- actual_task =
--   1. If employee was REMOVED_FROM_SUPPORT → use roster_entry (D, O, etc.)
--   2. Otherwise → show planned_core-support combo as before
--
-- IMPORTANT: planned_core column is NOT affected by REMOVED_FROM_SUPPORT
--            Only REMOVED_FROM_CORE clears planned_core
-- ============================================================================

-- Drop and recreate the function with the fix
DROP FUNCTION IF EXISTS public.planning_master_fn_v2(date, date, date);

CREATE FUNCTION public.planning_master_fn_v2(p_curr_date date, p_win_start date, p_win_end date)
RETURNS TABLE(
    id text,
    name text,
    mobile text,
    team text,
    date date,
    title text,
    roster_entry text,
    planned_core text,
    planned_support text,
    actual_task text,
    ttl_timestamp text,
    alert text,
    bay text,
    expired_trainings text
)
LANGUAGE sql STABLE
SET statement_timeout TO '5min'
AS $$
WITH emp_ttl_fil AS (
    SELECT DISTINCT ON (et.id::text, et."timestamp"::date)
        et.id::text AS id,
        et.ttl::text AS ttl,
        et."timestamp" AS "timestamp"
    FROM emp_ttl et
    WHERE et."timestamp"::date >= p_win_start
      AND et."timestamp"::date <= p_win_end
    ORDER BY et.id::text, et."timestamp"::date, et."timestamp" DESC
),
emp_roster_fil AS (
    SELECT
        er.id::text AS id,
        er.name::text AS name,
        er.mobile::text AS mobile,
        er.team::text AS team,
        er.date::date AS date,
        er.task::text AS task,
        er."createdAt" AS "createdAt"
    FROM emp_roster er
    WHERE er.date::date >= p_win_start
      AND er.date::date <= p_win_end
),
emp_planned_with_active_scenario_fil AS (
    SELECT
        ep.id::text AS id,
        ep.name::text AS name,
        ep.mobile::text AS mobile,
        ep.team::text AS team,
        ep.date::date AS date,
        ep.planned_core::text AS planned_core,
        ep.planned_support::text AS planned_support,
        ep.bay::text AS bay
    FROM emp_planned_with_active_scenario ep
    WHERE ep.date::date >= p_win_start
      AND ep.date::date <= p_win_end
),
emp_actual_fil AS (
    SELECT DISTINCT ON (ea.id::text, ea.date::date)
        ea.id::text AS id,
        ea.name::text AS name,
        ea.mobile::text AS mobile,
        ea.team::text AS team,
        ea.date::text AS date,
        ea.task::text AS task,
        ea.bay::text AS bay,
        ea."createdAt" AS "createdAt"
    FROM emp_actual ea
    WHERE ea.date::date >= p_win_start
      AND ea.date::date <= p_win_end
    ORDER BY ea.id::text, ea.date::date, ea."createdAt" DESC NULLS LAST
),
-- Working shift codes (shifts with duration > 0)
working_shifts AS (
    SELECT shift_code FROM public.shift_code_master WHERE duration_hours > 0
),
-- Get active scenario name (without _latest suffix)
active_scenario_name AS (
    SELECT regexp_replace(sas.scenario_name, '_latest$', '', 'i') AS base_name
    FROM public.scenario_active_state sas
    WHERE sas.isactive IS TRUE
    LIMIT 1
),
-- Track employees explicitly REMOVED_FROM_SUPPORT (most recent action per emp/date)
-- This only affects actual_task display, NOT planned_core
removed_from_support AS (
    SELECT DISTINCT ON (sal.id, sal.assignment_date)
        sal.id AS emp_id,
        sal.assignment_date,
        sal.tail_num
    FROM public.scenario_action_log sal
    CROSS JOIN active_scenario_name asn
    WHERE regexp_replace(sal.scenario_name, '_latest$', '', 'i') = asn.base_name
      AND sal.action = 'REMOVED_FROM_SUPPORT'
      AND sal.assignment_date >= p_win_start
      AND sal.assignment_date <= p_win_end
      -- Only if NOT later re-added to support
      AND NOT EXISTS (
          SELECT 1 FROM public.scenario_action_log sal2
          CROSS JOIN active_scenario_name asn2
          WHERE regexp_replace(sal2.scenario_name, '_latest$', '', 'i') = asn2.base_name
            AND sal2.id = sal.id
            AND sal2.assignment_date = sal.assignment_date
            AND sal2.action = 'ADDED_TO_SUPPORT'
            AND sal2.created_at > sal.created_at
      )
    ORDER BY sal.id, sal.assignment_date, sal.created_at DESC
)
SELECT
    er.id,
    er.name,
    er.mobile,
    er.team,
    er.date,
    COALESCE(em.title::text, 'TECH') AS title,
    er.task AS roster_entry,
    -- PLANNED_CORE: If null/empty -> 'AV'
    -- NOT affected by REMOVED_FROM_SUPPORT (only REMOVED_FROM_CORE clears this)
    COALESCE(NULLIF(eps.planned_core, ''), 'AV') AS planned_core,
    -- PLANNED_SUPPORT: Use scenario value if exists, otherwise 'AV' for working shifts, otherwise roster code (for off/leave)
    CASE
        -- Past/current dates with replacements or alerts
        WHEN er.date <= p_curr_date AND arr.replacement_id IS NOT NULL THEN arr.tail_num
        WHEN er.date <= p_curr_date AND ar.alert_id IS NOT NULL THEN amv.alert_type
        -- If actual_task exists (from emp_actual) for past/current dates, use it
        WHEN er.date <= p_curr_date AND ea.task IS NOT NULL THEN ea.task
        -- If planned_support exists from scenario, use it
        WHEN NULLIF(eps.planned_support, '') IS NOT NULL THEN eps.planned_support
        -- If roster entry is a working shift (duration > 0) and no planned_support -> 'AV'
        WHEN EXISTS (SELECT 1 FROM working_shifts ws WHERE ws.shift_code = er.task) THEN 'AV'
        -- Otherwise (off/leave with duration = 0) use roster task code
        ELSE er.task
    END AS planned_support,
    -- ACTUAL_TASK: Maps to "date" column in roster chart
    -- KEY FIX: If REMOVED_FROM_SUPPORT, don't show the core tail - show roster entry
    CASE
        WHEN er.date <= p_curr_date AND arr.replacement_id IS NOT NULL THEN arr.tail_num
        WHEN er.date <= p_curr_date AND ar.alert_id IS NOT NULL THEN amv.alert_type
        WHEN er.date <= p_curr_date THEN ea.task
        -- Future dates: Check if explicitly removed from support
        WHEN rfs.emp_id IS NOT NULL THEN
            -- Employee was REMOVED_FROM_SUPPORT - show roster entry (D, O, etc.)
            -- Don't fall back to planned_core because that would be misleading
            er.task
        ELSE
            -- Normal case: show core-support combo
            COALESCE(
                ea.task,
                CASE
                    WHEN NULLIF(eps.planned_core, '') = NULLIF(eps.planned_support, '')
                    THEN NULLIF(eps.planned_core, '')
                    ELSE concat_ws('-', NULLIF(eps.planned_core, ''), NULLIF(eps.planned_support, ''))
                END
            )
    END AS actual_task,
    et.ttl AS ttl_timestamp,
    amv.alert_type AS alert,
    CASE WHEN er.date < p_curr_date THEN ea.bay ELSE eps.bay END AS bay,
    COALESCE(tr.expired_trainings, '')::text AS expired_trainings
FROM emp_roster_fil er
LEFT JOIN emp_planned_with_active_scenario_fil eps ON eps.id = er.id AND eps.date = er.date
LEFT JOIN public.emp_master em ON em.id::text = er.id
LEFT JOIN emp_actual_fil ea ON ea.id = er.id AND ea.date::date = er.date
LEFT JOIN emp_ttl_fil et ON et.id = er.id AND et."timestamp"::date = er.date
LEFT JOIN public.alerts_master_view amv ON amv.id::text = er.id AND amv."date"::date = er.date
LEFT JOIN public.alert_replacements ar ON ar.alert_id::text = er.id AND ar."date"::date = er.date
LEFT JOIN public.alert_replacements arr ON arr.replacement_id::text = er.id AND arr."date"::date = er.date
LEFT JOIN removed_from_support rfs ON rfs.emp_id = er.id AND rfs.assignment_date = er.date
LEFT JOIN LATERAL (
    SELECT string_agg(t.training_name, ', ' ORDER BY t.end_date::date, t.training_name) AS expired_trainings
    FROM public.emp_trainings t
    WHERE btrim(t.id::text) = btrim(er.id)
      AND t.end_date IS NOT NULL
      AND t.end_date::date <= er.date
) tr ON true;
$$;

COMMENT ON FUNCTION public.planning_master_fn_v2(date, date, date) IS
  'Main planning data function. REMOVED_FROM_SUPPORT clears actual_task (not planned_core).';


-- ============================================================================
-- VERIFICATION QUERY
-- ============================================================================
-- Run this after applying the migration to verify the fix:
--
-- SELECT name, planned_core, planned_support, actual_task, roster_entry
-- FROM planning_master_fn_v2('2022-04-30', '2022-02-01', '2022-05-31')
-- WHERE name = 'Carson Ryan' AND date = '2022-05-01';
--
-- Expected result for Carson Ryan (who was REMOVED_FROM_SUPPORT for A6-ETB):
-- planned_core = 'AV' (he was also removed from core based on scenario_action_log)
-- planned_support = 'AV' (no support assignment after removal)
-- actual_task = 'D' (roster entry, because he was removed from support)
-- roster_entry = 'D'
--
-- The key change: actual_task shows roster_entry when REMOVED_FROM_SUPPORT,
-- instead of falling back to planned_core.
-- ============================================================================

-- ============================================================================
-- ROLLBACK
-- ============================================================================
-- To rollback, restore the previous function from 001_core_support_changes.sql
-- or run:
-- DROP FUNCTION IF EXISTS public.planning_master_fn_v2(date, date, date);
-- Then recreate from the previous migration.
