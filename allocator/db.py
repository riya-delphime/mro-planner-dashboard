"""
Database Operations for MRO Resource Allocator
===============================================
Handles database connections and data loading.
"""

import pandas as pd
import psycopg2
from typing import Optional
from contextlib import contextmanager

from .config import get_config


@contextmanager
def get_db_connection():
    """
    Create and return a database connection as a context manager.

    Usage:
        with get_db_connection() as conn:
            df = pd.read_sql("SELECT * FROM table", conn)
    """
    config = get_config()
    conn = psycopg2.connect(config.database.url)
    try:
        yield conn
    finally:
        conn.close()


def load_data(conn, reference_date: Optional[str] = None) -> dict:
    """
    Load all required tables from the database.

    Args:
        conn: Database connection
        reference_date: Date for bay status lookup (YYYY-MM-DD format, default: today)

    Returns:
        dict with DataFrames:
            - emp_roster: Employee schedule/roster
            - emp_license: Employee certifications (aircraft, engine, license)
            - emp_details: Employee information (emp_360)
            - visit_details: Aircraft visit requirements
            - shift_code_master: Shift definitions
            - emp_similarity: Employee similarity scores (if exists)
            - emp_work_daily: Current employee assignments with end dates (if exists)
            - bay_status: Bay availability status (if exists)
            - bay_constraints: Bay to aircraft type constraints (if exists)
            - aircraft_size: Aircraft to body type mapping (if exists)
            - tech_work_summary: Technician work history summary (if exists)
    """
    emp_roster = pd.read_sql("SELECT * FROM emp_roster", conn)
    emp_license = pd.read_sql("SELECT * FROM emp_lic", conn)
    emp_details = pd.read_sql("SELECT * FROM emp_360", conn)
    visit_details = pd.read_sql("SELECT * FROM visit_details", conn)
    shift_code_master = pd.read_sql("SELECT * FROM shift_code_master", conn)

    # Try to load similarity table if it exists
    emp_similarity = load_emp_similarity(conn)

    # Try to load employee work assignments table if it exists
    emp_work_daily = load_emp_work_daily(conn)

    # Load bay-related data
    bay_data = load_bay_data(conn, reference_date)

    # Load technician work summary (CC/TECH roles)
    tech_work_summary = load_tech_work_summary(conn)

    # Data cleanup
    emp_roster["date"] = pd.to_datetime(emp_roster["date"])

    return {
        "emp_roster": emp_roster,
        "emp_license": emp_license,
        "emp_details": emp_details,
        "visit_details": visit_details,
        "shift_code_master": shift_code_master,
        "emp_similarity": emp_similarity,
        "emp_work_daily": emp_work_daily,
        "tech_work_summary": tech_work_summary,
        **bay_data
    }


def load_emp_similarity(conn) -> Optional[pd.DataFrame]:
    """
    Load employee similarity data if the table exists.

    The similarity table should have:
        - employee_number: The employee ID
        - full_name: Employee name
        - similar_emp: JSON/list of similar employees with scores

    Returns:
        DataFrame or None if table doesn't exist
    """
    try:
        # Check if table exists
        check_query = """
            SELECT EXISTS (
                SELECT FROM information_schema.tables
                WHERE table_name = 'emp_similarity'
            );
        """
        exists = pd.read_sql(check_query, conn).iloc[0, 0]

        if exists:
            return pd.read_sql("SELECT * FROM emp_similarity", conn)
        else:
            return None
    except Exception:
        return None


