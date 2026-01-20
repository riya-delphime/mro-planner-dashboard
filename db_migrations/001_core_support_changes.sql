-- ============================================================================
-- MRO Planner: Core/Support Requirements - Database Migration v2
-- ============================================================================
-- Self-contained changes to:
--   1. scenario_action_log (add assignment_type column)
--   2. scenario_master_view (PROPERLY aggregate multiple support assignments)
--   3. emp_planned_with_active_scenario (recreate due to CASCADE)
--   4. planning_master_fn_v2 (recreate due to CASCADE)
--
-- KEY FIX: Support assignments are now properly aggregated with '/' separator
-- e.g., if employee is added to support for A6-ETB and EC-KTG on same date,
-- planned_support will show "A6-ETB/EC-KTG"
-- ============================================================================


-- ============================================================================
-- STEP 1: Add assignment_type column to scenario_action_log
-- ============================================================================

ALTER TABLE public.scenario_action_log
ADD COLUMN IF NOT EXISTS assignment_type text;

-- Backfill existing data based on action column
UPDATE public.scenario_action_log
SET assignment_type = CASE
    WHEN action IN ('ADDED_TO_CORE', 'REMOVED_FROM_CORE') THEN 'CORE'
    WHEN action IN ('ADDED_TO_SUPPORT', 'REMOVED_FROM_SUPPORT') THEN 'SUPPORT'
    ELSE NULL
END
WHERE assignment_type IS NULL;

COMMENT ON COLUMN public.scenario_action_log.assignment_type IS
  'Assignment type: CORE (single tail per employee per date) or SUPPORT (can have multiple tails, concatenated with /)';


-- ============================================================================
-- STEP 2: Recreate scenario_master_view with PROPER support aggregation
-- ============================================================================
--
-- CRITICAL LOGIC:
-- - CORE: Single tail per employee/date - latest ADDED_TO_CORE wins
-- - SUPPORT: ALL ADDED_TO_SUPPORT tails are concatenated with '/'
--   (excluding any that were later REMOVED_FROM_SUPPORT)
--
-- The key difference from before: we aggregate ALL support additions,
-- not just pick the "latest" one.

DROP VIEW IF EXISTS public.scenario_master_view CASCADE;

CREATE VIEW public.scenario_master_view AS
WITH
-- Normalize all scenario_action_log entries
sal_norm AS (
    SELECT
        sal.created_at,
        regexp_replace(btrim(sal.scenario_name), '_latest$'::text, ''::text, 'i'::text) AS base_scenario_name,
        btrim(sal.tail_num) AS tail_num,
        btrim(sal.id) AS emp_id,
        sal.name AS emp_name,
        sal.action,
        COALESCE(
            sal.assignment_type,
            CASE
                WHEN sal.action IN ('ADDED_TO_CORE', 'REMOVED_FROM_CORE') THEN 'CORE'
                WHEN sal.action IN ('ADDED_TO_SUPPORT', 'REMOVED_FROM_SUPPORT') THEN 'SUPPORT'
            END
        ) AS assignment_type,
        sal.assignment_date
    FROM public.scenario_action_log sal
    WHERE sal.assignment_date IS NOT NULL
),

-- Scenarios that have been modified via action_log
changed_scenarios AS (
    SELECT DISTINCT base_scenario_name FROM sal_norm
),

-- Base AI allocations (only for scenarios that have changes)
base AS (
    SELECT
        b.scenario_id,
        btrim(b.scenario_name) AS base_scenario_name,
        b.planning_date,
        b.visit_id,
        b.tail_num,
        b.emp_id,
        b.emp_name,
        b.team,
        b.emp_type,
        b.assigned_day,
        b.bay,
        b.created_at,
        b.planned_core,
        b.planned_support
    FROM public.scenario_allocations_v2_flat b
    JOIN changed_scenarios cs ON cs.base_scenario_name = btrim(b.scenario_name)
),

-- ==========================================================================
-- CORE LOGIC: Single tail per employee/date (latest ADDED_TO_CORE wins)
-- ==========================================================================

