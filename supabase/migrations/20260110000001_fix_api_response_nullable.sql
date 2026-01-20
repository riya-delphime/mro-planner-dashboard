-- =============================================================================
-- FIX: Allow api_response to be NULL in ai_allocation_scenarios_v2
-- =============================================================================
-- The original migration didn't have NOT NULL, but it may have been added
-- manually. This ensures the column allows NULL values which is needed when
-- resetting a scenario before calling the AI API.
-- =============================================================================

-- Drop NOT NULL constraint if it exists (this is idempotent)
ALTER TABLE ai_allocation_scenarios_v2
  ALTER COLUMN api_response DROP NOT NULL;

-- Also ensure the original table allows NULL if it exists
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'ai_allocation_scenarios') THEN
    ALTER TABLE ai_allocation_scenarios ALTER COLUMN api_response DROP NOT NULL;
  END IF;
END $$;
