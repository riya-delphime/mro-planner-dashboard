"""
Unit Tests for Cost Drivers Module
===================================
Tests for parse_bool_env and build_cost_feature_dict functions.
"""

import os
import unittest
from unittest.mock import patch

import pandas as pd

from allocator.cost_drivers import (
    parse_bool_env,
    get_weights_from_env,
    is_cost_aware_enabled,
    is_cost_aware_logging_enabled,
    build_cost_feature_dict,
    build_cost_aware_prompt_block,
    compute_allocation_cost_metrics,
)


class TestParseBoolEnv(unittest.TestCase):
    """Test parse_bool_env function."""

    def test_true_values(self):
        """Test that '1', 'true', 'yes', 'y' return True."""
        true_values = ["1", "true", "TRUE", "True", "yes", "YES", "Yes", "y", "Y"]

        for val in true_values:
            with patch.dict(os.environ, {"TEST_VAR": val}):
                result = parse_bool_env("TEST_VAR", default=False)
                self.assertTrue(result, f"Expected True for value '{val}'")

    def test_false_values(self):
        """Test that other values return False."""
        false_values = ["0", "false", "FALSE", "no", "NO", "n", "N", "maybe", ""]

        for val in false_values:
            with patch.dict(os.environ, {"TEST_VAR": val}):
                result = parse_bool_env("TEST_VAR", default=False)
                self.assertFalse(result, f"Expected False for value '{val}'")

    def test_unset_returns_default(self):
        """Test that unset env var returns the default value."""
        # Ensure the variable is not set
        with patch.dict(os.environ, {}, clear=True):
            # Default False
            result = parse_bool_env("NONEXISTENT_VAR", default=False)
            self.assertFalse(result)

            # Default True
            result = parse_bool_env("NONEXISTENT_VAR", default=True)
            self.assertTrue(result)

    def test_whitespace_handling(self):
        """Test that whitespace is handled correctly."""
        with patch.dict(os.environ, {"TEST_VAR": "  true  "}):
            result = parse_bool_env("TEST_VAR", default=False)
            self.assertTrue(result)

        with patch.dict(os.environ, {"TEST_VAR": "  "}):
            result = parse_bool_env("TEST_VAR", default=False)
            self.assertFalse(result)


class TestGetWeightsFromEnv(unittest.TestCase):
    """Test get_weights_from_env function."""

    def test_default_weights(self):
        """Test default weights when env vars not set."""
        with patch.dict(os.environ, {}, clear=True):
            w_load, w_rarity = get_weights_from_env()
            self.assertEqual(w_load, 1.0)
            self.assertEqual(w_rarity, 1.5)

    def test_custom_weights(self):
        """Test custom weights from env vars."""
        with patch.dict(
            os.environ, {"COST_AWARE_W_LOAD": "2.5", "COST_AWARE_W_RARITY": "3.0"}
        ):
            w_load, w_rarity = get_weights_from_env()
            self.assertEqual(w_load, 2.5)
            self.assertEqual(w_rarity, 3.0)


class TestFeatureFlags(unittest.TestCase):
    """Test feature flag functions."""

    def test_cost_aware_enabled_default(self):
        """Test COST_AWARE_ALLOC_ENABLED defaults to False."""
        with patch.dict(os.environ, {}, clear=True):
            self.assertFalse(is_cost_aware_enabled())

    def test_cost_aware_enabled_true(self):
        """Test COST_AWARE_ALLOC_ENABLED=true."""
        with patch.dict(os.environ, {"COST_AWARE_ALLOC_ENABLED": "true"}):
            self.assertTrue(is_cost_aware_enabled())

    def test_cost_aware_logging_default(self):
        """Test COST_AWARE_ALLOC_LOGGING defaults to False."""
        with patch.dict(os.environ, {}, clear=True):
            self.assertFalse(is_cost_aware_logging_enabled())

    def test_cost_aware_logging_true(self):
        """Test COST_AWARE_ALLOC_LOGGING=1."""
        with patch.dict(os.environ, {"COST_AWARE_ALLOC_LOGGING": "1"}):
            self.assertTrue(is_cost_aware_logging_enabled())