def load_emp_work_daily(conn) -> Optional[pd.DataFrame]:
    """
    Load employee work assignment data if the table exists.

    The fact_emp_work_daily table contains current employee assignments with:
        - emp_id: Employee ID
        - ets_date: End date of current assignment (when employee becomes free)

    Returns:
        DataFrame or None if table doesn't exist
    """
    try:
        # Check if table exists
        check_query = """
            SELECT EXISTS (
                SELECT FROM information_schema.tables
                WHERE table_name = 'fact_emp_work_daily'
            );
        """
        exists = pd.read_sql(check_query, conn).iloc[0, 0]

        if exists:
            df = pd.read_sql("SELECT * FROM fact_emp_work_daily", conn)
            # Clean up - get unique emp_id and ets_date combinations
            if "ets_date" in df.columns:
                df["ets_date"] = pd.to_datetime(df["ets_date"])
            return df
        else:
            return None
    except Exception:
        return None


def load_bay_data(conn, reference_date: Optional[str] = None) -> dict:
    """
    Load bay-related data for bay allocation.

    Args:
        conn: Database connection
        reference_date: Date for bay status lookup (YYYY-MM-DD format)

    Returns:
        Dict with bay_status, bay_constraints, aircraft_size DataFrames (or None if not exists)
    """
    bay_status = None
    bay_constraints = None
    aircraft_size = None

    try:
        # Load bay status using the stored function
        if reference_date:
            bay_status_query = f"SELECT * FROM public.get_bay_status_asof(DATE '{reference_date}')"
        else:
            bay_status_query = "SELECT * FROM public.get_bay_status_asof(CURRENT_DATE)"

        try:
            bay_status = pd.read_sql(bay_status_query, conn)
        except Exception:
            # Function might not exist, try direct table
            pass

        # Load bay constraints
        check_query = """
            SELECT EXISTS (
                SELECT FROM information_schema.tables
                WHERE table_name = 'bay_constraints'
            );
        """
        if pd.read_sql(check_query, conn).iloc[0, 0]:
            bay_constraints = pd.read_sql("SELECT * FROM bay_constraints", conn)
            # Rename 'bay' to 'bay_alloc' for consistency
            if "bay" in bay_constraints.columns:
                bay_constraints = bay_constraints.rename(columns={"bay": "bay_alloc"})

        # Load aircraft size mapping
        check_query = """
            SELECT EXISTS (
                SELECT FROM information_schema.tables
                WHERE table_name = 'aircraft_size'
            );
        """
        if pd.read_sql(check_query, conn).iloc[0, 0]:
            aircraft_size = pd.read_sql("SELECT * FROM aircraft_size", conn)

    except Exception:
        pass

    return {
        "bay_status": bay_status,
        "bay_constraints": bay_constraints,
        "aircraft_size": aircraft_size
    }


def load_tech_work_summary(conn) -> Optional[pd.DataFrame]:
    """
    Load technician work summary data if the view/table exists.

    The emp_cc_tech_work_summary_vw contains work history for CC and TECH roles:
        - id: Employee ID
        - name: Employee name
        - team: Team name
        - title: Role (CC, TECH)
        - max_worked_aircraft: Most worked aircraft type
        - aircraft_occurrences: Number of times worked on this aircraft
        - max_worked_map_key: Most worked aircraft-engine-license combination
        - map_key_occurrences: Number of times worked on this combination

    Returns:
        DataFrame or None if view doesn't exist
    """
    try:
        # Check if view exists
        check_query = """
            SELECT EXISTS (
                SELECT FROM information_schema.tables
                WHERE table_name = 'emp_cc_tech_work_summary_vw'
            );
        """
        exists = pd.read_sql(check_query, conn).iloc[0, 0]

        if exists:
            return pd.read_sql("SELECT * FROM emp_cc_tech_work_summary_vw", conn)
        else:
            return None
    except Exception:
        return None


def get_eligible_shifts(shift_code_master_df: pd.DataFrame) -> list:
    """
    Get list of shift codes that are working shifts (non-zero duration).

    Args:
        shift_code_master_df: DataFrame with shift definitions

    Returns:
        List of eligible shift codes
    """
    return shift_code_master_df[
        shift_code_master_df["duration_hours"] != 0
    ].shift_code.tolist()


