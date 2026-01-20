"""
Cost Drivers for MRO Resource Allocator
========================================
Provides cost-aware allocation features for LLM prompt enhancement.

This module computes cost features for engineers to help the LLM make
cost-aware allocation decisions. All database operations are READ-ONLY.

Feature flags (env vars):
- COST_AWARE_ALLOC_ENABLED: Enable cost-aware allocation (default: false)
- COST_AWARE_ALLOC_LOGGING: Enable cost logging after allocation (default: false)
- COST_AWARE_W_LOAD: Weight for 28-day load (default: 1.0)
- COST_AWARE_W_RARITY: Weight for rarity inverse (default: 1.5)
"""

import os
import logging
from typing import Optional

import pandas as pd

logger = logging.getLogger(__name__)


# ---------------------------------------------------------------------------
# Environment Variable Parsing
# ---------------------------------------------------------------------------

def parse_bool_env(name: str, default: bool = False) -> bool:
    """
    Parse a boolean environment variable.

    Treats the following lowercased values as True: {"1", "true", "yes", "y"}
    Everything else (including unset) returns the default.

    Args:
        name: Environment variable name
        default: Default value if not set

    Returns:
        Boolean value
    """
    value = os.getenv(name, "").lower().strip()
    if not value:
        return default
    return value in {"1", "true", "yes", "y"}


def get_weights_from_env() -> tuple[float, float]:
    """
    Get cost weights from environment variables.

    Returns:
        Tuple of (w_load, w_rarity)
    """
    w_load = float(os.getenv("COST_AWARE_W_LOAD", "1.0"))
    w_rarity = float(os.getenv("COST_AWARE_W_RARITY", "1.5"))
    return w_load, w_rarity


def is_cost_aware_enabled() -> bool:
    """Check if cost-aware allocation is enabled."""
    return parse_bool_env("COST_AWARE_ALLOC_ENABLED", default=False)


def is_cost_aware_logging_enabled() -> bool:
    """Check if cost-aware logging is enabled."""
    return parse_bool_env("COST_AWARE_ALLOC_LOGGING", default=False)


# ---------------------------------------------------------------------------
# Database Queries (READ-ONLY)
# ---------------------------------------------------------------------------

def get_emp_load_28d(conn, ref_date: str) -> pd.DataFrame:
    """
    Get employee 28-day load (average assignments per day).

    This query counts days where actual_task does NOT contain a hyphen
    (i.e., single-task days) over the past 28 days.

    Args:
        conn: Database connection (psycopg2)
        ref_date: Reference date in YYYY-MM-DD format

    Returns:
        DataFrame with columns [id, avg_per_day]
        Returns empty DataFrame if query fails.
    """
    query = """
    WITH emp_loading AS (
        SELECT * FROM planning_master_fn_v2(
            %(ref_date)s::date,
            (%(ref_date)s::date - 28),
            %(ref_date)s::date
        )
    )
    SELECT
        id::text AS id,
        ROUND(SUM(CASE WHEN actual_task !~ '-' THEN 1 ELSE 0 END)::numeric / 28::numeric, 2) AS avg_per_day
    FROM emp_loading
    GROUP BY id;
    """
    try:
        df = pd.read_sql(query, conn, params={"ref_date": ref_date})
        return df
    except Exception as e:
        logger.warning(f"Failed to fetch 28-day load data: {e}. Proceeding without cost features.")
        return pd.DataFrame(columns=["id", "avg_per_day"])


def get_emp_rarity(conn) -> pd.DataFrame:
    """
    Get employee rarity based on license distribution.

    Rarity is determined by the minimum count of employees sharing
    any of the employee's map_keys. Lower count = rarer employee.

    Args:
        conn: Database connection (psycopg2)

    Returns:
        DataFrame with columns [id, rarity_count]
        Returns empty DataFrame if query fails.
    """
    query = """
    WITH emp_lic_dist AS (
        SELECT DISTINCT id::text AS id, map_key::text AS map_key
        FROM emp_lic
        WHERE map_key IS NOT NULL
    ),
    map_counts AS (
        SELECT map_key, count(*)::int AS counts
        FROM emp_lic_dist
        GROUP BY map_key
    )
    SELECT eld.id, MIN(mc.counts)::int AS rarity_count
    FROM emp_lic_dist eld
    JOIN map_counts mc ON mc.map_key = eld.map_key
    GROUP BY eld.id;
    """
    try:
        df = pd.read_sql(query, conn)
        return df
    except Exception as e:
        logger.warning(f"Failed to fetch rarity data: {e}. Proceeding without cost features.")
        return pd.DataFrame(columns=["id", "rarity_count"])