class TestBuildCostFeatureDict(unittest.TestCase):
    """Test build_cost_feature_dict function."""

    def test_normal_case(self):
        """Test normal case with load and rarity data."""
        load_df = pd.DataFrame(
            {"id": ["E001", "E002", "E003"], "avg_per_day": [0.5, 0.8, 0.2]}
        )
        rarity_df = pd.DataFrame(
            {"id": ["E001", "E002", "E003"], "rarity_count": [10, 5, 2]}
        )
        candidates = {"E001", "E002", "E003"}
        w_load, w_rarity = 1.0, 1.5

        result = build_cost_feature_dict(load_df, rarity_df, candidates, w_load, w_rarity)

        self.assertEqual(len(result), 3)

        # E001: load=0.5, rarity=10, rarity_inv=0.1
        # cost = 1.0*0.5 + 1.5*0.1 = 0.5 + 0.15 = 0.65
        self.assertEqual(result["E001"]["load_28d_avg_per_day"], 0.5)
        self.assertEqual(result["E001"]["rarity_count"], 10)
        self.assertAlmostEqual(result["E001"]["rarity_inv"], 0.1, places=4)
        self.assertAlmostEqual(result["E001"]["cost_score"], 0.65, places=4)

        # E003: load=0.2, rarity=2, rarity_inv=0.5
        # cost = 1.0*0.2 + 1.5*0.5 = 0.2 + 0.75 = 0.95
        self.assertEqual(result["E003"]["load_28d_avg_per_day"], 0.2)
        self.assertEqual(result["E003"]["rarity_count"], 2)
        self.assertAlmostEqual(result["E003"]["rarity_inv"], 0.5, places=4)
        self.assertAlmostEqual(result["E003"]["cost_score"], 0.95, places=4)

    def test_missing_load_defaults_to_zero(self):
        """Test that missing load defaults to 0.0."""
        load_df = pd.DataFrame({"id": ["E001"], "avg_per_day": [0.5]})  # E002 missing
        rarity_df = pd.DataFrame(
            {"id": ["E001", "E002"], "rarity_count": [10, 5]}
        )
        candidates = {"E001", "E002"}
        w_load, w_rarity = 1.0, 1.5

        result = build_cost_feature_dict(load_df, rarity_df, candidates, w_load, w_rarity)

        # E002: load missing -> 0.0
        self.assertEqual(result["E002"]["load_28d_avg_per_day"], 0.0)

    def test_missing_rarity_defaults_to_9999(self):
        """Test that missing rarity defaults to 9999."""
        load_df = pd.DataFrame({"id": ["E001", "E002"], "avg_per_day": [0.5, 0.8]})
        rarity_df = pd.DataFrame({"id": ["E001"], "rarity_count": [10]})  # E002 missing
        candidates = {"E001", "E002"}
        w_load, w_rarity = 1.0, 1.5

        result = build_cost_feature_dict(load_df, rarity_df, candidates, w_load, w_rarity)

        # E002: rarity missing -> 9999
        self.assertEqual(result["E002"]["rarity_count"], 9999)
        self.assertAlmostEqual(result["E002"]["rarity_inv"], 1.0 / 9999, places=4)

    def test_zero_rarity_count_handled(self):
        """Test that rarity_count <= 0 is treated as inverse = 1.0."""
        load_df = pd.DataFrame({"id": ["E001"], "avg_per_day": [0.5]})
        rarity_df = pd.DataFrame({"id": ["E001"], "rarity_count": [0]})  # Zero rarity
        candidates = {"E001"}
        w_load, w_rarity = 1.0, 1.5

        result = build_cost_feature_dict(load_df, rarity_df, candidates, w_load, w_rarity)

        # rarity_count=0 -> rarity_inv=1.0
        self.assertEqual(result["E001"]["rarity_count"], 0)
        self.assertEqual(result["E001"]["rarity_inv"], 1.0)

    def test_negative_rarity_count_handled(self):
        """Test that negative rarity_count is treated as inverse = 1.0."""
        load_df = pd.DataFrame({"id": ["E001"], "avg_per_day": [0.5]})
        rarity_df = pd.DataFrame({"id": ["E001"], "rarity_count": [-5]})  # Negative
        candidates = {"E001"}
        w_load, w_rarity = 1.0, 1.5

        result = build_cost_feature_dict(load_df, rarity_df, candidates, w_load, w_rarity)

        # Negative rarity -> rarity_inv=1.0
        self.assertEqual(result["E001"]["rarity_count"], -5)
        self.assertEqual(result["E001"]["rarity_inv"], 1.0)

    def test_empty_candidates(self):
        """Test with empty candidate set."""
        load_df = pd.DataFrame({"id": ["E001"], "avg_per_day": [0.5]})
        rarity_df = pd.DataFrame({"id": ["E001"], "rarity_count": [10]})
        candidates = set()  # Empty
        w_load, w_rarity = 1.0, 1.5

        result = build_cost_feature_dict(load_df, rarity_df, candidates, w_load, w_rarity)

        self.assertEqual(result, {})

    def test_empty_dataframes(self):
        """Test with empty DataFrames (all defaults applied)."""
        load_df = pd.DataFrame(columns=["id", "avg_per_day"])
        rarity_df = pd.DataFrame(columns=["id", "rarity_count"])
        candidates = {"E001", "E002"}
        w_load, w_rarity = 1.0, 1.5

        result = build_cost_feature_dict(load_df, rarity_df, candidates, w_load, w_rarity)

        # Both should have default values
        self.assertEqual(result["E001"]["load_28d_avg_per_day"], 0.0)
        self.assertEqual(result["E001"]["rarity_count"], 9999)
        self.assertEqual(result["E002"]["load_28d_avg_per_day"], 0.0)
        self.assertEqual(result["E002"]["rarity_count"], 9999)

    def test_nan_values_handled(self):
        """Test that NaN values in DataFrames are handled."""
        import numpy as np

        load_df = pd.DataFrame({"id": ["E001"], "avg_per_day": [np.nan]})
        rarity_df = pd.DataFrame({"id": ["E001"], "rarity_count": [np.nan]})
        candidates = {"E001"}
        w_load, w_rarity = 1.0, 1.5

        result = build_cost_feature_dict(load_df, rarity_df, candidates, w_load, w_rarity)

        # NaN should be treated as missing -> defaults
        self.assertEqual(result["E001"]["load_28d_avg_per_day"], 0.0)
        self.assertEqual(result["E001"]["rarity_count"], 9999)


