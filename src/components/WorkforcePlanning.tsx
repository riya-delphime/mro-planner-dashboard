/**
 * Workforce Planning Component - Redesigned
 *
 * Layout: Two horizontal panes
 * - TOP: Assignments & Roster Plan (primary grid from planning_master_fn)
 * - BOTTOM: Assignment Overview (structure preserved, redesign deferred)
 *
 * Key Features:
 * - Date selector moved to top-right after KPI block
 * - Date ruler/slider highlights selected date column
 * - Cell rendering follows zone rules (past/current/future)
 * - Roster legend styling per reference screenshots
 * - Alerts panel with no-show/leave counts
 * - Search bar for employee and tail search
 * - Recommendations workflow for alert resolution
 *
 * Reference Screenshots:
 * - Slider behavior: Selected column has full-height highlight band + boundary
 * - Roster legend: Different shading for roster codes vs tail numbers
 */

import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, AlertTriangle, Search, X, Check, XCircle, CheckCircle2, RotateCcw, ArrowUpDown, ArrowUp, ArrowDown, User, Settings, Play, Building2, Pencil } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { EmployeeDetailDrawer } from './EmployeeDetailDrawer';
import { ReplanModal } from './ReplanModal';
import {
  CURRENT_DATE,
  initializeWorkforcePlanning,
  loadScenarioData,
  formatDateForHeader,
  formatDateForDetailsHeader,
  getDateZone,
  getCellColors,
  CELL_COLORS,
  NO_SHOW_COLORS,
  extractAlertsForDate,
  groupAlertsByTail,
  fetchReplacementCandidates,
  applyAlertFix,
  isTailNumber,
  computeCapacityOverview,
  formatRoleForDisplay,
  fetchEmployeesByLicense,
  fetchAllMapKeys,
  fetchAllVisitTails,
  fetchEmployeesByTailLicense,
  isOffRosterCode,
  getRoleColors,
  getWeekdayAbbrev,
  isWeekend,
  saveRosterEdit,
  deleteRosterEdit,
  getRosterEditsForRange,
  getWindowStartDate,
  getWindowEndDate,
  VALID_ROSTER_CODES,
  type WorkforceGridRow,
  type AlertData,
  type TailAlertSummary,
  type ReplacementCandidate,
  type TailVisitDetails,
  type BayOccupancyEntry,
  type RosterEdit,
} from '../lib/workforcePlanningData';

// Bay occupancy now uses BayOccupancyEntry from workforcePlanningData.ts
// which is extracted from planning_master_fn_v2 (actual_task, bay, date)

/**
 * Format TTL Login timestamp - strip date portion, show only time in AM/PM format
 * Input: "30/04/2022 7:02" -> Output: "7:02 AM"
 * Input: "30/04/2022 14:30" -> Output: "2:30 PM"
 */
function formatTtlLogin(ttlLogin: string | undefined): string {
  if (!ttlLogin || ttlLogin === '-' || ttlLogin.trim() === '') return '-';

  let hours: number | null = null;
  let minutes: number | null = null;

  // Try to extract time from various formats
  // Format: "30/04/2022 7:02" or "DD/MM/YYYY H:mm" (single or double digit hour)
  const ddmmyyyyMatch = ttlLogin.match(/\d{2}\/\d{2}\/\d{4}\s+(\d{1,2}):(\d{2})/);
  if (ddmmyyyyMatch) {
    hours = parseInt(ddmmyyyyMatch[1], 10);
    minutes = parseInt(ddmmyyyyMatch[2], 10);
  }

  // Format: ISO "2022-04-30T14:30:00"
  if (hours === null) {
    const isoMatch = ttlLogin.match(/T(\d{1,2}):(\d{2})/);
    if (isoMatch) {
      hours = parseInt(isoMatch[1], 10);
      minutes = parseInt(isoMatch[2], 10);
    }
  }

  // Format: "HH:mm" or "H:mm" already
  if (hours === null) {
    const timeOnlyMatch = ttlLogin.trim().match(/^(\d{1,2}):(\d{2})$/);
    if (timeOnlyMatch) {
      hours = parseInt(timeOnlyMatch[1], 10);
      minutes = parseInt(timeOnlyMatch[2], 10);
    }
  }

  // If it's just a time with seconds "14:30:00"
  if (hours === null) {
    const timeSecsMatch = ttlLogin.match(/(\d{1,2}):(\d{2}):\d{2}/);
    if (timeSecsMatch) {
      hours = parseInt(timeSecsMatch[1], 10);
      minutes = parseInt(timeSecsMatch[2], 10);
    }
  }

  // Convert to 12-hour format with AM/PM
  if (hours !== null && minutes !== null) {
    const period = hours >= 12 ? 'PM' : 'AM';
    const hours12 = hours % 12 || 12; // Convert 0 to 12 for midnight
    return `${hours12}:${minutes.toString().padStart(2, '0')} ${period}`;
  }

  // Return as-is if we can't parse
  return ttlLogin;
}

// =============================================================================
// RECOMMENDATION ITEM STATE
// =============================================================================
interface RecommendationState {
  alertKey: string; // empId + date
  decision_status: 'unresolved' | 'assign_notify' | 'no_fix';
  selected_replacement?: {
    replacement_id: string;
    replacement_name: string;
  };
  candidates: ReplacementCandidate[];
  isLoading: boolean;
  message?: string;
  isCoreTakenFromAssignment?: boolean;
}

// =============================================================================
// MAIN COMPONENT
// =============================================================================