# ---------------------------------------------------------------------------
# Cost Feature Computation
# ---------------------------------------------------------------------------

def build_cost_feature_dict(
    load_df: pd.DataFrame,
    rarity_df: pd.DataFrame,
    candidate_emp_ids: set,
    w_load: float,
    w_rarity: float
) -> dict:
    """
    Build cost feature dictionary for candidate engineers.

    Cost formula:
        cost(emp) = w_load * load_28d_avg_per_day + w_rarity * (1 / rarity_count)

    Safety defaults:
        - missing load -> 0.0
        - missing rarity -> 9999
        - rarity_count <= 0 -> inverse treated as 1.0

    Args:
        load_df: DataFrame with columns [id, avg_per_day]
        rarity_df: DataFrame with columns [id, rarity_count]
        candidate_emp_ids: Set of engineer employee IDs to include
        w_load: Weight for load component
        w_rarity: Weight for rarity inverse component

    Returns:
        Dict mapping emp_id to feature dict:
        {
            emp_id: {
                "load_28d_avg_per_day": float,
                "rarity_count": int,
                "rarity_inv": float,
                "cost_score": float
            }
        }
    """
    # Create lookups
    load_lookup = {}
    if not load_df.empty and "id" in load_df.columns and "avg_per_day" in load_df.columns:
        load_lookup = dict(zip(load_df["id"].astype(str), load_df["avg_per_day"]))

    rarity_lookup = {}
    if not rarity_df.empty and "id" in rarity_df.columns and "rarity_count" in rarity_df.columns:
        rarity_lookup = dict(zip(rarity_df["id"].astype(str), rarity_df["rarity_count"]))

    result = {}
    for emp_id in candidate_emp_ids:
        emp_id_str = str(emp_id)

        # Get load (default 0.0 if missing)
        load_val = load_lookup.get(emp_id_str)
        if load_val is None or pd.isna(load_val):
            load_val = 0.0
        else:
            load_val = float(load_val)

        # Get rarity (default 9999 if missing)
        rarity_val = rarity_lookup.get(emp_id_str)
        if rarity_val is None or pd.isna(rarity_val):
            rarity_val = 9999
        else:
            rarity_val = int(rarity_val)

        # Calculate rarity inverse (safety: rarity_count <= 0 -> inverse = 1.0)
        if rarity_val <= 0:
            rarity_inv = 1.0
        else:
            rarity_inv = 1.0 / rarity_val

        # Calculate cost score
        cost_score = (w_load * load_val) + (w_rarity * rarity_inv)

        result[emp_id_str] = {
            "load_28d_avg_per_day": round(load_val, 2),
            "rarity_count": rarity_val,
            "rarity_inv": round(rarity_inv, 4),
            "cost_score": round(cost_score, 4)
        }

    return result


# ---------------------------------------------------------------------------
# Cost-Aware Prompt Block Generation
# ---------------------------------------------------------------------------

def build_cost_aware_prompt_block(
    cost_features: dict,
    w_load: float,
    w_rarity: float
) -> str:
    """
    Build the cost-aware allocation policy block to append to the prompt.

    This block instructs the LLM to consider cost factors while maintaining
    the same output schema.

    Args:
        cost_features: Dict from build_cost_feature_dict()
        w_load: Weight for load component
        w_rarity: Weight for rarity inverse component

    Returns:
        Formatted prompt block string
    """
    import json

    # Format the JSON compactly for the prompt
    cost_json = json.dumps(cost_features, indent=2)

    block = f"""
---
COST-AWARE ALLOCATION POLICY (output schema unchanged)
Priority order (must follow):
1) Hard constraints are mandatory and must never be violated:
   - retained/carry-forward exclusion rules
   - roster working-shift eligibility rules
   - licensing/eligibility rules already provided
   - any other constraints already stated in this prompt
2) Meet staffing requirements for each visit/tail across the requested dates.
3) Among all feasible allocations, minimize total engineer cost:
   cost(emp) = w_load*load_28d_avg_per_day + w_rarity*(1/rarity_count)
   Prefer engineers with LOWER load_28d_avg_per_day and HIGHER rarity_count (less rare), when feasible.
   Use rare engineers only when required to satisfy eligibility/coverage.
4) Balance future selections: when multiple feasible low-cost choices exist, spread assignments across engineers to avoid repeatedly selecting the same people across tails.

Weights: w_load={w_load}, w_rarity={w_rarity}

CandidateCostFeaturesJSON (engineers only; use for decision-making; do NOT add new output fields):
{cost_json}
END COST-AWARE ALLOCATION POLICY
---"""

    return block