def get_retained_resources_for_ongoing_jobs(conn, ongoing_job_tails: list) -> pd.DataFrame:
    """
    Fetch employees who have planned_core or planned_support matching ongoing job tail numbers.
    
    Business Rule: 
    - Assignments done on Apr 30 should continue for ongoing jobs on May 1 and beyond
    - If planned_core == planned_support → Employee is CORE on that job
    - If planned_core != planned_support → Employee is SUPPORT on the job (planned_support indicates the job)
    - Resources are retained for their ongoing jobs and excluded from new job allocations.

    Args:
        conn: Database connection
        ongoing_job_tails: List of tail numbers (e.g., ['A6-XYZ', 'VH-ABC'])

    Returns:
        DataFrame with columns: emp_id, name, title, planned_core, planned_support, assignment_type, matched_tail
    """
    if not ongoing_job_tails:
        return pd.DataFrame(columns=['emp_id', 'name', 'title', 'planned_core', 'planned_support', 'assignment_type', 'matched_tail'])
    
    try:
        # Check if emp_360 view exists
        check_query = """
            SELECT EXISTS (
                SELECT FROM information_schema.tables
                WHERE table_name = 'emp_360'
            );
        """
        exists = pd.read_sql(check_query, conn).iloc[0, 0]
        
        if not exists:
            # Fallback: try emp_planned table
            return _get_retained_from_emp_planned(conn, ongoing_job_tails)
        
        # Build query to find employees with matching planned assignments
        # Match both full tail number and tail code (last 3 characters)
        tail_conditions = []
        for tail in ongoing_job_tails:
            tail_code = tail.split('-')[-1] if '-' in tail else tail
            tail_conditions.append(f"UPPER(planned_core) LIKE '%{tail_code.upper()}%'")
            tail_conditions.append(f"UPPER(planned_support) LIKE '%{tail_code.upper()}%'")
            tail_conditions.append(f"UPPER(planned_core) = '{tail.upper()}'")
            tail_conditions.append(f"UPPER(planned_support) = '{tail.upper()}'")
        
        where_clause = " OR ".join(tail_conditions)
        
        # Query with assignment_type calculation
        # If planned_core == planned_support → 'core', otherwise → 'support'
        # Note: emp_360 view uses emp_id and emp_name columns
        query = f"""
            SELECT
                emp_id,
                emp_name as name,
                title,
                planned_core,
                planned_support,
                CASE
                    WHEN UPPER(COALESCE(planned_core, '')) = UPPER(COALESCE(planned_support, ''))
                         AND COALESCE(planned_core, '') != ''
                    THEN 'core'
                    ELSE 'support'
                END as assignment_type
            FROM emp_360
            WHERE {where_clause}
        """
        
        df = pd.read_sql(query, conn)
        
        # Add matched_tail column - determine which ongoing job tail this employee is retained for
        if not df.empty:
            def find_matched_tail(row):
                planned_core = str(row.get('planned_core', '')).upper()
                planned_support = str(row.get('planned_support', '')).upper()
                
                for tail in ongoing_job_tails:
                    tail_upper = tail.upper()
                    tail_code = tail.split('-')[-1].upper() if '-' in tail else tail.upper()
                    
                    # For support assignments, match on planned_support
                    if row['assignment_type'] == 'support':
                        if tail_code in planned_support or planned_support == tail_upper:
                            return tail
                    # For core assignments, match on planned_core (which equals planned_support)
                    else:
                        if tail_code in planned_core or planned_core == tail_upper:
                            return tail
                return None
            
            df['matched_tail'] = df.apply(find_matched_tail, axis=1)
            # Filter out rows where we couldn't match a tail
            df = df[df['matched_tail'].notna()]
        
        return df
        
    except Exception as e:
        print(f"Error fetching retained resources: {e}")
        return pd.DataFrame(columns=['emp_id', 'name', 'title', 'planned_core', 'planned_support', 'assignment_type', 'matched_tail'])