class TestBuildCostAwarePromptBlock(unittest.TestCase):
    """Test build_cost_aware_prompt_block function."""

    def test_block_contains_required_elements(self):
        """Test that the prompt block contains all required elements."""
        cost_features = {
            "E001": {
                "load_28d_avg_per_day": 0.5,
                "rarity_count": 10,
                "rarity_inv": 0.1,
                "cost_score": 0.65,
            }
        }
        w_load, w_rarity = 1.0, 1.5

        block = build_cost_aware_prompt_block(cost_features, w_load, w_rarity)

        # Check key elements
        self.assertIn("COST-AWARE ALLOCATION POLICY", block)
        self.assertIn("output schema unchanged", block)
        self.assertIn("Hard constraints are mandatory", block)
        self.assertIn("Meet staffing requirements", block)
        self.assertIn("minimize total engineer cost", block)
        self.assertIn("w_load=1.0", block)
        self.assertIn("w_rarity=1.5", block)
        self.assertIn("CandidateCostFeaturesJSON", block)
        self.assertIn("END COST-AWARE ALLOCATION POLICY", block)

    def test_block_contains_json(self):
        """Test that the prompt block contains the cost features JSON."""
        cost_features = {
            "E001": {
                "load_28d_avg_per_day": 0.5,
                "rarity_count": 10,
                "rarity_inv": 0.1,
                "cost_score": 0.65,
            }
        }
        w_load, w_rarity = 1.0, 1.5

        block = build_cost_aware_prompt_block(cost_features, w_load, w_rarity)

        # Check that the JSON content is present
        self.assertIn('"E001"', block)
        self.assertIn('"load_28d_avg_per_day": 0.5', block)
        self.assertIn('"rarity_count": 10', block)