-- All CORE additions (we'll pick latest per employee/date)
all_core_adds AS (
    SELECT
        base_scenario_name,
        assignment_date,
        emp_id,
        emp_name,
        tail_num,
        created_at,
        ROW_NUMBER() OVER (
            PARTITION BY base_scenario_name, assignment_date, emp_id
            ORDER BY created_at DESC
        ) AS rn
    FROM sal_norm
    WHERE action = 'ADDED_TO_CORE'
),

-- Latest CORE removal per employee/date (to check if addition was later removed)
latest_core_removal AS (
    SELECT DISTINCT ON (base_scenario_name, assignment_date, emp_id)
        base_scenario_name,
        assignment_date,
        emp_id,
        created_at AS removal_time
    FROM sal_norm
    WHERE action = 'REMOVED_FROM_CORE'
    ORDER BY base_scenario_name, assignment_date, emp_id, created_at DESC
),

-- Final CORE additions: latest add that wasn't later removed
core_additions AS (
    SELECT
        a.base_scenario_name,
        a.assignment_date,
        a.emp_id,
        a.emp_name,
        a.tail_num,
        a.created_at
    FROM all_core_adds a
    LEFT JOIN latest_core_removal r
        ON r.base_scenario_name = a.base_scenario_name
        AND r.assignment_date = a.assignment_date
        AND r.emp_id = a.emp_id
    WHERE a.rn = 1  -- Latest addition
      AND (r.removal_time IS NULL OR r.removal_time < a.created_at)  -- Not removed after
),

-- ==========================================================================
-- SUPPORT LOGIC: Aggregate ALL active support tails with '/'
-- ==========================================================================

-- All SUPPORT additions
all_support_adds AS (
    SELECT
        base_scenario_name,
        assignment_date,
        emp_id,
        emp_name,
        tail_num,
        created_at
    FROM sal_norm
    WHERE action = 'ADDED_TO_SUPPORT'
),

-- All SUPPORT removals (per tail)
all_support_removals AS (
    SELECT
        base_scenario_name,
        assignment_date,
        emp_id,
        tail_num,
        created_at AS removal_time
    FROM sal_norm
    WHERE action = 'REMOVED_FROM_SUPPORT'
),

-- For each support addition, check if it was later removed (same tail)
support_adds_with_removal_check AS (
    SELECT
        a.base_scenario_name,
        a.assignment_date,
        a.emp_id,
        a.emp_name,
        a.tail_num,
        a.created_at,
        -- Check if this specific tail was removed AFTER this addition
        EXISTS (
            SELECT 1 FROM all_support_removals r
            WHERE r.base_scenario_name = a.base_scenario_name
              AND r.assignment_date = a.assignment_date
              AND r.emp_id = a.emp_id
              AND r.tail_num = a.tail_num
              AND r.removal_time > a.created_at
        ) AS was_removed
    FROM all_support_adds a
),

-- Final SUPPORT: aggregate all non-removed tails per employee/date
support_additions AS (
    SELECT
        base_scenario_name,
        assignment_date,
        emp_id,
        MAX(emp_name) AS emp_name,
        string_agg(DISTINCT tail_num, '/' ORDER BY tail_num) AS tail_nums,
        MAX(created_at) AS created_at
    FROM support_adds_with_removal_check
    WHERE NOT was_removed
    GROUP BY base_scenario_name, assignment_date, emp_id
),

-- ==========================================================================
-- MERGE: Combine base allocations with action_log overrides
-- ==========================================================================

-- Employees who were completely removed from CORE (removes them from base allocations entirely)
-- REMOVED_FROM_CORE means remove the employee from the base allocation
-- REMOVED_FROM_SUPPORT only clears their support assignment, NOT their core
employees_removed AS (
    SELECT DISTINCT
        base_scenario_name,
        assignment_date,
        emp_id
    FROM sal_norm
    WHERE action = 'REMOVED_FROM_CORE'  -- Only CORE removal removes employee entirely
    -- Only if they have a CORE removal and NO later CORE addition
    AND NOT EXISTS (
        SELECT 1 FROM sal_norm s2
        WHERE s2.base_scenario_name = sal_norm.base_scenario_name
          AND s2.assignment_date = sal_norm.assignment_date
          AND s2.emp_id = sal_norm.emp_id
          AND s2.action = 'ADDED_TO_CORE'
          AND s2.created_at > sal_norm.created_at
    )
),

-- Support removals from base allocations (clears planned_support but keeps employee)
-- This tracks when REMOVED_FROM_SUPPORT was used to clear base support assignment
support_removed_from_base AS (
    SELECT DISTINCT
        base_scenario_name,
        assignment_date,
        emp_id,
        tail_num  -- The tail that was removed from support
    FROM sal_norm
    WHERE action = 'REMOVED_FROM_SUPPORT'
    -- Only if no later support addition for the same tail
    AND NOT EXISTS (
        SELECT 1 FROM sal_norm s2
        WHERE s2.base_scenario_name = sal_norm.base_scenario_name
          AND s2.assignment_date = sal_norm.assignment_date
          AND s2.emp_id = sal_norm.emp_id
          AND s2.tail_num = sal_norm.tail_num
          AND s2.action = 'ADDED_TO_SUPPORT'
          AND s2.created_at > sal_norm.created_at
    )
),

-- Base allocations with overrides applied
base_with_overrides AS (
    SELECT
        b.scenario_id,
        (b.base_scenario_name || '_latest') AS scenario_name,
        b.planning_date,
        b.visit_id,
        COALESCE(ca.tail_num, b.tail_num) AS tail_num,
        b.emp_id,
        b.emp_name,
        b.team,
        b.emp_type,
        b.assigned_day,
        b.bay,
        GREATEST(
            b.created_at,
            COALESCE(ca.created_at, b.created_at),
            COALESCE(sa.created_at, b.created_at)
        ) AS created_at,
        -- CORE: use override if exists, otherwise base
        CASE
            WHEN ca.tail_num IS NOT NULL THEN ca.tail_num
            ELSE COALESCE(b.planned_core, '')
        END AS planned_core,
        -- SUPPORT: use aggregated override if exists, check for removal, otherwise base
        CASE
            -- If there's a support addition override, use it
            WHEN sa.tail_nums IS NOT NULL THEN sa.tail_nums
            -- If base support was removed, clear it
            WHEN sr.emp_id IS NOT NULL AND sr.tail_num = b.planned_support THEN ''
            -- Otherwise use base support
            ELSE COALESCE(b.planned_support, '')
        END AS planned_support
    FROM base b
    -- Exclude employees that were removed from CORE
    LEFT JOIN employees_removed er
        ON er.base_scenario_name = b.base_scenario_name
        AND er.assignment_date = b.assigned_day
        AND er.emp_id = btrim(b.emp_id)
    -- Join CORE overrides
    LEFT JOIN core_additions ca
        ON ca.base_scenario_name = b.base_scenario_name
        AND ca.assignment_date = b.assigned_day
        AND ca.emp_id = btrim(b.emp_id)
    -- Join SUPPORT overrides (aggregated)
    LEFT JOIN support_additions sa
        ON sa.base_scenario_name = b.base_scenario_name
        AND sa.assignment_date = b.assigned_day
        AND sa.emp_id = btrim(b.emp_id)
    -- Join SUPPORT removals (to clear base support when removed)
    LEFT JOIN support_removed_from_base sr
        ON sr.base_scenario_name = b.base_scenario_name
        AND sr.assignment_date = b.assigned_day
        AND sr.emp_id = btrim(b.emp_id)
    WHERE er.emp_id IS NULL  -- Exclude removed employees (CORE removals only)
),

-- Context for new additions (scenario metadata)
ctx AS (
    SELECT DISTINCT ON (btrim(b.scenario_name))
        b.scenario_id,
        btrim(b.scenario_name) AS base_scenario_name,
        b.planning_date,
        b.created_at
    FROM public.scenario_allocations_v2_flat b
    ORDER BY btrim(b.scenario_name), b.created_at DESC NULLS LAST
),

-- New employees added via action_log (not in base allocations)
new_additions AS (
    -- Employees with CORE assignments (may also have SUPPORT)
    SELECT
        c.scenario_id,
        (ca.base_scenario_name || '_latest') AS scenario_name,
        c.planning_date,
        NULL::integer AS visit_id,
        ca.tail_num,
        ca.emp_id,
        ca.emp_name,
        NULL::text AS team,
        NULL::text AS emp_type,
        ca.assignment_date AS assigned_day,
        NULL::text AS bay,
        GREATEST(ca.created_at, COALESCE(sa.created_at, ca.created_at)) AS created_at,
        ca.tail_num AS planned_core,
        COALESCE(sa.tail_nums, '') AS planned_support
    FROM core_additions ca
    JOIN ctx c ON c.base_scenario_name = ca.base_scenario_name
    LEFT JOIN support_additions sa
        ON sa.base_scenario_name = ca.base_scenario_name
        AND sa.assignment_date = ca.assignment_date
        AND sa.emp_id = ca.emp_id
    -- Only if not already in base
    WHERE NOT EXISTS (
        SELECT 1 FROM base b
        WHERE b.base_scenario_name = ca.base_scenario_name
          AND b.assigned_day = ca.assignment_date
          AND btrim(b.emp_id) = ca.emp_id
    )

    UNION ALL

    -- Employees with ONLY SUPPORT assignments (no CORE)
    SELECT
        c.scenario_id,
        (sa.base_scenario_name || '_latest') AS scenario_name,
        c.planning_date,
        NULL::integer AS visit_id,
        sa.tail_nums AS tail_num,  -- Use aggregated tails
        sa.emp_id,
        sa.emp_name,
        NULL::text AS team,
        NULL::text AS emp_type,
        sa.assignment_date AS assigned_day,
        NULL::text AS bay,
        sa.created_at,
        '' AS planned_core,
        sa.tail_nums AS planned_support
    FROM support_additions sa
    JOIN ctx c ON c.base_scenario_name = sa.base_scenario_name
    -- Only if not in base AND not already added via core_additions
    WHERE NOT EXISTS (
        SELECT 1 FROM base b
        WHERE b.base_scenario_name = sa.base_scenario_name
          AND b.assigned_day = sa.assignment_date
          AND btrim(b.emp_id) = sa.emp_id
    )
    AND NOT EXISTS (
        SELECT 1 FROM core_additions ca
        WHERE ca.base_scenario_name = sa.base_scenario_name
          AND ca.assignment_date = sa.assignment_date
          AND ca.emp_id = sa.emp_id
    )
),

-- Combine all modified scenarios
modified_scenarios AS (
    SELECT * FROM base_with_overrides
    UNION ALL
    SELECT * FROM new_additions
)

-- Final output: modified scenarios + unchanged scenarios
SELECT
    scenario_id,
    scenario_name,
    planning_date,
    visit_id,
    tail_num,
    emp_id,
    emp_name,
    team,
    emp_type,
    assigned_day,
    bay,
    created_at,
    planned_core,
    planned_support
FROM modified_scenarios

UNION ALL

-- Unchanged scenarios (no action_log entries)
SELECT
    savf.scenario_id,
    savf.scenario_name,
    savf.planning_date,
    savf.visit_id,
    savf.tail_num,
    savf.emp_id,
    savf.emp_name,
    savf.team,
    savf.emp_type,
    savf.assigned_day,
    savf.bay,
    savf.created_at,
    savf.planned_core,
    savf.planned_support
FROM public.scenario_allocations_v2_flat savf
WHERE NOT EXISTS (
    SELECT 1 FROM changed_scenarios cs
    WHERE cs.base_scenario_name = btrim(savf.scenario_name)
)

ORDER BY 2, 10, 6, 5;

COMMENT ON VIEW public.scenario_master_view IS
  'Combines AI scenario allocations with manual overrides. CORE: single tail (latest wins). SUPPORT: all tails concatenated with /';


-- ============================================================================
-- STEP 3: Recreate emp_planned_with_active_scenario
-- ============================================================================
--
-- LOGIC:
-- 1. For dates where active scenario has data: USE scenario data (overrides emp_planned)
-- 2. For dates where only emp_planned has data: USE emp_planned data
-- 3. Scenario data can extend beyond emp_planned date range
--
-- This ensures scenario allocations properly override base planned data
-- and scenario data beyond emp_planned dates is included.

CREATE VIEW public.emp_planned_with_active_scenario AS
WITH emp_planned_transformed AS (
    SELECT
        t.id,
        t.name,
        t.mobile,
        t.team,
        t.date,
        string_agg(DISTINCT t.task, '/'::text ORDER BY t.task) FILTER (WHERE t.task_type = 'planned-core'::text) AS planned_core,
        string_agg(DISTINCT t.task, '/'::text ORDER BY t.task) FILTER (WHERE t.task_type = 'planned-support'::text) AS planned_support,
        ''::text AS bay
    FROM public.emp_planned t
    GROUP BY t.id, t.name, t.mobile, t.team, t.date
),
active_scenario AS (
    SELECT
        smv.emp_id,
        em.name,
        em.mobile,
        em.team,
        smv.assigned_day,
        smv.planned_core,
        smv.planned_support,
        smv.bay
    FROM public.scenario_master_view smv
    LEFT JOIN (
        SELECT DISTINCT id, name, mobile, team
        FROM public.emp_planned
    ) em ON em.id = smv.emp_id
    WHERE regexp_replace(smv.scenario_name, '_latest$', '', 'i') = regexp_replace(
        (SELECT sas.scenario_name FROM public.scenario_active_state sas WHERE sas.isactive IS TRUE),
        '_latest$', '', 'i'
    )
)
SELECT id, name, mobile, team, date, planned_core, planned_support, bay
FROM emp_planned_transformed
UNION ALL
SELECT emp_id AS id, name, mobile, team, assigned_day AS date, planned_core, planned_support, bay
FROM active_scenario;

COMMENT ON VIEW public.emp_planned_with_active_scenario IS
  'Combines base emp_planned data with active scenario overrides.';


-- ============================================================================
-- STEP 4: Recreate planning_master_fn_v2
-- ============================================================================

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
        ea.date::date AS date,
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
    -- ACTUAL_TASK: Maps to "date" column in roster chart - uses RAW planned values (no AV logic)
    CASE
        WHEN er.date <= p_curr_date AND arr.replacement_id IS NOT NULL THEN arr.tail_num
        WHEN er.date <= p_curr_date AND ar.alert_id IS NOT NULL THEN amv.alert_type
        WHEN er.date <= p_curr_date THEN ea.task
        ELSE COALESCE(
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
LEFT JOIN emp_actual_fil ea ON ea.id = er.id AND ea.date = er.date
LEFT JOIN emp_ttl_fil et ON et.id = er.id AND et."timestamp"::date = er.date
LEFT JOIN public.alerts_master_view amv ON amv.id::text = er.id AND amv."date"::date = er.date
LEFT JOIN public.alert_replacements ar ON ar.alert_id::text = er.id AND ar."date"::date = er.date
LEFT JOIN public.alert_replacements arr ON arr.replacement_id::text = er.id AND arr."date"::date = er.date
LEFT JOIN LATERAL (
    SELECT string_agg(t.training_name, ', ' ORDER BY t.end_date::date, t.training_name) AS expired_trainings
    FROM public.emp_trainings t
    WHERE btrim(t.id::text) = btrim(er.id)
      AND t.end_date IS NOT NULL
      AND t.end_date::date <= er.date
) tr ON true;
$$;

COMMENT ON FUNCTION public.planning_master_fn_v2(date, date, date) IS
  'Main planning data function with scenario overrides. Support now shows aggregated tails.';


-- ============================================================================
-- STEP 5: Index for performance
-- ============================================================================

CREATE INDEX IF NOT EXISTS ix_sal_assignment_type
ON public.scenario_action_log (scenario_name, assignment_date, id, assignment_type);


-- ============================================================================
-- VERIFICATION QUERIES
-- ============================================================================
--
-- -- 1. Verify assignment_type column exists
-- SELECT column_name, data_type FROM information_schema.columns
-- WHERE table_name = 'scenario_action_log' AND column_name = 'assignment_type';
--
-- -- 2. Test multi-support aggregation (should see '/' in planned_support)
-- -- First, insert test data:
-- INSERT INTO scenario_action_log (created_at, scenario_name, tail_num, id, name, action, assignment_type, isactive, assignment_date)
-- VALUES
--   (NOW(), 'bay_fixes_latest', 'A6-ETB', 'TEST001', 'Test User', 'ADDED_TO_SUPPORT', 'SUPPORT', 'Y', '2022-05-01'),
--   (NOW() + interval '1 second', 'bay_fixes_latest', 'EC-KTG', 'TEST001', 'Test User', 'ADDED_TO_SUPPORT', 'SUPPORT', 'Y', '2022-05-01');
--
-- -- Then check:
-- SELECT emp_id, assigned_day, planned_core, planned_support
-- FROM scenario_master_view
-- WHERE emp_id = 'TEST001';
-- -- Expected: planned_support = 'A6-ETB/EC-KTG'
--
-- -- 3. Clean up test data:
-- DELETE FROM scenario_action_log WHERE id = 'TEST001';


-- ============================================================================
-- ROLLBACK
-- ============================================================================
--
-- DROP FUNCTION IF EXISTS public.planning_master_fn_v2(date, date, date);
-- DROP VIEW IF EXISTS public.emp_planned_with_active_scenario CASCADE;
-- DROP VIEW IF EXISTS public.scenario_master_view CASCADE;
-- ALTER TABLE public.scenario_action_log DROP COLUMN IF EXISTS assignment_type;
-- DROP INDEX IF EXISTS ix_sal_assignment_type;