def _get_retained_from_emp_planned(conn, ongoing_job_tails: list) -> pd.DataFrame:
    """
    Fallback: Fetch retained resources from emp_planned table directly.
    
    Business Rule:
    - If planned_core == planned_support → Employee is CORE on that job
    - If planned_core != planned_support → Employee is SUPPORT (planned_support indicates the job)
    """
    try:
        check_query = """
            SELECT EXISTS (
                SELECT FROM information_schema.tables
                WHERE table_name = 'emp_planned'
            );
        """
        exists = pd.read_sql(check_query, conn).iloc[0, 0]
        
        if not exists:
            return pd.DataFrame(columns=['emp_id', 'name', 'title', 'planned_core', 'planned_support', 'assignment_type', 'matched_tail'])
        
        # Build query to find matching tasks
        tail_conditions = []
        for tail in ongoing_job_tails:
            tail_code = tail.split('-')[-1] if '-' in tail else tail
            tail_conditions.append(f"UPPER(task) LIKE '%{tail_code.upper()}%'")
            tail_conditions.append(f"UPPER(task) = '{tail.upper()}'")
        
        where_clause = " OR ".join(tail_conditions)
        
        query = f"""
            WITH emp_planned_agg AS (
                SELECT 
                    ep.id as emp_id,
                    COALESCE(em.name, ep.id) as name,
                    COALESCE(em.title, 'ENGR') as title,
                    MAX(CASE WHEN ep.task_type = 'planned-core' THEN ep.task END) as planned_core,
                    MAX(CASE WHEN ep.task_type = 'planned-support' THEN ep.task END) as planned_support
                FROM emp_planned ep
                LEFT JOIN emp_master em ON ep.id = em.id
                WHERE {where_clause}
                GROUP BY ep.id, em.name, em.title
            )
            SELECT 
                *,
                CASE 
                    WHEN UPPER(COALESCE(planned_core, '')) = UPPER(COALESCE(planned_support, '')) 
                         AND COALESCE(planned_core, '') != '' 
                    THEN 'core'
                    ELSE 'support'
                END as assignment_type
            FROM emp_planned_agg
        """
        
        df = pd.read_sql(query, conn)
        
        # Add matched_tail column
        if not df.empty:
            def find_matched_tail(row):
                planned_core = str(row.get('planned_core', '')).upper()
                planned_support = str(row.get('planned_support', '')).upper()
                
                for tail in ongoing_job_tails:
                    tail_upper = tail.upper()
                    tail_code = tail.split('-')[-1].upper() if '-' in tail else tail.upper()
                    
                    # For support assignments, match on planned_support
                    if row['assignment_type'] == 'support':
                        if tail_code in planned_support or planned_support == tail_upper:
                            return tail
                    # For core assignments, match on planned_core
                    else:
                        if tail_code in planned_core or planned_core == tail_upper:
                            return tail
                return None
            
            df['matched_tail'] = df.apply(find_matched_tail, axis=1)
            df = df[df['matched_tail'].notna()]
        
        return df
        
    except Exception as e:
        print(f"Error fetching from emp_planned: {e}")
        return pd.DataFrame(columns=['emp_id', 'name', 'title', 'planned_core', 'planned_support', 'assignment_type', 'matched_tail'])