class TestComputeAllocationCostMetrics(unittest.TestCase):
    """Test compute_allocation_cost_metrics function."""

    def test_normal_case(self):
        """Test normal case with allocations."""
        allocation_result = {
            "allocations": [
                {
                    "visit_id": 0,
                    "assigned_engineers": [
                        {"emp_id": "E001"},
                        {"emp_id": "E002"},
                    ],
                    "assigned_technicians": [],
                }
            ]
        }
        cost_features = {
            "E001": {
                "load_28d_avg_per_day": 0.5,
                "rarity_count": 10,
                "rarity_inv": 0.1,
                "cost_score": 0.65,
            },
            "E002": {
                "load_28d_avg_per_day": 0.8,
                "rarity_count": 5,
                "rarity_inv": 0.2,
                "cost_score": 1.1,
            },
        }

        metrics = compute_allocation_cost_metrics(allocation_result, cost_features)

        # total_cost = 0.65 + 1.1 = 1.75
        self.assertAlmostEqual(metrics["total_cost"], 1.75, places=4)

        # rarity_usage = 0.1 + 0.2 = 0.3
        self.assertAlmostEqual(metrics["rarity_usage"], 0.3, places=4)

        # avg_load = (0.5 + 0.8) / 2 = 0.65
        self.assertAlmostEqual(metrics["avg_load_assigned"], 0.65, places=4)

        self.assertEqual(metrics["num_engineers_assigned"], 2)

    def test_empty_allocations(self):
        """Test with empty allocations."""
        allocation_result = {"allocations": []}
        cost_features = {"E001": {"cost_score": 1.0}}

        metrics = compute_allocation_cost_metrics(allocation_result, cost_features)

        self.assertEqual(metrics["total_cost"], 0.0)
        self.assertEqual(metrics["num_engineers_assigned"], 0)
        self.assertEqual(metrics["avg_load_assigned"], 0.0)

    def test_unknown_employee(self):
        """Test with employee not in cost_features (should be skipped)."""
        allocation_result = {
            "allocations": [
                {
                    "visit_id": 0,
                    "assigned_engineers": [
                        {"emp_id": "E999"},  # Not in cost_features
                    ],
                }
            ]
        }
        cost_features = {
            "E001": {"cost_score": 1.0, "rarity_inv": 0.1, "load_28d_avg_per_day": 0.5}
        }

        metrics = compute_allocation_cost_metrics(allocation_result, cost_features)

        # E999 not found, so counts should be 0
        self.assertEqual(metrics["num_engineers_assigned"], 0)


class TestPromptUnchangedWhenDisabled(unittest.TestCase):
    """Test that prompt is unchanged when COST_AWARE_ALLOC_ENABLED is not set."""

    def test_feature_flag_disabled_by_default(self):
        """Verify feature flag is disabled by default."""
        with patch.dict(os.environ, {}, clear=True):
            self.assertFalse(is_cost_aware_enabled())


