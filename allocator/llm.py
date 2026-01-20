"""
LLM Client and Allocation for MRO Resource Allocator
=====================================================
Handles Azure OpenAI client creation and LLM-based allocation calls.
"""

import json
from typing import Optional
from openai import AzureOpenAI

from .config import get_config, AzureOpenAIConfig
from .prompts import SYSTEM_PROMPT, build_user_prompt
from .cost_drivers import (
    is_cost_aware_enabled,
    is_cost_aware_logging_enabled,
    get_weights_from_env,
    get_cost_features_for_candidates,
    build_cost_aware_prompt_block,
    compute_allocation_cost_metrics,
    log_cost_metrics,
)


def get_llm_client(config: AzureOpenAIConfig | None = None) -> AzureOpenAI:
    """
    Create and return an Azure OpenAI client.

    Args:
        config: Optional AzureOpenAIConfig, uses env config if not provided

    Returns:
        AzureOpenAI client instance
    """
    if config is None:
        config = get_config().azure_openai

    return AzureOpenAI(
        api_key=config.api_key,
        api_version=config.api_version,
        azure_endpoint=config.endpoint,
    )


def _extract_candidate_engineer_ids(allocation_context: dict) -> set:
    """
    Extract all candidate engineer IDs from the allocation context.

    This includes primary, similar, and upcoming employees - the pool
    the LLM chooses from for engineer allocations.

    Args:
        allocation_context: Structured context with visits

    Returns:
        Set of engineer employee IDs
    """
    candidate_ids = set()

    for visit in allocation_context.get("visits", []):
        if "error" in visit:
            continue

        # Primary employees (engineers)
        primary_employees = visit.get("primary_employees", {})
        candidate_ids.update(primary_employees.keys())

        # Similar employees (fallback engineers)
        similar_employees = visit.get("similar_employees", {})
        candidate_ids.update(similar_employees.keys())

        # Upcoming employees (engineers becoming available)
        upcoming_employees = visit.get("upcoming_employees", {})
        candidate_ids.update(upcoming_employees.keys())

    return candidate_ids


def _get_reference_date_from_context(allocation_context: dict) -> Optional[str]:
    """
    Extract a reference date from the allocation context.

    Uses the start_date of the first valid visit.

    Args:
        allocation_context: Structured context with visits

    Returns:
        Reference date string (YYYY-MM-DD) or None
    """
    for visit in allocation_context.get("visits", []):
        if "error" not in visit and visit.get("start_date"):
            return visit["start_date"]
    return None