def get_employees_working_on_tail_yesterday(
    conn,
    tail_num: str,
    yesterday_date: str,
    emp_roster_df: pd.DataFrame,
    eligible_shifts: list
) -> pd.DataFrame:
    """
    Get employees who were working on a specific tail/flight yesterday.

    Checks emp_360 for employees with planned_core or planned_support matching the tail,
    and verifies they had a working shift yesterday.

    Args:
        conn: Database connection
        tail_num: Aircraft tail number to check
        yesterday_date: Yesterday's date in YYYY-MM-DD format
        emp_roster_df: DataFrame with employee schedules
        eligible_shifts: List of shift codes that count as working

    Returns:
        DataFrame with columns: emp_id, name, title, team, assignment_type, yesterday_shift
    """
    if not tail_num:
        return pd.DataFrame(columns=['emp_id', 'name', 'title', 'team', 'assignment_type', 'yesterday_shift'])

    try:
        # Extract tail code for matching (e.g., "A6-BMC" -> "BMC")
        tail_code = tail_num.split('-')[-1] if '-' in tail_num else tail_num

        # Query emp_360 for employees assigned to this tail
        query = f"""
            SELECT
                emp_id,
                emp_name as name,
                title,
                planned_core,
                planned_support,
                CASE
                    WHEN UPPER(COALESCE(planned_core, '')) = UPPER(COALESCE(planned_support, ''))
                         AND COALESCE(planned_core, '') != ''
                    THEN 'core'
                    ELSE 'support'
                END as assignment_type
            FROM emp_360
            WHERE UPPER(planned_core) LIKE '%{tail_code.upper()}%'
               OR UPPER(planned_support) LIKE '%{tail_code.upper()}%'
               OR UPPER(planned_core) = '{tail_num.upper()}'
               OR UPPER(planned_support) = '{tail_num.upper()}'
        """

        emp_df = pd.read_sql(query, conn)

        if emp_df.empty:
            return pd.DataFrame(columns=['emp_id', 'name', 'title', 'team', 'assignment_type', 'yesterday_shift'])

        # Convert yesterday_date to datetime for comparison
        yesterday_dt = pd.to_datetime(yesterday_date)

        # Filter roster for yesterday's working shifts
        yesterday_roster = emp_roster_df[
            (emp_roster_df['date'] == yesterday_dt) &
            (emp_roster_df['task'].isin(eligible_shifts))
        ]

        if yesterday_roster.empty:
            return pd.DataFrame(columns=['emp_id', 'name', 'title', 'team', 'assignment_type', 'yesterday_shift'])

        # Get team info from roster
        roster_info = yesterday_roster[['id', 'team', 'task']].drop_duplicates()
        roster_info = roster_info.rename(columns={'id': 'emp_id', 'task': 'yesterday_shift'})

        # Merge to get employees who were working yesterday
        result = emp_df.merge(roster_info, on='emp_id', how='inner')

        return result

    except Exception as e:
        print(f"Error getting employees working on tail yesterday: {e}")
        return pd.DataFrame(columns=['emp_id', 'name', 'title', 'team', 'assignment_type', 'yesterday_shift'])


def get_carry_forward_employees(
    conn,
    tail_num: str,
    yesterday_date: str,
    today_date: str,
    emp_roster_df: pd.DataFrame,
    eligible_shifts: list
) -> list:
    """
    Get employees who should be carried forward from yesterday to today for an ongoing flight.

    Business Rule:
    - If an employee was working on a tail yesterday (verified by roster)
    - AND they have a working shift today (verified by roster)
    - Then carry forward their assignment to today

    Args:
        conn: Database connection
        tail_num: Aircraft tail number
        yesterday_date: Yesterday's date in YYYY-MM-DD format
        today_date: Today's date in YYYY-MM-DD format
        emp_roster_df: DataFrame with employee schedules
        eligible_shifts: List of shift codes that count as working

    Returns:
        List of dicts with employee info for carry-forward assignments:
        [{emp_id, name, team, title, assignment_type, yesterday_shift, today_shift}, ...]
    """
    # Get employees who were working on this tail yesterday
    yesterday_workers = get_employees_working_on_tail_yesterday(
        conn, tail_num, yesterday_date, emp_roster_df, eligible_shifts
    )

    if yesterday_workers.empty:
        return []

    # Convert today_date to datetime for comparison
    today_dt = pd.to_datetime(today_date)

    # Get today's roster for these employees
    today_roster = emp_roster_df[
        (emp_roster_df['date'] == today_dt) &
        (emp_roster_df['id'].isin(yesterday_workers['emp_id'].tolist())) &
        (emp_roster_df['task'].isin(eligible_shifts))
    ]

    if today_roster.empty:
        return []

    # Get employees available today
    today_info = today_roster[['id', 'task']].drop_duplicates()
    today_info = today_info.rename(columns={'id': 'emp_id', 'task': 'today_shift'})

    # Merge to get employees who were working yesterday AND are available today
    carry_forward = yesterday_workers.merge(today_info, on='emp_id', how='inner')

    # Convert to list of dicts
    result = []
    for _, row in carry_forward.iterrows():
        result.append({
            'emp_id': row['emp_id'],
            'name': row['name'],
            'team': row.get('team', ''),
            'title': row.get('title', 'ENGR'),
            'assignment_type': row.get('assignment_type', 'support'),
            'yesterday_shift': row.get('yesterday_shift', ''),
            'today_shift': row.get('today_shift', ''),
        })

    return result