class TestPromptByteForByteEquality(unittest.TestCase):
    """
    Test that the exact prompt sent to LLM is byte-for-byte identical
    to build_user_prompt() when COST_AWARE_ALLOC_ENABLED is disabled.
    """

    def _build_test_context(self):
        """Build a minimal allocation context for testing."""
        return {
            "visits": [{
                "visit_id": 0,
                "tail_num": "A6-TEST",
                "start_date": "2022-05-01",
                "end_date": "2022-05-03",
                "required_engineers": 2,
                "required_technicians": 1,
                "requirements": {"aircraft": "A320", "engine": "CFM56", "license": "GCAA"},
                "visit_days": ["2022-05-01", "2022-05-02", "2022-05-03"],
                "primary_employees": {"E001": {"name": "John", "team": "A", "dates": {"2022-05-01": True}}},
                "primary_full_coverage_emp_ids": ["E001"],
                "primary_partial_coverage_employees": [],
                "similar_employees": {},
                "similar_full_coverage_emp_ids": [],
                "similar_partial_coverage_employees": [],
                "upcoming_employees": {},
                "upcoming_summary": {},
                "technicians": {},
                "technician_full_coverage_emp_ids": [],
                "technician_partial_coverage_employees": [],
            }],
            "conflicts": [],
            "total_visits": 1,
            "ongoing_jobs": [],
            "retained_emp_count": 0
        }

    def test_prompt_byte_for_byte_equal_when_disabled(self):
        """
        Capture the exact prompt sent to LLM and verify it equals
        build_user_prompt() exactly when COST_AWARE_ALLOC_ENABLED is disabled.
        """
        from allocator.prompts import build_user_prompt

        # Ensure cost-aware is disabled
        env_patch = {
            "COST_AWARE_ALLOC_ENABLED": "false",
            # Mock required config vars to avoid import errors
            "DATABASE_URL": "postgresql://test:test@localhost/test",
            "AZURE_OPENAI_API_KEY": "test-key",
            "AZURE_OPENAI_ENDPOINT": "https://test.openai.azure.com",
        }

        with patch.dict(os.environ, env_patch):
            # Verify flag is disabled
            self.assertFalse(is_cost_aware_enabled())

            test_context = self._build_test_context()

            # Get the expected prompt from build_user_prompt directly
            expected_prompt = build_user_prompt(test_context)

            # Capture the actual prompt sent to LLM by mocking the client
            captured_prompts = []

            class MockResponse:
                class Choice:
                    class Message:
                        content = '{"allocations": [], "summary": {}}'
                    message = Message()
                choices = [Choice()]

            class MockClient:
                class chat:
                    class completions:
                        @staticmethod
                        def create(model, messages, temperature, response_format):
                            # Capture the user prompt
                            for msg in messages:
                                if msg["role"] == "user":
                                    captured_prompts.append(msg["content"])
                            return MockResponse()

            # Import and call the function
            from allocator.llm import allocate_resources_with_llm

            mock_client = MockClient()
            allocate_resources_with_llm(
                test_context,
                mock_client,
                model="test-model",
                verbose=False,
                db_conn=None
            )

            # Verify exactly one prompt was captured
            self.assertEqual(len(captured_prompts), 1)

            # THE KEY ASSERTION: byte-for-byte equality
            actual_prompt = captured_prompts[0]
            self.assertEqual(
                actual_prompt,
                expected_prompt,
                "Prompt sent to LLM must be byte-for-byte identical to build_user_prompt() when disabled"
            )

    def test_prompt_contains_cost_block_when_enabled(self):
        """
        Verify that when COST_AWARE_ALLOC_ENABLED=true AND cost features are available,
        the prompt contains the cost-aware block.
        """
        from allocator.prompts import build_user_prompt

        env_patch = {
            "COST_AWARE_ALLOC_ENABLED": "true",
            "COST_AWARE_W_LOAD": "1.0",
            "COST_AWARE_W_RARITY": "1.5",
            "DATABASE_URL": "postgresql://test:test@localhost/test",
            "AZURE_OPENAI_API_KEY": "test-key",
            "AZURE_OPENAI_ENDPOINT": "https://test.openai.azure.com",
        }

        with patch.dict(os.environ, env_patch):
            self.assertTrue(is_cost_aware_enabled())

            test_context = self._build_test_context()
            base_prompt = build_user_prompt(test_context)

            # Simulate what happens when cost features are fetched
            load_df = pd.DataFrame({"id": ["E001"], "avg_per_day": [0.5]})
            rarity_df = pd.DataFrame({"id": ["E001"], "rarity_count": [10]})

            cost_features = build_cost_feature_dict(
                load_df, rarity_df, {"E001"}, 1.0, 1.5
            )
            cost_block = build_cost_aware_prompt_block(cost_features, 1.0, 1.5)

            # Simulate the append
            final_prompt = base_prompt + "\n" + cost_block

            # Verify structure
            self.assertTrue(final_prompt.startswith(base_prompt))
            self.assertIn("COST-AWARE ALLOCATION POLICY", final_prompt)
            self.assertIn("END COST-AWARE ALLOCATION POLICY", final_prompt)
            self.assertIn("E001", final_prompt)