# ---------------------------------------------------------------------------
# Cost-Aware Logging
# ---------------------------------------------------------------------------

def compute_allocation_cost_metrics(
    allocation_result: dict,
    cost_features: dict
) -> dict:
    """
    Compute cost metrics for an allocation result.

    Only considers engineers (not technicians) as per spec.

    Args:
        allocation_result: Parsed JSON allocation result from LLM
        cost_features: Dict from build_cost_feature_dict()

    Returns:
        Dict with metrics:
        {
            "total_cost": float,
            "rarity_usage": float,
            "avg_load_assigned": float,
            "num_engineers_assigned": int
        }
    """
    total_cost = 0.0
    rarity_usage = 0.0
    load_sum = 0.0
    num_engineers = 0

    allocations = allocation_result.get("allocations", [])

    for alloc in allocations:
        engineers = alloc.get("assigned_engineers", [])
        for eng in engineers:
            emp_id = str(eng.get("emp_id", ""))
            if emp_id and emp_id in cost_features:
                features = cost_features[emp_id]
                total_cost += features["cost_score"]
                rarity_usage += features["rarity_inv"]
                load_sum += features["load_28d_avg_per_day"]
                num_engineers += 1

    avg_load = load_sum / num_engineers if num_engineers > 0 else 0.0

    return {
        "total_cost": round(total_cost, 4),
        "rarity_usage": round(rarity_usage, 4),
        "avg_load_assigned": round(avg_load, 4),
        "num_engineers_assigned": num_engineers
    }


def log_cost_metrics(metrics: dict) -> None:
    """
    Log cost metrics to stdout/logger.

    Only called when COST_AWARE_ALLOC_LOGGING is enabled.

    Args:
        metrics: Dict from compute_allocation_cost_metrics()
    """
    logger.info("=" * 60)
    logger.info("COST-AWARE ALLOCATION METRICS")
    logger.info("=" * 60)
    logger.info(f"  Engineers assigned: {metrics['num_engineers_assigned']}")
    logger.info(f"  Total cost score: {metrics['total_cost']}")
    logger.info(f"  Rarity usage (sum of 1/rarity): {metrics['rarity_usage']}")
    logger.info(f"  Average 28-day load assigned: {metrics['avg_load_assigned']}")
    logger.info("=" * 60)

    # Also print to stdout for visibility
    print("=" * 60)
    print("COST-AWARE ALLOCATION METRICS")
    print("=" * 60)
    print(f"  Engineers assigned: {metrics['num_engineers_assigned']}")
    print(f"  Total cost score: {metrics['total_cost']}")
    print(f"  Rarity usage (sum of 1/rarity): {metrics['rarity_usage']}")
    print(f"  Average 28-day load assigned: {metrics['avg_load_assigned']}")
    print("=" * 60)


# ---------------------------------------------------------------------------
# Main Integration Helper
# ---------------------------------------------------------------------------

def get_cost_features_for_candidates(
    conn,
    candidate_emp_ids: set,
    ref_date: str
) -> Optional[dict]:
    """
    Get cost features for a set of candidate engineers.

    This is the main entry point for fetching cost features. It handles
    all the database queries and error handling.

    Args:
        conn: Database connection
        candidate_emp_ids: Set of engineer employee IDs
        ref_date: Reference date for 28-day load calculation

    Returns:
        Dict from build_cost_feature_dict(), or None if queries fail
        and we should proceed without cost-aware allocation.
    """
    if not candidate_emp_ids:
        return {}

    w_load, w_rarity = get_weights_from_env()

    # Fetch load data
    load_df = get_emp_load_28d(conn, ref_date)

    # Fetch rarity data
    rarity_df = get_emp_rarity(conn)

    # If both failed, return None to indicate we should skip cost-aware
    if load_df.empty and rarity_df.empty:
        logger.warning("Both load and rarity queries returned empty. Skipping cost-aware features.")
        return None

    # Build the feature dict
    return build_cost_feature_dict(load_df, rarity_df, candidate_emp_ids, w_load, w_rarity)