export function WorkforcePlanning() {
  // State
  const [gridData, setGridData] = useState<WorkforceGridRow[]>([]);
  const [dateRange, setDateRange] = useState<string[]>([]);
  const [selectedDate, setSelectedDate] = useState<string>(CURRENT_DATE);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Utilization KPIs state
  const [weeklyUtilization, setWeeklyUtilization] = useState<number>(0);
  const [dailyUtilization, setDailyUtilization] = useState<number>(0);
  const [engineerUtilization, setEngineerUtilization] = useState<number>(0);
  const [technicianUtilization, setTechnicianUtilization] = useState<number>(0);
  const [weeklyEngineerUtilization, setWeeklyEngineerUtilization] = useState<number>(0);
  const [weeklyTechnicianUtilization, setWeeklyTechnicianUtilization] = useState<number>(0);

  // Search state
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [searchMode, setSearchMode] = useState<'employee' | 'tail' | 'alert' | 'license' | null>(null);

  // License search state (key: and tail: prefixes)
  const [licenseFilteredEmpIds, setLicenseFilteredEmpIds] = useState<Set<string>>(new Set());
  const [tailLicenseDetails, setTailLicenseDetails] = useState<TailVisitDetails | null>(null);
  const [allMapKeys, setAllMapKeys] = useState<string[]>([]);
  const [showMapKeyDropdown, setShowMapKeyDropdown] = useState(false);
  const [mapKeyFilter, setMapKeyFilter] = useState<string>('');
  const [allVisitTails, setAllVisitTails] = useState<TailVisitDetails[]>([]);
  const [showTailDropdown, setShowTailDropdown] = useState(false);
  const [tailFilter, setTailFilter] = useState<string>('');

  // Alerts state
  const [alerts, setAlerts] = useState<AlertData[]>([]);
  const [showAlertDetails, setShowAlertDetails] = useState(false);
  const [alertDetailsTab, setAlertDetailsTab] = useState<'summary' | 'recommendations'>('summary');
  const [tailSummaries, setTailSummaries] = useState<TailAlertSummary[]>([]);

  // Recommendations state
  const [recommendationStates, setRecommendationStates] = useState<Map<string, RecommendationState>>(new Map());
  const [selectedReplacementEmpIds, setSelectedReplacementEmpIds] = useState<Set<string>>(new Set());
  // Track pending selection per alert (selected from dropdown but not yet applied)
  const [pendingSelections, setPendingSelections] = useState<Map<string, ReplacementCandidate>>(new Map());

  // NOTE: cellOverrides state removed - DB is now the source of truth
  // UI updates on page reload when alert modal is closed

  // Role column sorting state: null (unsorted), 'asc', or 'desc'
  const [roleSortDirection, setRoleSortDirection] = useState<'asc' | 'desc' | null>(null);

  // Bottom pane tab state: 'overview' or 'bayOccupancy'
  const [bottomPaneTab, setBottomPaneTab] = useState<'overview' | 'bayOccupancy'>('bayOccupancy');

  // Available Capacity Allocations state - tracks user input for assigning available employees to tails
  // Key: `${tailNumber}-${role}` (e.g., "A6-ETB-cc", "A6-ETB-engr", "A6-ETB-tech")
  // Value: number of employees assigned from available pool
  // This state is keyed by selectedDate, so allocations reset when date changes
  const [availableCapacityAllocations, setAvailableCapacityAllocations] = useState<Map<string, number>>(new Map());
  // Track the date for which allocations are valid - reset allocations when date changes
  const [allocationsForDate, setAllocationsForDate] = useState<string>('');

  // =========================================================================
  // AUTO-ASSIGN STATE
  // =========================================================================
  // Auto-assigned employees: Map<empId, { tail: string, role: string, hasLicenseMismatch: boolean }>
  const [autoAssignments, setAutoAssignments] = useState<Map<string, {
    tail: string;
    role: 'cc' | 'engr' | 'tech';
    hasLicenseMismatch: boolean;
    empName: string;
  }>>(new Map());
  // Track if auto-assign has been executed (to enable Commit button)
  const [hasAutoAssigned, setHasAutoAssigned] = useState(false);
  // Track the date for which auto-assignments are valid
  const [autoAssignForDate, setAutoAssignForDate] = useState<string>('');
  // Loading state for auto-assign operation
  const [isAutoAssigning, setIsAutoAssigning] = useState(false);
  // Track license mismatches for legend display
  const [licenseMismatches, setLicenseMismatches] = useState<Array<{
    empId: string;
    empName: string;
    tail: string;
    requiredMapKey: string | null;
    empLicenses: string[];
  }>>([]);

  // Bay Occupancy state - uses BayOccupancyEntry from planning_master_fn_v2 (actual_task, bay, date)
  const [bayOccupancyData, setBayOccupancyData] = useState<BayOccupancyEntry[]>([]);
  // NOTE: Bay Occupancy uses `dateRange` from Assignments & Roster Plan for consistency
  // REMOVED: selectedBayDates - now reusing selectedDate for both charts (DRY principle)
  const [yellowHighlightedBayRow, setYellowHighlightedBayRow] = useState<number | null>(null);

  // Multi-date focus: When user clicks on a tail in Bay chart, highlight ALL dates of that tail's allocation
  const [selectedTailAllocation, setSelectedTailAllocation] = useState<{
    tail: string;
    dates: string[];
  } | null>(null);

  // =========================================================================
  // BAY OCCUPANCY CELL-LEVEL DRAG SELECTION STATE
  // =========================================================================
  // Drag selection for bay cells - allows selecting adjacent cells within same bay row
  const [isDraggingBayCells, setIsDraggingBayCells] = useState(false);
  const [bayCellDragStart, setBayCellDragStart] = useState<{ bayNum: number; dateIdx: number } | null>(null);
  const [selectedBayCells, setSelectedBayCells] = useState<{ bayNum: number; startIdx: number; endIdx: number } | null>(null);
  // Throttle ref for drag selection - reduces sensitivity by limiting update frequency
  const lastDragUpdateRef = useRef<number>(0);
  const DRAG_THROTTLE_MS = 200; // Minimum milliseconds between drag updates (increased for slower drag)
  // Ref to preserve Bay scroll position during grid re-renders (when filtering by drag selection)
  const preserveBayScrollRef = useRef<number | null>(null);
  // Ref to skip search scroll effect during reset - set to true before reset, cleared after scroll
  const isResettingRef = useRef<boolean>(false);

  // =========================================================================
  // REPLAN MODAL STATE
  // =========================================================================
  const [showReplanModal, setShowReplanModal] = useState(false);
  const [replanSelectedDates, setReplanSelectedDates] = useState<string[]>([]);
  const [originalGridDataForReplan, setOriginalGridDataForReplan] = useState<WorkforceGridRow[] | null>(null);

  // Employee detail drawer state
  const [showEmployeeDrawer, setShowEmployeeDrawer] = useState(false);
  const [selectedEmployee, setSelectedEmployee] = useState<WorkforceGridRow | null>(null);

  // =========================================================================
  // ROSTER EDIT STATE - Inline editing for roster cells
  // =========================================================================
  const [rosterEdits, setRosterEdits] = useState<Map<string, RosterEdit>>(new Map());
  const [editModalOpen, setEditModalOpen] = useState(false);
  const [editingCell, setEditingCell] = useState<{
    empId: string;
    empName: string;
    date: string;
    currentValue: string;
  } | null>(null);
  const [editValue, setEditValue] = useState('');
  const [isEditSaving, setIsEditSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

    // Settings popup state for Active Scenario
    const [showSettingsPopup, setShowSettingsPopup] = useState(false);
    const [activeScenario, setActiveScenario] = useState<string>('');
    const [activeScenarioName, setActiveScenarioName] = useState<string>(''); // Store the actual name from DB
    const [isLoadingScenario, setIsLoadingScenario] = useState(false);
    const [savedScenarios, setSavedScenarios] = useState<Array<{
      id: string;
      scenario_name: string;
      created_at: string;
      status: string;
      source: 'ai' | 'legacy';
    }>>([]);  

  // Compute "today" as now() in user's timezone, normalized to date (no time)
  // This is used to determine if alerts should be enabled (only for dates <= today)
  // 
  // NOTE: For demo/testing with 2022 data, we use CURRENT_DATE as reference.
  // In production with real data, switch to the commented real-time version below.
  const today = useMemo(() => {
    // ═══════════════════════════════════════════════════════════════════
    // DEMO MODE: Use demo data's "today" (2022-04-30) for testing
    // This allows testing future date behavior with the demo dataset
    // ═══════════════════════════════════════════════════════════════════
    return CURRENT_DATE; // Demo data's reference date: 2022-04-30
    
    // const now = new Date();
    // const year = now.getFullYear();
    // const month = String(now.getMonth() + 1).padStart(2, '0');
    // const day = String(now.getDate()).padStart(2, '0');
    // return `${year}-${month}-${day}`;
  }, []);

  // Check if selected date is in the future (alerts disabled for future dates)
  const isFutureDateSelected = useMemo(() => {
    return selectedDate > today;
  }, [selectedDate, today]);

  // Refs for scroll synchronization
  const dateHeaderRef = useRef<HTMLDivElement>(null);
  const selectedColumnRef = useRef<HTMLButtonElement>(null);
  // Refs for vertical scroll sync across all three sections
  const fixedColumnsBodyRef = useRef<HTMLDivElement>(null);
  const detailsColumnsBodyRef = useRef<HTMLDivElement>(null);
  const dateColumnsBodyRef = useRef<HTMLDivElement>(null);
  // Track if initial scroll to CURRENT_DATE has been done
  const initialScrollDoneRef = useRef<boolean>(false);
  
  // Refs for Bay Occupancy chart scroll sync
  const bayHeaderRef = useRef<HTMLDivElement>(null);
  const bayBodyRef = useRef<HTMLDivElement>(null);
  const bayInfoColumnRef = useRef<HTMLDivElement>(null); // Fixed bay info column for vertical scroll sync

  // Load data on mount
  useEffect(() => {
    loadData();
    loadSavedScenarios();
  }, []);

  // Load saved scenarios for settings popup
  async function loadSavedScenarios() {
    // Load from AI allocation scenarios table
    const { data: aiData } = await supabase
      .from('ai_allocation_scenarios_v2')
      .select('id, scenario_name, created_at, status')
      .order('created_at', { ascending: false });

    // Load from legacy planning_scenarios table
    const { data: legacyData } = await supabase
      .from('planning_scenarios')
      .select('id, name, created_at')
      .order('created_at', { ascending: false });

    // Also load from scenario_master_view (like PlanningScenarioVisualizer)
    const { data: masterViewData } = await supabase
      .from('scenario_master_view')
      .select('scenario_name')
      .order('scenario_name');

    const allScenarios: Array<{
      id: string;
      scenario_name: string;
      created_at: string;
      status: string;
      source: 'ai' | 'legacy';
    }> = [];

    // Track unique scenario names to avoid duplicates
    const addedScenarioNames = new Set<string>();

    // Add AI scenarios
    if (aiData) {
      aiData.forEach((s: any) => {
        if (!addedScenarioNames.has(s.scenario_name)) {
          addedScenarioNames.add(s.scenario_name);
          allScenarios.push({
            id: s.id,
            scenario_name: s.scenario_name,
            created_at: s.created_at,
            status: s.status || 'draft',
            source: 'ai',
          });
        }
      });
    }

    // Add legacy scenarios
    if (legacyData) {
      legacyData.forEach((s: any) => {
        if (!addedScenarioNames.has(s.name)) {
          addedScenarioNames.add(s.name);
          allScenarios.push({
            id: `legacy_${s.id}`,
            scenario_name: s.name,
            created_at: s.created_at,
            status: 'legacy',
            source: 'legacy',
          });
        }
      });
    }

    // Add scenarios from scenario_master_view (if not already added)
    if (masterViewData) {
      masterViewData.forEach((s: any) => {
        if (s.scenario_name && !addedScenarioNames.has(s.scenario_name)) {
          addedScenarioNames.add(s.scenario_name);
          allScenarios.push({
            id: s.scenario_name, // Use scenario_name as ID for master view scenarios
            scenario_name: s.scenario_name,
            created_at: new Date().toISOString(),
            status: 'active',
            source: 'ai', // Treat as AI scenario
          });
        }
      });
    }

    // Sort by created_at descending
    allScenarios.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
    
    setSavedScenarios(allScenarios);

    // AUTO-LOAD DEFAULT SCENARIO from scenario_active_state table
    try {
      const { data: activeScenarioData, error: activeError } = await supabase
        .from('scenario_active_state')
        .select('scenario_name')
        .eq('isactive', true)
        .single();

      if (activeError) {
        console.log('[WorkforcePlanning] No active scenario found or error:', activeError.message);
      } else if (activeScenarioData?.scenario_name) {
        // Store the active scenario name from DB
        setActiveScenarioName(activeScenarioData.scenario_name);
        
        // Find matching scenario in our loaded list
        const matchingScenario = allScenarios.find(
          s => s.scenario_name === activeScenarioData.scenario_name
        );

        if (matchingScenario) {
          console.log('[WorkforcePlanning] Auto-selecting default scenario from DB:', matchingScenario.scenario_name);
          setActiveScenario(matchingScenario.id);

          // Load the scenario data
          const { gridData: data, dateRange: dates, bayOccupancy } = await loadScenarioData(matchingScenario.scenario_name, CURRENT_DATE);
          setGridData(data);
          setDateRange(dates);
          setBayOccupancyData(bayOccupancy);
          calculateUtilization(data, dates, CURRENT_DATE);

          console.log('[WorkforcePlanning] Default scenario loaded successfully:', matchingScenario.scenario_name);
        } else {
          // Even if not in list, try to load the scenario data
          console.log('[WorkforcePlanning] Active scenario from DB, loading directly:', activeScenarioData.scenario_name);
          try {
            const { gridData: data, dateRange: dates, bayOccupancy } = await loadScenarioData(activeScenarioData.scenario_name, CURRENT_DATE);
            setGridData(data);
            setDateRange(dates);
            setBayOccupancyData(bayOccupancy);
            calculateUtilization(data, dates, CURRENT_DATE);
            setActiveScenario(activeScenarioData.scenario_name); // Use name as ID
          } catch (loadErr) {
            console.error('[WorkforcePlanning] Error loading scenario data:', loadErr);
          }
        }
      }
    } catch (err) {
      console.error('[WorkforcePlanning] Error loading default scenario:', err);
    }
  }


  // Extract alerts when grid data or selected date changes
  useEffect(() => {
    if (gridData.length > 0) {
      const extractedAlerts = extractAlertsForDate(gridData, selectedDate);
      setAlerts(extractedAlerts);
      setTailSummaries(groupAlertsByTail(extractedAlerts));
    }
  }, [gridData, selectedDate]);

  // Load map keys and visit tails for license search autocomplete
  useEffect(() => {
    fetchAllMapKeys().then(keys => {
      setAllMapKeys(keys);
      console.log('[License Search] Loaded', keys.length, 'map keys');
    });
    fetchAllVisitTails().then(tails => {
      setAllVisitTails(tails);
      console.log('[License Search] Loaded', tails.length, 'visit tails');
    });
  }, []);

  // Handle key: prefix for map key autocomplete
  useEffect(() => {
    if (searchQuery.toLowerCase().startsWith('key:')) {
      setShowMapKeyDropdown(true);
      setShowTailDropdown(false);
      const filter = searchQuery.slice(4).trim();
      setMapKeyFilter(filter);
      setSearchMode('license');
    } else {
      setShowMapKeyDropdown(false);
      setMapKeyFilter('');
    }
  }, [searchQuery]);

  // Handle tail: prefix for tail autocomplete
  useEffect(() => {
    if (searchQuery.toLowerCase().startsWith('tail:')) {
      setShowTailDropdown(true);
      setShowMapKeyDropdown(false);
      const filter = searchQuery.slice(5).trim();
      setTailFilter(filter);
      setSearchMode('license');

      // If user has typed a complete tail number, search for licensed employees
      if (filter.length >= 3) {
        fetchEmployeesByTailLicense(filter).then(result => {
          if (result.empIds.length > 0) {
            setLicenseFilteredEmpIds(new Set(result.empIds));
            setTailLicenseDetails(result.visitDetails);
            setShowTailDropdown(false);
          }
        });
      }
    } else {
      setShowTailDropdown(false);
      setTailFilter('');
    }
  }, [searchQuery]);

  // Handle direct map_key search (terms with dashes like "A320-CFM56-EASA")
  // Also handle engine/aircraft type searches like "leap", "PW", "IAE", "A320", "B737"
  // NOTE: This should NOT trigger for tail numbers (which also have dashes like F-WTAK)
  useEffect(() => {
    const query = searchQuery.trim();
    const queryUpper = query.toUpperCase();
    const queryLower = query.toLowerCase();

    // Skip if using key: or tail: prefix (those are handled by their own useEffects)
    if (queryLower.startsWith('key:') || queryLower.startsWith('tail:')) {
      return;
    }

    // Check if it looks like a tail number - if so, don't treat it as a license search
    // Tail numbers when entered directly (without prefix) will always contain a dash (e.g., A6-ETB, F-WTAK)
    const looksLikeTail = isTailNumber(query) || /^[A-Z0-9]{1,2}-[A-Z0-9]{2,5}$/i.test(queryUpper);

    if (looksLikeTail) {
      // Clear license search for tail numbers
      if (searchMode === 'license') {
        setLicenseFilteredEmpIds(new Set());
        setTailLicenseDetails(null);
      }
      return;
    }

    // Skip empty queries and alert keywords
    if (!query || queryLower === 'alerts' || queryLower === 'alert' ||
        queryLower === 'no-show' || queryLower === 'no show' || queryLower === 'noshow') {
      if (searchMode === 'license') {
        setLicenseFilteredEmpIds(new Set());
        setTailLicenseDetails(null);
        setSearchMode(null);
      }
      return;
    }

    // For any non-tail search term (with or without dashes), try to find licensed employees
    // This handles: "A320-CFM56-EASA" (map_key), "leap" (engine), "PW" (engine), "IAE" (engine), "A320" (aircraft)
    fetchEmployeesByLicense(query).then(empIds => {
      if (empIds.length > 0) {
        // Found licensed employees - switch to license search mode
        setSearchMode('license');
        setLicenseFilteredEmpIds(new Set(empIds));
        setTailLicenseDetails({ tailNum: '', aircraft: null, engine: null, lic: null, mapKey: query, airline: null });
      } else {
        // No licensed employees found - clear license mode and let employee search handle it
        if (searchMode === 'license') {
          setLicenseFilteredEmpIds(new Set());
          setTailLicenseDetails(null);
          setSearchMode(null);
        }
      }
    });
  }, [searchQuery, searchMode]);

  // Helper function to check if a string looks like a tail number
  // Tail numbers typically have formats like: A6-ETB, N12345, 9H-SXI, VH-VUX, F-WTAK
  // Must contain a dash OR start with a digit OR be a known tail from visits
  const looksLikeTailNumber = useCallback((term: string): boolean => {
    const upper = term.toUpperCase().trim();

    // First check if it's a known tail number from visits
    if (isTailNumber(upper)) return true;

    // Check against known tails in allVisitTails
    if (allVisitTails.some(t => t.tailNum.toUpperCase() === upper)) return true;

    // Tail numbers MUST have dash: A6-ETB, 9H-SXI, F-WTAK, VH-VUX
    // The dash is REQUIRED to distinguish from wildcards like "leap", "rr"
    if (/^[A-Z0-9]{1,2}-[A-Z0-9]{2,5}$/i.test(upper)) return true;

    // US-style tail numbers starting with N: N12345, N123AB
    if (/^N[0-9]{1,5}[A-Z]{0,2}$/i.test(upper)) return true;

    // Other patterns starting with digit: 9H-SXI without dash would be 9HSXI
    if (/^[0-9][A-Z][A-Z0-9]{2,5}$/i.test(upper)) return true;

    return false;
  }, [allVisitTails]);

  // Determine search mode based on query pattern (moved out of useMemo to avoid side effects)
  // This effect handles regular searches (not key: or tail: prefixes which are handled separately)
  useEffect(() => {
    const query = searchQuery.trim().toLowerCase();
    const queryUpper = searchQuery.trim().toUpperCase();

    // Skip if using prefix searches (those are handled directly in filteredGridData)
    if (query.startsWith('key:') || query.startsWith('tail:') ||
        query.startsWith('emp:') || query.startsWith('team:')) {
      return;
    }

    if (!query) {
      setSearchMode(null);
      setTailLicenseDetails(null);
      return;
    }

    // Check for alerts search
    if (query === 'alerts' || query === 'alert' || query === 'no-show' || query === 'no show' || query === 'noshow') {
      setSearchMode('alert');
      setTailLicenseDetails(null);
      return;
    }

    // Check if it looks like a tail number search
    const searchTerms = queryUpper.includes(',')
      ? queryUpper.split(',').map(t => t.trim()).filter(t => t.length > 0)
      : [queryUpper];

    const allLookLikeTails = queryUpper.includes(',')
      ? searchTerms.every(term => looksLikeTailNumber(term))
      : looksLikeTailNumber(queryUpper);

    if (allLookLikeTails) {
      setSearchMode('tail');

      // Look up tail details from allVisitTails for each searched tail
      const matchedTails: TailVisitDetails[] = [];
      for (const term of searchTerms) {
        const matchingTail = allVisitTails.find(t =>
          t.tailNum.toUpperCase() === term || t.tailNum.toUpperCase().includes(term)
        );
        if (matchingTail && !matchedTails.some(mt => mt.tailNum === matchingTail.tailNum)) {
          matchedTails.push(matchingTail);
        }
      }

      if (matchedTails.length === 1) {
        // Single tail - show its details
        setTailLicenseDetails(matchedTails[0]);
      } else if (matchedTails.length > 1) {
        // Multiple tails - show combined info
        setTailLicenseDetails({
          tailNum: matchedTails.map(t => t.tailNum).join(', '),
          aircraft: [...new Set(matchedTails.map(t => t.aircraft).filter(Boolean))].join(', ') || null,
          engine: [...new Set(matchedTails.map(t => t.engine).filter(Boolean))].join(', ') || null,
          lic: [...new Set(matchedTails.map(t => t.lic).filter(Boolean))].join(', ') || null,
          airline: [...new Set(matchedTails.map(t => t.airline).filter(Boolean))].join(', ') || null,
          mapKey: null
        });
      } else {
        // No matching tail found in visits - just show the searched tail number
        setTailLicenseDetails({
          tailNum: searchTerms.join(', '),
          aircraft: null,
          engine: null,
          lic: null,
          airline: null,
          mapKey: null
        });
      }
    } else {
      // Don't override 'license' mode - the license search useEffect handles that
      // Only set to 'employee' if not already in license mode (license search runs async and may set it)
      if (searchMode !== 'license') {
        setSearchMode('employee');
        setTailLicenseDetails(null);
      }
    }
  }, [searchQuery, allVisitTails, looksLikeTailNumber, searchMode]);

  // Filtered map keys for dropdown
  const filteredMapKeys = useMemo(() => {
    if (!mapKeyFilter) return allMapKeys;
    const filter = mapKeyFilter.toUpperCase();
    return allMapKeys.filter(key => key.toUpperCase().includes(filter));
  }, [allMapKeys, mapKeyFilter]);

  // Filtered tails for dropdown
  const filteredTails = useMemo(() => {
    if (!tailFilter) return allVisitTails;
    const filter = tailFilter.toUpperCase();
    return allVisitTails.filter(t =>
      t.tailNum.toUpperCase().includes(filter) ||
      (t.aircraft && t.aircraft.toUpperCase().includes(filter)) ||
      (t.airline && t.airline.toUpperCase().includes(filter))
    );
  }, [allVisitTails, tailFilter]);

  // Handle map key selection from dropdown
  const handleMapKeySelect = useCallback((mapKey: string) => {
    // Keep the key: prefix so the filter logic knows this is a license search
    setSearchQuery(`key:${mapKey}`);
    setShowMapKeyDropdown(false);
    setSearchMode('license');
    fetchEmployeesByLicense(mapKey).then(empIds => {
      setLicenseFilteredEmpIds(new Set(empIds));
      // Parse mapKey format: AIRCRAFT-ENGINE-LICENSE (e.g., A319-IAEV2500-GCAA)
      const parts = mapKey.split('-');
      let aircraft: string | null = null;
      let engine: string | null = null;
      let lic: string | null = null;
      if (parts.length >= 3) {
        aircraft = parts[0];
        engine = parts[1];
        lic = parts.slice(2).join('-'); // In case license has dashes
      } else if (parts.length === 2) {
        aircraft = parts[0];
        engine = parts[1];
      } else if (parts.length === 1) {
        // Single part could be aircraft or engine - leave as mapKey only
      }
      setTailLicenseDetails({ tailNum: '', aircraft, engine, lic, mapKey, airline: null });
    });
  }, []);

  // Handle tail selection from dropdown
  const handleTailSelect = useCallback((tail: TailVisitDetails) => {
    setSearchQuery(`tail:${tail.tailNum}`);
    setShowTailDropdown(false);
    setSearchMode('license');
    fetchEmployeesByTailLicense(tail.tailNum).then(result => {
      setLicenseFilteredEmpIds(new Set(result.empIds));
      setTailLicenseDetails(result.visitDetails);
    });
  }, []);

  // Scroll selected date column to align left edge with TTL column edge
  // This handles user-initiated date changes (after initial scroll is done)
  useEffect(() => {
    // Only handle user-initiated date changes, not initial scroll
    // Initial scroll is handled by the visibility-aware useEffect below
    if (dateColumnsBodyRef.current && dateRange.length > 0 && initialScrollDoneRef.current) {
      const selectedIndex = dateRange.indexOf(selectedDate);
      if (selectedIndex !== -1) {
        const columnWidth = 80; // w-20 = 5rem = 80px
        const scrollLeft = selectedIndex * columnWidth;

        // Smooth scroll for user-initiated changes
        dateColumnsBodyRef.current.scrollTo({
          left: scrollLeft,
          behavior: 'smooth'
        });
        if (dateHeaderRef.current) {
          dateHeaderRef.current.scrollTo({
            left: scrollLeft,
            behavior: 'smooth'
          });
        }
        // Also sync Bay Occupancy scroll to maintain alignment
        if (bayBodyRef.current) {
          bayBodyRef.current.scrollTo({
            left: scrollLeft,
            behavior: 'smooth'
          });
        }
        if (bayHeaderRef.current) {
          bayHeaderRef.current.scrollTo({
            left: scrollLeft,
            behavior: 'smooth'
          });
        }
      }
    }
  }, [selectedDate, dateRange]);

  // Ensure initial scroll happens when component becomes visible (tab switch)
  // This handles the case where the component was mounted but hidden
  useEffect(() => {
    if (dateRange.length > 0 && !isLoading) {
      const performInitialScroll = () => {
        if (dateColumnsBodyRef.current) {
          const offsetWidth = dateColumnsBodyRef.current.offsetWidth;
          const selectedIndex = dateRange.indexOf(CURRENT_DATE);

          if (offsetWidth > 0 && selectedIndex !== -1 && !initialScrollDoneRef.current) {
            const columnWidth = 80;
            const scrollLeft = selectedIndex * columnWidth;
            console.log('[Scroll Debug] Scrolling to:', scrollLeft);

            dateColumnsBodyRef.current.scrollTo({ left: scrollLeft, behavior: 'instant' });
            if (dateHeaderRef.current) {
              dateHeaderRef.current.scrollTo({ left: scrollLeft, behavior: 'instant' });
            }
            initialScrollDoneRef.current = true;
            return true;
          }
        }
        return false;
      };

      // Try immediately
      if (performInitialScroll()) return;

      // Use ResizeObserver to detect when the element gets dimensions (becomes visible)
      const resizeObserver = new ResizeObserver((entries) => {
        const entry = entries[0];
        console.log('[Scroll Debug] ResizeObserver:', entry?.contentRect?.width);
        if (entry && entry.contentRect.width > 0 && !initialScrollDoneRef.current) {
          requestAnimationFrame(() => {
            performInitialScroll();
          });
        }
      });

      if (dateColumnsBodyRef.current) {
        resizeObserver.observe(dateColumnsBodyRef.current);
      }

      // Polling fallback
      const intervalId = setInterval(() => {
        if (!initialScrollDoneRef.current && performInitialScroll()) {
          console.log('[Scroll Debug] Polling succeeded');
          clearInterval(intervalId);
        }
      }, 200);

      return () => {
        resizeObserver.disconnect();
        clearInterval(intervalId);
      };
    }
  }, [dateRange, isLoading]);

  async function loadData() {
    setIsLoading(true);
    setError(null);

    try {
      const { gridData: data, dateRange: dates, bayOccupancy } = await initializeWorkforcePlanning(CURRENT_DATE);
      setGridData(data);
      setDateRange(dates);
      setBayOccupancyData(bayOccupancy);

      // Calculate utilization KPIs based on loaded data (for initial load with CURRENT_DATE)
      calculateUtilization(data, dates, CURRENT_DATE);

      // Scroll to CURRENT_DATE after data loads
      scrollToCurrentDate(dates);
    } catch (err) {
      console.error('Failed to load workforce planning data:', err);
      setError('Failed to load data. Please try again.');
    } finally {
      setIsLoading(false);
    }
  }

  // =========================================================================
  // ROSTER EDIT HANDLERS
  // =========================================================================

  // Load roster edits when data loads
  async function loadRosterEdits() {
    try {
      const winStart = getWindowStartDate(CURRENT_DATE);
      const winEnd = getWindowEndDate(CURRENT_DATE);
      const edits = await getRosterEditsForRange(winStart, winEnd, 'manual_edit');
      setRosterEdits(edits);
      console.log('[RosterEdits] Loaded', edits.size, 'edits');
    } catch (err) {
      console.error('[RosterEdits] Failed to load edits:', err);
    }
  }

  // Load roster edits on mount
  useEffect(() => {
    if (gridData.length > 0) {
      loadRosterEdits();
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gridData.length]);

  // Check if a date is editable (today or future only)
  const isDateEditable = useCallback((date: string): boolean => {
    return date >= CURRENT_DATE;
  }, []);

  // Open edit modal for a cell
  const handleCellEditClick = useCallback((empId: string, empName: string, date: string, currentValue: string) => {
    if (!isDateEditable(date)) return;
    setEditingCell({ empId, empName, date, currentValue });
    setEditValue(currentValue || '');
    setEditError(null);
    setEditModalOpen(true);
  }, [isDateEditable]);

  // Save roster edit
  const handleSaveEdit = useCallback(async () => {
    if (!editingCell) return;
    const trimmedValue = editValue.trim().toUpperCase();
    if (!trimmedValue) {
      setEditError('Please enter a value');
      return;
    }
    setIsEditSaving(true);
    setEditError(null);
    try {
      const result = await saveRosterEdit(
        editingCell.empId,
        editingCell.date,
        trimmedValue,
        editingCell.currentValue,
        'user',
        'manual_edit'
      );
      if (result) {
        const cellKey = `${editingCell.empId}-${editingCell.date}`;
        setRosterEdits(prev => {
          const newMap = new Map(prev);
          newMap.set(cellKey, result);
          return newMap;
        });
        // setCellOverrides(prev => {
        //   const newMap = new Map(prev);
        //   newMap.set(cellKey, { displayValue: trimmedValue, isNoShow: trimmedValue === 'NO SHOW' });
        //   return newMap;
        // });
        setEditModalOpen(false);
        setEditingCell(null);
        setEditValue('');
      } else {
        setEditError('Failed to save edit. Please try again.');
      }
    } catch (err) {
      console.error('[RosterEdit] Save error:', err);
      setEditError('An error occurred. Please try again.');
    } finally {
      setIsEditSaving(false);
    }
  }, [editingCell, editValue]);

  // Cancel edit
  const handleCancelEdit = useCallback(() => {
    setEditModalOpen(false);
    setEditingCell(null);
    setEditValue('');
    setEditError(null);
  }, []);

  // Revert edit
  const handleRevertEdit = useCallback(async (empId: string, date: string) => {
    try {
      const success = await deleteRosterEdit(empId, date, 'manual_edit');
      if (success) {
        const cellKey = `${empId}-${date}`;
        setRosterEdits(prev => {
          const newMap = new Map(prev);
          newMap.delete(cellKey);
          return newMap;
        });
        // setCellOverrides(prev => {
        //   const newMap = new Map(prev);
        //   newMap.delete(cellKey);
        //   return newMap;
        // });
      }
    } catch (err) {
      console.error('[RosterEdit] Revert error:', err);
    }
  }, []);

  // Helper function to scroll to CURRENT_DATE position
  function scrollToCurrentDate(dates: string[]) {
    const selectedIndex = dates.indexOf(CURRENT_DATE);
    if (selectedIndex !== -1) {
      const columnWidth = 80;
      const scrollLeft = selectedIndex * columnWidth;

      // Use setTimeout to ensure DOM has updated
      setTimeout(() => {
        if (dateColumnsBodyRef.current) {
          dateColumnsBodyRef.current.scrollTo({ left: scrollLeft, behavior: 'instant' });
        }
        if (dateHeaderRef.current) {
          dateHeaderRef.current.scrollTo({ left: scrollLeft, behavior: 'instant' });
        }
        // Also sync Bay Occupancy if it's visible
        if (bayBodyRef.current) {
          bayBodyRef.current.scrollTo({ left: scrollLeft, behavior: 'instant' });
        }
        if (bayHeaderRef.current) {
          bayHeaderRef.current.scrollTo({ left: scrollLeft, behavior: 'instant' });
        }
        console.log('[Scroll] Scrolled to CURRENT_DATE:', CURRENT_DATE, 'at scrollLeft:', scrollLeft);
        // Clear the resetting flag after scroll completes
        isResettingRef.current = false;
      }, 100);
    } else {
      // Clear flag even if scroll didn't happen
      isResettingRef.current = false;
    }
  }

  // Bay occupancy is now loaded from planning_master_fn_v2 along with grid data
  // The data is extracted automatically and returned by initializeWorkforcePlanning/loadScenarioData
  // No separate loadBayOccupancyData function needed - data comes from initializeWorkforcePlanning/loadScenarioData

  // Sync Bay Occupancy scroll position with Assignments & Roster Plan when tab switches
  useEffect(() => {
    if (bottomPaneTab === 'bayOccupancy') {
      // Wait for DOM to render, then sync scroll position multiple times to ensure it works
      const syncScroll = () => {
        if (dateColumnsBodyRef.current && bayBodyRef.current && bayHeaderRef.current) {
          const scrollLeft = dateColumnsBodyRef.current.scrollLeft;
          bayBodyRef.current.scrollLeft = scrollLeft;
          bayHeaderRef.current.scrollLeft = scrollLeft;
          console.log('[Bay Scroll Sync] Synced to scrollLeft:', scrollLeft);
        }
      };
      
      // Try multiple times with increasing delays to ensure DOM is ready
      requestAnimationFrame(syncScroll);
      setTimeout(syncScroll, 50);
      setTimeout(syncScroll, 150);
    }
  }, [bottomPaneTab, bayOccupancyData]);

  // Recalculate utilization when selected date changes
  useEffect(() => {
    if (gridData.length > 0 && dateRange.length > 0) {
      calculateUtilization(gridData, dateRange, selectedDate);
    }
  }, [selectedDate, gridData, dateRange]);

  // Calculate weekly and daily utilization from grid data
  // Utilization = employees working on aircraft (tail numbers) / total employees
  // Excludes: HSE-KPNG, HSKPNG, PRESERVATION, Night Shift, Quarantine, MVMNT, AL, SK, TR, O, DO
  // forDate: the selected date to calculate daily utilization and week-to-date (7 days ending on forDate)
  function calculateUtilization(data: WorkforceGridRow[], dates: string[], forDate: string) {
    if (data.length === 0 || dates.length === 0) {
      setWeeklyUtilization(0);
      setDailyUtilization(0);
      setEngineerUtilization(0);
      setTechnicianUtilization(0);
      setWeeklyEngineerUtilization(0);
      setWeeklyTechnicianUtilization(0);
      return;
    }

    // Split employees by role: ENGR, CC, TECH (matching RPC values)
    const engineers = data.filter(row => row.role.toUpperCase() === 'ENGR');
    const ccStaff = data.filter(row => row.role.toUpperCase() === 'CC');
    const technicians = data.filter(row => row.role.toUpperCase() === 'TECH');

    const totalEmployees = data.length;
    const totalEngineers = engineers.length;
    const totalCc = ccStaff.length;
    const totalTechnicians = technicians.length;

    // Calculate daily utilization (for selected date)
    let dailyAssigned = 0;
    let dailyEngineersAssigned = 0;
    let dailyCcAssigned = 0;
    let dailyTechniciansAssigned = 0;

    // Debug: count cells with tail-looking values but isTail=false
    let debugMismatchCount = 0;
    const debugSamples: string[] = [];

    data.forEach(row => {
      const cellData = row.dailyData.get(forDate);
      const roleUpper = row.role.toUpperCase();
      if (cellData && cellData.isTail) {
        dailyAssigned++;
        if (roleUpper === 'ENGR') {
          dailyEngineersAssigned++;
        } else if (roleUpper === 'CC') {
          dailyCcAssigned++;
        } else if (roleUpper === 'TECH') {
          dailyTechniciansAssigned++;
        }
      }
      // Debug: check for potential mismatches
      if (cellData && cellData.displayValue && !cellData.isTail) {
        const val = cellData.displayValue.toUpperCase();
        // Check if it looks like a tail but isn't flagged as one
        if (/^[A-Z]{1,2}-[A-Z0-9]{2,5}/.test(val) || /^[A-Z]{2}[0-9]{3,4}/.test(val)) {
          debugMismatchCount++;
          if (debugSamples.length < 5) {
            debugSamples.push(`${row.empId}: "${cellData.displayValue}" (isTail=${cellData.isTail}, isRoster=${cellData.isRosterLike})`);
          }
        }
      }
    });

    // Log debug info
    console.log(`[Utilization Debug] Date: ${forDate}, Total: ${totalEmployees}, Assigned: ${dailyAssigned}, Mismatches: ${debugMismatchCount}`);
    if (debugSamples.length > 0) {
      console.log('[Utilization Debug] Sample mismatches:', debugSamples);
    }

    // Additional debug: log first 5 cells for this date to see what values they have
    const cellSamples: string[] = [];
    data.slice(0, 10).forEach(row => {
      const cellData = row.dailyData.get(forDate);
      if (cellData) {
        cellSamples.push(`${row.empId}: display="${cellData.displayValue}", isTail=${cellData.isTail}, isRoster=${cellData.isRosterLike}`);
      } else {
        cellSamples.push(`${row.empId}: NO CELL DATA for ${forDate}`);
      }
    });
    console.log(`[Utilization Debug] First 10 cell samples for ${forDate}:`, cellSamples);

    const daily = totalEmployees > 0 ? Math.round((dailyAssigned / totalEmployees) * 100) : 0;
    const dailyEng = totalEngineers > 0 ? Math.round((dailyEngineersAssigned / totalEngineers) * 100) : 0;
    const dailyCc = totalCc > 0 ? Math.round((dailyCcAssigned / totalCc) * 100) : 0;
    const dailyTech = totalTechnicians > 0 ? Math.round((dailyTechniciansAssigned / totalTechnicians) * 100) : 0;

    setDailyUtilization(daily);
    setEngineerUtilization(dailyEng);
    setTechnicianUtilization(dailyTech);

    // Calculate weekly utilization (last 7 days ending on selected date)
    const selectedDateObj = new Date(forDate);
    const weekStartObj = new Date(selectedDateObj);
    weekStartObj.setDate(weekStartObj.getDate() - 6); // 7 days including selected date
    const weekStartStr = weekStartObj.toISOString().split('T')[0];

    // Get dates in the week range
    const weekDates = dates.filter(d => d >= weekStartStr && d <= forDate);

    let totalWeeklySlots = 0;
    let assignedWeeklySlots = 0;
    let weeklyEngSlots = 0;
    let weeklyEngAssigned = 0;
    let weeklyCcSlots = 0;
    let weeklyCcAssigned = 0;
    let weeklyTechSlots = 0;
    let weeklyTechAssigned = 0;

    data.forEach(row => {
      const roleUpper = row.role.toUpperCase();
      weekDates.forEach(dateStr => {
        totalWeeklySlots++;
        const cellData = row.dailyData.get(dateStr);

        if (roleUpper === 'ENGR') {
          weeklyEngSlots++;
          if (cellData && cellData.isTail) {
            weeklyEngAssigned++;
            assignedWeeklySlots++;
          }
        } else if (roleUpper === 'CC') {
          weeklyCcSlots++;
          if (cellData && cellData.isTail) {
            weeklyCcAssigned++;
            assignedWeeklySlots++;
          }
        } else if (roleUpper === 'TECH') {
          weeklyTechSlots++;
          if (cellData && cellData.isTail) {
            weeklyTechAssigned++;
            assignedWeeklySlots++;
          }
        }
      });
    });

    const weekly = totalWeeklySlots > 0 ? Math.round((assignedWeeklySlots / totalWeeklySlots) * 100) : 0;
    const weeklyEng = weeklyEngSlots > 0 ? Math.round((weeklyEngAssigned / weeklyEngSlots) * 100) : 0;
    const weeklyCc = weeklyCcSlots > 0 ? Math.round((weeklyCcAssigned / weeklyCcSlots) * 100) : 0;
    const weeklyTech = weeklyTechSlots > 0 ? Math.round((weeklyTechAssigned / weeklyTechSlots) * 100) : 0;

    setWeeklyUtilization(weekly);
    setWeeklyEngineerUtilization(weeklyEng);
    setWeeklyTechnicianUtilization(weeklyTech);
  }

  // Equivalent search terms (synonyms that should match each other)
  const SEARCH_SYNONYMS: Record<string, string[]> = {
    'HSKPNG': ['HSKPNG', 'HSE-KPNG', 'HSEKPNG', 'HOUSEKEEPING'],
    'HSE-KPNG': ['HSKPNG', 'HSE-KPNG', 'HSEKPNG', 'HOUSEKEEPING'],
    'HSEKPNG': ['HSKPNG', 'HSE-KPNG', 'HSEKPNG', 'HOUSEKEEPING'],
    'HOUSEKEEPING': ['HSKPNG', 'HSE-KPNG', 'HSEKPNG', 'HOUSEKEEPING'],
  };

  // Get all search terms including synonyms
  const getSearchTerms = (query: string): string[] => {
    const upperQuery = query.toUpperCase().trim();

    // Check if query contains comma (multi-tail search from drag selection)
    if (upperQuery.includes(',')) {
      // Split by comma and return all terms
      return upperQuery.split(',').map(t => t.trim()).filter(t => t.length > 0);
    }

    const synonyms = SEARCH_SYNONYMS[upperQuery];
    return synonyms ? synonyms : [upperQuery];
  };

  // Filter grid data based on search query
  // NOTE: searchMode is determined by a separate useEffect - useMemo should NOT have side effects
  const filteredGridData = useMemo(() => {
    let result: WorkforceGridRow[];

    // License search takes priority (key:, tail:, or map_key with dashes)
    if (searchMode === 'license' && licenseFilteredEmpIds.size > 0) {
      result = gridData.filter(row => licenseFilteredEmpIds.has(row.empId));
      return result;
    }

    if (!searchQuery.trim()) {
      result = gridData;
    } else if (searchQuery.toLowerCase().startsWith('key:') || searchQuery.toLowerCase().startsWith('tail:')) {
      // Don't filter while typing key: or tail: prefix - wait for selection
      result = gridData;
    } else {
      const query = searchQuery.toLowerCase().trim();
      const queryUpper = searchQuery.toUpperCase().trim();
      const searchTerms = getSearchTerms(queryUpper);

      // Helper function to check if a cell value matches any of the search terms
      // Handles concatenated tails like "9H-SXK/ 9H-SXI/ A6-EYM"
      // Also handles synonym matching (HSKPNG = HSE-KPNG)
      const cellMatchesQuery = (cellValue: string | undefined, terms: string[]): boolean => {
        if (!cellValue) return false;
        const cellUpper = cellValue.toUpperCase();

        // Check each search term (includes synonyms)
        for (const term of terms) {
          // Direct match (case-insensitive)
          if (cellUpper.includes(term)) {
            return true;
          }

          // For concatenated values (separated by / or ,), check each part
          const parts = cellValue.split(/[\/,]/).map(p => p.trim().toUpperCase());
          if (parts.some(part => part.includes(term))) {
            return true;
          }
        }
        return false;
      };

      // Check if searching for alerts or no-show (searchMode will be 'alert')
      if (query === 'alerts' || query === 'alert' || query === 'no-show' || query === 'no show' || query === 'noshow') {
        const alertEmpIds = new Set(alerts.map(a => a.empId));
        result = gridData.filter(row => alertEmpIds.has(row.empId));
      } else if (query.startsWith('team:')) {
        // Team prefix search - exact match on team name
        const teamFilter = query.slice(5).trim().toLowerCase();
        if (teamFilter) {
          result = gridData.filter(row => row.team.toLowerCase() === teamFilter);
        } else {
          result = gridData;
        }
      } else if (query.startsWith('emp:')) {
        // Employee prefix search - match on name or ID
        const empFilter = query.slice(4).trim().toLowerCase();
        console.log('[Search] emp: filter =', empFilter, 'gridData length =', gridData.length);
        if (empFilter) {
          result = gridData.filter(row => {
            const nameMatch = row.name.toLowerCase().includes(empFilter);
            const idMatch = row.empId.toLowerCase().includes(empFilter);
            if (nameMatch || idMatch) {
              console.log('[Search] Match found:', row.name, row.empId);
            }
            return nameMatch || idMatch;
          });
          console.log('[Search] emp: results =', result.length);
        } else {
          result = gridData;
        }
      } else {
        // Determine if this looks like a tail search
        // IMPORTANT: Tail patterns MUST contain a hyphen or be known tail numbers
        // This prevents wildcard searches like "leap", "rr" from being treated as tails
        const looksLikeTail = queryUpper.includes(',')
          ? searchTerms.every(term => isTailNumber(term) || /^[A-Z0-9]{1,2}-[A-Z0-9]{2,5}$/i.test(term))
          : (/^[A-Z0-9]{1,2}-[A-Z0-9]{2,5}$/i.test(queryUpper) || isTailNumber(queryUpper));

        if (looksLikeTail) {
          // Tail search mode - filter to employees who have worked on this tail
          result = gridData.filter(row => {
            for (const [, cellData] of row.dailyData) {
              if (cellMatchesQuery(cellData.displayValue, searchTerms)) {
                return true;
              }
            }
            // Also check Core and Support columns from dateDetails
            for (const [, details] of row.dateDetails) {
              if (cellMatchesQuery(details?.plannedCore, searchTerms) ||
                  cellMatchesQuery(details?.plannedSupport, searchTerms)) {
                return true;
              }
            }
            return false;
          });
        } else {
          // General/wildcard search: matches cell values (roster codes, tails, etc.)
          // For name/team searches, use emp: or team: prefix
          result = gridData.filter(row => {
            // Match on any daily cell value (roster codes, tails, etc.)
            for (const [, cellData] of row.dailyData) {
              if (cellMatchesQuery(cellData.displayValue, searchTerms)) {
                return true;
              }
            }

            // Match on Core/Support columns
            for (const [, details] of row.dateDetails) {
              if (cellMatchesQuery(details?.plannedCore, searchTerms) ||
                  cellMatchesQuery(details?.plannedSupport, searchTerms)) {
                return true;
              }
            }

            return false;
          });
        }
      }
    }

    // Apply role sorting if active
    if (roleSortDirection) {
      const roleOrder = { 'Engineer': 1, 'Tech': 2, 'CC': 3 };
      result = [...result].sort((a, b) => {
        const aOrder = roleOrder[a.role as keyof typeof roleOrder] || 99;
        const bOrder = roleOrder[b.role as keyof typeof roleOrder] || 99;
        return roleSortDirection === 'asc' ? aOrder - bOrder : bOrder - aOrder;
      });
    }

    return result;
  }, [gridData, searchQuery, alerts, roleSortDirection, searchMode, licenseFilteredEmpIds]);

  // Calculate filtered date range based on search results
  // For most search types, show FULL date range (no date filtering)
  // EXCEPTION: For direct tail searches (without prefix), show dates from first to last appearance
  // EXCEPTION: If Bay cell drag selection is active, include ALL dates in selection range
  // EXCEPTION: If Replan modal is open with selected dates, use those dates
  const filteredDateRange = useMemo(() => {
    // If Replan modal is open with selected dates, use those dates directly
    if (showReplanModal && replanSelectedDates.length > 0) {
      return replanSelectedDates;
    }

    // If no search, show full date range
    if (!searchQuery.trim()) {
      return dateRange;
    }

    // If Bay cell drag selection is active, show ALL dates in the selected range
    // This ensures the roster shows all dates matching the Bay selection, not just dates with assignments
    if (selectedBayCells !== null) {
      return dateRange.filter((_, idx) =>
        idx >= selectedBayCells.startIdx && idx <= selectedBayCells.endIdx
      );
    }

    const query = searchQuery.toLowerCase().trim();

    // For prefix searches (key:, tail:, team:, emp:), license, alert searches - show FULL date range
    // Only tail searches without prefix should filter dates to the tail's active period
    if (query.startsWith('key:') || query.startsWith('tail:') ||
        query.startsWith('team:') || query.startsWith('emp:') ||
        searchMode === 'license' || searchMode === 'alert') {
      return dateRange;
    }

    // Also show full date range for alert keywords
    if (query === 'alerts' || query === 'alert' || query === 'no-show' || query === 'no show' || query === 'noshow') {
      return dateRange;
    }

    // For direct tail searches (searchMode === 'tail' without prefix),
    // show dates from first to last appearance of the tail
    if (searchMode === 'tail') {
      const searchTerms = getSearchTerms(searchQuery.toUpperCase().trim());

      // Helper to check cell match
      const cellMatchesSearchTerm = (cellValue: string | undefined): boolean => {
        if (!cellValue) return false;
        if (cellValue.length === 1) return false;
        const cellUpper = cellValue.toUpperCase();
        for (const term of searchTerms) {
          if (cellUpper.includes(term)) return true;
          const parts = cellValue.split(/[\/,]/).map(p => p.trim().toUpperCase());
          if (parts.some(part => part.includes(term))) return true;
        }
        return false;
      };

      // Collect dates where the tail appears
      const matchingDates = new Set<string>();
      filteredGridData.forEach(row => {
        dateRange.forEach((dateStr) => {
          const cellData = row.dailyData.get(dateStr);
          const details = row.dateDetails.get(dateStr);
          if (cellMatchesSearchTerm(cellData?.displayValue) ||
              cellMatchesSearchTerm(details?.plannedCore) ||
              cellMatchesSearchTerm(details?.plannedSupport)) {
            matchingDates.add(dateStr);
          }
        });
      });

      // If no matches found, return full range
      if (matchingDates.size === 0) {
        return dateRange;
      }

      // Show full range from first to last date the tail appears
      const matchingDatesArray = [...matchingDates].sort();
      const firstDate = matchingDatesArray[0];
      const lastDate = matchingDatesArray[matchingDatesArray.length - 1];
      const firstIdx = dateRange.indexOf(firstDate);
      const lastIdx = dateRange.indexOf(lastDate);

      if (firstIdx !== -1 && lastIdx !== -1) {
        return dateRange.slice(firstIdx, lastIdx + 1);
      }
    }

    // Default: show full date range
    return dateRange;
  }, [dateRange, filteredGridData, searchQuery, selectedBayCells, searchMode, showReplanModal, replanSelectedDates]);

  // =============================================================================
  // EXPIRED TRAININGS TRACKING (for future dates only)
  // =============================================================================

  // Compute first expiry date for each employee (used for opacity calculation)
  const employeeFirstExpiryDate = useMemo(() => {
    const firstExpiry = new Map<string, string>();
    
    if (gridData.length === 0) {
      return firstExpiry;
    }
    
    // Debug: Check if any cells have employeeTrainings data
    let cellsWithTrainings = 0;
    let totalCells = 0;
    
    // Iterate through all employees and their daily data
    gridData.forEach(row => {
      // Sort dates to find the earliest expiry date
      const sortedDates = [...row.dailyData.keys()].sort();
      
      for (const dateStr of sortedDates) {
        totalCells++;
        const cellData = row.dailyData.get(dateStr);
        if (cellData?.employeeTrainings && cellData.employeeTrainings.length > 0) {
          cellsWithTrainings++;
          if (!firstExpiry.has(row.empId)) {
            firstExpiry.set(row.empId, dateStr);
            break; // Found first expiry date for this employee
          }
        }
      }
    });
    
    return firstExpiry;
  }, [gridData]);

  // Compute detailed expired trainings map with expiry dates for each employee
  const employeeExpiredTrainingsDetail = useMemo(() => {
    const result = new Map<string, Map<string, string>>(); // empId -> (trainingName -> firstExpiryDate)
    
    if (gridData.length === 0) {
      return result;
    }
    
    // Track which trainings we've seen for each employee
    const seenTrainings = new Map<string, Set<string>>();
    
    gridData.forEach(row => {
      // Sort dates to track when each training first appears as expired
      const sortedDates = [...row.dailyData.keys()].sort();
      
      for (const dateStr of sortedDates) {
        const cellData = row.dailyData.get(dateStr);
        if (cellData?.employeeTrainings && cellData.employeeTrainings.length > 0) {
          const empId = row.empId;
          
          // Parse comma-separated trainings
          const trainings = cellData.employeeTrainings.split(',').map(t => t.trim()).filter(t => t);
          
          if (!result.has(empId)) {
            result.set(empId, new Map());
            seenTrainings.set(empId, new Set());
          }
          
          const empTrainings = result.get(empId)!;
          const empSeen = seenTrainings.get(empId)!;
          
          // For each training, record its expiry date if we haven't seen it before
          trainings.forEach(training => {
            if (!empSeen.has(training)) {
              empTrainings.set(training, dateStr);
              empSeen.add(training);
            }
          });
        }
      }
    });
    
    return result;
  }, [gridData]);

  // Helper function to get expired trainings tooltip text for an employee on a specific date
  const getExpiredTrainingsTooltip = useCallback((empId: string, date: string): string => {
    const empTrainings = employeeExpiredTrainingsDetail.get(empId);
    if (!empTrainings || empTrainings.size === 0) {
      return '';
    }
    
    // Get all trainings that have expired by this date
    const expiredByDate: Array<{ name: string; expiryDate: string }> = [];
    empTrainings.forEach((expiryDate, trainingName) => {
      if (expiryDate <= date) {
        expiredByDate.push({ name: trainingName, expiryDate });
      }
    });
    
    if (expiredByDate.length === 0) {
      return '';
    }
    
    // Sort by expiry date
    expiredByDate.sort((a, b) => a.expiryDate.localeCompare(b.expiryDate));
    
    // Format tooltip text
    const lines = expiredByDate.map((t, index) => {
      const dateObj = new Date(t.expiryDate);
      const day = String(dateObj.getDate()).padStart(2, '0');
      const month = String(dateObj.getMonth() + 1).padStart(2, '0');
      const formattedDate = `${day}/${month}`;
      
      // Shorten training names for compact display
      let shortName = t.name;
      if (t.name.includes(' - ')) {
        const firstPart = t.name.split(' - ')[0].trim();
        shortName = `${firstPart} Training`;
      }
      if (index === 0) {
        return `${shortName} expires on ${formattedDate}`;
      }
      return `${shortName} on ${formattedDate}`;
    });
    
    return lines.join('\n');
  }, [employeeExpiredTrainingsDetail]);

  // Helper function to calculate expired training overlay opacity for an employee on a specific date
  // Returns 0 for past/current dates, only shows for future dates
  const getExpiredTrainingOpacity = useCallback((empId: string, date: string): number => {
    // Only show expired training overlay for FUTURE dates
    if (date <= CURRENT_DATE) {
      return 0;
    }
    
    const firstExpiryDate = employeeFirstExpiryDate.get(empId);
    if (!firstExpiryDate || date < firstExpiryDate) {
      return 0;
    }
    
    // Calculate opacity based on days since expiry (gradual increase)
    const daysSinceExpiry = Math.floor(
      (new Date(date).getTime() - new Date(firstExpiryDate).getTime()) / (1000 * 60 * 60 * 24)
    );
    
    // Start at 0.15 opacity, increase by 0.08 every 3 days, max 0.45
    return Math.min(0.45, 0.15 + Math.floor(daysSinceExpiry / 3) * 0.08);
  }, [employeeFirstExpiryDate]);

  // When search results change, scroll to appropriate position
  // For key:/tail:/wildcard/license searches: scroll so current date (Apr 30) aligns with TTL column
  // For direct tail searches (searchMode === 'tail'): scroll to first date in compressed range
  // SKIP this scroll if there are selected Bay cells (drag selection active)
  useEffect(() => {
    // Skip auto-scroll if Bay cell selection is active - user selected via drag
    // The restore effect will handle scroll position preservation in that case
    if (selectedBayCells !== null) {
      return;
    }

    // Skip if resetting - let scrollToCurrentDate handle the scroll instead
    if (isResettingRef.current) {
      return;
    }

    if (searchQuery.trim() && filteredDateRange.length > 0) {
      const query = searchQuery.toLowerCase().trim();

      // For prefix searches (key:, tail:, team:, emp:), always scroll to CURRENT_DATE using dateRange
      const isPrefixSearch = query.startsWith('key:') || query.startsWith('tail:') || query.startsWith('team:') || query.startsWith('emp:');
      const isDirectTailSearch = searchMode === 'tail' && !isPrefixSearch;

      if (isDirectTailSearch) {
        // Direct tail search - scroll to start of compressed range
        console.log('[Scroll] Direct tail search - scrolling to start of range');
        requestAnimationFrame(() => {
          if (dateColumnsBodyRef.current) {
            dateColumnsBodyRef.current.scrollTo({ left: 0, behavior: 'instant' });
          }
          if (dateHeaderRef.current) {
            dateHeaderRef.current.scrollTo({ left: 0, behavior: 'instant' });
          }
          if (bayBodyRef.current) {
            bayBodyRef.current.scrollTo({ left: 0, behavior: 'instant' });
          }
          if (bayHeaderRef.current) {
            bayHeaderRef.current.scrollTo({ left: 0, behavior: 'instant' });
          }
        });
      } else {
        // For prefix searches (key:/tail:), wildcard, license, employee, team searches
        // Always scroll to CURRENT_DATE to align with TTL column
        console.log('[Scroll] Non-tail search - scrolling to current date:', CURRENT_DATE);
        scrollToCurrentDate(dateRange);
      }
    }
  }, [filteredDateRange, searchQuery, dateRange, selectedBayCells, searchMode]);

  // Restore Bay scroll position after filteredDateRange changes when Bay cell selection is active
  // When the grid filters, the DOM re-renders and browser resets scroll. Restore from preserved ref.
  // This must trigger on filteredDateRange to catch the actual DOM change, not just searchQuery
  useEffect(() => {
    if (selectedBayCells !== null && preserveBayScrollRef.current !== null) {
      const savedScroll = preserveBayScrollRef.current;

      // Restore scroll position after React re-renders complete
      const restoreBayScroll = () => {
        if (bayBodyRef.current && bayHeaderRef.current) {
          bayBodyRef.current.scrollLeft = savedScroll;
          bayHeaderRef.current.scrollLeft = savedScroll;
        }
        // Also sync the top grid to match
        if (dateColumnsBodyRef.current && dateHeaderRef.current) {
          dateColumnsBodyRef.current.scrollLeft = savedScroll;
          dateHeaderRef.current.scrollLeft = savedScroll;
        }
      };

      // Multiple attempts with increasing delays - the DOM re-render and smooth scroll
      // animation in the search effect can take time, so we need persistent restoration
      requestAnimationFrame(restoreBayScroll);
      setTimeout(restoreBayScroll, 0);
      setTimeout(restoreBayScroll, 16);
      setTimeout(restoreBayScroll, 50);
      setTimeout(restoreBayScroll, 100);
      setTimeout(restoreBayScroll, 150);
      setTimeout(restoreBayScroll, 200);
      setTimeout(restoreBayScroll, 300);
      setTimeout(restoreBayScroll, 400);
      setTimeout(restoreBayScroll, 500);

      // Clear the preserved scroll after restoration
      setTimeout(() => {
        preserveBayScrollRef.current = null;
      }, 600);
    }
  }, [filteredDateRange, selectedBayCells]);

  // Generate date options for dropdown - show FULL date range (Feb 1 - May 31)
  const dateOptions = useMemo(() => {
    if (dateRange.length === 0) return [];

    // Show ALL dates in the range (Feb 1 - May 31)
    return dateRange.map(d => ({
      value: d,
      label: formatDateForHeader(d),
      isPast: getDateZone(d, CURRENT_DATE) === 'past',
      isCurrent: d === CURRENT_DATE,
      isFuture: getDateZone(d, CURRENT_DATE) === 'future'
    }));
  }, [dateRange]);


  // Handle horizontal scroll sync between header and body + Bay Occupancy chart
  const handleHorizontalScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => {
    const scrollLeft = e.currentTarget.scrollLeft;
    // Sync Assignments & Roster header
    if (dateHeaderRef.current) {
      dateHeaderRef.current.scrollLeft = scrollLeft;
    }
    // CROSS-CHART SYNC: Also sync Bay Occupancy chart
    if (bayHeaderRef.current) {
      bayHeaderRef.current.scrollLeft = scrollLeft;
    }
    if (bayBodyRef.current) {
      bayBodyRef.current.scrollLeft = scrollLeft;
    }
  }, []);

  // Handle vertical scroll sync across all three body sections
  const handleVerticalScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => {
    const scrollTop = e.currentTarget.scrollTop;
    const target = e.currentTarget;

    // Sync all other scroll containers
    if (fixedColumnsBodyRef.current && fixedColumnsBodyRef.current !== target) {
      fixedColumnsBodyRef.current.scrollTop = scrollTop;
    }
    if (detailsColumnsBodyRef.current && detailsColumnsBodyRef.current !== target) {
      detailsColumnsBodyRef.current.scrollTop = scrollTop;
    }
    if (dateColumnsBodyRef.current && dateColumnsBodyRef.current !== target) {
      dateColumnsBodyRef.current.scrollTop = scrollTop;
    }
  }, []);

  // Combined scroll handler for the date columns body (both horizontal and vertical)
  const handleDateBodyScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => {
    handleHorizontalScroll(e);
    handleVerticalScroll(e);
  }, [handleHorizontalScroll, handleVerticalScroll]);

  // Bay Occupancy chart scroll handler - syncs header + fixed bay info column + Assignments & Roster chart
  const handleBayBodyScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => {
    const scrollLeft = e.currentTarget.scrollLeft;
    const scrollTop = e.currentTarget.scrollTop;
    // Sync Bay header (horizontal)
    if (bayHeaderRef.current) {
      bayHeaderRef.current.scrollLeft = scrollLeft;
    }
    // Sync fixed Bay Info column (vertical) - fixes scroll sync issue
    if (bayInfoColumnRef.current) {
      bayInfoColumnRef.current.scrollTop = scrollTop;
    }
    // CROSS-CHART SYNC: Also sync Assignments & Roster chart
    if (dateHeaderRef.current) {
      dateHeaderRef.current.scrollLeft = scrollLeft;
    }
    if (dateColumnsBodyRef.current) {
      dateColumnsBodyRef.current.scrollLeft = scrollLeft;
    }
  }, []);

  // =========================================================================
  // BAY CELL-LEVEL DRAG SELECTION HANDLERS
  // =========================================================================
  // Start drag selection on a bay cell
  const handleBayCellMouseDown = useCallback((bayNum: number, dateIdx: number, date: string) => {
    // Start drag selection
    setIsDraggingBayCells(true);
    setBayCellDragStart({ bayNum, dateIdx });

    // Initialize selection with the clicked cell
    setSelectedBayCells({ bayNum, startIdx: dateIdx, endIdx: dateIdx });
    setSelectedDate(date);

    // Clear previous tail allocation highlight
    setSelectedTailAllocation(null);
  }, []);

  // Handle mouse enter during drag on bay cell - extend selection within same row
  // Throttled to reduce sensitivity and prevent overly fast selection
  const handleBayCellMouseEnter = useCallback((bayNum: number, dateIdx: number) => {
    if (!isDraggingBayCells || !bayCellDragStart) return;

    // Only allow extending selection within the same bay row
    if (bayNum !== bayCellDragStart.bayNum) return;

    // Throttle updates to reduce drag sensitivity
    const now = Date.now();
    if (now - lastDragUpdateRef.current < DRAG_THROTTLE_MS) return;
    lastDragUpdateRef.current = now;

    // Calculate range of cells
    const startIdx = Math.min(bayCellDragStart.dateIdx, dateIdx);
    const endIdx = Math.max(bayCellDragStart.dateIdx, dateIdx);

    setSelectedBayCells({ bayNum, startIdx, endIdx });
  }, [isDraggingBayCells, bayCellDragStart]);

  // End drag selection - collect all tails from selected cells and filter grid
  const handleBayCellMouseUp = useCallback(() => {
    if (isDraggingBayCells && selectedBayCells) {
      // CRITICAL: Preserve Bay scroll position BEFORE triggering search filter
      // When search filters the grid, the DOM re-renders with fewer columns,
      // which causes the browser to reset scroll position. Save it now to restore later.
      if (bayBodyRef.current) {
        preserveBayScrollRef.current = bayBodyRef.current.scrollLeft;
      }

      // Collect all unique tails from the selected cells in this bay row
      const tailsInSelection = new Set<string>();

      // Helper to extract bay number from bay string
      const getBayNumber = (bayStr: string): number => {
        const match = bayStr.match(/bay\s*(\d+)/i);
        return match ? parseInt(match[1], 10) : 0;
      };

      bayOccupancyData.forEach(entry => {
        const entryBayNum = getBayNumber(entry.bay);
        if (entryBayNum === selectedBayCells.bayNum) {
          // Check if any of the entry's dates are within the selected range
          for (let i = selectedBayCells.startIdx; i <= selectedBayCells.endIdx; i++) {
            if (dateRange[i] && entry.dates.includes(dateRange[i]) && entry.tailNum) {
              tailsInSelection.add(entry.tailNum);
            }
          }
        }
      });

      // Build search query with all tails (comma-separated for multi-tail search)
      if (tailsInSelection.size > 0) {
        setSearchQuery(Array.from(tailsInSelection).join(','));
      }
      // NOTE: selectedBayCells is NOT cleared here - it persists to:
      // 1. Keep the yellow highlight visible
      // 2. Skip auto-scroll in the search useEffect
    }
    setIsDraggingBayCells(false);
    setBayCellDragStart(null);
  }, [isDraggingBayCells, selectedBayCells, bayOccupancyData, dateRange]);

  // Global mouseup to end drag even if mouse leaves the component
  useEffect(() => {
    const handleGlobalMouseUp = () => {
      if (isDraggingBayCells) {
        // CRITICAL: Preserve Bay scroll position BEFORE triggering search filter
        if (bayBodyRef.current) {
          preserveBayScrollRef.current = bayBodyRef.current.scrollLeft;
        }

        // End the drag - the selection is already set, just need to filter
        if (selectedBayCells) {
          const tailsInSelection = new Set<string>();
          const getBayNumber = (bayStr: string): number => {
            const match = bayStr.match(/bay\s*(\d+)/i);
            return match ? parseInt(match[1], 10) : 0;
          };

          bayOccupancyData.forEach(entry => {
            const entryBayNum = getBayNumber(entry.bay);
            if (entryBayNum === selectedBayCells.bayNum) {
              for (let i = selectedBayCells.startIdx; i <= selectedBayCells.endIdx; i++) {
                if (dateRange[i] && entry.dates.includes(dateRange[i]) && entry.tailNum) {
                  tailsInSelection.add(entry.tailNum);
                }
              }
            }
          });

          if (tailsInSelection.size > 0) {
            setSearchQuery(Array.from(tailsInSelection).join(','));
          }
          // NOTE: selectedBayCells persists to skip auto-scroll in search useEffect
        }
        setIsDraggingBayCells(false);
        setBayCellDragStart(null);
      }
    };

    window.addEventListener('mouseup', handleGlobalMouseUp);
    return () => window.removeEventListener('mouseup', handleGlobalMouseUp);
  }, [isDraggingBayCells, selectedBayCells, bayOccupancyData, dateRange]);

  // Helper to check if a cell is in the current drag selection
  const isCellInDragSelection = useCallback((bayNum: number, dateIdx: number): boolean => {
    if (!selectedBayCells) return false;
    return selectedBayCells.bayNum === bayNum &&
           dateIdx >= selectedBayCells.startIdx &&
           dateIdx <= selectedBayCells.endIdx;
  }, [selectedBayCells]);

  // Helper to check if a date is in the selected Bay cells range (for roster header highlighting)
  const isDateInBayCellSelection = useCallback((dateStr: string): boolean => {
    if (!selectedBayCells) return false;
    const dateIdx = dateRange.indexOf(dateStr);
    if (dateIdx === -1) return false;
    return dateIdx >= selectedBayCells.startIdx && dateIdx <= selectedBayCells.endIdx;
  }, [selectedBayCells, dateRange]);

  // Navigate dates with arrows
  const navigateDate = (direction: 'prev' | 'next') => {
    const currentIdx = dateRange.indexOf(selectedDate);
    if (currentIdx === -1) return;

    const newIdx = direction === 'prev' ? currentIdx - 1 : currentIdx + 1;
    if (newIdx >= 0 && newIdx < dateRange.length) {
      setSelectedDate(dateRange[newIdx]);
    }
  };

  // =========================================================================
  // Simple date column click handler - just sets selected date
  // =========================================================================
  const handleDateColumnClick = useCallback((dateStr: string, event: React.MouseEvent) => {
    event.stopPropagation();
    event.preventDefault();
    setSelectedDate(dateStr);
    setSelectedTailAllocation(null);
  }, []);

  // Load replacement candidates for an alert
  const loadReplacementCandidates = async (alert: AlertData) => {
    const alertKey = `${alert.empId}-${alert.date}`;

    // Skip if already loaded
    if (recommendationStates.has(alertKey) && recommendationStates.get(alertKey)!.candidates.length > 0) {
      return;
    }

    // Set loading state
    setRecommendationStates(prev => {
      const newMap = new Map(prev);
      newMap.set(alertKey, {
        alertKey,
        decision_status: 'unresolved',
        candidates: [],
        isLoading: true
      });
      return newMap;
    });

    // Build exclude list - employees already affected by alerts + already selected as replacements
    const excludeNames = [
      ...alerts.map(a => a.empName),
      ...Array.from(selectedReplacementEmpIds).map(id => {
        const row = gridData.find(r => r.empId === id);
        return row?.name || '';
      }).filter(Boolean)
    ];

    const candidates = await fetchReplacementCandidates(
      alert.tailNumber || '',
      alert.date,
      excludeNames,
      gridData
    );

    setRecommendationStates(prev => {
      const newMap = new Map(prev);
      newMap.set(alertKey, {
        alertKey,
        decision_status: 'unresolved',
        candidates,
        isLoading: false
      });
      return newMap;
    });
  };

  // Handle applying a fix
  const handleApplyFix = async (alert: AlertData, replacement: ReplacementCandidate) => {
    const alertKey = `${alert.empId}-${alert.date}`;

    // Mark as loading
    setRecommendationStates(prev => {
      const newMap = new Map(prev);
      const existing = newMap.get(alertKey);
      if (existing) {
        newMap.set(alertKey, { ...existing, isLoading: true });
      }
      return newMap;
    });

    const result = await applyAlertFix(alert, replacement);

    // Update state with result
    setRecommendationStates(prev => {
      const newMap = new Map(prev);
      const existing = newMap.get(alertKey);
      if (existing) {
        newMap.set(alertKey, {
          ...existing,
          decision_status: result.success ? 'assign_notify' : 'unresolved',
          selected_replacement: result.success ? {
            replacement_id: replacement.empId,
            replacement_name: replacement.empName
          } : undefined,
          isLoading: false,
          message: result.message,
          isCoreTakenFromAssignment: result.isCoreTakenFromAssignment
        });
      }
      return newMap;
    });

    // Mark replacement as used
    if (result.success) {
      setSelectedReplacementEmpIds(prev => new Set([...prev, replacement.empId]));

      // NOTE: cellOverrides removed - DB is source of truth
      // UI will update on page reload when modal is closed

      // =========================================================================
      // DB INSERT: Persist assignment to alert_replacements table
      // =========================================================================
      try {
        // Only use tail_num if it's a valid tail number (not an alert type like "No-Show")
        const validTailNum = alert.tailNumber && isTailNumber(alert.tailNumber)
          ? alert.tailNumber
          : null;

        const { error: insertError } = await supabase
          .from('alert_replacements')
          .insert({
            alert_id: alert.empId,
            alert_name: alert.empName,
            replacement_id: replacement.empId,
            replacement_name: replacement.empName,
            date: alert.date,
            tail_num: validTailNum,
            created_at: '2022-04-30'  // Fixed demo date per requirement
          });

        if (insertError) {
          console.error('Error inserting into alert_replacements:', insertError);
        } else {
          console.log('Successfully inserted into alert_replacements');
          // Note: Page reload moved to modal Close button per requirement
          // Data will be re-fetched when user closes the modal
        }
      } catch (err) {
        console.error('Exception inserting alert_replacement:', err);
      }
    }
  };

  // Handle no-fix for a single alert - WITH DB WRITE
  const handleNoFix = async (alert: AlertData) => {
    const alertKey = `${alert.empId}-${alert.date}`;

    // Mark as loading to prevent double submission
    setRecommendationStates(prev => {
      const newMap = new Map(prev);
      const existing = newMap.get(alertKey);
      if (existing) {
        newMap.set(alertKey, { ...existing, isLoading: true });
      } else {
        newMap.set(alertKey, {
          alertKey,
          decision_status: 'unresolved',
          candidates: [],
          isLoading: true
        });
      }
      return newMap;
    });

    // =========================================================================
    // DB INSERT: Persist no-fix decision to alert_replacements table
    // replacement_id and replacement_name are blank for no-fix
    // =========================================================================
    try {
      // Only use tail_num if it's a valid tail number (not an alert type like "No-Show")
      const validTailNum = alert.tailNumber && isTailNumber(alert.tailNumber)
        ? alert.tailNumber
        : null;

      const { error: insertError } = await supabase
        .from('alert_replacements')
        .insert({
          alert_id: alert.empId,
          alert_name: alert.empName,
          replacement_id: '',              // BLANK - no replacement selected
          replacement_name: '',            // BLANK - no replacement selected
          date: alert.date,
          tail_num: validTailNum,
          created_at: '2022-04-30'         // Fixed demo date per requirement
        });

      if (insertError) {
        console.error('Error inserting no-fix record:', insertError);
        // Update state with error, allow retry
        setRecommendationStates(prev => {
          const newMap = new Map(prev);
          newMap.set(alertKey, {
            alertKey,
            decision_status: 'unresolved',
            candidates: prev.get(alertKey)?.candidates || [],
            isLoading: false,
            message: 'Failed to save no-fix: ' + insertError.message
          });
          return newMap;
        });
      } else {
        console.log('Successfully inserted no-fix record for:', alert.empName);
        // Update state to no_fix (prevents double submission)
        setRecommendationStates(prev => {
          const newMap = new Map(prev);
          newMap.set(alertKey, {
            alertKey,
            decision_status: 'no_fix',
            candidates: prev.get(alertKey)?.candidates || [],
            isLoading: false,
            message: 'Marked as no-fix'
          });
          return newMap;
        });
        // Note: Page reload moved to modal Close button per requirement
        // Data will be re-fetched when user closes the modal
      }
    } catch (err) {
      console.error('Exception inserting no-fix:', err);
      // Update state with error
      setRecommendationStates(prev => {
        const newMap = new Map(prev);
        newMap.set(alertKey, {
          alertKey,
          decision_status: 'unresolved',
          candidates: prev.get(alertKey)?.candidates || [],
          isLoading: false,
          message: 'Error saving no-fix'
        });
        return newMap;
      });
    }
  };

  // Handle no-fix for all remaining alerts - WITH DB WRITE
  const handleNoFixAll = async () => {
    // Get all unresolved alerts
    const unresolvedAlerts = alerts.filter(alert => {
      const alertKey = `${alert.empId}-${alert.date}`;
      const existing = recommendationStates.get(alertKey);
      return !existing || existing.decision_status === 'unresolved';
    });

    if (unresolvedAlerts.length === 0) return;

    // Mark all as loading
    setRecommendationStates(prev => {
      const newMap = new Map(prev);
      unresolvedAlerts.forEach(alert => {
        const alertKey = `${alert.empId}-${alert.date}`;
        const existing = newMap.get(alertKey);
        newMap.set(alertKey, {
          alertKey,
          decision_status: 'unresolved',
          candidates: existing?.candidates || [],
          isLoading: true
        });
      });
      return newMap;
    });

    // =========================================================================
    // DB INSERT: Bulk insert no-fix decisions to alert_replacements table
    // =========================================================================
    try {
      const insertRecords = unresolvedAlerts.map(alert => {
        // Only use tail_num if it's a valid tail number (not an alert type like "No-Show")
        const validTailNum = alert.tailNumber && isTailNumber(alert.tailNumber)
          ? alert.tailNumber
          : null;
        return {
          alert_id: alert.empId,
          alert_name: alert.empName,
          replacement_id: '',              // BLANK - no replacement selected
          replacement_name: '',            // BLANK - no replacement selected
          date: alert.date,
          tail_num: validTailNum,
          created_at: '2022-04-30'         // Fixed demo date per requirement
        };
      });

      const { error: insertError } = await supabase
        .from('alert_replacements')
        .insert(insertRecords);

      if (insertError) {
        console.error('Error inserting no-fix records:', insertError);
        // Update states with error
        setRecommendationStates(prev => {
          const newMap = new Map(prev);
          unresolvedAlerts.forEach(alert => {
            const alertKey = `${alert.empId}-${alert.date}`;
            newMap.set(alertKey, {
              alertKey,
              decision_status: 'unresolved',
              candidates: prev.get(alertKey)?.candidates || [],
              isLoading: false,
              message: 'Failed to save no-fix'
            });
          });
          return newMap;
        });
      } else {
        console.log('Successfully inserted no-fix records for all unresolved alerts');
        // Update all states to no_fix
        setRecommendationStates(prev => {
          const newMap = new Map(prev);
          unresolvedAlerts.forEach(alert => {
            const alertKey = `${alert.empId}-${alert.date}`;
            newMap.set(alertKey, {
              alertKey,
              decision_status: 'no_fix',
              candidates: prev.get(alertKey)?.candidates || [],
              isLoading: false,
              message: 'Marked as no-fix'
            });
          });
          return newMap;
        });
        // Note: Page reload moved to modal Close button per requirement
        // Data will be re-fetched when user closes the modal
      }
    } catch (err) {
      console.error('Exception inserting no-fix records:', err);
      // Update states with error
      setRecommendationStates(prev => {
        const newMap = new Map(prev);
        unresolvedAlerts.forEach(alert => {
          const alertKey = `${alert.empId}-${alert.date}`;
          newMap.set(alertKey, {
            alertKey,
            decision_status: 'unresolved',
            candidates: prev.get(alertKey)?.candidates || [],
            isLoading: false,
            message: 'Error saving no-fix'
          });
        });
        return newMap;
      });
    }
  };

  // =========================================================================
  // AUTO-ASSIGN HANDLERS
  // =========================================================================

  /**
   * Handle Auto-Assign button click
   * Goal-seek algorithm:
   * 1. Get all available employees (planned_core = AV AND planned_support = AV) for the date
   * 2. Get allocations per tail from user input
   * 3. For engineers: prioritize assigning to tails where they have matching licenses
   * 4. Fill remaining slots with any available employees
   * 5. Track mismatches for legend display
   */
  const handleAutoAssign = async (
    capacityData: ReturnType<typeof computeCapacityOverview>,
    targetDate: string
  ) => {
    console.log('[AutoAssign] Starting auto-assign for date:', targetDate);
    console.log('[AutoAssign] Capacity data:', capacityData);
    console.log('[AutoAssign] Grid data rows:', gridData.length);

    // Validate capacityData
    if (!capacityData || !capacityData.assigned || !capacityData.assigned.byTail) {
      console.error('[AutoAssign] Invalid capacityData - missing assigned.byTail');
      console.error('[AutoAssign] capacityData:', JSON.stringify(capacityData, null, 2));
      return;
    }

    setIsAutoAssigning(true);
    setLicenseMismatches([]);

    try {
      // Step 1: Get all available employees for this date
      // Available = planned_core = 'AV' AND planned_support = 'AV' AND working shift (not in offRosterCodes)
      const availableEmployees: {
        empId: string;
        empName: string;
        role: 'cc' | 'engr' | 'tech';
        licenses: string[]; // map_keys from emp_lic
      }[] = [];

      // Filter gridData for employees who are available on this date
      let skippedNoData = 0;
      let skippedNotAvailable = 0;
      let skippedOffRoster = 0;

      for (const row of gridData) {
        const dateDetails = row.dateDetails.get(targetDate);
        const dailyData = row.dailyData.get(targetDate);

        if (!dateDetails || !dailyData) {
          skippedNoData++;
          continue;
        }

        // Check if available (both core and support are 'AV')
        const isAvailable = dateDetails.plannedCore === 'AV' && dateDetails.plannedSupport === 'AV';
        if (!isAvailable) {
          skippedNotAvailable++;
          continue;
        }

        // Check if working shift (not on leave/off)
        const rosterCode = dailyData.rosterCode || dailyData.displayValue;
        if (isOffRosterCode(rosterCode)) {
          skippedOffRoster++;
          continue;
        }

        // Determine role
        let role: 'cc' | 'engr' | 'tech';
        const title = row.role?.toUpperCase() || 'TECH';
        if (title === 'CC') {
          role = 'cc';
        } else if (title === 'ENGR' || title === 'ENGINEER') {
          role = 'engr';
        } else {
          role = 'tech';
        }

        availableEmployees.push({
          empId: row.empId,
          empName: row.name,
          role,
          licenses: [], // Will be populated for engineers
        });
      }

      console.log('[AutoAssign] Employee filtering results:');
      console.log('  - Skipped (no data for date):', skippedNoData);
      console.log('  - Skipped (not available - core/support not AV):', skippedNotAvailable);
      console.log('  - Skipped (off roster/leave):', skippedOffRoster);
      console.log('  - Available employees found:', availableEmployees.length);

      // Step 2: Fetch licenses for engineers
      const engineers = availableEmployees.filter(e => e.role === 'engr');
      if (engineers.length > 0) {
        const engineerIds = engineers.map(e => e.empId);
        const { data: licData, error: licError } = await supabase
          .from('emp_lic')
          .select('id, map_key, status')
          .in('id', engineerIds)
          .neq('status', 'Expired');

        if (!licError && licData) {
          // Group licenses by employee
          const licensesByEmp = new Map<string, string[]>();
          licData.forEach(lic => {
            const current = licensesByEmp.get(lic.id) || [];
            if (lic.map_key) current.push(lic.map_key);
            licensesByEmp.set(lic.id, current);
          });

          // Assign licenses to employees
          engineers.forEach(eng => {
            eng.licenses = licensesByEmp.get(eng.empId) || [];
          });
        }
      }

      // Step 3: Get tail requirements from visit_details (for license matching)
      const tails = capacityData.assigned.byTail.map(t => t.tailNumber);
      const tailMapKeys = new Map<string, string | null>();

      if (tails.length > 0) {
        const { data: visitData, error: visitError } = await supabase
          .from('visit_details')
          .select('tail_num, map_key')
          .in('tail_num', tails);

        if (!visitError && visitData) {
          visitData.forEach(v => {
            tailMapKeys.set(v.tail_num, v.map_key);
          });
        }
      }

      // Step 4: Build assignments using goal-seek algorithm
      const newAssignments = new Map<string, {
        tail: string;
        role: 'cc' | 'engr' | 'tech';
        hasLicenseMismatch: boolean;
        empName: string;
      }>();
      const newMismatches: typeof licenseMismatches = [];

      // Track assigned employees to avoid double-assignment
      const assignedEmpIds = new Set<string>();

      // Track remaining slots per tail per role
      const remainingSlots = new Map<string, { cc: number; engr: number; tech: number }>();
      console.log('[AutoAssign] Allocations from user input:');
      capacityData.assigned.byTail.forEach(item => {
        const allocCC = availableCapacityAllocations.get(`${item.tailNumber}-cc`) || 0;
        const allocEngr = availableCapacityAllocations.get(`${item.tailNumber}-engr`) || 0;
        const allocTech = availableCapacityAllocations.get(`${item.tailNumber}-tech`) || 0;
        console.log(`  - ${item.tailNumber}: CC=${allocCC}, ENGR=${allocEngr}, TECH=${allocTech}`);
        remainingSlots.set(item.tailNumber, { cc: allocCC, engr: allocEngr, tech: allocTech });
      });
      console.log('[AutoAssign] Total allocations map size:', availableCapacityAllocations.size);

      // Step 4a: First pass - assign engineers with matching licenses
      for (const tail of tails) {
        const slots = remainingSlots.get(tail);
        if (!slots || slots.engr === 0) continue;

        const requiredMapKey = tailMapKeys.get(tail);
        if (!requiredMapKey) continue;

        // Find engineers with matching licenses who aren't assigned yet
        const matchingEngineers = engineers.filter(eng =>
          !assignedEmpIds.has(eng.empId) &&
          eng.licenses.includes(requiredMapKey)
        );

        // Assign as many as needed
        const toAssign = Math.min(slots.engr, matchingEngineers.length);
        for (let i = 0; i < toAssign; i++) {
          const eng = matchingEngineers[i];
          newAssignments.set(eng.empId, {
            tail,
            role: 'engr',
            hasLicenseMismatch: false,
            empName: eng.empName,
          });
          assignedEmpIds.add(eng.empId);
          slots.engr--;
        }
      }

      // Step 4b: Second pass - fill remaining engineer slots (may have mismatches)
      for (const tail of tails) {
        const slots = remainingSlots.get(tail);
        if (!slots || slots.engr === 0) continue;

        const requiredMapKey = tailMapKeys.get(tail);

        // Find any unassigned engineers
        const unassignedEngineers = engineers.filter(eng => !assignedEmpIds.has(eng.empId));

        // Assign as many as needed
        const toAssign = Math.min(slots.engr, unassignedEngineers.length);
        for (let i = 0; i < toAssign; i++) {
          const eng = unassignedEngineers[i];
          const hasMatch = requiredMapKey && eng.licenses.includes(requiredMapKey);

          newAssignments.set(eng.empId, {
            tail,
            role: 'engr',
            hasLicenseMismatch: !hasMatch,
            empName: eng.empName,
          });
          assignedEmpIds.add(eng.empId);
          slots.engr--;

          if (!hasMatch) {
            newMismatches.push({
              empId: eng.empId,
              empName: eng.empName,
              tail,
              requiredMapKey,
              empLicenses: eng.licenses,
            });
          }
        }
      }

      // Step 4c: Assign CC
      const ccs = availableEmployees.filter(e => e.role === 'cc' && !assignedEmpIds.has(e.empId));
      for (const tail of tails) {
        const slots = remainingSlots.get(tail);
        if (!slots || slots.cc === 0) continue;

        const toAssign = Math.min(slots.cc, ccs.length);
        for (let i = 0; i < toAssign; i++) {
          const cc = ccs.shift()!;
          newAssignments.set(cc.empId, {
            tail,
            role: 'cc',
            hasLicenseMismatch: false,
            empName: cc.empName,
          });
          assignedEmpIds.add(cc.empId);
          slots.cc--;
        }
      }

      // Step 4d: Assign Technicians
      const techs = availableEmployees.filter(e => e.role === 'tech' && !assignedEmpIds.has(e.empId));
      for (const tail of tails) {
        const slots = remainingSlots.get(tail);
        if (!slots || slots.tech === 0) continue;

        const toAssign = Math.min(slots.tech, techs.length);
        for (let i = 0; i < toAssign; i++) {
          const tech = techs.shift()!;
          newAssignments.set(tech.empId, {
            tail,
            role: 'tech',
            hasLicenseMismatch: false,
            empName: tech.empName,
          });
          assignedEmpIds.add(tech.empId);
          slots.tech--;
        }
      }

      // Step 5: Update state
      console.log('[AutoAssign] Final assignments:');
      newAssignments.forEach((assignment, empId) => {
        console.log(`  - ${assignment.empName} (${empId}) -> ${assignment.tail} [${assignment.role}]${assignment.hasLicenseMismatch ? ' (LICENSE MISMATCH)' : ''}`);
      });

      setAutoAssignments(newAssignments);
      setLicenseMismatches(newMismatches);
      setHasAutoAssigned(true);
      setAutoAssignForDate(targetDate);

      console.log(`[AutoAssign] State updated: hasAutoAssigned=true, autoAssignForDate=${targetDate}`);
      console.log(`[AutoAssign] Assigned ${newAssignments.size} employees, ${newMismatches.length} with license mismatches`);

    } catch (err: unknown) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      const errorStack = err instanceof Error ? err.stack : 'No stack trace';
      console.error('[AutoAssign] Error:', errorMessage);
      console.error('[AutoAssign] Stack:', errorStack);
      console.error('[AutoAssign] Full error object:', err);
    } finally {
      setIsAutoAssigning(false);
    }
  };

  /**
   * Handle Commit button click
   * Saves auto-assignments to scenario_action_log with action = 'ADDED_TO_SUPPORT'
   */
  const handleCommitAutoAssignments = async (targetDate: string) => {
    if (autoAssignments.size === 0) return;

    try {
      // Get active scenario name
      const scenarioName = activeScenarioName || 'default';

      // Build records for scenario_action_log
      // Match the format used in ReplanModal for consistency
      const base = scenarioName.replace(/_latest$/, '');
      const latestScenarioName = `${base}_latest`;

      const records = Array.from(autoAssignments.entries()).map(([empId, assignment]) => ({
        created_at: new Date().toISOString(),
        scenario_name: latestScenarioName,
        tail_num: assignment.tail,
        id: empId,
        name: assignment.empName,
        action: 'ADDED_TO_SUPPORT',
        assignment_type: 'SUPPORT',
        isactive: 'active',
        assignment_date: targetDate,
      }));

      console.log('[Commit] Inserting records:', JSON.stringify(records, null, 2));

      // Insert into scenario_action_log
      const { error } = await supabase
        .from('scenario_action_log')
        .insert(records);

      if (error) {
        console.error('[Commit] Error inserting records:', error);
        console.error('[Commit] Error code:', error.code);
        console.error('[Commit] Error message:', error.message);
        console.error('[Commit] Error details:', error.details);
        console.error('[Commit] Error hint:', error.hint);
        alert(`Failed to commit auto-assignments: ${error.message || 'Unknown error'}`);
        return;
      }

      console.log(`[Commit] Successfully committed ${records.length} auto-assignments`);

      // Clear auto-assign state after successful commit
      setAutoAssignments(new Map());
      setHasAutoAssigned(false);
      setAutoAssignForDate('');
      setAvailableCapacityAllocations(new Map());

      // Refresh grid data to show committed assignments
      // Trigger a re-fetch by updating the scenario load flag
      if (activeScenario) {
        const result = await loadScenarioData(activeScenario, CURRENT_DATE);
        if (result) {
          setGridData(result.gridData);
        }
      }

      alert(`Successfully committed ${records.length} auto-assignments!`);

    } catch (err) {
      console.error('[Commit] Exception:', err);
      alert('An error occurred while committing. Please try again.');
    }
  };

  // Create a Set of empId-date keys that have alerts for quick lookup
  const alertCellKeys = useMemo(() => {
    const keys = new Set<string>();
    alerts.forEach(alert => {
      keys.add(`${alert.empId}-${alert.date}`);
    });
    return keys;
  }, [alerts]);

  // Render cell using explicit color rules (no regex)
  // hasAlert parameter indicates if this cell belongs to an employee with an alert on this date
  // searchTerm is used to highlight matching cells in yellow
  // dateStr is used to determine if this is a future date (for lighter green styling)
  // empId is used to check for auto-assignments and show glass pills
  const renderCell = (displayValue: string | undefined, dateStr: string, searchTerm?: string, hasAlert?: boolean, empId?: string) => {
    // Check if this employee has an auto-assignment for this date
    const autoAssignment = empId && autoAssignForDate === dateStr ? autoAssignments.get(empId) : null;

    // If auto-assigned, show the tail as a glass pill
    if (autoAssignment) {
      const hasLicenseMismatch = autoAssignment.hasLicenseMismatch;
      return (
        <div
          className={`
            text-xs px-2 py-0.5 rounded-full truncate max-w-full font-semibold
            backdrop-blur-sm border
            ${hasLicenseMismatch
              ? 'bg-amber-200/80 text-amber-900 border-amber-400 ring-1 ring-amber-500'
              : 'bg-blue-200/80 text-blue-900 border-blue-400 ring-1 ring-blue-500'
            }
          `}
          title={`Auto-assigned to ${autoAssignment.tail}${hasLicenseMismatch ? ' (License Mismatch!)' : ''}`}
        >
          {autoAssignment.tail}
        </div>
      );
    }

    if (!displayValue || displayValue === '-') {
      return <span className="text-gray-300">-</span>;
    }

    // Check for NO SHOW - special red styling (red fill, white text)
    // Match "NO SHOW", "No-Show", or any cell containing these values
    const upperValue = displayValue.toUpperCase();
    const isNoShow = upperValue === 'NO SHOW' || upperValue === 'NO-SHOW' ||
                     upperValue.includes('NO-SHOW') || upperValue.includes('NO SHOW');
    if (isNoShow || hasAlert) {
      return (
        <div
          className={`${NO_SHOW_COLORS.bg} ${NO_SHOW_COLORS.text} text-xs px-1.5 py-0.5 rounded truncate max-w-full`}
          title={displayValue}
        >
          {displayValue}
        </div>
      );
    }

    // For search, highlight matching cells in yellow
    // Check direct match or concatenated match (e.g., "9H-SXK/ 9H-SXI/ A6-EYM")
    if (searchTerm) {
      const cellUpper = displayValue.toUpperCase();
      const searchUpper = searchTerm.toUpperCase();
      const directMatch = cellUpper.includes(searchUpper);
      const parts = displayValue.split(/[\/,]/).map(p => p.trim().toUpperCase());
      const partMatch = parts.some(part => part.includes(searchUpper));

      if (directMatch || partMatch) {
        return (
          <div
            className="bg-yellow-400 text-gray-900 font-bold text-xs px-1.5 py-0.5 rounded truncate max-w-full ring-2 ring-yellow-600"
            title={displayValue}
          >
            {displayValue}
          </div>
        );
      }
    }

    // Determine if this is a future date relative to reference date (CURRENT_DATE = 2022-04-30)
    const isFutureDate = dateStr > CURRENT_DATE;
    
    // Check if this is a tail number
    const isTail = isTailNumber(displayValue);
    
    // Check if this is a simulated tail (contains '--')
    const isSimulatedTail = isTail && displayValue.includes('--');

    // Apply conditional styling for tails based on date and simulation status
    let colors;
    if (isTail) {
      if (isSimulatedTail) {
        // Simulated tails (with '--') always show in grey
        colors = CELL_COLORS.TAIL_SIMULATED;
      } else if (isFutureDate) {
        // Future tails show in lighter green
        colors = CELL_COLORS.TAIL_FUTURE;
      } else {
        // Past/current tails show in dark green (existing behavior)
        colors = CELL_COLORS.TAIL;
      }
    } else {
      // Non-tail values use standard roster code colors
      colors = getCellColors(displayValue);
    }

    return (
      <div
        className={`${colors.bg} ${colors.text} text-xs px-1.5 py-0.5 rounded truncate max-w-full`}
        title={displayValue}
      >
        {displayValue}
      </div>
    );
  };

  // Open alerts modal and load recommendations
  const openAlertDetails = () => {
    setShowAlertDetails(true);
    setAlertDetailsTab('summary');
    // Pre-load candidates for all alerts
    alerts.forEach(alert => loadReplacementCandidates(alert));
  };

  // Count resolved alerts (assign_notify or no_fix) - MUST be before early returns (React hooks rule)
  const resolvedAlertCount = useMemo(() => {
    let count = 0;
    alerts.forEach(alert => {
      const alertKey = `${alert.empId}-${alert.date}`;
      const state = recommendationStates.get(alertKey);
      if (state?.decision_status === 'assign_notify' || state?.decision_status === 'no_fix') {
        count++;
      }
    });
    return count;
  }, [alerts, recommendationStates]);

  // Count assign_notify vs no_fix - MUST be before early returns (React hooks rule)
  const fixedCount = useMemo(() => {
    let count = 0;
    alerts.forEach(alert => {
      const alertKey = `${alert.empId}-${alert.date}`;
      const state = recommendationStates.get(alertKey);
      if (state?.decision_status === 'assign_notify') {
        count++;
      }
    });
    return count;
  }, [alerts, recommendationStates]);

  if (isLoading || isLoadingScenario) {
    return (
      <div className="flex flex-col items-center justify-center h-96 gap-4">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600"></div>
        {isLoadingScenario && (
          <p className="text-slate-600 font-medium">
            Loading scenario data...
          </p>
        )}
      </div>
    );
  }

  if (error) {
    return (
      <div className="bg-red-50 border-2 border-red-300 rounded-xl p-6 text-center">
        <p className="text-red-700 font-medium">{error}</p>
        <button
          onClick={loadData}
          className="mt-4 px-4 py-2 bg-red-600 text-white rounded-lg hover:bg-red-700"
        >
          Retry
        </button>
      </div>
    );
  }

  // Format selected date for display in KPI card (e.g., 30-04-2022)
  const formattedSelectedDate = (() => {
    const d = new Date(selectedDate);
    const day = d.getDate().toString().padStart(2, '0');
    const month = (d.getMonth() + 1).toString().padStart(2, '0');
    const year = d.getFullYear();
    return `${day}-${month}-${year}`;
  })();

  // Alert counts - total from extracted alerts
  const totalAlerts = alerts.length;
  const noShowCount = alerts.filter(a => a.alertType === 'no-show').length;
  const leaveCount = alerts.filter(a => a.alertType === 'leave').length;

  // Remaining open alerts
  const openAlertCount = totalAlerts - resolvedAlertCount;
  const allAlertsResolved = totalAlerts > 0 && openAlertCount === 0;

  const noFixCount = resolvedAlertCount - fixedCount;

  return (
    <div className="flex gap-4">
      {/* Main Content Area - shrinks when Replan panel is open */}
      <div className={`space-y-6 transition-all duration-300 ${showReplanModal ? 'flex-1 min-w-0' : 'w-full'}`}>
      {/* ================================================================== */}
      {/* UTILIZATION KPI CARDS */}
      {/* ================================================================== */}
      <div className="grid grid-cols-2 gap-6">
        {/* Week-to-Date Utilization */}
        <div className="bg-white border-2 border-gray-200 rounded-xl p-6 shadow-soft">
          <div className="flex items-center justify-between mb-4">
            <div className="flex-1">
              <h3 className="text-lg font-semibold text-slate-700">Week-to-Date Utilization</h3>
              <div className="mt-2 w-full bg-gray-200 rounded-full h-2.5">
                <div
                  className="bg-blue-500 h-2.5 rounded-full transition-all duration-500"
                  style={{ width: `${Math.min(weeklyUtilization, 100)}%` }}
                ></div>
              </div>
            </div>
            <div className="text-4xl font-bold text-blue-600 ml-4">{weeklyUtilization}%</div>
          </div>
          {/* Breakup by role */}
          <div className="border-t border-gray-200 pt-4 mt-2">
            <div className="text-xs font-semibold text-slate-500 uppercase mb-3">Breakup by Role</div>
            <div className="flex gap-6">
              {/* Engineers */}
              <div className="flex-1">
                <div className="flex items-center justify-between mb-1">
                  <span className="text-xs font-medium text-slate-600">Engineers</span>
                  <span className="text-sm font-bold text-purple-600">{weeklyEngineerUtilization}%</span>
                </div>
                <div className="w-full bg-gray-200 rounded-full h-3">
                  <div
                    className="bg-purple-500 h-3 rounded-full transition-all duration-500"
                    style={{ width: `${Math.min(weeklyEngineerUtilization, 100)}%` }}
                  ></div>
                </div>
              </div>
              {/* Technicians */}
              <div className="flex-1">
                <div className="flex items-center justify-between mb-1">
                  <span className="text-xs font-medium text-slate-600">Technicians</span>
                  <span className="text-sm font-bold text-cyan-600">{weeklyTechnicianUtilization}%</span>
                </div>
                <div className="w-full bg-gray-200 rounded-full h-3">
                  <div
                    className="bg-cyan-500 h-3 rounded-full transition-all duration-500"
                    style={{ width: `${Math.min(weeklyTechnicianUtilization, 100)}%` }}
                  ></div>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Today's Utilization */}
        <div className="bg-white border-2 border-gray-200 rounded-xl p-6 shadow-soft">
          <div className="flex items-center justify-between mb-4">
            <div className="flex-1">
              <h3 className="text-lg font-semibold text-slate-700">Daily Utilization</h3>
              <p className="text-sm text-slate-500">{formattedSelectedDate}</p>
              <div className="mt-2 w-full bg-gray-200 rounded-full h-2.5">
                <div
                  className="bg-emerald-500 h-2.5 rounded-full transition-all duration-500"
                  style={{ width: `${Math.min(dailyUtilization, 100)}%` }}
                ></div>
              </div>
            </div>
            <div className="text-4xl font-bold text-emerald-600 ml-4">{dailyUtilization}%</div>
          </div>
          {/* Breakup by role */}
          <div className="border-t border-gray-200 pt-4 mt-2">
            <div className="text-xs font-semibold text-slate-500 uppercase mb-3">Breakup by Role</div>
            <div className="flex gap-6">
              {/* Engineers */}
              <div className="flex-1">
                <div className="flex items-center justify-between mb-1">
                  <span className="text-xs font-medium text-slate-600">Engineers</span>
                  <span className="text-sm font-bold text-purple-600">{engineerUtilization}%</span>
                </div>
                <div className="w-full bg-gray-200 rounded-full h-3">
                  <div
                    className="bg-purple-500 h-3 rounded-full transition-all duration-500"
                    style={{ width: `${Math.min(engineerUtilization, 100)}%` }}
                  ></div>
                </div>
              </div>
              {/* Technicians */}
              <div className="flex-1">
                <div className="flex items-center justify-between mb-1">
                  <span className="text-xs font-medium text-slate-600">Technicians</span>
                  <span className="text-sm font-bold text-cyan-600">{technicianUtilization}%</span>
                </div>
                <div className="w-full bg-gray-200 rounded-full h-3">
                  <div
                    className="bg-cyan-500 h-3 rounded-full transition-all duration-500"
                    style={{ width: `${Math.min(technicianUtilization, 100)}%` }}
                  ></div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* ================================================================== */}
      {/* TOP PANE: Assignments & Roster Plan */}
      {/* ================================================================== */}
      <div className="bg-white border-2 border-gray-800 rounded-lg shadow-lg overflow-hidden">
        {/* Header with Title, KPIs, and Date Selector */}
        <div className="bg-gradient-to-r from-slate-100 to-slate-50 border-b-2 border-gray-800 p-4">
          <div className="flex items-center justify-between">
            {/* Title with Settings Icon */}
            <div className="flex items-center gap-3">
              <h2 className="text-xl font-bold text-slate-800">
                Assignments & Roster Plan
              </h2>
              {/* Active Scenario Badge */}
            </div>

            {/* Date Selector */}
            <div className="flex items-center gap-6">
              <div className="flex items-center gap-2">
                {/* Active Scenario Badge - Shows scenario name from DB */}
                <span className={`text-sm font-semibold px-3 py-1.5 rounded-full border ${
                  activeScenarioName || activeScenario
                    ? 'text-emerald-700 bg-emerald-100 border-emerald-300'
                    : 'text-slate-600 bg-slate-100 border-slate-300'
                }`}>
                  {activeScenarioName
                    ? `Active Scenario: ${activeScenarioName}`
                    : activeScenario
                      ? `Active Scenario: ${savedScenarios.find(s => s.id === activeScenario)?.scenario_name || activeScenario}`
                      : 'No Scenario Selected'
                  }
                </span>
                {/* Settings Icon */}
                  <div className="relative">
                    <button
                      className="p-2 hover:bg-slate-200 rounded-full transition-colors"
                      onClick={() => setShowSettingsPopup(true)}
                      title="Active Scenario Settings"
                    >
                      <Settings className="w-5 h-5 text-slate-600" />
                    </button>
                    {/* SETTINGS POPUP - Active Scenario */}
                    {showSettingsPopup && (
                      <div className="absolute right-0 mt-3 z-50">
                        <div className="w-[420px] rounded-2xl bg-white shadow-xl border border-gray-200 overflow-hidden">
                        {/* Top Accent */}
                        <div className="h-1 bg-gradient-to-r from-emerald-400 to-blue-500" />

                          {/* Header */}
                          <div className="px-6 pt-6 pb-3">
                            <div className="flex items-center justify-between">
                              <h2 className="text-2xl font-bold text-teal-700">
                                Active Scenario
                              </h2>
                              <button
                                onClick={() => setShowSettingsPopup(false)}
                                className="text-gray-400 hover:text-gray-600"
                              >
                                <X size={20} />
                              </button>
                            </div>
                            <p className="text-sm text-gray-500 mt-1">
                              Configure and manage your active planning scenario
                            </p>
                          </div>

                          {/* Content */}
                          <div className="px-6 pb-6">
                            <label className="block text-sm font-semibold text-gray-700 mb-2">
                              Current Active Scenario
                            </label>

                            <div className="relative mb-6">
                              <select
                                value={activeScenario}
                                onChange={(e) => setActiveScenario(e.target.value)}
                                className="w-full h-11 px-4 pr-10 rounded-xl border border-gray-300 bg-white text-sm font-medium focus:outline-none focus:ring-2 focus:ring-teal-500"
                              >
                                <option value="" disabled>
                                  -- Select a scenario --
                                </option>
                                {savedScenarios.map((scenario) => (
                                  <option key={scenario.id} value={scenario.id}>
                                    {scenario.source === 'ai' ? '🤖 ' : ''}{scenario.scenario_name} {scenario.status === 'completed' ? '✓' : scenario.status === 'failed' ? '✗' : scenario.status === 'draft' ? '📝' : scenario.status === 'legacy' ? '📋' : ''}
                                  </option>
                                ))}
                              </select>
                            </div>

                            {/* Set Active Button */}
                            <div className="flex justify-center">
                              <button
                                onClick={async () => {
                                  if (!activeScenario) return;

                                  // Find the scenario to get its name
                                  const scenario = savedScenarios.find(s => s.id === activeScenario);
                                  if (!scenario) return;

                                  setIsLoadingScenario(true);
                                  try {
                                    // 1. Deactivate all existing active scenarios in DB
                                    await supabase
                                      .from('scenario_active_state')
                                      .update({ isactive: false, updated_at: new Date().toISOString() })
                                      .eq('isactive', true);

                                    // 2. Activate the selected scenario in DB (upsert)
                                    const { error } = await supabase
                                      .from('scenario_active_state')
                                      .upsert({
                                        scenario_name: scenario.scenario_name,
                                        isactive: true,
                                        updated_at: new Date().toISOString(),
                                      }, { onConflict: 'scenario_name' });

                                    if (error) {
                                      console.error('Error setting active scenario:', error);
                                      alert('Failed to set active scenario');
                                      setIsLoadingScenario(false);
                                      return;
                                    }

                                    console.log('[Scenario] Set active in DB:', scenario.scenario_name);

                                    // 3. Reload the page to reflect the new active scenario
                                    // Set hash to preserve current tab (Workforce Planning = daily-planning)
                                    window.location.hash = 'daily-planning';
                                    window.location.reload();
                                  } catch (err) {
                                    console.error('Error setting active scenario:', err);
                                    alert('Failed to set active scenario');
                                    setIsLoadingScenario(false);
                                  }
                                }}
                                disabled={!activeScenario || isLoadingScenario}
                                className={`flex items-center gap-2 px-6 py-3 rounded-full font-semibold shadow-md transition ${activeScenario && !isLoadingScenario
                                    ? 'bg-teal-500 hover:bg-teal-600 text-white cursor-pointer'
                                    : 'bg-gray-300 text-gray-500 cursor-not-allowed'
                                  }`}
                              >
                                {isLoadingScenario ? (
                                  <>
                                    <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                                    Loading...
                                  </>
                                ) : (
                                  <>
                                    <Play className="w-4 h-4" />
                                    Set Active
                                  </>
                                )}
                              </button>
                            </div>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
              </div>

              {/* REPLAN BUTTON - Simple button that opens side panel */}
              <button
                onClick={() => {
                  console.log('[WorkforcePlanning] Replan button clicked, setting showReplanModal to true');
                  setShowReplanModal(true);
                }}
                className="flex items-center gap-2 bg-teal-500 text-white hover:bg-teal-600 rounded-lg px-4 py-2 font-semibold text-sm transition-colors shadow-md"
              >
                <RotateCcw className="w-4 h-4" />
                <span>Replan</span>
              </button>

              {/* Date Navigation */}
              <div className="flex items-center gap-2 bg-white rounded-lg px-2 py-1 shadow-sm border border-slate-200">
                <button
                  onClick={() => navigateDate('prev')}
                  className="p-1 hover:bg-slate-100 rounded transition-colors"
                  disabled={dateRange.indexOf(selectedDate) === 0}
                >
                  <ChevronLeft size={20} className="text-slate-600" />
                </button>

                <div className="relative">
                  <select
                    value={selectedDate}
                    onChange={(e) => setSelectedDate(e.target.value)}
                    className="appearance-none px-4 py-2 pr-8 border-0 font-semibold text-slate-700 bg-transparent cursor-pointer focus:outline-none focus:ring-2 focus:ring-blue-400 rounded"
                  >
                    {dateOptions.map(opt => (
                      <option
                        key={opt.value}
                        value={opt.value}
                        className={opt.isCurrent ? 'font-bold' : ''}
                      >
                        {opt.label} {opt.isCurrent ? '(Today)' : ''}
                      </option>
                    ))}
                  </select>
                  <ChevronDown className="absolute right-1 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400 pointer-events-none" />
                </div>

                <button
                  onClick={() => navigateDate('next')}
                  className="p-1 hover:bg-slate-100 rounded transition-colors"
                  disabled={dateRange.indexOf(selectedDate) === dateRange.length - 1}
                >
                  <ChevronRight size={20} className="text-slate-600" />
                </button>
              </div>
            </div>
          </div>

          {/* ================================================================== */}
          {/* ALERTS PANEL */}
          {/* Three states based on date and alert count: */}
          {/* 1. Future date (> Today): Grey disabled ribbon, no button */}
          {/* 2. Past/Current date with alerts: Orange/Blue ribbon with View Details button */}
          {/* 3. Past/Current date with NO alerts: Blue "No alerts" ribbon, no button */}
          {/* ================================================================== */}
          {isFutureDateSelected ? (
            /* Future dates - disabled/greyed-out ribbon, no alerts functionality */
            <div className="mt-4 rounded-lg p-3 flex items-center justify-between border-2 bg-gray-100 border-gray-300 opacity-60 cursor-not-allowed">
              <div className="flex items-center gap-3">
                <AlertTriangle className="text-gray-400" size={24} />
                <span className="font-semibold text-gray-500">
                  {formatDateForHeader(selectedDate)}: Alerts not available for future dates
                </span>
              </div>
              {/* No View Details button for future dates */}
            </div>
          ) : alerts.length > 0 ? (
            /* Past/Current date WITH alerts - show active alert ribbon with View Details */
            <div className={`mt-4 rounded-lg p-3 flex items-center justify-between border-2 ${
              allAlertsResolved
                ? 'bg-blue-50 border-blue-300'
                : 'bg-orange-50 border-orange-300'
            }`}>
              <div className="flex items-center gap-3">
                {allAlertsResolved ? (
                  <CheckCircle2 className="text-blue-500" size={24} />
                ) : (
                  <AlertTriangle className="text-orange-500" size={24} />
                )}
                <span className={`font-semibold ${allAlertsResolved ? 'text-blue-800' : 'text-orange-800'}`}>
                  {allAlertsResolved ? (
                    <>{formatDateForHeader(selectedDate)}: All {totalAlerts} alerts resolved ({fixedCount} fixed, {noFixCount} no-fix)</>
                  ) : (
                    <>{formatDateForHeader(selectedDate)} Alerts: {openAlertCount} open ({noShowCount} no-show, {leaveCount} leave)</>
                  )}
                </span>
              </div>
              <button
                onClick={openAlertDetails}
                className={`px-4 py-2 text-white font-semibold rounded-lg transition-colors ${
                  allAlertsResolved
                    ? 'bg-blue-500 hover:bg-blue-600'
                    : 'bg-orange-500 hover:bg-orange-600'
                }`}
              >
                View Details
              </button>
            </div>
          ) : (
            /* Past/Current date with ZERO alerts - blue "No alerts" ribbon, non-clickable */
            <div className="mt-4 rounded-lg p-3 flex items-center border-2 bg-blue-50 border-blue-300">
              <div className="flex items-center gap-3">
                <CheckCircle2 className="text-blue-500" size={24} />
                <span className="font-semibold text-blue-800">
                  {formatDateForHeader(selectedDate)} – No alerts
                </span>
              </div>
              {/* No View Details button when there are no alerts */}
            </div>
          )}

          {/* ================================================================== */}
          {/* SEARCH BAR */}
          {/* ================================================================== */}
          <div className="mt-4 relative">
            <div className="flex items-center gap-2">
              <div className="flex-1 flex items-center gap-2 bg-white border-2 border-gray-300 rounded-lg px-3 py-2 focus-within:border-blue-500 focus-within:ring-2 focus-within:ring-blue-200">
                <Search size={20} className="text-gray-400" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search by name, team, tail, key:map_key, tail:tail_num, or 'alerts'/'no-show'..."
                  className="flex-1 outline-none text-sm"
                />
                {searchQuery && (
                  <button
                    onClick={() => {
                      isResettingRef.current = true;  // Flag to skip search scroll effect
                      setSearchQuery('');
                      setLicenseFilteredEmpIds(new Set());
                      setTailLicenseDetails(null);
                      setSearchMode(null);
                      setSelectedBayCells(null);  // Clear Bay cell drag selection
                      setReplanSelectedDates([]);  // Clear replan date filter
                      setSelectedTailAllocation(null);  // Clear bay occupancy tail highlight
                      setSelectedDate(CURRENT_DATE);  // Reset to current date
                      setShowReplanModal(false);  // Close Replan modal if open
                      scrollToCurrentDate(dateRange);  // Scroll to align with TTL Login column
                    }}
                    className="p-1 hover:bg-gray-100 rounded"
                  >
                    <X size={16} className="text-gray-500" />
                  </button>
                )}
              </div>

              {/* Map Key Autocomplete Dropdown (key: prefix) */}
              {showMapKeyDropdown && (
                <div className="absolute left-0 top-full mt-1 w-full max-w-xl bg-white border-2 border-blue-300 rounded-lg shadow-lg z-50 max-h-80 overflow-y-auto overflow-x-hidden">
                  <div className="px-3 py-2 bg-blue-50 border-b border-blue-200 text-xs text-blue-700 font-medium sticky top-0">
                    {allMapKeys.length === 0 ? (
                      'Loading map keys...'
                    ) : filteredMapKeys.length === 0 ? (
                      `No map keys found matching "${mapKeyFilter}"`
                    ) : (
                      <>{filteredMapKeys.length} map keys found {mapKeyFilter && `matching "${mapKeyFilter}"`}</>
                    )}
                  </div>
                  {filteredMapKeys.map((mapKey, idx) => (
                    <button
                      key={mapKey}
                      onClick={() => handleMapKeySelect(mapKey)}
                      className={`w-full px-3 py-2 text-left text-sm hover:bg-blue-50 transition-colors flex items-center gap-2 ${
                        idx % 2 === 0 ? 'bg-white' : 'bg-gray-50'
                      }`}
                    >
                      <span className="font-mono text-blue-600">{mapKey}</span>
                    </button>
                  ))}
                </div>
              )}

              {/* Tail License Autocomplete Dropdown (tail: prefix) */}
              {showTailDropdown && (
                <div className="absolute left-0 top-full mt-1 w-full max-w-2xl bg-white border-2 border-green-300 rounded-lg shadow-lg z-50 max-h-80 overflow-y-auto overflow-x-hidden">
                  <div className="px-3 py-2 bg-green-50 border-b border-green-200 text-xs text-green-700 font-medium sticky top-0">
                    {allVisitTails.length === 0 ? (
                      'Loading tails...'
                    ) : filteredTails.length === 0 ? (
                      `No tails found matching "${tailFilter}"`
                    ) : (
                      <>{filteredTails.length} tails found {tailFilter && `matching "${tailFilter}"`} - Select to find licensed employees</>
                    )}
                  </div>
                  {filteredTails.map((tail, idx) => (
                    <button
                      key={tail.tailNum}
                      onClick={() => handleTailSelect(tail)}
                      className={`w-full px-3 py-2 text-left text-sm hover:bg-green-50 transition-colors ${
                        idx % 2 === 0 ? 'bg-white' : 'bg-gray-50'
                      }`}
                    >
                      <div className="flex items-center gap-4">
                        <span className="font-mono font-semibold text-green-600 w-20">{tail.tailNum}</span>
                        <span className="text-gray-600 text-xs">
                          <span className="text-gray-400">Aircraft:</span> <span className="font-medium">{tail.aircraft || '-'}</span>
                        </span>
                        <span className="text-gray-600 text-xs">
                          <span className="text-gray-400">Engine:</span> <span className="font-medium">{tail.engine || '-'}</span>
                        </span>
                        <span className="text-gray-600 text-xs">
                          <span className="text-gray-400">Lic:</span> <span className="font-medium">{tail.lic || '-'}</span>
                        </span>
                      </div>
                    </button>
                  ))}
                </div>
              )}
              {/* Modern Reset Button - only show when search is active */}
              {searchQuery && (
                <button
                  onClick={() => {
                    isResettingRef.current = true;  // Flag to skip search scroll effect
                    setSearchQuery('');
                    setLicenseFilteredEmpIds(new Set());
                    setTailLicenseDetails(null);
                    setSearchMode(null);
                    setSelectedBayCells(null);  // Clear Bay cell drag selection
                    setReplanSelectedDates([]);  // Clear replan date filter
                    setSelectedTailAllocation(null);  // Clear bay occupancy tail highlight
                    setSelectedDate(CURRENT_DATE);  // Reset to current date
                    setShowReplanModal(false);  // Close Replan modal if open
                    scrollToCurrentDate(dateRange);  // Scroll to align with TTL Login column
                  }}
                  className="flex items-center gap-2 px-4 py-2.5 bg-gradient-to-r from-slate-600 to-slate-700 text-white font-medium rounded-lg hover:from-slate-700 hover:to-slate-800 transition-all shadow-md hover:shadow-lg active:scale-95"
                  title="Reset search and restore original view"
                >
                  <RotateCcw size={16} className="animate-spin-slow" />
                  <span>Reset</span>
                </button>
              )}
            </div>
            {searchMode && (
              <div className="absolute left-0 top-full mt-5 text-sm text-gray-600 flex items-center gap-2">
                {searchMode === 'tail' && (
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="px-2 py-0.5 bg-blue-100 text-blue-700 rounded-full font-medium">
                      {filteredGridData.length} employees
                    </span>
                    {tailLicenseDetails && (
                      <>
                        {tailLicenseDetails.tailNum && (
                          <span>for tail <span className="font-semibold text-blue-600">{tailLicenseDetails.tailNum}</span></span>
                        )}
                        {tailLicenseDetails.airline && (
                          <>
                            <span className="text-gray-400">•</span>
                            <span>Airline: <span className="font-semibold">{tailLicenseDetails.airline}</span></span>
                          </>
                        )}
                        {tailLicenseDetails.aircraft && (
                          <>
                            <span className="text-gray-400">•</span>
                            <span>Aircraft: <span className="font-semibold">{tailLicenseDetails.aircraft}</span></span>
                          </>
                        )}
                        {tailLicenseDetails.engine && (
                          <>
                            <span className="text-gray-400">•</span>
                            <span>Engine: <span className="font-semibold">{tailLicenseDetails.engine}</span></span>
                          </>
                        )}
                      </>
                    )}
                  </div>
                )}
                {searchMode === 'employee' && (
                  <>
                    <span className="px-2 py-0.5 bg-purple-100 text-purple-700 rounded-full font-medium">
                      {filteredGridData.length} matches
                    </span>
                    <span>for "{searchQuery}"</span>
                    {filteredDateRange.length < dateRange.length && (
                      <>
                        <span className="text-gray-400">•</span>
                        <span>Dates: {formatDateForHeader(filteredDateRange[0])} - {formatDateForHeader(filteredDateRange[filteredDateRange.length - 1])}</span>
                      </>
                    )}
                  </>
                )}
                {searchMode === 'alert' && (
                  <span className="px-2 py-0.5 bg-orange-100 text-orange-700 rounded-full font-medium">
                    {filteredGridData.length} employees with alerts
                  </span>
                )}
                {searchMode === 'license' && licenseFilteredEmpIds.size > 0 && (
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="px-2 py-0.5 bg-green-100 text-green-700 rounded-full font-medium">
                      {licenseFilteredEmpIds.size} licensed employees
                    </span>
                    {tailLicenseDetails && (
                      <>
                        {tailLicenseDetails.tailNum && (
                          <span>for tail <span className="font-semibold text-blue-600">{tailLicenseDetails.tailNum}</span></span>
                        )}
                        {tailLicenseDetails.mapKey && !tailLicenseDetails.tailNum && (
                          <span>for <span className="font-semibold text-blue-600">{tailLicenseDetails.mapKey}</span></span>
                        )}
                        {tailLicenseDetails.airline && (
                          <>
                            <span className="text-gray-400">•</span>
                            <span>Airline: <span className="font-semibold">{tailLicenseDetails.airline}</span></span>
                          </>
                        )}
                        {tailLicenseDetails.aircraft && (
                          <>
                            <span className="text-gray-400">•</span>
                            <span>Aircraft: <span className="font-semibold">{tailLicenseDetails.aircraft}</span></span>
                          </>
                        )}
                        {tailLicenseDetails.engine && (
                          <>
                            <span className="text-gray-400">•</span>
                            <span>Engine: <span className="font-semibold">{tailLicenseDetails.engine}</span></span>
                          </>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Spacer for search results info and dropdowns */}
        <div className="h-10"></div>

        {/* Grid Container */}
        <div className="overflow-hidden">
          {/* Fixed columns + scrollable date columns */}
          <div className="flex">
            {/* Fixed Left Columns (Employee Details) */}
            <div className="flex-shrink-0 border-r-2 border-gray-800">
              {/* Header - Two rows to match Details section */}
              <div className="bg-gray-200 border-b-2 border-gray-800">
                {/* Row 1: Merged header to match Details section */}
                <div className="px-2 py-1 text-xs font-bold text-center text-gray-700 bg-gray-300">
                  Employee Details
                </div>
                {/* Row 2: Column headers */}
                <div className="flex border-t border-gray-400">
                  <div className="w-20 px-2 py-1 text-xs font-bold text-center border-r border-gray-400">ID</div>
                  <div className="w-32 px-2 py-1 text-xs font-bold text-center border-r border-gray-400">Employee</div>
                  <div className="w-20 px-2 py-1 text-xs font-bold text-center border-r border-gray-400">Team</div>
                  <div
                    className="w-24 px-2 py-1 text-xs font-bold text-center flex items-center justify-center gap-1 cursor-pointer hover:bg-gray-300 transition-colors"
                    onClick={() => {
                      setRoleSortDirection(prev =>
                        prev === null ? 'asc' : prev === 'asc' ? 'desc' : null
                      );
                    }}
                    title="Click to sort by role"
                  >
                    Role
                    {roleSortDirection === null && <ArrowUpDown size={12} className="text-gray-400" />}
                    {roleSortDirection === 'asc' && <ArrowUp size={12} className="text-blue-600" />}
                    {roleSortDirection === 'desc' && <ArrowDown size={12} className="text-blue-600" />}
                  </div>
                </div>
              </div>

              {/* Body - Fixed columns */}
              <div
                ref={fixedColumnsBodyRef}
                onScroll={handleVerticalScroll}
                className="max-h-[500px] overflow-y-auto"
                style={{ scrollbarWidth: 'none' }}
              >
                {filteredGridData.map((row, idx) => (
                  <div
                    key={row.empId}
                    className={`flex border-b border-gray-300 h-8 cursor-pointer hover:bg-blue-50 transition-colors ${idx % 2 === 0 ? 'bg-white' : 'bg-gray-50'}`}
                    onClick={() => {
                      setSelectedEmployee(row);
                      setShowEmployeeDrawer(true);
                    }}
                    title={`Click to view ${row.name}'s details`}
                  >
                    <div className={`w-20 px-2 text-xs font-medium border-r border-gray-300 truncate flex items-center ${getRoleColors(row.role).bg} ${getRoleColors(row.role).text} hover:opacity-80`}>
                      {row.empId}
                    </div>
                    <div className="w-32 px-2 text-xs border-r border-gray-300 truncate bg-gray-100 hover:bg-blue-100 flex items-center" title={row.name}>
                      <User size={12} className="mr-1 text-slate-400 flex-shrink-0" />
                      {row.name}
                    </div>
                    <div className="w-20 px-2 text-xs border-r border-gray-300 truncate bg-gray-100 hover:bg-blue-100 flex items-center">
                      {row.team}
                    </div>
                    <div className="w-24 px-2 text-xs truncate bg-gray-100 hover:bg-blue-100 flex items-center" title={formatRoleForDisplay(row.role)}>
                      {formatRoleForDisplay(row.role)}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Details for Selected Date columns */}
            <div className="flex-shrink-0 border-r-2 border-gray-800">
              {/* Header - Merged header for selected date details */}
              <div className="bg-blue-100 border-b-2 border-gray-800">
                <div className="px-2 py-1 text-xs font-bold text-center text-blue-800">
                  Details for {formatDateForDetailsHeader(selectedDate)}
                </div>
                <div className="flex border-t border-blue-300">
                  <div className="w-20 px-2 py-1 text-xs font-bold text-center border-r border-blue-300">Core</div>
                  <div className="w-20 px-2 py-1 text-xs font-bold text-center border-r border-blue-300">Support</div>
                  <div className="w-20 px-2 py-1 text-xs font-bold text-center">TTL Login</div>
                </div>
              </div>

              {/* Body - Selected date detail columns */}
              <div
                ref={detailsColumnsBodyRef}
                onScroll={handleVerticalScroll}
                className="max-h-[500px] overflow-y-auto"
                style={{ scrollbarWidth: 'none' }}
              >
                {filteredGridData.map((row, idx) => {
                  // Get details for the selected date
                  const details = row.dateDetails.get(selectedDate);
                  // DB is source of truth - no overrides needed
                  const supportValue = details?.plannedSupport;
                  const isNoShowSupport = false; // Will be styled based on DB data after reload

                  return (
                    <div
                      key={row.empId}
                      className={`flex border-b border-gray-300 h-8 ${idx % 2 === 0 ? 'bg-blue-50/30' : 'bg-blue-50/50'}`}
                    >
                      <div className="w-20 px-2 text-xs text-center border-r border-gray-300 truncate flex items-center justify-center" title={details?.plannedCore || ''}>
                        {details?.plannedCore || '-'}
                      </div>
                      <div
                        className={`w-20 px-2 text-xs text-center border-r border-gray-300 truncate flex items-center justify-center ${
                          isNoShowSupport ? 'text-red-600 font-semibold' : ''
                        }`}
                        title={supportValue || ''}
                      >
                        {supportValue || '-'}
                      </div>
                      <div className="w-20 px-2 text-xs text-center truncate flex items-center justify-center" title={details?.ttlLogin || ''}>
                        {formatTtlLogin(details?.ttlLogin)}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Scrollable Date Columns */}
            <div className="flex-1 overflow-hidden" onClick={(e) => console.log('[Scrollable Date Columns Click]', e.target)}>
              {/* Date Header - Two rows to match other sections */}
              <div
                ref={dateHeaderRef}
                className="bg-gray-100 border-b-2 border-gray-800 overflow-x-auto"
                style={{ scrollbarWidth: 'none' }}
                onClick={(e) => console.log('[DateHeader Container Click]', e.target)}
              >
                {/* Row 1: Merged header to match other sections */}
                <div className="px-2 py-1 text-xs font-bold text-center text-gray-700 bg-gray-300 border-b border-gray-400">
                  Schedule ({filteredDateRange.length > 0 ? formatDateForHeader(filteredDateRange[0]) + ' - ' + formatDateForHeader(filteredDateRange[filteredDateRange.length - 1]) : 'Loading...'})
                  {filteredDateRange.length < dateRange.length && searchQuery && (
                    <span className="ml-2 text-blue-600">(filtered)</span>
                  )}
                </div>
                {/* Row 2: Date columns - clickable for date selection */}
                <div className="flex" style={{ minWidth: 'max-content' }}>
                {filteredDateRange.map((dateStr) => {
                                    const isSelected = dateStr === selectedDate;
                                    // Multi-date focus: Check if this date is part of selected tail allocation
                                    const isInTailAllocation = selectedTailAllocation?.dates.includes(dateStr) ?? false;
                                    // Bay cell drag selection: Check if date is in Bay drag selection range
                                    const isInBayCellSelection = isDateInBayCellSelection(dateStr);
                                    // Replan date range highlight: When Replan modal is open, highlight all dates in the range
                                    const isInReplanRange = showReplanModal && replanSelectedDates.length > 0 && replanSelectedDates.includes(dateStr);
                                    const zone = getDateZone(dateStr, CURRENT_DATE);
                                    const isWeekendDay = isWeekend(dateStr);

                                    return (
                                      <button
                                        type="button"
                                        key={dateStr}
                                        ref={isSelected ? selectedColumnRef : null}
                                        className={`
                                          flex-shrink-0 w-20 px-1 py-1 text-xs font-bold text-center border-r border-gray-400
                                          cursor-pointer transition-all relative select-none
                                          ${isInBayCellSelection
                                            ? 'bg-amber-400 text-amber-900 ring-2 ring-amber-500 ring-inset z-20'
                                            : isSelected
                                              ? 'bg-blue-500 text-white ring-2 ring-blue-600 ring-inset z-20'
                                              : isInReplanRange
                                                ? 'bg-teal-500 text-white ring-2 ring-teal-600 ring-inset z-20'
                                                : isInTailAllocation
                                                  ? 'bg-emerald-500 text-white ring-2 ring-emerald-600 ring-inset z-20'
                                                  : isWeekendDay
                                                    ? 'bg-gray-400/50 text-gray-700 hover:bg-gray-400/70'
                                                    : zone === 'past'
                                                      ? 'bg-gray-200 text-gray-600 hover:bg-gray-300'
                                                      : zone === 'current'
                                                        ? 'bg-amber-100 text-amber-800 hover:bg-amber-200'
                                                        : 'bg-gray-200 text-gray-600 hover:bg-gray-300'
                                          }
                                        `}
                                        onClick={(e) => {
                                          handleDateColumnClick(dateStr, e);
                                        }}
                                        title={formatDateForHeader(dateStr) + (isInTailAllocation ? ` (${selectedTailAllocation?.tail} visit)` : '')}
                                      >
                                        <div className="flex flex-col items-center leading-tight">
                                          <span className="text-[10px] font-normal opacity-70">{getWeekdayAbbrev(dateStr)}</span>
                                          <span>{formatDateForHeader(dateStr)}</span>
                                        </div>
                                        {/* Today indicator dot */}
                                        {dateStr === CURRENT_DATE && !isSelected && !isInTailAllocation && (
                                          <div className="absolute bottom-0.5 left-1/2 -translate-x-1/2 w-1.5 h-1.5 bg-amber-500 rounded-full"></div>
                                        )}
                                      </button>
                                    );
                                  })}
                </div>
              </div>

              {/* Date Column Body */}
              <div
                ref={dateColumnsBodyRef}
                onScroll={handleDateBodyScroll}
                className="max-h-[500px] overflow-x-auto overflow-y-auto"
              >
                {filteredGridData.map((row, idx) => (
                  <div
                    key={row.empId}
                    className={`flex border-b border-gray-300 h-8 ${idx % 2 === 0 ? 'bg-white' : 'bg-gray-50'}`}
                  >
                    {filteredDateRange.map((dateStr) => {
                                      const cellData = row.dailyData.get(dateStr);
                                      const isSelected = dateStr === selectedDate;
                                      // Multi-date focus: Check if this date is part of selected tail allocation
                                      const isInTailAllocation = selectedTailAllocation?.dates.includes(dateStr) ?? false;
                                      // Replan date range highlight: When Replan modal is open, highlight all dates in the range
                                      const isInReplanRange = showReplanModal && replanSelectedDates.length > 0 && replanSelectedDates.includes(dateStr);
                                      // Check if this cell has an alert (no-show or leave)
                                      const cellKey = `${row.empId}-${dateStr}`;
                                      const hasAlert = alertCellKeys.has(cellKey);
                                      // Weekend shading
                                      const isWeekendDay = isWeekend(dateStr);

                                      // Display value comes from DB data (source of truth)
                                      const displayValue = cellData?.displayValue;
                                      const shouldShowAsNoShow = hasAlert;

                                      // Check if this cell has a roster edit
                                      const rosterEdit = rosterEdits.get(cellKey);
                                      const hasRosterEdit = !!rosterEdit;
                                      // Use roster edit value if present
                                      const finalDisplayValue = hasRosterEdit ? rosterEdit.newValue : displayValue;
                                      // Check if cell is editable (today or future)
                                      const cellIsEditable = isDateEditable(dateStr);

                                      // Calculate expired training overlay opacity for future dates only
                                      const expiredTrainingOpacity = getExpiredTrainingOpacity(row.empId, dateStr);

                                      // Get expired trainings tooltip for hover
                                      const expiredTrainingsTooltip = expiredTrainingOpacity > 0
                                        ? getExpiredTrainingsTooltip(row.empId, dateStr)
                                        : '';

                                      return (
                                        <div
                                          key={dateStr}
                                          onClick={() => {
                                            if (cellIsEditable) {
                                              handleCellEditClick(row.empId, row.name, dateStr, finalDisplayValue || '');
                                            }
                                          }}
                                          className={`
                                            flex-shrink-0 w-20 px-1 text-center border-r border-gray-300 relative flex items-center justify-center
                                            ${cellIsEditable ? 'cursor-pointer hover:bg-gray-100' : ''}
                                            ${hasRosterEdit ? 'ring-2 ring-red-500 ring-inset bg-red-50' : ''}
                                            ${isSelected
                                              ? 'bg-blue-100/70 ring-1 ring-blue-400 ring-inset'
                                              : isInReplanRange
                                                ? 'bg-teal-100/70 ring-1 ring-teal-400 ring-inset'
                                                : isInTailAllocation
                                                  ? 'bg-emerald-100/70 ring-1 ring-emerald-400 ring-inset'
                                                  : ''
                                            }
                                          `}
                                          title={hasRosterEdit
                                            ? `Edited: ${rosterEdit.originalValue || 'empty'} → ${rosterEdit.newValue}${expiredTrainingsTooltip ? '\n' + expiredTrainingsTooltip : ''}`
                                            : (expiredTrainingsTooltip || (cellIsEditable ? 'Click to edit' : undefined))
                                          }
                                        >
                                          {/* Weekend grey overlay - lowest layer */}
                                          {isWeekendDay && !isSelected && !isInReplanRange && !isInTailAllocation && (
                                            <div className="absolute inset-0 bg-gray-400/30 pointer-events-none z-[0]"></div>
                                          )}
                                          {/* Edit indicator for cells with roster edits - RED corner triangle */}
                                          {hasRosterEdit && (
                                            <div className="absolute top-0 right-0 w-0 h-0 border-t-[8px] border-t-red-500 border-l-[8px] border-l-transparent z-[15]"></div>
                                          )}
                                          {/* Expired training red overlay - translucent gradient that increases over time (future dates only) */}
                                          {expiredTrainingOpacity > 0 && (
                                            <div
                                              className="absolute inset-0 pointer-events-none z-[1]"
                                              style={{ backgroundColor: `rgba(220, 38, 38, ${expiredTrainingOpacity})` }}
                                            />
                                          )}
                                          {/* Replan date range highlight band */}
                                          {isInReplanRange && (
                                            <div className="absolute inset-0 bg-teal-500/15 pointer-events-none z-[2]"></div>
                                          )}
                                          {/* Multi-date tail allocation highlight band */}
                                          {isInTailAllocation && !isInReplanRange && (
                                            <div className="absolute inset-0 bg-emerald-500/15 pointer-events-none z-[2]"></div>
                                          )}
                                          {/* Selected column highlight band */}
                                          {isSelected && (
                                            <div className="absolute inset-0 bg-blue-500/10 pointer-events-none z-[2]"></div>
                                          )}
                                          <div className="relative z-10">
                                            {renderCell(finalDisplayValue, dateStr, searchMode && searchMode !== 'alert' ? searchQuery : undefined, shouldShowAsNoShow, row.empId)}
                                          </div>
                                        </div>
                                      );
                                    })}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* Roster Legend Footer - Color coded per type */}
        <div className="bg-slate-50 border-t-2 border-gray-800 p-3">
          <div className="flex items-center gap-6 flex-wrap">
            <span className="text-xs font-semibold text-slate-600 uppercase tracking-wide">Legend:</span>

            {/* Tail number (Current/Past) - Dark Green with white font */}
            <div className="flex items-center gap-2">
              <div className={`w-4 h-4 ${CELL_COLORS.TAIL.bg} rounded`}></div>
              <span className="text-xs font-medium text-slate-700">Tail (Current/Past)</span>
            </div>

            {/* Tail number (Future) - Lighter Green */}
            <div className="flex items-center gap-2">
              <div className={`w-4 h-4 ${CELL_COLORS.TAIL_FUTURE.bg} rounded`}></div>
              <span className="text-xs font-medium text-slate-700">Tail (Future)</span>
            </div>

            {/* Simulated Tail - Grey */}
            <div className="flex items-center gap-2">
              <div className={`w-4 h-4 ${CELL_COLORS.TAIL_SIMULATED.bg} rounded`}></div>
              <span className="text-xs font-medium text-slate-700">Simulated Tail</span>
            </div>

            {/* AL, TR, SK - Light Green */}
            <div className="flex items-center gap-2">
              <div className={`w-4 h-4 ${CELL_COLORS.LEAVE_TRAINING.bg} rounded`}></div>
              <span className="text-xs font-medium text-slate-700">AL / TR / SK</span>
            </div>

            {/* O (Off) - Grey */}
            <div className="flex items-center gap-2">
              <div className={`w-4 h-4 ${CELL_COLORS.OFF.bg} rounded`}></div>
              <span className="text-xs font-medium text-slate-700">O (Off)</span>
            </div>

            {/* DO - Orange */}
            <div className="flex items-center gap-2">
              <div className={`w-4 h-4 ${CELL_COLORS.DAY_OFF.bg} rounded`}></div>
              <span className="text-xs font-medium text-slate-700">DO (Day Off)</span>
            </div>

            {/* Shift codes - Light Blue */}
            <div className="flex items-center gap-2">
              <div className={`w-4 h-4 ${CELL_COLORS.SHIFT.bg} rounded`}></div>
              <span className="text-xs font-medium text-slate-700">1 / D / E / B1</span>
            </div>

            {/* NO SHOW - Red */}
            <div className="flex items-center gap-2">
              <div className={`w-4 h-4 ${NO_SHOW_COLORS.bg} rounded`}></div>
              <span className="text-xs font-medium text-slate-700">No Show</span>
            </div>

            {/* Expired Training - Red translucent overlay */}
            <div className="flex items-center gap-2">
              <div className="w-4 h-4 rounded relative overflow-hidden border border-gray-300">
                <div className="absolute inset-0 bg-gray-100"></div>
                <div className="absolute inset-0" style={{ backgroundColor: 'rgba(220, 38, 38, 0.3)' }}></div>
              </div>
              <span className="text-xs font-medium text-slate-700">Expired Training (Future dates)</span>
            </div>

            {/* Auto-Assigned - Blue glass pill (only shown when there are auto-assignments) */}
            {hasAutoAssigned && autoAssignments.size > 0 && (
              <div className="flex items-center gap-2">
                <div className="w-4 h-4 bg-blue-200/80 rounded-full border border-blue-400 ring-1 ring-blue-500"></div>
                <span className="text-xs font-medium text-slate-700">Auto-Assigned</span>
              </div>
            )}

            {/* Auto-Assigned with Mismatch - Amber glass pill (only shown when there are mismatches) */}
            {hasAutoAssigned && licenseMismatches.length > 0 && (
              <div className="flex items-center gap-2">
                <div className="w-4 h-4 bg-amber-200/80 rounded-full border border-amber-400 ring-1 ring-amber-500"></div>
                <span className="text-xs font-medium text-slate-700">Auto-Assigned (License Mismatch)</span>
              </div>
            )}

            {/* Miscellaneous - Pink (last item) */}
            <div className="flex items-center gap-2">
              <div className={`w-4 h-4 ${CELL_COLORS.HOUSEKEEPING.bg} rounded`}></div>
              <span className="text-xs font-medium text-slate-700">Miscellaneous (Housekeeping, Night Shift, Movement etc.)</span>
            </div>

            {/* Replan Selection - Teal */}
            <div className="flex items-center gap-2">
              <div className="w-4 h-4 bg-teal-500 rounded ring-2 ring-teal-400"></div>
              <span className="text-xs font-medium text-slate-700">Replan Selection (Click to toggle)</span>
            </div>

            {/* Edited Cell - Red border with corner triangle */}
            <div className="flex items-center gap-2">
              <div className="w-4 h-4 bg-red-50 rounded ring-2 ring-red-500 relative overflow-hidden">
                <div className="absolute top-0 right-0 w-0 h-0 border-t-[6px] border-t-red-500 border-l-[6px] border-l-transparent"></div>
              </div>
              <span className="text-xs font-medium text-slate-700">Manual Edit (Click to edit future dates)</span>
            </div>
          </div>
        </div>
      </div>

      {/* BOTTOM PANE: Toggle Container (Overview / Bay Occupancy) */}
      <div className="bg-white border-2 border-gray-800 rounded-lg shadow-lg overflow-hidden">
        {/* Tab Toggle Header */}
        <div className="bg-gradient-to-r from-slate-100 to-slate-50 border-b-2 border-gray-800 p-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1 bg-gray-200 rounded-lg p-1">
              <button
                onClick={() => setBottomPaneTab('overview')}
                className={`px-4 py-2 text-sm font-semibold rounded-md transition-all ${
                  bottomPaneTab === 'overview'
                    ? 'bg-white text-slate-800 shadow-sm'
                    : 'text-slate-500 hover:text-slate-700 hover:bg-gray-100'
                }`}
              >
                Overview
              </button>
              <button
                onClick={() => setBottomPaneTab('bayOccupancy')}
                className={`px-4 py-2 text-sm font-semibold rounded-md transition-all ${
                  bottomPaneTab === 'bayOccupancy'
                    ? 'bg-white text-slate-800 shadow-sm'
                    : 'text-slate-500 hover:text-slate-700 hover:bg-gray-100'
                }`}
              >
                Bay Occupancy
              </button>
            </div>
            <p className="text-sm text-slate-500">
              {bottomPaneTab === 'overview' 
                ? `Capacity breakdown by tail for ${formatDateForDetailsHeader(selectedDate)}`
                : `Bay allocations for ${formatDateForDetailsHeader(selectedDate)}`
              }
            </p>
          </div>
        </div>

        {/* Tab Content */}
        {bottomPaneTab === 'overview' && (
          <>
            {/* OVERVIEW TAB: Capacity Overview Table */}
            {(() => {
              // Both Assigned and Available Capacity use selectedDate
              // Assigned = planned_core <> 'AV' AND planned_support <> 'AV'
              // Available = planned_core = 'AV' AND planned_support = 'AV'
              const capacityData = computeCapacityOverview(gridData, selectedDate);

              // Current date is fixed as 2022-04-30 - this is the reference point
              const currentDate = '2022-04-30';
              // Available Capacity is editable ONLY for future dates (beyond current date)
              const isFutureDate = selectedDate > currentDate;

              // Reset allocations when date changes
              if (allocationsForDate !== selectedDate) {
                // Use setTimeout to avoid state update during render
                setTimeout(() => {
                  setAllocationsForDate(selectedDate);
                  setAvailableCapacityAllocations(new Map());
                }, 0);
              }

              // Calculate total allocated from available pool (sum of all tail row inputs)
              const totalAllocatedCC = Array.from(availableCapacityAllocations.entries())
                .filter(([key]) => key.endsWith('-cc'))
                .reduce((sum, [, val]) => sum + val, 0);
              const totalAllocatedEngr = Array.from(availableCapacityAllocations.entries())
                .filter(([key]) => key.endsWith('-engr'))
                .reduce((sum, [, val]) => sum + val, 0);
              const totalAllocatedTech = Array.from(availableCapacityAllocations.entries())
                .filter(([key]) => key.endsWith('-tech'))
                .reduce((sum, [, val]) => sum + val, 0);

              // Remaining available = initial available - total allocated
              const remainingAvailableCC = capacityData.available.totals.cc - totalAllocatedCC;
              const remainingAvailableEngr = capacityData.available.totals.engr - totalAllocatedEngr;
              const remainingAvailableTech = capacityData.available.totals.tech - totalAllocatedTech;

              // Handler to update allocation for a specific tail/role
              const handleAllocationChange = (tailNumber: string, role: 'cc' | 'engr' | 'tech', newValue: number) => {
                const key = `${tailNumber}-${role}`;
                const currentValue = availableCapacityAllocations.get(key) || 0;

                // Get remaining capacity for this role (excluding current input's value)
                let maxAvailable: number;
                if (role === 'cc') {
                  maxAvailable = capacityData.available.totals.cc - totalAllocatedCC + currentValue;
                } else if (role === 'engr') {
                  maxAvailable = capacityData.available.totals.engr - totalAllocatedEngr + currentValue;
                } else {
                  maxAvailable = capacityData.available.totals.tech - totalAllocatedTech + currentValue;
                }

                // Clamp value between 0 and max available
                const clampedValue = Math.max(0, Math.min(newValue, maxAvailable));

                setAvailableCapacityAllocations(prev => {
                  const newMap = new Map(prev);
                  if (clampedValue === 0) {
                    newMap.delete(key);
                  } else {
                    newMap.set(key, clampedValue);
                  }
                  return newMap;
                });

                // Reset auto-assign state when user makes changes
                // This re-enables the Auto-Assign button after modifications
                if (hasAutoAssigned && autoAssignForDate === selectedDate) {
                  setAutoAssignments(new Map());
                  setHasAutoAssigned(false);
                  setLicenseMismatches([]);
                }
              };

              // Get current allocation for a tail/role
              const getAllocation = (tailNumber: string, role: 'cc' | 'engr' | 'tech'): number => {
                return availableCapacityAllocations.get(`${tailNumber}-${role}`) || 0;
              };

        return (
          <>
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  {/* Header Row 1: Group headers */}
                  <tr className="bg-gray-100 border-b-2 border-gray-300">
                    <th rowSpan={2} className="px-4 py-3 text-left text-sm font-bold text-slate-700 border-r-2 border-gray-300 bg-gray-200 w-28">
                      Tail Num
                    </th>
                    <th colSpan={3} className="px-4 py-2 text-center text-sm font-bold text-slate-700 border-r-2 border-gray-300 bg-blue-50">
                      Assigned Capacity
                    </th>
                    <th colSpan={3} className="px-4 py-2 text-center text-sm font-bold text-slate-700 bg-green-50">
                      Available Capacity
                      {isFutureDate && <span className="ml-2 text-xs font-normal text-green-600">(Editable)</span>}
                    </th>
                  </tr>
                  {/* Header Row 2: Role columns */}
                  <tr className="bg-gray-50 border-b-2 border-gray-400">
                    <th className="px-3 py-2 text-center text-xs font-semibold text-slate-600 border-r border-gray-300 bg-blue-50/50 w-20">CC</th>
                    <th className="px-3 py-2 text-center text-xs font-semibold text-slate-600 border-r border-gray-300 bg-blue-50/50 w-20">Engineer</th>
                    <th className="px-3 py-2 text-center text-xs font-semibold text-slate-600 border-r-2 border-gray-300 bg-blue-50/50 w-20">Technician</th>
                    <th className="px-3 py-2 text-center text-xs font-semibold text-slate-600 border-r border-gray-300 bg-green-50/50 w-20">CC</th>
                    <th className="px-3 py-2 text-center text-xs font-semibold text-slate-600 border-r border-gray-300 bg-green-50/50 w-20">Engineer</th>
                    <th className="px-3 py-2 text-center text-xs font-semibold text-slate-600 bg-green-50/50 w-20">Technician</th>
                  </tr>
                </thead>
                <tbody>
                  {/* Totals Row - Shows REMAINING available capacity (initial - allocated) */}
                  <tr className="bg-slate-100 border-b-2 border-gray-400 font-bold">
                    <td className="px-4 py-3 text-sm text-slate-700 border-r-2 border-gray-300">
                      Totals
                    </td>
                    <td className="px-3 py-3 text-center text-lg text-slate-800 border-r border-gray-300 bg-blue-100/50">
                      {capacityData.assigned.totals.cc}
                    </td>
                    <td className="px-3 py-3 text-center text-lg text-slate-800 border-r border-gray-300 bg-blue-100/50">
                      {capacityData.assigned.totals.engr}
                    </td>
                    <td className="px-3 py-3 text-center text-lg text-slate-800 border-r-2 border-gray-300 bg-blue-100/50">
                      {capacityData.assigned.totals.tech}
                    </td>
                    {/* Available Capacity Totals - show remaining (initial - allocated) */}
                    <td className={`px-3 py-3 text-center text-lg border-r border-gray-300 ${
                      remainingAvailableCC === 0 ? 'text-gray-400 bg-gray-100' : 'text-slate-800 bg-green-100/50'
                    }`}>
                      {remainingAvailableCC}
                      {isFutureDate && totalAllocatedCC > 0 && (
                        <span className="text-xs text-green-600 ml-1">(-{totalAllocatedCC})</span>
                      )}
                    </td>
                    <td className={`px-3 py-3 text-center text-lg border-r border-gray-300 ${
                      remainingAvailableEngr === 0 ? 'text-gray-400 bg-gray-100' : 'text-slate-800 bg-green-100/50'
                    }`}>
                      {remainingAvailableEngr}
                      {isFutureDate && totalAllocatedEngr > 0 && (
                        <span className="text-xs text-green-600 ml-1">(-{totalAllocatedEngr})</span>
                      )}
                    </td>
                    <td className={`px-3 py-3 text-center text-lg ${
                      remainingAvailableTech === 0 ? 'text-gray-400 bg-gray-100' : 'text-slate-800 bg-green-100/50'
                    }`}>
                      {remainingAvailableTech}
                      {isFutureDate && totalAllocatedTech > 0 && (
                        <span className="text-xs text-green-600 ml-1">(-{totalAllocatedTech})</span>
                      )}
                    </td>
                  </tr>
                  {/* Data Rows - Assigned Capacity by Tail (actual_task) */}
                  {capacityData.assigned.byTail.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                        No assigned capacity for this date
                      </td>
                    </tr>
                  ) : (
                    capacityData.assigned.byTail.map((item, idx) => {
                      // Get current allocations for this tail
                      const allocCC = getAllocation(item.tailNumber, 'cc');
                      const allocEngr = getAllocation(item.tailNumber, 'engr');
                      const allocTech = getAllocation(item.tailNumber, 'tech');

                      // Calculate max for each input (remaining + current value for this input)
                      const maxCC = remainingAvailableCC + allocCC;
                      const maxEngr = remainingAvailableEngr + allocEngr;
                      const maxTech = remainingAvailableTech + allocTech;

                      return (
                      <tr
                        key={item.tailNumber}
                        className={`border-b border-gray-200 hover:bg-blue-50 transition-colors ${
                          idx % 2 === 0 ? 'bg-white' : 'bg-gray-50'
                        }`}
                      >
                        <td
                          className="px-4 py-2 border-r-2 border-gray-300 cursor-pointer"
                          onClick={() => setSearchQuery(item.tailNumber)}
                          title={`Click to search for ${item.tailNumber} in Assignments & Roster`}
                        >
                          <span className={`px-2 py-1 ${CELL_COLORS.TAIL.bg} ${CELL_COLORS.TAIL.text} rounded text-xs font-bold`}>
                            {item.tailNumber}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-center text-sm border-r border-gray-300 bg-blue-50/30">
                          {item.cc || <span className="text-gray-300">0</span>}
                        </td>
                        <td className="px-3 py-2 text-center text-sm border-r border-gray-300 bg-blue-50/30">
                          {item.engr || <span className="text-gray-300">0</span>}
                        </td>
                        <td className="px-3 py-2 text-center text-sm border-r-2 border-gray-300 bg-blue-50/30">
                          {item.tech || <span className="text-gray-300">0</span>}
                        </td>
                        {/* Available Capacity - Editable ONLY for future dates (beyond current date) */}
                        <td className="px-1 py-1 text-center border-r border-gray-300 bg-green-50/30">
                          {isFutureDate ? (
                            <input
                              type="number"
                              min="0"
                              max={maxCC}
                              value={allocCC}
                              onChange={(e) => handleAllocationChange(item.tailNumber, 'cc', parseInt(e.target.value) || 0)}
                              disabled={maxCC === 0 && allocCC === 0}
                              className={`w-14 px-2 py-1 text-sm text-center border rounded focus:outline-none focus:ring-2 focus:ring-green-400 focus:border-transparent ${
                                maxCC === 0 && allocCC === 0
                                  ? 'border-gray-200 bg-gray-100 text-gray-400 cursor-not-allowed'
                                  : 'border-green-300'
                              }`}
                              title={maxCC === 0 && allocCC === 0
                                ? 'No CC available to assign'
                                : `Assign CC to ${item.tailNumber} (max: ${maxCC})`}
                            />
                          ) : (
                            <span className="text-gray-400">-</span>
                          )}
                        </td>
                        <td className="px-1 py-1 text-center border-r border-gray-300 bg-green-50/30">
                          {isFutureDate ? (
                            <input
                              type="number"
                              min="0"
                              max={maxEngr}
                              value={allocEngr}
                              onChange={(e) => handleAllocationChange(item.tailNumber, 'engr', parseInt(e.target.value) || 0)}
                              disabled={maxEngr === 0 && allocEngr === 0}
                              className={`w-14 px-2 py-1 text-sm text-center border rounded focus:outline-none focus:ring-2 focus:ring-green-400 focus:border-transparent ${
                                maxEngr === 0 && allocEngr === 0
                                  ? 'border-gray-200 bg-gray-100 text-gray-400 cursor-not-allowed'
                                  : 'border-green-300'
                              }`}
                              title={maxEngr === 0 && allocEngr === 0
                                ? 'No Engineers available to assign'
                                : `Assign Engineers to ${item.tailNumber} (max: ${maxEngr})`}
                            />
                          ) : (
                            <span className="text-gray-400">-</span>
                          )}
                        </td>
                        <td className="px-1 py-1 text-center bg-green-50/30">
                          {isFutureDate ? (
                            <input
                              type="number"
                              min="0"
                              max={maxTech}
                              value={allocTech}
                              onChange={(e) => handleAllocationChange(item.tailNumber, 'tech', parseInt(e.target.value) || 0)}
                              disabled={maxTech === 0 && allocTech === 0}
                              className={`w-14 px-2 py-1 text-sm text-center border rounded focus:outline-none focus:ring-2 focus:ring-green-400 focus:border-transparent ${
                                maxTech === 0 && allocTech === 0
                                  ? 'border-gray-200 bg-gray-100 text-gray-400 cursor-not-allowed'
                                  : 'border-green-300'
                              }`}
                              title={maxTech === 0 && allocTech === 0
                                ? 'No Technicians available to assign'
                                : `Assign Technicians to ${item.tailNumber} (max: ${maxTech})`}
                            />
                          ) : (
                            <span className="text-gray-400">-</span>
                          )}
                        </td>
                      </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            {/* Footer with instructions and Auto-Assign/Commit buttons */}
            <div className="bg-slate-50 border-t border-gray-200 px-4 py-3 flex items-center justify-between">
              <p className="text-xs text-slate-500">
                Click on a tail number to filter the Assignments & Roster view.
                {isFutureDate
                  ? ` Available Capacity shows remaining pool. Allocate from ${capacityData.available.totals.cc + capacityData.available.totals.engr + capacityData.available.totals.tech} total available employees to tails.`
                  : ' Available Capacity is read-only for past/current dates.'}
              </p>

              {/* Auto-Assign and Commit buttons - only for future dates */}
              {isFutureDate && (
                <div className="flex items-center gap-2">
                  {/* Auto-Assign Button */}
                  {/* Disabled when: no available capacity, unallocated employees remain, or already completed */}
                  {(() => {
                    const totalAvailable = capacityData.available.totals.cc + capacityData.available.totals.engr + capacityData.available.totals.tech;
                    const hasNoAvailableCapacity = totalAvailable === 0;
                    const hasUnallocatedEmployees = remainingAvailableCC !== 0 || remainingAvailableEngr !== 0 || remainingAvailableTech !== 0;
                    const alreadyCompleted = hasAutoAssigned && autoAssignForDate === selectedDate;
                    const isDisabled = isAutoAssigning || alreadyCompleted || hasUnallocatedEmployees || hasNoAvailableCapacity;
                    const isActive = !isDisabled;

                    return (
                      <button
                        onClick={() => handleAutoAssign(capacityData, selectedDate)}
                        disabled={isDisabled}
                        className={`px-4 py-2 rounded-lg text-sm font-semibold transition-all flex items-center gap-2 ${
                          isActive
                            ? 'bg-blue-600 text-white hover:bg-blue-700 shadow-md'
                            : 'bg-gray-200 text-gray-400 cursor-not-allowed'
                        }`}
                        title={
                          alreadyCompleted
                            ? 'Auto-assign already completed for this date'
                            : hasNoAvailableCapacity
                            ? 'No available employees to assign (Available Capacity is 0)'
                            : hasUnallocatedEmployees
                            ? 'Allocate all available capacity to tails first (row totals must be 0)'
                            : 'Auto-assign available employees to tails based on allocations'
                        }
                  >
                    {isAutoAssigning ? (
                      <>
                        <span className="animate-spin">⟳</span>
                        Assigning...
                      </>
                    ) : (
                      <>
                        <Play className="w-4 h-4" />
                        Auto-Assign
                      </>
                    )}
                      </button>
                    );
                  })()}

                  {/* Commit Button */}
                  <button
                    onClick={() => handleCommitAutoAssignments(selectedDate)}
                    disabled={!hasAutoAssigned || autoAssignForDate !== selectedDate || autoAssignments.size === 0}
                    className={`px-4 py-2 rounded-lg text-sm font-semibold transition-all flex items-center gap-2 ${
                      hasAutoAssigned && autoAssignForDate === selectedDate && autoAssignments.size > 0
                        ? 'bg-green-600 text-white hover:bg-green-700 shadow-md'
                        : 'bg-gray-200 text-gray-400 cursor-not-allowed'
                    }`}
                    title={
                      !hasAutoAssigned || autoAssignForDate !== selectedDate
                        ? 'Run Auto-Assign first'
                        : 'Commit auto-assignments to scenario'
                    }
                  >
                    <Check className="w-4 h-4" />
                    Commit
                  </button>
                </div>
              )}
            </div>

            {/* License Mismatch Legend - shown after auto-assign if there are mismatches */}
            {hasAutoAssigned && autoAssignForDate === selectedDate && licenseMismatches.length > 0 && (
              <div className="bg-amber-50 border-t border-amber-200 px-4 py-3">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="w-5 h-5 text-amber-600 flex-shrink-0 mt-0.5" />
                  <div>
                    <p className="text-sm font-semibold text-amber-800">License Mismatch Alerts</p>
                    <p className="text-xs text-amber-700 mb-2">
                      The following engineers were assigned to tails without matching licenses:
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {licenseMismatches.map((mismatch, idx) => (
                        <div
                          key={idx}
                          className="px-2 py-1 bg-amber-100 border border-amber-300 rounded text-xs"
                          title={`Required: ${mismatch.requiredMapKey || 'Unknown'}\nEmployee licenses: ${mismatch.empLicenses.join(', ') || 'None'}`}
                        >
                          <span className="font-semibold text-amber-900">{mismatch.empName}</span>
                          <span className="text-amber-700"> → </span>
                          <span className="font-mono text-amber-800">{mismatch.tail}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Auto-Assignment Summary - shown after auto-assign */}
            {hasAutoAssigned && autoAssignForDate === selectedDate && autoAssignments.size > 0 && (
              <div className="bg-blue-50 border-t border-blue-200 px-4 py-3">
                <div className="flex items-start gap-2">
                  <CheckCircle2 className="w-5 h-5 text-blue-600 flex-shrink-0 mt-0.5" />
                  <div>
                    <p className="text-sm font-semibold text-blue-800">
                      Auto-Assigned {autoAssignments.size} Employees
                    </p>
                    <p className="text-xs text-blue-700">
                      Assignments shown as glass pills on the roster chart. Click Commit to save to scenario.
                    </p>
                  </div>
                </div>
              </div>
            )}
          </>
        );
      })()}
        </>
        )}

        {/* BAY OCCUPANCY TAB */}
        {bottomPaneTab === 'bayOccupancy' && (
          <>
            {bayOccupancyData.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-16 px-4">
                <div className="text-gray-400 mb-4">
                  <Building2 className="w-16 h-16 mx-auto" />
                </div>
                <h4 className="text-lg font-semibold text-gray-600 mb-2">No Bay Data Available</h4>
                <p className="text-gray-500 text-center max-w-md">
                  No bay assignments found in the planning data.
                </p>
              </div>
            ) : (
              <>
                {/* Bay Occupancy Grid */}
                <div className="overflow-hidden">
                  <div className="flex">
                    {/* ================================================================== */}
                    {/* SPACER COLUMN - Aligns date columns with Assignments & Roster Plan */}
                    {/* Width = Employee Details (384px) + Details columns (240px) - Bay column (80px) = 544px */}
                    {/* Employee Details: ID(80) + Employee(128) + Team(80) + Role(96) = 384px */}
                    {/* Details: Core(80) + Support(80) + TTL Login(80) = 240px */}
                    {/* ================================================================== */}
                    <div
                      className="flex-shrink-0 border-r border-gray-400 bg-gray-50 flex items-center justify-center"
                      style={{ width: '544px' }}
                    >
                      <div className="text-sm text-gray-400 italic text-center px-4">
                        Select a tail number on a bay to view employee roster details
                      </div>
                    </div>

                    {/* Bay Info Column (Fixed) - w-20 = 80px */}
                    <div className="flex-shrink-0 border-r-2 border-gray-800">
                      {/* Header */}
                      <div className="bg-gray-200 border-b-2 border-gray-800">
                        <div className="w-20 px-2 py-1 text-xs font-bold text-center text-gray-700 bg-gray-300">
                          Bay Info
                        </div>
                        <div className="w-20 px-2 py-1 text-xs font-bold text-center border-t border-gray-400">
                          Bay
                        </div>
                      </div>
                      {/* Body - Fixed column */}
                      <div
                        ref={bayInfoColumnRef}
                        className="max-h-[352px] overflow-y-auto"
                        style={{ scrollbarWidth: 'none' }}
                      >
                        {(() => {
                          // Sequential bay order: Bay 1, Bay 2, ... Bay 22
                          const allBays = Array.from({ length: 22 }, (_, i) => i + 1);
                          return allBays.map((bayNum, idx) => {
                            const isYellowHighlighted = yellowHighlightedBayRow === bayNum;
                            return (
                              <div
                                key={bayNum}
                                onClick={() => setYellowHighlightedBayRow(prev => prev === bayNum ? null : bayNum)}
                                className={`w-20 h-8 px-2 text-xs font-bold border-b border-gray-300 flex items-center justify-center cursor-pointer transition-colors ${
                                  isYellowHighlighted
                                    ? 'bg-yellow-400 text-yellow-900 ring-2 ring-yellow-500 ring-inset'
                                    : idx % 2 === 0 ? 'bg-gray-100 hover:bg-gray-200' : 'bg-gray-50 hover:bg-gray-100'
                                }`}
                              >
                                Bay {bayNum}
                              </div>
                            );
                          });
                        })()}
                      </div>
                    </div>

                    {/* Scrollable Date Columns */}
                    <div className="flex-1 overflow-hidden">
                      {/* Date Header */}
                      <div
                        ref={bayHeaderRef}
                        className="border-b-2 border-gray-800 overflow-x-hidden"
                      >
                        {/* Row 1: Section header */}
                        <div className="flex">
                          <div
                            className="bg-gray-300 px-2 py-1 text-xs font-bold text-center text-gray-700 border-b border-gray-400"
                            style={{ minWidth: `${filteredDateRange.length * 80}px` }}
                          >
                            Bay Occupancy ({filteredDateRange.length > 0 ? `${formatDateForHeader(filteredDateRange[0])} - ${formatDateForHeader(filteredDateRange[filteredDateRange.length - 1])}` : '--'})
                            {filteredDateRange.length < dateRange.length && <span className="ml-2 text-blue-600">(filtered)</span>}
                          </div>
                        </div>
                        {/* Row 2: Date columns - click to select date */}
                        <div className="flex">
                          {filteredDateRange.map((date) => {
                            const isBaySelected = date === selectedDate;
                            const isToday = date === CURRENT_DATE;

                            return (
                              <button
                                type="button"
                                key={date}
                                onClick={(e) => handleDateColumnClick(date, e)}
                                className={`
                                  flex-shrink-0 w-20 px-1 py-1 text-xs font-bold text-center border-r border-gray-400
                                  cursor-pointer transition-all relative select-none
                                  ${isBaySelected
                                    ? 'bg-blue-500 text-white ring-2 ring-blue-600 ring-inset z-10'
                                    : isToday
                                      ? 'bg-amber-100 text-amber-800 hover:bg-amber-200'
                                      : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                                  }
                                `}
                                title={formatDateForHeader(date)}
                              >
                                {formatDateForHeader(date)}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      {/* Bay Body - Scrollable */}
                      <div
                        ref={bayBodyRef}
                        onScroll={handleBayBodyScroll}
                        className="max-h-[352px] overflow-x-auto overflow-y-auto"
                      >
                        {(() => {
                          // Helper to extract bay number from bay string (e.g., "bay5" -> 5)
                          const getBayNumber = (bayStr: string): number => {
                            const match = bayStr.match(/bay\s*(\d+)/i);
                            return match ? parseInt(match[1], 10) : 0;
                          };

                          // Sequential bay order: Bay 1, Bay 2, ... Bay 22
                          // Must match the order in the Bay Info column above
                          const allBays = Array.from({ length: 22 }, (_, i) => i + 1);

                          // Helper: Find allocation entry for a bay number and date
                          const findAllocation = (bayNum: number, date: string): BayOccupancyEntry | undefined => {
                            return bayOccupancyData.find(entry => {
                              const entryBayNum = getBayNumber(entry.bay);
                              return entryBayNum === bayNum && entry.dates.includes(date);
                            });
                          };

                          // Helper: Check if this is the first cell in a continuous span
                          const isFirstInSpan = (bayNum: number, idx: number, tail: string | null) => {
                            if (idx === 0) return true;
                            const prevAllocation = findAllocation(bayNum, filteredDateRange[idx - 1]);
                            const prevTail = prevAllocation?.tailNum || null;
                            return prevTail !== tail;
                          };

                          // Helper: Get span length for continuous allocation
                          const getContinuousSpan = (bayNum: number, startIdx: number, tail: string | null) => {
                            if (!tail) return 0;
                            let span = 1;
                            for (let i = startIdx + 1; i < filteredDateRange.length; i++) {
                              const nextAllocation = findAllocation(bayNum, filteredDateRange[i]);
                              const nextTail = nextAllocation?.tailNum || null;
                              if (nextTail === tail) {
                                span++;
                              } else {
                                break;
                              }
                            }
                            return span;
                          };

                          return allBays.map((bayNum: number, rowIdx: number) => {
                            const isRowYellowHighlighted = yellowHighlightedBayRow === bayNum;

                            return (
                              <div
                                key={bayNum}
                                className={`flex h-8 ${
                                  isRowYellowHighlighted
                                    && 'bg-yellow-200 ring-2 ring-yellow-400 ring-inset'
                                    // : rowIdx % 2 === 0 ? 'bg-white' : 'bg-gray-50'
                                }`}
                              >
                                {filteredDateRange.map((date, idx) => {
                                  const allocation = findAllocation(bayNum, date);
                                  const tail = allocation?.tailNum || null;
                                  const showLabel = isFirstInSpan(bayNum, idx, tail);
                                  const span = showLabel && tail ? getContinuousSpan(bayNum, idx, tail) : 0;

                                  const isBayDateSelected = date === selectedDate;  // Reusing selectedDate state
                                  const isToday = date === CURRENT_DATE;

                                  // Check if simulated aircraft (2+ hyphens)
                                  const isSimulatedAircraft = tail ? (tail.match(/-/g) || []).length >= 2 : false;

                                  // Check if historical (past) or future date for color differentiation
                                  const isHistoricalDate = date < CURRENT_DATE;

                                  // Multi-date focus: Check if this cell is part of the selected tail allocation
                                  const isSelectedTail = selectedTailAllocation?.tail === tail && selectedTailAllocation?.dates.includes(date);

                                  // Replan highlight: When replan modal is open, highlight cells matching the selected tail and dates
                                  const isReplanHighlighted = showReplanModal &&
                                    tail &&
                                    searchQuery &&
                                    tail.toUpperCase() === searchQuery.toUpperCase() &&
                                    (replanSelectedDates.length === 0 || replanSelectedDates.includes(date));

                                  // Search highlight: When searching for a tail (direct or with tail: prefix),
                                  // highlight the bay cells where that tail is allocated
                                  // Supports both: direct tail search (searchMode === 'tail') AND tail: prefix search
                                  const searchQueryTrimmed = searchQuery.trim().toUpperCase();
                                  const isTailPrefixSearch = searchQueryTrimmed.startsWith('TAIL:');
                                  const searchTailForBay = isTailPrefixSearch
                                    ? searchQueryTrimmed.slice(5).trim()
                                    : searchQueryTrimmed;
                                  // Highlight if: (direct tail search OR tail: prefix search) AND tail matches
                                  const isSearchHighlighted = !showReplanModal &&
                                    tail &&
                                    searchTailForBay &&
                                    (searchMode === 'tail' || isTailPrefixSearch) &&
                                    tail.trim().toUpperCase() === searchTailForBay;

                                  // Check if this cell is part of drag selection
                                  const isDragSelected = isCellInDragSelection(bayNum, idx);

                                  // Determine background color class based on type and date
                                  const getBayAllocationColor = () => {
                                    if (!allocation) return '';
                                    // Drag selection takes priority with distinct styling (yellow shade like search)
                                    if (isDragSelected) return 'bg-yellow-400 hover:bg-yellow-500 ring-2 ring-yellow-500 ring-inset';
                                    // Replan highlight - teal to match replan modal theme
                                    if (isReplanHighlighted) return 'bg-teal-500 hover:bg-teal-600 ring-2 ring-teal-300 ring-inset';
                                    // Search highlight - emerald green to show matching tail in bay
                                    if (isSearchHighlighted) return 'bg-emerald-500 hover:bg-emerald-600 ring-2 ring-emerald-300 ring-inset';
                                    if (isSelectedTail) return 'bg-emerald-600 hover:bg-emerald-700 ring-2 ring-emerald-400 ring-inset';
                                    if (isSimulatedAircraft) return 'bg-orange-400 hover:bg-orange-500'; // Orange for simulated (matches visualizer)
                                    if (isHistoricalDate) return 'bg-blue-700 hover:bg-blue-800'; // Darker blue for historical
                                    return 'bg-blue-500 hover:bg-blue-600'; // Normal blue for future
                                  };

                                  return (
                                    <div
                                      key={date}
                                      onMouseDown={(e) => {
                                        e.preventDefault(); // Prevent text selection during drag
                                        // Start drag selection from this cell
                                        handleBayCellMouseDown(bayNum, idx, date);
                                      }}
                                      onMouseEnter={() => handleBayCellMouseEnter(bayNum, idx)}
                                      onMouseUp={handleBayCellMouseUp}
                                      className={`
                                        flex-shrink-0 w-20 px-1 text-center border-r border-gray-300 relative flex items-center justify-center cursor-pointer select-none
                                        ${allocation
                                          ? getBayAllocationColor()
                                          : isDragSelected
                                            ? 'bg-yellow-200'
                                            : isBayDateSelected
                                              ? 'bg-blue-100/70'
                                              : ''
                                        }
                                      `}
                                    >
                                      {/* Column highlight for selected dates */}
                                      {isBayDateSelected && !allocation && !isDragSelected && (
                                        <div className="absolute inset-0 bg-blue-500/20 pointer-events-none"></div>
                                      )}
                                      {/* Today indicator */}
                                      {isToday && (
                                        <div className="absolute inset-0 border-l-4 border-amber-500 pointer-events-none"></div>
                                      )}
                                      {/* Tail number label spanning multiple cells */}
                                      {showLabel && allocation && span > 0 && (
                                        <div
                                          className={`absolute top-0 left-0 h-full flex items-center justify-center text-[10px] font-bold pointer-events-none z-10 truncate px-1 ${
                                            isDragSelected ? 'text-yellow-900' : isReplanHighlighted ? 'text-teal-100' : isSelectedTail ? 'text-emerald-100' : isSimulatedAircraft ? 'text-orange-900' : 'text-white'
                                          }`}
                                          style={{ width: `${span * 80}px` }}
                                        >
                                          {allocation.tailNum}
                                        </div>
                                      )}
                                      {/* Fallback: show label on single cell if span couldn't be calculated */}
                                      {showLabel && allocation && span === 0 && (
                                        <span className={`text-[9px] font-bold truncate ${
                                          isDragSelected ? 'text-yellow-900' : isReplanHighlighted ? 'text-teal-100' : isSelectedTail ? 'text-emerald-100' : isSimulatedAircraft ? 'text-orange-900' : 'text-white'
                                        }`}>
                                          {allocation.tailNum || '?'}
                                        </span>
                                      )}
                                      {/* Empty cell indicator */}
                                      {!allocation && (
                                        <span className="text-gray-300 text-xs">-</span>
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                            );
                          });
                        })()}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Legend Footer */}
                <div className="p-3 flex gap-6 text-sm border-t-2 border-gray-800 flex-wrap">
                  <div className="flex items-center gap-2">
                    <div className="w-4 h-4 bg-blue-700 rounded"></div>
                    <span className="font-medium">Historical Visit (Past)</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="w-4 h-4 bg-blue-500 rounded"></div>
                    <span className="font-medium">Scheduled Visit (Future)</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="w-4 h-4 bg-orange-400 rounded"></div>
                    <span className="font-medium">Simulated Aircraft</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="w-4 h-4 bg-emerald-600 ring-2 ring-emerald-400 rounded"></div>
                    <span className="font-medium">Selected Tail (Click)</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="w-4 h-4 bg-yellow-400 ring-2 ring-yellow-500 rounded"></div>
                    <span className="font-medium">Drag Selection</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="w-4 h-4 bg-amber-100 border-l-4 border-amber-500 rounded"></div>
                    <span className="font-medium">Today ({formatDateForHeader(CURRENT_DATE)})</span>
                  </div>
                </div>
              </>
            )}
          </>
        )}
      </div>
      </div>

      {/* ================================================================== */}
      {/* REPLAN SIDE PANEL - With date range slider, tail dropdown, and team cards */}
      {/* ================================================================== */}
      {showReplanModal && (
        <ReplanModal
          isOpen={showReplanModal}
          onClose={() => {
            isResettingRef.current = true;  // Flag to skip search scroll effect
            setShowReplanModal(false);
            // Revert to original grid data if user cancelled without committing
            if (originalGridDataForReplan) {
              setGridData(originalGridDataForReplan);
              setOriginalGridDataForReplan(null);
            }
            // Clear ALL filters when closing: tail search, replan dates, bay occupancy tail highlight
            setSearchQuery('');
            setLicenseFilteredEmpIds(new Set());
            setTailLicenseDetails(null);
            setSearchMode(null);
            setReplanSelectedDates([]);
            setSelectedTailAllocation(null);
            setSelectedBayCells(null);
            // Reset selectedDate to current date and scroll roster/bay charts to align with TTL Login column
            setSelectedDate(CURRENT_DATE);
            scrollToCurrentDate(dateRange);
          }}
          dateRange={dateRange}
          currentDate={CURRENT_DATE}
          gridData={gridData}
          originalGridData={originalGridDataForReplan}
          activeScenario={activeScenario}
          activeScenarioName={activeScenarioName}
          onTailSelect={(tail) => {
            // Set search query to filter by tail (without tail: prefix)
            setSearchQuery(tail);
          }}
          onDateRangeSelect={(dates) => {
            // Set the replan selected dates to filter date columns
            setReplanSelectedDates(dates);
            // When date range changes, only set selectedDate to first date if current selectedDate is not in the new range
            // This prevents overriding a specific date selection made via onSingleDateSelect
            if (dates.length > 0 && !dates.includes(selectedDate)) {
              setSelectedDate(dates[0]);
            }
          }}
          onSingleDateSelect={(date) => {
            // When a specific date chip is clicked, update selectedDate for highlighting
            if (date) {
              setSelectedDate(date);
            }
          }}
          onOptimisticUpdate={(updatedGridData) => {
            // Save original data on first update if not already saved
            if (!originalGridDataForReplan) {
              setOriginalGridDataForReplan(gridData);
            }
            // Apply optimistic update for real-time visual feedback
            setGridData(updatedGridData);
          }}
          onDataRefresh={async () => {
            // Refresh scenario data after commit - clear the original data since commit succeeded
            setOriginalGridDataForReplan(null);
            // Use activeScenarioName (the DB name) instead of activeScenario (could be UUID)
            const baseScenario = activeScenarioName || activeScenario;
            if (baseScenario) {
              try {
                // After commit, data is saved to {base}_latest scenario
                // Load the _latest version to see the committed changes
                const base = baseScenario.replace(/_latest$/, '');
                const latestScenarioName = `${base}_latest`;

                const { gridData: data, dateRange: dates, bayOccupancy } = await loadScenarioData(latestScenarioName, CURRENT_DATE);
                setGridData(data);
                setDateRange(dates);
                setBayOccupancyData(bayOccupancy);
                calculateUtilization(data, dates, CURRENT_DATE);

                // Update active scenario to the _latest version
                setActiveScenarioName(latestScenarioName);
                console.log('[WorkforcePlanning] Data refreshed after replan commit for scenario:', latestScenarioName);
              } catch (err) {
                console.error('[WorkforcePlanning] Error refreshing data:', err);
              }
            }
          }}
        />
      )}

      {/* ================================================================== */}
      {/* ALERT DETAILS MODAL */}
      {/* ================================================================== */}
      {showAlertDetails && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-white rounded-xl shadow-2xl w-[900px] max-h-[80vh] overflow-hidden flex flex-col">
            {/* Modal Header */}
            <div className={`p-4 flex items-center justify-between ${
              allAlertsResolved
                ? 'bg-gradient-to-r from-blue-500 to-blue-600'
                : 'bg-gradient-to-r from-orange-500 to-orange-600'
            }`}>
              <div className="flex items-center gap-3">
                {allAlertsResolved ? (
                  <CheckCircle2 className="text-white" size={24} />
                ) : (
                  <AlertTriangle className="text-white" size={24} />
                )}
                <h3 className="text-xl font-bold text-white">
                  {allAlertsResolved
                    ? `${formatDateForHeader(selectedDate)}: All ${totalAlerts} alerts resolved`
                    : `${formatDateForHeader(selectedDate)} Alerts`
                  }
                </h3>
              </div>
              <button
                onClick={() => {
                  setShowAlertDetails(false);
                  window.location.hash = 'daily-planning';
                  window.location.reload();  // Reload to re-fetch data from DB
                }}
                className="p-2 hover:bg-white/20 rounded-lg transition-colors"
              >
                <X className="text-white" size={24} />
              </button>
            </div>

            {/* Alert Counts */}
            <div className="flex gap-4 p-4 border-b border-gray-200">
              {allAlertsResolved ? (
                <>
                  <div className="bg-green-50 border-2 border-green-200 rounded-lg px-4 py-2">
                    <div className="text-sm font-medium text-green-800">Fixed</div>
                    <div className="text-2xl font-bold text-green-600">{fixedCount}</div>
                  </div>
                  <div className="bg-gray-50 border-2 border-gray-200 rounded-lg px-4 py-2">
                    <div className="text-sm font-medium text-gray-800">No-fix</div>
                    <div className="text-2xl font-bold text-gray-600">{noFixCount}</div>
                  </div>
                </>
              ) : (
                <>
                  <div className="bg-red-50 border-2 border-red-200 rounded-lg px-4 py-2">
                    <div className="text-sm font-medium text-red-800">Open No-show</div>
                    <div className="text-2xl font-bold text-red-600">{noShowCount}</div>
                  </div>
                  <div className="bg-green-50 border-2 border-green-200 rounded-lg px-4 py-2">
                    <div className="text-sm font-medium text-green-800">Open Leaves</div>
                    <div className="text-2xl font-bold text-green-600">{leaveCount}</div>
                  </div>
                  {resolvedAlertCount > 0 && (
                    <div className="bg-blue-50 border-2 border-blue-200 rounded-lg px-4 py-2">
                      <div className="text-sm font-medium text-blue-800">Resolved</div>
                      <div className="text-2xl font-bold text-blue-600">{resolvedAlertCount}</div>
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Tabs */}
            <div className="flex border-b border-gray-200">
              <button
                onClick={() => setAlertDetailsTab('summary')}
                className={`flex-1 px-4 py-3 text-sm font-semibold transition-colors ${
                  alertDetailsTab === 'summary'
                    ? 'text-orange-600 border-b-2 border-orange-600'
                    : 'text-gray-500 hover:text-gray-700'
                }`}
              >
                Summary
              </button>
              <button
                onClick={() => setAlertDetailsTab('recommendations')}
                className={`flex-1 px-4 py-3 text-sm font-semibold transition-colors ${
                  alertDetailsTab === 'recommendations'
                    ? 'text-orange-600 border-b-2 border-orange-600'
                    : 'text-gray-500 hover:text-gray-700'
                }`}
              >
                Recommendations
              </button>
            </div>

            {/* Tab Content */}
            <div className="flex-1 overflow-y-auto p-4">
              {alertDetailsTab === 'summary' && (
                <div className="space-y-4">
                  {/* Tail-level summary */}
                  {tailSummaries.map(summary => (
                    <div
                      key={summary.tailNumber}
                      className="border-2 border-gray-200 rounded-lg p-4"
                    >
                      <div className="flex items-center justify-between mb-3">
                        <div className="flex items-center gap-2">
                          <span className={`px-3 py-1 ${CELL_COLORS.TAIL.bg} ${CELL_COLORS.TAIL.text} rounded-lg font-bold`}>
                            {summary.tailNumber}
                          </span>
                          <span className="text-sm text-gray-600">
                            {summary.noShowCount > 0 && (
                              <span className="text-red-600 font-medium">
                                {summary.noShowCount} no-show{summary.noShowCount > 1 ? 's' : ''}
                              </span>
                            )}
                            {summary.noShowCount > 0 && summary.leaveCount > 0 && ', '}
                            {summary.leaveCount > 0 && (
                              <span className="text-green-600 font-medium">
                                {summary.leaveCount} leave{summary.leaveCount > 1 ? 's' : ''}
                              </span>
                            )}
                          </span>
                        </div>
                      </div>

                      {/* Affected employees */}
                      <div className="grid grid-cols-2 gap-2">
                        {summary.alerts.map(alert => (
                          <div
                            key={alert.empId}
                            className={`px-3 py-2 rounded-lg border ${
                              alert.alertType === 'no-show'
                                ? 'bg-red-50 border-red-200'
                                : 'bg-green-50 border-green-200'
                            }`}
                          >
                            <div className="flex items-center justify-between">
                              <div className="font-medium text-gray-800">{alert.empName}</div>
                              {alert.tailNumber && (
                                <span className="px-2 py-0.5 bg-red-600 text-white rounded text-xs font-bold">
                                  {alert.tailNumber}
                                </span>
                              )}
                            </div>
                            <div className="text-xs text-gray-500">ID: {alert.empId}</div>
                            <div className="flex items-center gap-2 mt-1 flex-wrap">
                              <span className={`text-xs px-2 py-0.5 rounded ${
                                alert.alertType === 'no-show'
                                  ? 'bg-red-200 text-red-800'
                                  : 'bg-green-200 text-green-800'
                              }`}>
                                {alert.alertType === 'no-show' ? 'No-show' : 'Leave'}
                              </span>
                              {alert.plannedCore && (
                                <span className="text-xs text-gray-500">
                                  Core: {alert.plannedCore}
                                </span>
                              )}
                              {alert.plannedSupport && (
                                <span className="text-xs text-gray-500">
                                  Support: {alert.plannedSupport}
                                </span>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {alertDetailsTab === 'recommendations' && (
                <div className="space-y-4">
                  {/* Global actions */}
                  <div className="flex justify-end">
                    {(() => {
                      // Check if any alert is currently loading
                      const anyLoading = alerts.some(alert => {
                        const alertKey = `${alert.empId}-${alert.date}`;
                        return recommendationStates.get(alertKey)?.isLoading;
                      });
                      // Check if all unresolved
                      const hasUnresolved = alerts.some(alert => {
                        const alertKey = `${alert.empId}-${alert.date}`;
                        const state = recommendationStates.get(alertKey);
                        return !state || state.decision_status === 'unresolved';
                      });
                      return (
                        <button
                          onClick={handleNoFixAll}
                          disabled={anyLoading || !hasUnresolved}
                          className={`px-4 py-2 font-medium rounded-lg transition-colors ${
                            anyLoading || !hasUnresolved
                              ? 'bg-gray-100 text-gray-400 cursor-not-allowed'
                              : 'bg-gray-200 text-gray-700 hover:bg-gray-300'
                          }`}
                        >
                          {anyLoading ? 'Saving...' : 'No-fix to all'}
                        </button>
                      );
                    })()}
                  </div>

                  {/* Recommendation table */}
                  <div className="border-2 border-gray-200 rounded-lg overflow-hidden">
                    <table className="w-full">
                      <thead className="bg-gray-100">
                        <tr>
                          <th className="px-4 py-2 text-left text-xs font-semibold text-gray-600">Employee Details</th>
                          <th className="px-4 py-2 text-left text-xs font-semibold text-gray-600">Tail Assigned</th>
                          <th className="px-4 py-2 text-left text-xs font-semibold text-gray-600">Flight/Context</th>
                          <th className="px-4 py-2 text-left text-xs font-semibold text-gray-600">Recommended Replacements</th>
                          <th className="px-4 py-2 text-center text-xs font-semibold text-gray-600">Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {alerts.map(alert => {
                          const alertKey = `${alert.empId}-${alert.date}`;
                          const state = recommendationStates.get(alertKey);
                          const isResolved = state?.decision_status === 'assign_notify' || state?.decision_status === 'no_fix';

                          // Filter out already-selected replacements from candidates
                          const availableCandidates = (state?.candidates || []).filter(
                            c => !selectedReplacementEmpIds.has(c.empId) || state?.selected_replacement?.replacement_id === c.empId
                          );

                          return (
                            <tr
                              key={alertKey}
                              className={`border-t border-gray-200 ${isResolved ? 'bg-gray-50 opacity-70' : ''}`}
                            >
                              <td className="px-4 py-3">
                                <div className="font-medium text-gray-800">{alert.empName}</div>
                                <div className="text-xs text-gray-500">ID: {alert.empId}</div>
                                <span className={`text-xs px-2 py-0.5 rounded ${
                                  alert.alertType === 'no-show'
                                    ? 'bg-red-200 text-red-800'
                                    : 'bg-green-200 text-green-800'
                                }`}>
                                  {alert.alertType === 'no-show' ? 'No-show' : 'Leave'}
                                </span>
                              </td>
                              <td className="px-4 py-3">
                                <span className="px-2 py-1 bg-red-600 text-white rounded font-bold text-sm">
                                  {alert.tailNumber || 'N/A'}
                                </span>
                              </td>
                              <td className="px-4 py-3 text-sm text-gray-600">
                                {alert.tailNumber}: {alert.plannedCore || 'N/A'} short by 1
                              </td>
                              <td className="px-4 py-3">
                                {state?.isLoading ? (
                                  <div className="animate-pulse bg-gray-200 h-8 rounded"></div>
                                ) : isResolved ? (
                                  <div className="text-sm">
                                    {state?.decision_status === 'assign_notify' ? (
                                      <span className="text-green-600 font-medium">
                                        Assigned: {state.selected_replacement?.replacement_name}
                                      </span>
                                    ) : (
                                      <span className="text-gray-500">No-fix applied</span>
                                    )}
                                    {state?.message && (
                                      <div className="text-xs text-gray-500 mt-1">{state.message}</div>
                                    )}
                                  </div>
                                ) : (
                                  <select
                                    className="w-full px-2 py-1 border border-gray-300 rounded text-sm"
                                    value={pendingSelections.get(alertKey)?.empId || ''}
                                    onChange={(e) => {
                                      if (e.target.value) {
                                        const candidate = availableCandidates.find(c => c.empId === e.target.value);
                                        if (candidate) {
                                          setPendingSelections(prev => {
                                            const newMap = new Map(prev);
                                            newMap.set(alertKey, candidate);
                                            return newMap;
                                          });
                                        }
                                      } else {
                                        setPendingSelections(prev => {
                                          const newMap = new Map(prev);
                                          newMap.delete(alertKey);
                                          return newMap;
                                        });
                                      }
                                    }}
                                  >
                                    <option value="">Select replacement...</option>
                                    {availableCandidates.map(candidate => (
                                      <option key={candidate.empId} value={candidate.empId}>
                                        {candidate.profileText}
                                      </option>
                                    ))}
                                  </select>
                                )}
                              </td>
                              <td className="px-4 py-3">
                                <div className="flex items-center justify-center gap-2">
                                  {isResolved ? (
                                    state?.decision_status === 'assign_notify' ? (
                                      <Check className="text-green-500" size={20} />
                                    ) : (
                                      <XCircle className="text-gray-400" size={20} />
                                    )
                                  ) : (
                                    <>
                                      <button
                                        onClick={() => {
                                          const pendingCandidate = pendingSelections.get(alertKey);
                                          if (pendingCandidate) {
                                            handleApplyFix(alert, pendingCandidate);
                                            // Clear pending selection after applying
                                            setPendingSelections(prev => {
                                              const newMap = new Map(prev);
                                              newMap.delete(alertKey);
                                              return newMap;
                                            });
                                          }
                                        }}
                                        disabled={!pendingSelections.has(alertKey) || state?.isLoading}
                                        className={`px-3 py-1 rounded text-xs font-medium transition-colors ${
                                          state?.isLoading
                                            ? 'bg-gray-200 text-gray-400 cursor-not-allowed'
                                            : pendingSelections.has(alertKey)
                                              ? 'bg-blue-600 text-white hover:bg-blue-700'
                                              : 'bg-gray-200 text-gray-400 cursor-not-allowed'
                                        }`}
                                      >
                                        {state?.isLoading ? 'Saving...' : 'Assign & Notify'}
                                      </button>
                                      <button
                                        onClick={() => handleNoFix(alert)}
                                        disabled={state?.isLoading}
                                        className={`px-3 py-1 border rounded text-xs font-medium transition-colors ${
                                          state?.isLoading
                                            ? 'border-gray-200 bg-gray-100 text-gray-400 cursor-not-allowed'
                                            : 'border-gray-300 text-gray-600 hover:bg-gray-100'
                                        }`}
                                      >
                                        {state?.isLoading ? 'Saving...' : 'No-Fix'}
                                      </button>
                                    </>
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>

            {/* Modal Footer */}
            <div className="border-t border-gray-200 p-4 flex justify-end">
              <button
                onClick={() => {
                  setShowAlertDetails(false);
                  // Set hash to daily-planning before reload to stay on Workforce Planning tab
                  window.location.hash = 'daily-planning';
                  window.location.reload();  // Reload to re-fetch data from DB
                }}
                className="px-6 py-2 bg-gray-800 text-white font-semibold rounded-lg hover:bg-gray-900 transition-colors"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Employee Detail Drawer */}
      <EmployeeDetailDrawer
        isOpen={showEmployeeDrawer}
        onClose={() => setShowEmployeeDrawer(false)}
        employee={selectedEmployee}
        selectedDate={selectedDate}
      />

      {/* SETTINGS POPUP - Active Scenario */}
      {/* {showSettingsPopup && (
        <div className="fixed inset-0 bg-black/30 flex items-center justify-center z-50">
          <div className="w-[420px] rounded-2xl bg-white shadow-xl border border-gray-200 overflow-hidden"> */}
      {/* Top Accent */}
      {/* <div className="h-1 bg-gradient-to-r from-emerald-400 to-blue-500" /> */}

      {/* Header */}
      {/* <div className="px-6 pt-6 pb-3">
              <div className="flex items-center justify-between">
                <h2 className="text-2xl font-bold text-teal-700">
                  Active Scenario
                </h2>
                <button
                  onClick={() => setShowSettingsPopup(false)}
                  className="text-gray-400 hover:text-gray-600"
                >
                  <X size={20} />
                </button>
              </div>
              <p className="text-sm text-gray-500 mt-1">
                Configure and manage your active planning scenario
              </p>
            </div> */}

      {/* Content */}
      {/* <div className="px-6 pb-6">
              <label className="block text-sm font-semibold text-gray-700 mb-2">
                Current Active Scenario
              </label>

              <div className="relative mb-6">
                <select
                  value={activeScenario}
                  onChange={(e) => setActiveScenario(e.target.value)}
                  className="w-full h-11 px-4 pr-10 rounded-xl border border-gray-300 bg-white text-sm font-medium focus:outline-none focus:ring-2 focus:ring-teal-500"
                >
                  <option value="" disabled>
                    -- Select a scenario --
                  </option>
                  {savedScenarios.map((scenario) => (
                    <option key={scenario.id} value={scenario.id}>
                      {scenario.source === 'ai' ? '🤖 ' : ''}{scenario.scenario_name} {scenario.status === 'completed' ? '✓' : scenario.status === 'failed' ? '✗' : scenario.status === 'draft' ? '📝' : scenario.status === 'legacy' ? '📋' : ''}
                    </option>
                  ))}
                </select>
              </div> */}

      {/* Set Active Button */}
      {/* <div className="flex justify-center">
                <button
                  onClick={async () => {
                    if (!activeScenario) return;

                    // Find the scenario to get its name
                    const scenario = savedScenarios.find(s => s.id === activeScenario);
                    if (!scenario) return;

                    setIsLoadingScenario(true);
                    try {
                      // 1. Deactivate all existing active scenarios in DB
                      await supabase
                        .from('scenario_active_state')
                        .update({ isactive: false, updated_at: new Date().toISOString() })
                        .eq('isactive', true);

                      // 2. Activate the selected scenario in DB (upsert)
                      const { error } = await supabase
                        .from('scenario_active_state')
                        .upsert({
                          scenario_name: scenario.scenario_name,
                          isactive: true,
                          updated_at: new Date().toISOString(),
                        }, { onConflict: 'scenario_name' });

                      if (error) {
                        console.error('Error setting active scenario:', error);
                        alert('Failed to set active scenario');
                        setIsLoadingScenario(false);
                        return;
                      }

                      console.log('[Scenario] Set active in DB:', scenario.scenario_name);

                      // 3. Reload the page to reflect the new active scenario
                      // Set hash to preserve current tab (Workforce Planning = daily-planning)
                      window.location.hash = 'daily-planning';
                      window.location.reload();
                    } catch (err) {
                      console.error('Error setting active scenario:', err);
                      alert('Failed to set active scenario');
                      setIsLoadingScenario(false);
                    }
                  }}
                  disabled={!activeScenario || isLoadingScenario}
                  className={`flex items-center gap-2 px-6 py-3 rounded-full font-semibold shadow-md transition ${
                    activeScenario && !isLoadingScenario
                      ? 'bg-teal-500 hover:bg-teal-600 text-white cursor-pointer'
                      : 'bg-gray-300 text-gray-500 cursor-not-allowed'
                  }`}
                >
                  {isLoadingScenario ? (
                    <>
                      <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                      Loading...
                    </>
                  ) : (
                    <>
                      <Play className="w-4 h-4" />
                      Set Active
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )} */}

      {/* ROSTER EDIT MODAL */}
      {editModalOpen && editingCell && (
        <div className="fixed inset-0 bg-black/30 flex items-center justify-center z-50">
          <div className="w-[400px] rounded-2xl bg-white shadow-xl border border-gray-200 overflow-hidden">
            {/* Top Accent - Red to indicate editing */}
            <div className="h-1 bg-gradient-to-r from-blue-400 to-blue-600" />

            {/* Header */}
            <div className="px-6 pt-6 pb-3">
              <div className="flex items-center justify-between">
                <h2 className="text-xl font-bold text-blue-700 flex items-center gap-2">
                  <Pencil className="w-5 h-5" />
                  Edit Roster Cell
                </h2>
                <button
                  onClick={handleCancelEdit}
                  className="text-gray-400 hover:text-gray-600"
                >
                  <X size={20} />
                </button>
              </div>
              <p className="text-sm text-gray-500 mt-1">
                {editingCell.empName} • {formatDateForDetailsHeader(editingCell.date)}
              </p>
            </div>

            {/* Content */}
            <div className="px-6 pb-6">
              {/* Current Value Display */}
              <div className="mb-4 p-3 bg-gray-50 rounded-lg border border-gray-200">
                <span className="text-xs text-gray-500 uppercase tracking-wide">Current Value</span>
                <div className="text-sm font-medium text-gray-700 mt-1">
                  {editingCell.currentValue || <span className="text-gray-400 italic">Empty</span>}
                </div>
              </div>

              {/* New Value Input */}
              <label className="block text-sm font-semibold text-gray-700 mb-2">
                New Value
              </label>
              <input
                type="text"
                value={editValue}
                onChange={(e) => setEditValue(e.target.value.toUpperCase())}
                placeholder="Enter new value (e.g., AL, DO, tail number)"
                className="w-full h-11 px-4 rounded-xl border border-gray-300 bg-white text-sm font-medium focus:outline-none focus:ring-2 focus:ring-blue-500 uppercase"
                autoFocus
              />

              {/* Quick select buttons for common codes */}
              <div className="mt-3 flex flex-wrap gap-1">
                {VALID_ROSTER_CODES.slice(0, 8).map((code) => (
                  <button
                    key={code}
                    onClick={() => setEditValue(code)}
                    className={`px-2 py-1 text-xs rounded border ${
                      editValue === code
                        ? 'bg-red-100 border-red-400 text-red-700'
                        : 'bg-gray-50 border-gray-200 text-gray-600 hover:bg-gray-100'
                    }`}
                  >
                    {code}
                  </button>
                ))}
              </div>

              {/* Error Message */}
              {editError && (
                <div className="mt-3 p-2 bg-red-50 border border-red-200 rounded-lg text-sm text-red-600">
                  {editError}
                </div>
              )}

              {/* Action Buttons */}
              <div className="flex items-center justify-between mt-6 gap-3">
                {/* Revert Button (only if there's an existing edit) */}
                {rosterEdits.has(`${editingCell.empId}-${editingCell.date}`) && (
                  <button
                    onClick={async () => {
                      await handleRevertEdit(editingCell.empId, editingCell.date);
                      handleCancelEdit();
                    }}
                    className="flex items-center gap-1 px-3 py-2 rounded-lg text-sm font-medium text-gray-600 hover:bg-gray-100 border border-gray-200"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Revert
                  </button>
                )}
                <div className="flex-1"></div>
                <button
                  onClick={handleCancelEdit}
                  className="px-4 py-2 rounded-lg text-sm font-medium text-gray-600 hover:bg-gray-100 border border-gray-200"
                >
                  Cancel
                </button>
                <button
                  onClick={handleSaveEdit}
                  disabled={isEditSaving || !editValue.trim()}
                  className="flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isEditSaving ? (
                    <>
                      <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin"></div>
                      Saving...
                    </>
                  ) : (
                    <>
                      <Check className="w-4 h-4" />
                      Save Edit
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default WorkforcePlanning;