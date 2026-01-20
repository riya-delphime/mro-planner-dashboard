-- =============================================================================
-- ROSTER EDITS TABLE
-- =============================================================================
-- This table stores manual edits to the roster grid without modifying the
-- original source data (emp_roster, emp_actual, emp_planned).
-- Acts as an overlay that can be merged with base roster data.
--
-- Benefits:
-- - Preserves original data as source of truth
-- - Full audit trail of who edited what and when
-- - Can be toggled on/off per scenario
-- - Supports rollback by deactivating edits
-- =============================================================================

CREATE TABLE IF NOT EXISTS roster_edits (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    emp_id VARCHAR NOT NULL,
    edit_date DATE NOT NULL,
    original_value VARCHAR,           -- The value before editing (for audit/undo)
    new_value VARCHAR NOT NULL,       -- User's edit (tail number, roster code, etc.)
    edited_by VARCHAR DEFAULT 'system',
    edited_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    scenario_name VARCHAR DEFAULT 'manual_edit',  -- Track which scenario this edit belongs to
    is_active BOOLEAN DEFAULT TRUE,   -- Soft delete / toggle capability
    notes TEXT,                        -- Optional notes about why edit was made
    UNIQUE(emp_id, edit_date, scenario_name)
);

-- Enable Row Level Security
ALTER TABLE roster_edits ENABLE ROW LEVEL SECURITY;

-- Allow public read access
CREATE POLICY "Allow public read access to roster_edits"
  ON roster_edits FOR SELECT
  TO public
  USING (true);

-- Allow public insert
CREATE POLICY "Allow public insert to roster_edits"
  ON roster_edits FOR INSERT
  TO public
  WITH CHECK (true);

-- Allow public update
CREATE POLICY "Allow public update to roster_edits"
  ON roster_edits FOR UPDATE
  TO public
  USING (true)
  WITH CHECK (true);

-- Allow public delete
CREATE POLICY "Allow public delete from roster_edits"
  ON roster_edits FOR DELETE
  TO public
  USING (true);

-- Create indexes for common queries
CREATE INDEX IF NOT EXISTS idx_roster_edits_emp_date
  ON roster_edits (emp_id, edit_date);

CREATE INDEX IF NOT EXISTS idx_roster_edits_scenario
  ON roster_edits (scenario_name, is_active);

CREATE INDEX IF NOT EXISTS idx_roster_edits_date_active
  ON roster_edits (edit_date, is_active);

-- =============================================================================
-- FUNCTION: upsert_roster_edit
-- =============================================================================
-- Upserts a roster edit - either inserts new or updates existing
-- Returns the upserted record
-- =============================================================================

CREATE OR REPLACE FUNCTION upsert_roster_edit(
    p_emp_id VARCHAR,
    p_edit_date DATE,
    p_new_value VARCHAR,
    p_original_value VARCHAR DEFAULT NULL,
    p_edited_by VARCHAR DEFAULT 'system',
    p_scenario_name VARCHAR DEFAULT 'manual_edit',
    p_notes TEXT DEFAULT NULL
) RETURNS roster_edits AS $$
DECLARE
    result roster_edits;
BEGIN
    INSERT INTO roster_edits (
        emp_id,
        edit_date,
        new_value,
        original_value,
        edited_by,
        scenario_name,
        notes,
        is_active
    ) VALUES (
        p_emp_id,
        p_edit_date,
        p_new_value,
        p_original_value,
        p_edited_by,
        p_scenario_name,
        p_notes,
        TRUE
    )
    ON CONFLICT (emp_id, edit_date, scenario_name)
    DO UPDATE SET
        new_value = EXCLUDED.new_value,
        original_value = COALESCE(EXCLUDED.original_value, roster_edits.original_value),
        edited_by = EXCLUDED.edited_by,
        edited_at = NOW(),
        notes = EXCLUDED.notes,
        is_active = TRUE
    RETURNING * INTO result;

    RETURN result;
END;
$$ LANGUAGE plpgsql;

-- =============================================================================
-- FUNCTION: get_roster_with_edits
-- =============================================================================
-- Merges base roster data with manual edits
-- Edit priority: active manual edits override base roster data
--
-- Parameters:
--   p_start_date: Start of date range
--   p_end_date: End of date range
--   p_scenario_name: Which scenario's edits to apply (default 'manual_edit')
--
-- Returns: Same structure as planning_master_fn_v2 but with edits applied
-- =============================================================================