def allocate_resources_with_llm(
    allocation_context: dict,
    client: AzureOpenAI,
    model: str | None = None,
    verbose: bool = True,
    db_conn=None
) -> dict:
    """
    Call the LLM to perform resource allocation.

    When COST_AWARE_ALLOC_ENABLED=true, appends a cost-aware policy block
    to the prompt to guide the LLM in making cost-efficient allocations.
    The output schema remains unchanged.

    Args:
        allocation_context: Structured context with visits and conflicts
        client: Azure OpenAI client
        model: Model name (default from config)
        verbose: Print progress messages
        db_conn: Optional database connection for cost-aware features.
                 If not provided and cost-aware is enabled, will create one.

    Returns:
        Parsed JSON allocation result from LLM
    """
    if model is None:
        model = get_config().azure_openai.model

    # Debug: Print context summary before building prompt
    if verbose:
        print("\n" + "=" * 60)
        print("DEBUG: ALLOCATION CONTEXT SUMMARY")
        print("=" * 60)
        for visit in allocation_context.get("visits", []):
            if "error" in visit:
                print(f"  Visit {visit.get('visit_id')}: ERROR - {visit.get('error')}")
            else:
                primary_count = len(visit.get("primary_employees", {}))
                similar_count = len(visit.get("similar_employees", {}))
                upcoming_count = len(visit.get("upcoming_employees", {}))
                tech_count = len(visit.get("technicians", {}))
                print(f"  Visit {visit.get('visit_id')} ({visit.get('tail_num')}, lic_req={visit.get('lic_req')}):")
                print(f"    - Period: {visit.get('start_date')} to {visit.get('end_date')}")
                print(f"    - Required: {visit.get('required_engineers')} engineers, {visit.get('required_technicians')} technicians")
                print(f"    - Primary engineers: {primary_count}, Similar: {similar_count}, Upcoming: {upcoming_count}")
                print(f"    - Technicians available: {tech_count}")
                print(f"    - Primary full coverage: {len(visit.get('primary_full_coverage_emp_ids', []))}")
                print(f"    - Primary partial coverage: {len(visit.get('primary_partial_coverage_employees', []))}")
                if primary_count > 0:
                    print(f"    - Primary employee IDs: {list(visit.get('primary_employees', {}).keys())[:5]}...")
        print("=" * 60 + "\n")

    # Build the base user prompt
    user_prompt = build_user_prompt(allocation_context)

    # Cost-aware feature integration
    cost_features = None
    cost_aware_enabled = is_cost_aware_enabled()

    if cost_aware_enabled:
        if verbose:
            print("=" * 60)
            print("COST-AWARE ALLOCATION: ENABLED")
            print("=" * 60)

        # Extract candidate engineer IDs
        candidate_ids = _extract_candidate_engineer_ids(allocation_context)

        if candidate_ids:
            # Get reference date for 28-day load calculation
            ref_date = _get_reference_date_from_context(allocation_context)

            if ref_date:
                # Get or create database connection
                conn_to_use = db_conn
                should_close_conn = False

                if conn_to_use is None:
                    try:
                        from .db import get_db_connection
                        # We need to manage the connection ourselves
                        import psycopg2
                        from .config import get_config
                        config = get_config()
                        conn_to_use = psycopg2.connect(config.database.url)
                        should_close_conn = True
                    except Exception as e:
                        if verbose:
                            print(f"  Warning: Could not create DB connection for cost features: {e}")
                        conn_to_use = None

                if conn_to_use:
                    try:
                        # Fetch cost features
                        cost_features = get_cost_features_for_candidates(
                            conn_to_use,
                            candidate_ids,
                            ref_date
                        )

                        if cost_features:
                            # Get weights and build the prompt block
                            w_load, w_rarity = get_weights_from_env()
                            cost_block = build_cost_aware_prompt_block(
                                cost_features, w_load, w_rarity
                            )

                            # Append to user prompt
                            user_prompt = user_prompt + "\n" + cost_block

                            if verbose:
                                print(f"  Fetched cost features for {len(cost_features)} engineers")
                                print(f"  Weights: w_load={w_load}, w_rarity={w_rarity}")
                                print("  Cost-aware policy block appended to prompt")
                        else:
                            if verbose:
                                print("  Warning: Cost features unavailable, proceeding without cost-aware block")

                    except Exception as e:
                        if verbose:
                            print(f"  Warning: Error fetching cost features: {e}")
                            print("  Proceeding without cost-aware block")

                    finally:
                        if should_close_conn and conn_to_use:
                            try:
                                conn_to_use.close()
                            except Exception:
                                pass
            else:
                if verbose:
                    print("  Warning: No reference date found, skipping cost features")
        else:
            if verbose:
                print("  No candidate engineers found in context")

        print("=" * 60 + "\n")

    if verbose:
        print("=" * 60)
        print("PROMPT SENT TO LLM:")
        print("=" * 60)
        print(user_prompt)
        print("=" * 60)

    response = client.chat.completions.create(
        model=model,
        messages=[
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": user_prompt}
        ],
        temperature=0.1,
        response_format={"type": "json_object"}
    )

    result = response.choices[0].message.content
    parsed_result = json.loads(result)

    # Cost-aware logging (only if enabled and we have cost features)
    if is_cost_aware_logging_enabled() and cost_features:
        try:
            metrics = compute_allocation_cost_metrics(parsed_result, cost_features)
            log_cost_metrics(metrics)
        except Exception as e:
            if verbose:
                print(f"Warning: Error computing cost metrics: {e}")

    return parsed_result