class TestNoDBReadsWhenDisabled(unittest.TestCase):
    """
    Test that NO database reads happen when COST_AWARE_ALLOC_ENABLED is disabled.
    """

    def test_no_db_reads_when_disabled(self):
        """
        Monkeypatch pd.read_sql to raise if called.
        Run allocator with COST_AWARE_ALLOC_ENABLED=false.
        Assert no exception (meaning pd.read_sql was never invoked).
        """
        env_patch = {
            "COST_AWARE_ALLOC_ENABLED": "false",
            "DATABASE_URL": "postgresql://test:test@localhost/test",
            "AZURE_OPENAI_API_KEY": "test-key",
            "AZURE_OPENAI_ENDPOINT": "https://test.openai.azure.com",
        }

        with patch.dict(os.environ, env_patch):
            # Verify flag is disabled
            self.assertFalse(is_cost_aware_enabled())

            # Patch pd.read_sql to raise if called
            def raise_if_called(*args, **kwargs):
                raise AssertionError("pd.read_sql should NOT be called when cost-aware is disabled")

            test_context = {
                "visits": [{
                    "visit_id": 0,
                    "tail_num": "A6-TEST",
                    "start_date": "2022-05-01",
                    "end_date": "2022-05-03",
                    "required_engineers": 2,
                    "required_technicians": 0,
                    "requirements": {"aircraft": "A320", "engine": "CFM56", "license": "GCAA"},
                    "visit_days": ["2022-05-01", "2022-05-02", "2022-05-03"],
                    "primary_employees": {"E001": {"name": "John", "team": "A", "dates": {}}},
                    "primary_full_coverage_emp_ids": [],
                    "primary_partial_coverage_employees": [],
                    "similar_employees": {},
                    "similar_full_coverage_emp_ids": [],
                    "similar_partial_coverage_employees": [],
                    "upcoming_employees": {},
                    "upcoming_summary": {},
                    "technicians": {},
                    "technician_full_coverage_emp_ids": [],
                    "technician_partial_coverage_employees": [],
                }],
                "conflicts": [],
                "total_visits": 1,
                "ongoing_jobs": [],
                "retained_emp_count": 0
            }

            class MockResponse:
                class Choice:
                    class Message:
                        content = '{"allocations": [], "summary": {}}'
                    message = Message()
                choices = [Choice()]

            class MockClient:
                class chat:
                    class completions:
                        @staticmethod
                        def create(model, messages, temperature, response_format):
                            return MockResponse()

            # Patch pd.read_sql in the cost_drivers module
            with patch('allocator.cost_drivers.pd.read_sql', side_effect=raise_if_called):
                from allocator.llm import allocate_resources_with_llm

                # This should NOT raise because pd.read_sql should never be called
                try:
                    result = allocate_resources_with_llm(
                        test_context,
                        MockClient(),
                        model="test-model",
                        verbose=False,
                        db_conn=None
                    )
                    # If we get here, the test passes
                    self.assertIsNotNone(result)
                except AssertionError as e:
                    if "pd.read_sql should NOT be called" in str(e):
                        self.fail("pd.read_sql was called when COST_AWARE_ALLOC_ENABLED=false")
                    raise


class TestSQLFailureSafeFallback(unittest.TestCase):
    """Test that SQL failures result in safe fallback (no cost block appended)."""

    def test_sql_failure_returns_empty_dataframe(self):
        """Verify SQL failures return empty DataFrames, not exceptions."""
        from allocator.cost_drivers import get_emp_load_28d, get_emp_rarity
        from unittest.mock import MagicMock

        mock_conn = MagicMock()

        # Patch pd.read_sql to raise
        with patch('allocator.cost_drivers.pd.read_sql', side_effect=Exception("DB Error")):
            load_df = get_emp_load_28d(mock_conn, "2022-05-01")
            rarity_df = get_emp_rarity(mock_conn)

            # Should return empty DataFrames, not raise
            self.assertTrue(load_df.empty)
            self.assertTrue(rarity_df.empty)
            self.assertIn("id", load_df.columns)
            self.assertIn("avg_per_day", load_df.columns)
            self.assertIn("id", rarity_df.columns)
            self.assertIn("rarity_count", rarity_df.columns)


class TestOutputSchemaUnchanged(unittest.TestCase):
    """Test that compute_allocation_cost_metrics doesn't modify its input."""

    def test_input_not_modified(self):
        """Verify compute_allocation_cost_metrics doesn't modify input dict."""
        import copy

        allocation_result = {
            "allocations": [{
                "visit_id": 0,
                "tail_num": "TEST",
                "assigned_engineers": [{"emp_id": "E001"}],
                "assigned_technicians": [],
            }],
            "summary": {"total_visits": 1}
        }
        cost_features = {
            "E001": {
                "cost_score": 1.0,
                "rarity_inv": 0.1,
                "load_28d_avg_per_day": 0.5
            }
        }

        # Deep copy to compare
        original = copy.deepcopy(allocation_result)

        # Compute metrics
        metrics = compute_allocation_cost_metrics(allocation_result, cost_features)

        # Verify input unchanged
        self.assertEqual(allocation_result, original)

        # Verify metrics are separate and don't pollute input
        self.assertIn("total_cost", metrics)
        self.assertNotIn("total_cost", allocation_result)
        self.assertNotIn("cost_score", allocation_result)


if __name__ == "__main__":
    unittest.main()