CREATE OR REPLACE FUNCTION get_roster_with_edits(
    p_curr_date DATE,
    p_win_start DATE,
    p_win_end DATE,
    p_scenario_name VARCHAR DEFAULT 'manual_edit'
) RETURNS TABLE (
    id VARCHAR,
    name VARCHAR,
    mobile VARCHAR,
    team VARCHAR,
    date DATE,
    roster_entry VARCHAR,
    planned_core VARCHAR,
    planned_support VARCHAR,
    actual_task VARCHAR,
    ttl_timestamp VARCHAR,
    alert VARCHAR,
    title VARCHAR,
    expired_trainings VARCHAR,
    is_edited BOOLEAN,
    original_value VARCHAR
) AS $$
BEGIN
    RETURN QUERY
    WITH base_roster AS (
        -- Get base roster data from planning_master_fn_v2
        SELECT
            pmf.id,
            pmf.name,
            pmf.mobile,
            pmf.team,
            pmf.date,
            pmf.roster_entry,
            pmf.planned_core,
            pmf.planned_support,
            pmf.actual_task,
            pmf.ttl_timestamp,
            pmf.alert,
            pmf.title,
            pmf.expired_trainings
        FROM planning_master_fn_v2(p_curr_date, p_win_start, p_win_end) pmf
    ),
    active_edits AS (
        -- Get active edits for the date range and scenario
        SELECT
            re.emp_id,
            re.edit_date,
            re.new_value,
            re.original_value
        FROM roster_edits re
        WHERE re.is_active = TRUE
          AND re.scenario_name = p_scenario_name
          AND re.edit_date BETWEEN p_win_start AND p_win_end
    )
    SELECT
        br.id,
        br.name,
        br.mobile,
        br.team,
        br.date,
        br.roster_entry,
        br.planned_core,
        br.planned_support,
        -- Override actual_task with edit if exists
        COALESCE(ae.new_value, br.actual_task) AS actual_task,
        br.ttl_timestamp,
        br.alert,
        br.title,
        br.expired_trainings,
        -- Flag to indicate if this cell was edited
        (ae.new_value IS NOT NULL) AS is_edited,
        ae.original_value
    FROM base_roster br
    LEFT JOIN active_edits ae
        ON br.id = ae.emp_id
        AND br.date = ae.edit_date;
END;
$$ LANGUAGE plpgsql;

-- =============================================================================
-- FUNCTION: delete_roster_edit
-- =============================================================================
-- Soft-deletes a roster edit by setting is_active = FALSE
-- =============================================================================

CREATE OR REPLACE FUNCTION delete_roster_edit(
    p_emp_id VARCHAR,
    p_edit_date DATE,
    p_scenario_name VARCHAR DEFAULT 'manual_edit'
) RETURNS BOOLEAN AS $$
DECLARE
    rows_affected INT;
BEGIN
    UPDATE roster_edits
    SET is_active = FALSE,
        edited_at = NOW()
    WHERE emp_id = p_emp_id
      AND edit_date = p_edit_date
      AND scenario_name = p_scenario_name;

    GET DIAGNOSTICS rows_affected = ROW_COUNT;
    RETURN rows_affected > 0;
END;
$$ LANGUAGE plpgsql;

-- =============================================================================
-- FUNCTION: get_roster_edits_for_date
-- =============================================================================
-- Get all active edits for a specific date
-- =============================================================================

CREATE OR REPLACE FUNCTION get_roster_edits_for_date(
    p_date DATE,
    p_scenario_name VARCHAR DEFAULT 'manual_edit'
) RETURNS TABLE (
    emp_id VARCHAR,
    edit_date DATE,
    original_value VARCHAR,
    new_value VARCHAR,
    edited_by VARCHAR,
    edited_at TIMESTAMP WITH TIME ZONE,
    notes TEXT
) AS $$
BEGIN
    RETURN QUERY
    SELECT
        re.emp_id,
        re.edit_date,
        re.original_value,
        re.new_value,
        re.edited_by,
        re.edited_at,
        re.notes
    FROM roster_edits re
    WHERE re.edit_date = p_date
      AND re.scenario_name = p_scenario_name
      AND re.is_active = TRUE
    ORDER BY re.edited_at DESC;
END;
$$ LANGUAGE plpgsql;

-- Grant execute permissions on functions
GRANT EXECUTE ON FUNCTION upsert_roster_edit TO public;
GRANT EXECUTE ON FUNCTION get_roster_with_edits TO public;
GRANT EXECUTE ON FUNCTION delete_roster_edit TO public;
GRANT EXECUTE ON FUNCTION get_roster_edits_for_date TO public;