def get_suggested_technicians_for_visit(
    conn,
    lic_req: str,
    start_date: str,
    end_date: str,
    num_technicians: int,
    emp_roster_df: pd.DataFrame,
    eligible_shifts: list,
    excluded_emp_ids: Optional[set] = None,
    verbose: bool = False
) -> list:
    """
    Get suggested technicians for a visit based on work history and roster availability.

    Uses emp_cc_tech_work_summary_vw to find technicians who have worked on similar aircraft,
    then checks their roster availability for the visit dates.

    Matching priority:
    1. Exact match: max_worked_map_key matches lic_req exactly
    2. Aircraft match: max_worked_aircraft matches the aircraft from lic_req
    3. Any TECH with availability (fallback)

    Args:
        conn: Database connection
        lic_req: License requirement string (e.g., 'A320-CFM56-GCAA')
        start_date: Visit start date in YYYY-MM-DD format
        end_date: Visit end date in YYYY-MM-DD format
        num_technicians: Number of technicians required
        emp_roster_df: DataFrame with employee schedules
        eligible_shifts: List of shift codes that count as working
        excluded_emp_ids: Set of employee IDs to exclude (already allocated)
        verbose: Print debug information

    Returns:
        List of technician dicts in the format expected by allocations:
        [{emp_id, name, team, title, match_type, experience_count, most_worked_aircraft, assigned_days}, ...]
    """
    if not lic_req or num_technicians <= 0:
        return []

    if excluded_emp_ids is None:
        excluded_emp_ids = set()

    try:
        # Load technician work summary
        tech_summary_df = load_tech_work_summary(conn)

        if tech_summary_df is None or tech_summary_df.empty:
            if verbose:
                print("  No technician work summary data available")
            return []

        # Filter to only TECH role
        tech_df = tech_summary_df[tech_summary_df['title'] == 'TECH'].copy()

        if tech_df.empty:
            if verbose:
                print("  No technicians found in work summary")
            return []

        # Parse lic_req to get aircraft
        # Format: AIRCRAFT-ENGINE-LICENSE (e.g., A320-CFM56-GCAA)
        parts = lic_req.split('-')
        if len(parts) >= 1:
            target_aircraft = parts[0]
        else:
            target_aircraft = lic_req

        if verbose:
            print(f"  Looking for technicians for lic_req={lic_req}, aircraft={target_aircraft}")
            print(f"  Total technicians in summary: {len(tech_df)}")

        # Score technicians by match quality
        def calculate_match_score(row):
            max_map_key = str(row.get('max_worked_map_key', '')).upper()
            max_aircraft = str(row.get('max_worked_aircraft', '')).upper()
            experience = row.get('map_key_occurrences', 0) or 0

            # Exact map_key match (highest priority)
            if max_map_key == lic_req.upper():
                return (100, experience, 'exact')

            # Aircraft match (medium priority)
            if max_aircraft == target_aircraft.upper():
                return (70, experience, 'aircraft_only')

            # Aircraft contained in map_key (lower priority)
            if target_aircraft.upper() in max_map_key:
                return (50, experience, 'partial')

            # No match but still a TECH (lowest priority - fallback)
            return (10, experience, 'fallback')

        tech_df['match_info'] = tech_df.apply(calculate_match_score, axis=1)
        tech_df['match_score'] = tech_df['match_info'].apply(lambda x: x[0])
        tech_df['experience_score'] = tech_df['match_info'].apply(lambda x: x[1])
        tech_df['match_type'] = tech_df['match_info'].apply(lambda x: x[2])

        # Sort by match score (desc), then experience (desc)
        tech_df = tech_df.sort_values(
            ['match_score', 'experience_score'],
            ascending=[False, False]
        )

        if verbose:
            print(f"  Technician match distribution:")
            for mt in ['exact', 'aircraft_only', 'partial', 'fallback']:
                count = len(tech_df[tech_df['match_type'] == mt])
                if count > 0:
                    print(f"    - {mt}: {count}")

        # Convert dates
        start_dt = pd.to_datetime(start_date)
        end_dt = pd.to_datetime(end_date)
        visit_days = pd.date_range(start_dt, end_dt).strftime("%Y-%m-%d").tolist()

        # Check roster availability for each technician
        suggested_technicians = []

        for _, tech_row in tech_df.iterrows():
            if len(suggested_technicians) >= num_technicians:
                break

            emp_id = tech_row.get('id') or tech_row.get('emp_id')
            if not emp_id:
                continue

            # Skip excluded employees
            if emp_id in excluded_emp_ids:
                continue

            # Check roster availability
            tech_roster = emp_roster_df[
                (emp_roster_df['id'] == emp_id) &
                (emp_roster_df['date'] >= start_dt) &
                (emp_roster_df['date'] <= end_dt) &
                (emp_roster_df['task'].isin(eligible_shifts))
            ]

            if tech_roster.empty:
                continue

            available_days = tech_roster['date'].dt.strftime("%Y-%m-%d").tolist()

            # Get team from roster if available
            team = tech_roster['team'].iloc[0] if 'team' in tech_roster.columns and not tech_roster.empty else ''

            # Build technician entry
            tech_entry = {
                "emp_id": str(emp_id),
                "name": str(tech_row.get('name', '')),
                "team": str(team or tech_row.get('team', '')),
                "title": "TECH",
                "match_type": tech_row['match_type'],
                "experience_count": int(tech_row.get('map_key_occurrences', 0) or 0),
                "most_worked_aircraft": str(tech_row.get('max_worked_aircraft', '')),
                "assigned_days": sorted(available_days),
                "employee_type": "suggested",  # Mark as system-suggested (not LLM)
            }

            suggested_technicians.append(tech_entry)

            if verbose:
                coverage = "FULL" if set(visit_days) <= set(available_days) else "PARTIAL"
                print(f"    Selected: {emp_id} ({tech_row.get('name')}) - {tech_row['match_type']} match, exp={tech_row.get('map_key_occurrences', 0)}, {coverage} coverage")

        if verbose:
            print(f"  Suggested {len(suggested_technicians)} technicians (needed {num_technicians})")

        return suggested_technicians

    except Exception as e:
        if verbose:
            print(f"  Error getting suggested technicians: {e}")
        return []


def suggest_technicians_for_allocations(
    conn,
    allocations: list,
    future_visits: list,
    emp_roster_df: pd.DataFrame,
    eligible_shifts: list,
    verbose: bool = False
) -> list:
    """
    Add suggested technicians to allocations that are missing or have insufficient technicians.

    This function fills in technician allocations using the work summary view when
    the LLM didn't provide technicians or provided insufficient numbers.

    Args:
        conn: Database connection
        allocations: List of allocation dicts from LLM response
        future_visits: List of visit dicts with tail_num, lic_req, num_technicians, etc.
        emp_roster_df: DataFrame with employee schedules
        eligible_shifts: List of shift codes that count as working
        verbose: Print debug information

    Returns:
        Updated allocations list with suggested technicians added
    """
    if not allocations or not future_visits:
        return allocations

    # Build lookup from tail_num to visit info
    visit_lookup = {}
    for visit in future_visits:
        tail_num = visit.get("tail_num")
        if tail_num:
            visit_lookup[tail_num] = visit

    # Track all allocated technicians to avoid double-booking
    allocated_tech_ids = set()
    for alloc in allocations:
        for tech in alloc.get("assigned_technicians", []):
            if tech.get("emp_id"):
                allocated_tech_ids.add(tech["emp_id"])

    # Create a copy of allocations
    updated_allocations = []

    for alloc in allocations:
        alloc_copy = dict(alloc)
        tail_num = alloc_copy.get("tail_num")

        # Get visit info
        visit_info = visit_lookup.get(tail_num, {})
        num_technicians_required = visit_info.get("num_technicians", 0)
        lic_req = visit_info.get("lic_req")

        if num_technicians_required <= 0:
            updated_allocations.append(alloc_copy)
            continue

        # Count existing technicians
        existing_techs = alloc_copy.get("assigned_technicians", [])
        num_existing = len(existing_techs)

        if verbose:
            print(f"\nProcessing technicians for {tail_num}: have {num_existing}, need {num_technicians_required}")

        # If we already have enough, skip
        if num_existing >= num_technicians_required:
            if verbose:
                print(f"  Already has sufficient technicians")
            updated_allocations.append(alloc_copy)
            continue

        # Need to suggest more technicians
        num_needed = num_technicians_required - num_existing

        if not lic_req:
            if verbose:
                print(f"  No lic_req available, cannot suggest technicians")
            updated_allocations.append(alloc_copy)
            continue

        # Get start/end dates from visit
        start_date = visit_info.get("start_date")
        end_date = visit_info.get("end_date")

        if not start_date or not end_date:
            if verbose:
                print(f"  Missing dates, cannot suggest technicians")
            updated_allocations.append(alloc_copy)
            continue

        # Convert dates to strings if they're datetime/Timestamp objects
        if hasattr(start_date, 'strftime'):
            start_date = start_date.strftime("%Y-%m-%d")
        else:
            start_date = str(start_date)

        if hasattr(end_date, 'strftime'):
            end_date = end_date.strftime("%Y-%m-%d")
        else:
            end_date = str(end_date)

        # Get existing tech IDs for this allocation
        existing_tech_ids = {t.get("emp_id") for t in existing_techs if t.get("emp_id")}
        excluded_ids = allocated_tech_ids | existing_tech_ids

        # Get suggested technicians
        suggested = get_suggested_technicians_for_visit(
            conn=conn,
            lic_req=lic_req,
            start_date=start_date,
            end_date=end_date,
            num_technicians=num_needed,
            emp_roster_df=emp_roster_df,
            eligible_shifts=eligible_shifts,
            excluded_emp_ids=excluded_ids,
            verbose=verbose,
        )

        if suggested:
            # Add suggested technicians to allocation
            if "assigned_technicians" not in alloc_copy:
                alloc_copy["assigned_technicians"] = []

            alloc_copy["assigned_technicians"].extend(suggested)

            # Track newly allocated technicians
            for tech in suggested:
                if tech.get("emp_id"):
                    allocated_tech_ids.add(tech["emp_id"])

            # Update technician status
            total_techs = len(alloc_copy["assigned_technicians"])
            if total_techs >= num_technicians_required:
                alloc_copy["technician_status"] = "fully_staffed"
            elif total_techs > 0:
                alloc_copy["technician_status"] = "partially_staffed"

            # Update notes
            existing_notes = alloc_copy.get("notes", "")
            suggestion_note = f"System suggested {len(suggested)} technician(s) based on work history"
            alloc_copy["notes"] = f"{existing_notes}; {suggestion_note}" if existing_notes else suggestion_note
            alloc_copy["has_suggested_technicians"] = True

            if verbose:
                print(f"  Added {len(suggested)} suggested technicians")

        updated_allocations.append(alloc_copy)

    return updated_allocations
