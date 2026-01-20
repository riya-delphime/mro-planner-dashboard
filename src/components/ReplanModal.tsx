/**
 * ReplanModal Component
 *
 * A side panel for replanning workforce assignments with:
 * - Single date range slider (supports single day or range selection)
 * - Tail dropdown filtered by active visits in the date range
 * - Core/Support team cards with drag-and-drop reassignment
 * - Suggested employees and recommended technicians sections
 * - Commit logic to save changes to scenario_action_log
 *
 * Uses data from planning_master_fn_v2 via gridData prop
 */

import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { X, ChevronDown, User, Calendar, Check, Save, AlertTriangle } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { formatDateForHeader, isTailNumber, type WorkforceGridRow } from '../lib/workforcePlanningData';

// Interfaces
interface TailInfo {
  tailNum: string;
  bay?: string;
  inductionDate: string;
  etsDate: string;
}

interface TeamMember {
  empId: string;
  empName: string;
  title: string;
  team: string;
  yearsOfExperience?: number;
  mostWorkedAircraft?: string;
  licenses?: string[];
  licenseCount?: number;
}


// Change tracking interface
interface ChangeDetails {
  empName: string;
  tailNum: string;
  dates: string[];
}

interface ReplanModalProps {
  isOpen: boolean;
  onClose: () => void;
  dateRange: string[];
  currentDate: string;
  gridData: WorkforceGridRow[];
  originalGridData?: WorkforceGridRow[] | null;  // Original data before any optimistic updates (for restoring values on remove)
  activeScenario: string;
  activeScenarioName?: string;  // The actual scenario name from DB (e.g., 'bay_fixes'), not UUID
  onDataRefresh?: () => void;
  onTailSelect?: (tail: string) => void;
  onDateRangeSelect?: (dates: string[]) => void;
  onSingleDateSelect?: (date: string | null) => void;  // When a specific date chip is clicked
  onOptimisticUpdate?: (updatedGridData: WorkforceGridRow[]) => void;  // Real-time grid updates without DB commit
}

export function ReplanModal({
  isOpen,
  onClose,
  dateRange,
  currentDate,
  gridData,
  originalGridData,
  activeScenario,
  activeScenarioName,
  onDataRefresh,
  onTailSelect,
  onDateRangeSelect,
  onSingleDateSelect,
  onOptimisticUpdate,
}: ReplanModalProps) {
  // Slider state
  const [rangeStart, setRangeStart] = useState<number>(0);
  const [rangeEnd, setRangeEnd] = useState<number>(0);
  const [isDraggingStart, setIsDraggingStart] = useState(false);
  const [isDraggingEnd, setIsDraggingEnd] = useState(false);
  const sliderRef = useRef<HTMLDivElement>(null);

  // Tail selection state
  const [selectedTail, setSelectedTail] = useState<string>('');
  const [showTailDropdown, setShowTailDropdown] = useState(false);
  const [tailSearchQuery, setTailSearchQuery] = useState('');

  // Team data state
  const [coreTeam, setCoreTeam] = useState<TeamMember[]>([]);
  const [supportTeam, setSupportTeam] = useState<TeamMember[]>([]);
  const [suggestedEngineers, setSuggestedEngineers] = useState<TeamMember[]>([]);
  const [suggestedTechnicians, setSuggestedTechnicians] = useState<TeamMember[]>([]);
  const [isLoadingSuggestions, setIsLoadingSuggestions] = useState(false);

  // Drag state
  const [draggedItem, setDraggedItem] = useState<{ member: TeamMember; source: string } | null>(null);
  const [hoveredCard, setHoveredCard] = useState<string | null>(null);
  const [activeDropZone, setActiveDropZone] = useState<string | null>(null);

  // Filter date state
  const [filterDate, setFilterDate] = useState<string | null>(null);

  // Change tracking state for commit
  const [addedToCoreDetails, setAddedToCoreDetails] = useState<Map<string, ChangeDetails>>(new Map());
  const [removedFromCoreDetails, setRemovedFromCoreDetails] = useState<Map<string, ChangeDetails>>(new Map());
  const [addedToSupportDetails, setAddedToSupportDetails] = useState<Map<string, ChangeDetails>>(new Map());
  const [removedFromSupportDetails, setRemovedFromSupportDetails] = useState<Map<string, ChangeDetails>>(new Map());
  const [isCommitting, setIsCommitting] = useState(false);

  // Track original team members for change detection
  const [originalCoreTeam, setOriginalCoreTeam] = useState<Map<string, TeamMember>>(new Map());
  const [originalSupportTeam, setOriginalSupportTeam] = useState<Map<string, TeamMember>>(new Map());

  // Valid tails from visits (so dropdown shows tails even if no one is assigned)
  const [visitTails, setVisitTails] = useState<TailInfo[]>([]);

  // Pagination state for suggested sections (show 5 at a time)
  const [engineerPage, setEngineerPage] = useState(0);
  const [technicianPage, setTechnicianPage] = useState(0);
  const SUGGESTIONS_PER_PAGE = 5;

  // Search filter for suggested sections
  const [suggestedSearchQuery, setSuggestedSearchQuery] = useState('');

  // Confirmation dialog for core reassignment warning
  const [coreReassignWarning, setCoreReassignWarning] = useState<{
    member: TeamMember;
    source: string;
    existingCoreTail: string;
  } | null>(null);

  // Context menu state for right-click actions
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    member: TeamMember;
    source: 'core' | 'support';
  } | null>(null);

  // Filtered suggested lists based on search query (case-insensitive regex)
  const filteredEngineers = useMemo(() => {
    if (!suggestedSearchQuery.trim()) return suggestedEngineers;
    try {
      const regex = new RegExp(suggestedSearchQuery.trim(), 'i');
      return suggestedEngineers.filter(e => regex.test(e.empName));
    } catch {
      // Invalid regex, fall back to simple lowercase includes
      const query = suggestedSearchQuery.toLowerCase();
      return suggestedEngineers.filter(e => e.empName.toLowerCase().includes(query));
    }
  }, [suggestedEngineers, suggestedSearchQuery]);

  const filteredTechnicians = useMemo(() => {
    if (!suggestedSearchQuery.trim()) return suggestedTechnicians;
    try {
      const regex = new RegExp(suggestedSearchQuery.trim(), 'i');
      return suggestedTechnicians.filter(t => regex.test(t.empName));
    } catch {
      // Invalid regex, fall back to simple lowercase includes
      const query = suggestedSearchQuery.toLowerCase();
      return suggestedTechnicians.filter(t => t.empName.toLowerCase().includes(query));
    }
  }, [suggestedTechnicians, suggestedSearchQuery]);

  // Get future dates only
  const futureDates = useMemo(() => {
    const future = dateRange.filter(d => d > currentDate);
    console.log('[ReplanModal] dateRange:', dateRange.length, 'futureDates:', future.length, 'gridData rows:', gridData.length);
    // Debug: Check if gridData has dateDetails for future dates
    if (gridData.length > 0 && future.length > 0) {
      const sampleRow = gridData[0];
      const sampleDate = future[0];
      const hasDetails = sampleRow.dateDetails.get(sampleDate);
      console.log('[ReplanModal] Sample dateDetails for', sampleDate, ':', hasDetails ? 'exists' : 'MISSING', hasDetails);

      // Debug: Find Carson Ryan and check his May 1 data
      const carsonRow = gridData.find(r => r.name.toLowerCase().includes('carson'));
      if (carsonRow) {
        const carsonMay1 = carsonRow.dateDetails.get('2022-05-01');
        console.log('[ReplanModal] Carson Ryan May 1 data:', carsonMay1);
        console.log('[ReplanModal] Carson Ryan all dates with A6-ETB:',
          Array.from(carsonRow.dateDetails.entries())
            .filter(([_, v]) => v.plannedCore === 'A6-ETB' || v.plannedSupport === 'A6-ETB')
            .map(([d, v]) => ({ date: d, core: v.plannedCore, support: v.plannedSupport }))
        );
      }
    }
    return future;
  }, [dateRange, currentDate, gridData]);

  // Initialize range to first week
  useEffect(() => {
    if (futureDates.length > 0) {
      setRangeStart(0);
      setRangeEnd(Math.min(6, futureDates.length - 1));
    }
  }, [futureDates]);

  // Get selected date range
  const selectedDates = useMemo(() => {
    if (futureDates.length === 0) return [];
    const start = Math.min(rangeStart, rangeEnd);
    const end = Math.max(rangeStart, rangeEnd);
    return futureDates.slice(start, end + 1);
  }, [futureDates, rangeStart, rangeEnd]);

  // Fetch valid tails from visit_planning_combined for the selected date range
  // This ensures tails appear in dropdown even if no employees are currently assigned
  useEffect(() => {
    async function fetchVisitTails() {
      if (selectedDates.length === 0) {
        setVisitTails([]);
        return;
      }

      const startDate = selectedDates[0];
      const endDate = selectedDates[selectedDates.length - 1];

      const { data, error } = await supabase
        .from('visit_planning_combined')
        .select('tail_num, induction_date, ets_date')
        .lte('induction_date', endDate)
        .gte('ets_date', startDate);

      if (error) {
        console.error('[ReplanModal] Error fetching visit tails:', error);
        return;
      }

      if (!data || data.length === 0) {
        setVisitTails([]);
        return;
      }

      // Convert to TailInfo format
      const tails: TailInfo[] = data.map((visit: { tail_num: string; induction_date: string; ets_date: string }) => ({
        tailNum: visit.tail_num,
        inductionDate: visit.induction_date,
        etsDate: visit.ets_date,
      }));

      console.log('[ReplanModal] Visit tails for date range:', tails.map(t => t.tailNum));
      setVisitTails(tails);
    }

    fetchVisitTails();
  }, [selectedDates]);

  // Extract active tails from gridData for the selected date range
  // Also include visit-based tails so dropdown shows tails even if no one is assigned
  const activeTails = useMemo(() => {
    if (selectedDates.length === 0) return visitTails;  // Return visit tails even if no gridData
    const tailMap = new Map<string, TailInfo>();

    // First, add all tails from visits (these are always valid)
    visitTails.forEach(vt => {
      tailMap.set(vt.tailNum, vt);
    });

    const addTail = (tail: string, date: string) => {
      if (!tailMap.has(tail)) {
        tailMap.set(tail, { tailNum: tail, inductionDate: date, etsDate: date });
      } else {
        const existing = tailMap.get(tail)!;
        if (date < existing.inductionDate) existing.inductionDate = date;
        if (date > existing.etsDate) existing.etsDate = date;
      }
    };

    selectedDates.forEach(date => {
      gridData.forEach(row => {
        // Check displayValue (actual task shown in cells)
        const cellData = row.dailyData.get(date);
        if (cellData?.displayValue && isTailNumber(cellData.displayValue)) {
          addTail(cellData.displayValue, date);
        }

        // Check plannedCore and plannedSupport from dateDetails
        const dateDetails = row.dateDetails.get(date);
        if (dateDetails) {
          if (dateDetails.plannedCore && isTailNumber(dateDetails.plannedCore)) {
            addTail(dateDetails.plannedCore, date);
          }
          if (dateDetails.plannedSupport && isTailNumber(dateDetails.plannedSupport)) {
            addTail(dateDetails.plannedSupport, date);
          }
        }
      });
    });

    console.log('[ReplanModal] Active tails found:', Array.from(tailMap.keys()), '(includes visit tails:', visitTails.length, ')');
    return Array.from(tailMap.values()).sort((a, b) => a.tailNum.localeCompare(b.tailNum));
  }, [selectedDates, gridData, visitTails]);

  // Filter tails by search query
  const filteredTails = useMemo(() => {
    if (!tailSearchQuery) return activeTails;
    const query = tailSearchQuery.toLowerCase();
    return activeTails.filter(t => t.tailNum.toLowerCase().includes(query));
  }, [activeTails, tailSearchQuery]);

  // Auto-select first tail
  useEffect(() => {
    if (activeTails.length > 0 && !selectedTail) {
      setSelectedTail(activeTails[0].tailNum);
    } else if (activeTails.length > 0 && selectedTail && !activeTails.find(t => t.tailNum === selectedTail)) {
      setSelectedTail(activeTails[0].tailNum);
    }
  }, [activeTails, selectedTail]);

  // Notify parent when tail selection changes
  useEffect(() => {
    if (selectedTail && onTailSelect) {
      onTailSelect(selectedTail);
    }
  }, [selectedTail, onTailSelect]);

  // Notify parent when date range changes
  useEffect(() => {
    if (selectedDates.length > 0 && onDateRangeSelect) {
      onDateRangeSelect(selectedDates);
    }
  }, [selectedDates, onDateRangeSelect]);

  // Dates to use for filtering team cards
  const effectiveDatesForCards = useMemo(() => {
    if (filterDate && selectedDates.includes(filterDate)) {
      return [filterDate];
    }
    return selectedDates;
  }, [filterDate, selectedDates]);

  // Track previous tail/dates to know when to reset change tracking
  const prevTailRef = useRef<string>('');
  const prevDatesRef = useRef<string>('');

  // Extract team data from gridData when tail or dates change
  useEffect(() => {
    if (!selectedTail || effectiveDatesForCards.length === 0 || gridData.length === 0) {
      setCoreTeam([]);
      setSupportTeam([]);
      setOriginalCoreTeam(new Map());
      setOriginalSupportTeam(new Map());
      setAddedToCoreDetails(new Map());
      setRemovedFromCoreDetails(new Map());
      setAddedToSupportDetails(new Map());
      setRemovedFromSupportDetails(new Map());
      return;
    }

    const coreMembers = new Map<string, TeamMember>();
    const supportMembers = new Map<string, TeamMember>();
    const selectedTailUpper = selectedTail.toUpperCase().trim();

    // Debug: collect sample values
    const sampleValues: { emp: string; date: string; core: string; support: string }[] = [];

    effectiveDatesForCards.forEach(date => {
      gridData.forEach(row => {
        const dateDetails = row.dateDetails.get(date);
        if (!dateDetails) return;

        // Collect samples for first few
        if (sampleValues.length < 10 && (dateDetails.plannedCore || dateDetails.plannedSupport)) {
          sampleValues.push({
            emp: row.name,
            date,
            core: dateDetails.plannedCore || '',
            support: dateDetails.plannedSupport || ''
          });
        }

        // Case-insensitive comparison
        const coreUpper = (dateDetails.plannedCore || '').toUpperCase().trim();
        const supportUpper = (dateDetails.plannedSupport || '').toUpperCase().trim();
        // Support can have multiple tails separated by / - check if selected tail is in the list
        const supportTails = supportUpper.split('/').map(t => t.trim()).filter(t => t && t !== 'AV');

        // Add to core team if planned_core matches selected tail
        if (coreUpper === selectedTailUpper && !coreMembers.has(row.empId)) {
          coreMembers.set(row.empId, { empId: row.empId, empName: row.name, title: row.role, team: row.team });
        }
        // Add to support team if planned_support contains selected tail (can have multiple tails)
        // Allow employee to be in BOTH core and support if they support this tail
        if ((supportUpper === selectedTailUpper || supportTails.includes(selectedTailUpper)) && !supportMembers.has(row.empId)) {
          supportMembers.set(row.empId, { empId: row.empId, empName: row.name, title: row.role, team: row.team });
        }
      });
    });

    console.log('[ReplanModal] Selected tail:', selectedTail, '| Dates:', effectiveDatesForCards);
    console.log('[ReplanModal] Sample dateDetails:', sampleValues);
    console.log('[ReplanModal] Found - Core:', coreMembers.size, 'Support:', supportMembers.size);

    // Debug: Log core team titles
    const titleCounts = new Map<string, number>();
    coreMembers.forEach(m => {
      titleCounts.set(m.title || '(empty)', (titleCounts.get(m.title || '(empty)') || 0) + 1);
    });
    console.log('[ReplanModal] Core team title distribution:', Object.fromEntries(titleCounts), 'for tail:', selectedTail);

    // Always update current teams from gridData (so optimistic updates are reflected)
    setCoreTeam(Array.from(coreMembers.values()));
    setSupportTeam(Array.from(supportMembers.values()));

    // Only reset original teams and change tracking when tail or dates actually change
    // (not when gridData changes from optimistic updates)
    const currentDatesKey = effectiveDatesForCards.join(',');
    const tailOrDatesChanged = prevTailRef.current !== selectedTail || prevDatesRef.current !== currentDatesKey;

    if (tailOrDatesChanged) {
      console.log('[ReplanModal] Tail/dates changed, resetting change tracking');
      setOriginalCoreTeam(new Map(coreMembers));
      setOriginalSupportTeam(new Map(supportMembers));
      setAddedToCoreDetails(new Map());
      setRemovedFromCoreDetails(new Map());
      setAddedToSupportDetails(new Map());
      setRemovedFromSupportDetails(new Map());

      // Reset pagination when tail changes
      setEngineerPage(0);
      setTechnicianPage(0);

      fetchSuggestedEngineers(selectedTail, coreMembers, supportMembers);
      fetchSuggestedTechnicians(coreMembers, supportMembers, selectedTail);

      prevTailRef.current = selectedTail;
      prevDatesRef.current = currentDatesKey;
    }
  }, [selectedTail, effectiveDatesForCards, gridData]);

  // Helper: Check if an employee is available (not on leave/off) for the selected dates
  // Returns true if the employee has a working shift (non-roster-like) on at least one of the selected dates
  const isEmployeeAvailableForDates = (row: WorkforceGridRow, dates: string[]): boolean => {
    // Check if employee has roster-like code (off/leave with duration_hours = 0) on ALL selected dates
    // If they have at least one working day, they're available
    for (const date of dates) {
      const cellData = row.dailyData.get(date);
      // If not roster-like, they're working on this date
      if (cellData && !cellData.isRosterLike) {
        return true;
      }
    }
    // All dates are roster-like (off/leave) - not available
    return false;
  };

  // Fetch suggested engineers using get_emp_360_for_tail_excluding RPC
  // Also include engineers who have historically worked on this tail from gridData
  const fetchSuggestedEngineers = async (tailNum: string, coreMembers: Map<string, TeamMember>, supportMembers: Map<string, TeamMember>) => {
    setIsLoadingSuggestions(true);
    try {
      const excludeIds = new Set([...Array.from(coreMembers.keys()), ...Array.from(supportMembers.keys())]);
      const excludeNames = [...Array.from(coreMembers.values()).map(m => m.empName), ...Array.from(supportMembers.values()).map(m => m.empName)];
      console.log('[ReplanModal] Fetching suggested engineers for tail:', tailNum, 'excluding:', excludeNames);

      // 1. Get engineers from license matching (RPC)
      const { data: rpcData, error: rpcError } = await supabase.rpc('get_emp_360_for_tail_excluding', { p_tail_num: tailNum, p_exclude_emp_names: excludeNames });
      console.log('[ReplanModal] Suggested engineers RPC result:', { data: rpcData, error: rpcError, dataLength: rpcData?.length });

      const rpcEngineers: TeamMember[] = (!rpcError && rpcData) ? rpcData.map((row: any) => ({
        empId: row.emp_id,
        empName: row.emp_name,
        title: row.title || 'ENGR',
        team: row.team || 'N/A',
        yearsOfExperience: row.years_of_experience,
        mostWorkedAircraft: row.most_worked_aircraft,
        licenseCount: row.license_count
      })) : [];

      // 2. Find engineers who have historically worked on this tail from gridData (past dates)
      const tailUpper = tailNum.toUpperCase();
      const historicalEngineers = new Map<string, TeamMember>();
      const today = new Date().toISOString().split('T')[0];

      gridData.forEach(row => {
        // Skip if already in core/support or already found via RPC
        if (excludeIds.has(row.empId)) return;
        if (rpcEngineers.some(e => e.empId === row.empId)) return;
        if (historicalEngineers.has(row.empId)) return;

        // Only consider engineers (ENGR, CC roles)
        const roleUpper = (row.role || '').toUpperCase();
        if (roleUpper !== 'ENGR' && roleUpper !== 'CC' && roleUpper !== 'ENGINEER') return;

        // Check past dates for this tail in plannedCore/plannedSupport or displayValue
        let workedOnTail = false;
        row.dateDetails.forEach((details, date) => {
          if (date >= today) return; // Only past dates
          const coreUpper = (details.plannedCore || '').toUpperCase();
          const supportUpper = (details.plannedSupport || '').toUpperCase();
          if (coreUpper === tailUpper || supportUpper === tailUpper) {
            workedOnTail = true;
          }
        });

        if (!workedOnTail) {
          row.dailyData.forEach((cellData, date) => {
            if (date >= today) return;
            const cellValue = cellData.displayValue?.toUpperCase() || '';
            if (cellValue === tailUpper) {
              workedOnTail = true;
            }
          });
        }

        if (workedOnTail && isEmployeeAvailableForDates(row, effectiveDatesForCards)) {
          historicalEngineers.set(row.empId, {
            empId: row.empId,
            empName: row.name,
            title: row.role || 'ENGR',
            team: row.team
          });
        }
      });

      console.log('[ReplanModal] Historical engineers who worked on tail:', Array.from(historicalEngineers.values()).map(e => e.empName));

      // Filter RPC results - exclude those who are off/leave on selected dates
      const availableRpcEngineers = rpcEngineers.filter(eng => {
        const row = gridData.find(r => r.empId === eng.empId);
        if (!row) return true; // If not in gridData, assume available
        return isEmployeeAvailableForDates(row, effectiveDatesForCards);
      });

      console.log('[ReplanModal] RPC engineers after availability filter:', availableRpcEngineers.length, '(from', rpcEngineers.length, ')');

      // Combine: historical first (they have experience), then RPC results
      const historicalList = Array.from(historicalEngineers.values());
      const combined = [...historicalList, ...availableRpcEngineers];

      // Dedupe by empId and limit to 5
      const seen = new Set<string>();
      const uniqueEngineers: TeamMember[] = [];
      for (const eng of combined) {
        if (!seen.has(eng.empId)) {
          seen.add(eng.empId);
          uniqueEngineers.push(eng);
        }
      }

      console.log('[ReplanModal] Setting suggested engineers (historical + RPC):', uniqueEngineers.length, uniqueEngineers.map(e => e.empName));
      setSuggestedEngineers(uniqueEngineers);  // No limit - pagination handles display
    } catch (err) {
      console.error('Error fetching suggested engineers:', err);
    } finally {
      setIsLoadingSuggestions(false);
    }
  };

  // Fetch suggested technicians: combines historical workers + RPC recommendations
  // Priority: 1) Technicians who worked on this tail in the past (from gridData)
  //           2) RPC-recommended technicians based on current core team
  const fetchSuggestedTechnicians = async (
    coreMembers: Map<string, TeamMember>,
    supportMembers: Map<string, TeamMember>,
    tailNum: string
  ) => {
    const excludeIds = new Set([
      ...Array.from(coreMembers.keys()),
      ...Array.from(supportMembers.keys())
    ]);
    console.log('[ReplanModal] Excluding', excludeIds.size, 'employees already in core/support');

    const tailUpper = tailNum.toUpperCase();
    const today = new Date().toISOString().split('T')[0];

    // 1. Find technicians who have historically worked on this tail (past dates from gridData)
    const historicalTechs = new Map<string, TeamMember>();

    gridData.forEach(row => {
      if (excludeIds.has(row.empId)) return;
      if (historicalTechs.has(row.empId)) return;

      // Only consider technicians
      const roleUpper = (row.role || '').toUpperCase();
      if (roleUpper !== 'TECH' && roleUpper !== 'TECHNICIAN') return;

      // Check past dates for this tail
      let workedOnTail = false;
      row.dateDetails.forEach((details, date) => {
        if (date >= today) return; // Only past dates
        const coreUpper = (details.plannedCore || '').toUpperCase();
        const supportUpper = (details.plannedSupport || '').toUpperCase();
        if (coreUpper === tailUpper || supportUpper === tailUpper) {
          workedOnTail = true;
        }
      });

      if (!workedOnTail) {
        row.dailyData.forEach((cellData, date) => {
          if (date >= today) return;
          const cellValue = cellData.displayValue?.toUpperCase() || '';
          if (cellValue === tailUpper) {
            workedOnTail = true;
          }
        });
      }

      if (workedOnTail && isEmployeeAvailableForDates(row, effectiveDatesForCards)) {
        historicalTechs.set(row.empId, {
          empId: row.empId,
          empName: row.name,
          title: 'TECH',
          team: row.team
        });
      }
    });

    console.log('[ReplanModal] Historical technicians who worked on tail:', Array.from(historicalTechs.values()).map(t => t.empName));

    // 2. Get RPC recommendations based on core technicians
    let rpcTechs: TeamMember[] = [];
    const coreTechnicianNames = Array.from(coreMembers.values())
      .filter(m => m.title === 'TECH')
      .map(m => m.empName);

    if (coreTechnicianNames.length > 0) {
      try {
        console.log('[ReplanModal] Calling get_union_recommended_techs with:', coreTechnicianNames);
        const { data, error } = await supabase.rpc('get_union_recommended_techs', { p_names: coreTechnicianNames });
        console.log('[ReplanModal] Suggested technicians RPC result:', { data, error, dataLength: data?.length });

        if (!error && data && data.length > 0) {
          rpcTechs = data.map((row: any) => ({
            empId: row.recommended_id || '',
            empName: row.recommended_name || '',
            title: 'TECH',
            team: ''
          }));
        }
      } catch (err) {
        console.error('[ReplanModal] Exception fetching suggested technicians:', err);
      }
    }

    // Filter RPC results - exclude those who are off/leave on selected dates
    const availableRpcTechs = rpcTechs.filter(tech => {
      const row = gridData.find(r => r.empId === tech.empId || r.name === tech.empName);
      if (!row) return true; // If not in gridData, assume available
      return isEmployeeAvailableForDates(row, effectiveDatesForCards);
    });

    console.log('[ReplanModal] RPC technicians after availability filter:', availableRpcTechs.length, '(from', rpcTechs.length, ')');

    // 3. Combine: historical first (they have experience with this tail), then RPC
    const historicalList = Array.from(historicalTechs.values());
    const combined = [...historicalList, ...availableRpcTechs];

    // Dedupe by empId, exclude already in core/support
    const seen = new Set<string>();
    let uniqueTechs: TeamMember[] = [];
    for (const tech of combined) {
      if (!seen.has(tech.empId) && !excludeIds.has(tech.empId)) {
        seen.add(tech.empId);
        uniqueTechs.push(tech);
      }
    }

    // 4. If no technicians found from historical + RPC, fall back to any available technicians
    if (uniqueTechs.length === 0) {
      console.log('[ReplanModal] No historical/RPC techs found, showing any available technicians');

      // Get teams of core members to prioritize same-team technicians
      const coreTeams = new Set<string>();
      coreMembers.forEach((_, empId) => {
        const row = gridData.find(r => r.empId === empId);
        if (row?.team) coreTeams.add(row.team);
      });

      const sameTeamTechs: TeamMember[] = [];
      const otherTechs: TeamMember[] = [];

      gridData.forEach(row => {
        if (excludeIds.has(row.empId)) return;
        const roleUpper = (row.role || '').toUpperCase();
        if (roleUpper !== 'TECH' && roleUpper !== 'TECHNICIAN') return;

        // Skip if employee is on leave/off for selected dates
        if (!isEmployeeAvailableForDates(row, effectiveDatesForCards)) return;

        const member: TeamMember = {
          empId: row.empId,
          empName: row.name,
          title: 'TECH',
          team: row.team
        };

        if (coreTeams.has(row.team)) {
          sameTeamTechs.push(member);
        } else {
          otherTechs.push(member);
        }
      });

      uniqueTechs = [...sameTeamTechs, ...otherTechs];
    }

    // No limit - pagination handles display
    console.log('[ReplanModal] Setting suggested technicians (historical + RPC):', uniqueTechs.length, uniqueTechs.map(t => t.empName));
    setSuggestedTechnicians(uniqueTechs);
  };

  // Slider handlers
  const handleSliderMouseDown = (e: React.MouseEvent, handle: 'start' | 'end') => {
    e.preventDefault();
    if (handle === 'start') setIsDraggingStart(true);
    else setIsDraggingEnd(true);
  };

  const handleSliderMouseMove = useCallback((e: MouseEvent) => {
    if (!sliderRef.current || (!isDraggingStart && !isDraggingEnd)) return;
    const rect = sliderRef.current.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const percentage = Math.max(0, Math.min(1, x / rect.width));
    const newIdx = Math.round(percentage * (futureDates.length - 1));
    if (isDraggingStart) setRangeStart(newIdx);
    else if (isDraggingEnd) setRangeEnd(newIdx);
  }, [isDraggingStart, isDraggingEnd, futureDates.length]);

  const handleSliderMouseUp = useCallback(() => {
    setIsDraggingStart(false);
    setIsDraggingEnd(false);
  }, []);

  useEffect(() => {
    if (isDraggingStart || isDraggingEnd) {
      window.addEventListener('mousemove', handleSliderMouseMove);
      window.addEventListener('mouseup', handleSliderMouseUp);
      return () => {
        window.removeEventListener('mousemove', handleSliderMouseMove);
        window.removeEventListener('mouseup', handleSliderMouseUp);
      };
    }
  }, [isDraggingStart, isDraggingEnd, handleSliderMouseMove, handleSliderMouseUp]);

  // Change tracking
  const trackAddition = (member: TeamMember, zone: 'core' | 'support') => {
    const details: ChangeDetails = { empName: member.empName, tailNum: selectedTail, dates: [...effectiveDatesForCards] };
    if (zone === 'core') {
      if (!originalCoreTeam.has(member.empId)) setAddedToCoreDetails(prev => new Map(prev).set(member.empId, details));
      setRemovedFromCoreDetails(prev => { const m = new Map(prev); m.delete(member.empId); return m; });
    } else {
      if (!originalSupportTeam.has(member.empId)) setAddedToSupportDetails(prev => new Map(prev).set(member.empId, details));
      setRemovedFromSupportDetails(prev => { const m = new Map(prev); m.delete(member.empId); return m; });
    }
  };

  const trackRemoval = (member: TeamMember, zone: 'core' | 'support') => {
    const details: ChangeDetails = { empName: member.empName, tailNum: selectedTail, dates: [...effectiveDatesForCards] };
    if (zone === 'core') {
      if (originalCoreTeam.has(member.empId)) setRemovedFromCoreDetails(prev => new Map(prev).set(member.empId, details));
      setAddedToCoreDetails(prev => { const m = new Map(prev); m.delete(member.empId); return m; });
    } else {
      if (originalSupportTeam.has(member.empId)) setRemovedFromSupportDetails(prev => new Map(prev).set(member.empId, details));
      setAddedToSupportDetails(prev => { const m = new Map(prev); m.delete(member.empId); return m; });
    }
  };

  // Apply optimistic update to grid data for real-time visual feedback
  const applyOptimisticUpdate = useCallback((
    empId: string,
    action: 'add-core' | 'remove-core' | 'add-support' | 'remove-support',
    tailNum: string,
    dates: string[]
  ) => {
    if (!onOptimisticUpdate) return;

    const updatedGridData = gridData.map(row => {
      if (row.empId !== empId) return row;

      // Clone the row and its dateDetails and dailyData maps
      const newRow = { ...row };
      const newDateDetails = new Map(row.dateDetails);
      const newDailyData = new Map(row.dailyData);

      dates.forEach(date => {
        const existingDetails = newDateDetails.get(date) || {
          plannedCore: '',
          plannedSupport: '',
          ttlLogin: '',
        };

        const updatedDetails = { ...existingDetails };

        switch (action) {
          case 'add-core':
            updatedDetails.plannedCore = tailNum;
            break;
          case 'remove-core':
            updatedDetails.plannedCore = 'AV';
            break;
          case 'add-support':
            // Support can have multiple tails separated by /
            if (updatedDetails.plannedSupport && updatedDetails.plannedSupport !== 'AV') {
              const existingTails = updatedDetails.plannedSupport.split('/').filter(t => t.trim());
              if (!existingTails.includes(tailNum)) {
                updatedDetails.plannedSupport = [...existingTails, tailNum].join('/');
              }
            } else {
              updatedDetails.plannedSupport = tailNum;
            }
            break;
          case 'remove-support':
            if (updatedDetails.plannedSupport) {
              const tails = updatedDetails.plannedSupport.split('/').filter(t => t.trim() !== tailNum);
              updatedDetails.plannedSupport = tails.length > 0 ? tails.join('/') : 'AV';
            }
            break;
        }

        newDateDetails.set(date, updatedDetails);

        // Also update dailyData.displayValue to reflect the change in the date column
        // Support determines what shows (it's the actual work), not Core (which is just the team)
        const support = updatedDetails.plannedSupport;
        const existingDailyData = newDailyData.get(date);

        // Get TRUE original data from originalGridData (before ANY optimistic updates in this session)
        // This is critical for proper restore when removing assignments
        const trueOriginalRow = originalGridData?.find(r => r.empId === empId);
        const trueOriginalDailyData = trueOriginalRow?.dailyData.get(date);
        const trueOriginalDateDetails = trueOriginalRow?.dateDetails.get(date);

        // Original values to restore when no assignment
        // IMPORTANT: Use rosterCode (the actual roster entry like D, O, AL) NOT displayValue
        // displayValue might contain a tail number which is wrong when support is removed
        const currentDailyData = row.dailyData.get(date);
        const originalRosterCode = trueOriginalDailyData?.rosterCode || currentDailyData?.rosterCode || 'AV';
        const originalIsRosterLike = trueOriginalDailyData?.isRosterLike ?? currentDailyData?.isRosterLike ?? true;
        const originalSupport = trueOriginalDateDetails?.plannedSupport || '';

        let displayValue = '';
        let isRosterLike = false;

        // Date column display logic (user clarification):
        // - Support represents the ACTUAL work on any given day
        // - If Support has a tail (not AV) → show support tail
        // - If Support = AV → show roster code (D, O, etc.) to indicate availability
        // - Core is just the "team" employee is planned for, NOT what shows in date column

        if (support && support !== 'AV') {
          // Support has a tail assignment - show it
          // If support has multiple tails (e.g. "A6-ETB/EC-KTG"), show all
          displayValue = support;
        } else {
          // Support is AV (available) - show roster code to indicate availability
          // First check original support in case this is a removal action
          if (originalSupport && originalSupport !== 'AV') {
            // There was an original support assignment - but current is AV
            // This means employee was removed from support, show roster code
            displayValue = originalRosterCode || 'AV';
            isRosterLike = originalIsRosterLike;
          } else {
            // No support assignment (original or current) - show roster code
            displayValue = originalRosterCode || 'AV';
            isRosterLike = originalIsRosterLike;
          }
        }

        newDailyData.set(date, {
          displayValue,
          isRosterLike,
          isTail: isTailNumber(displayValue),
          rosterCode: existingDailyData?.rosterCode || originalRosterCode,
          alert: existingDailyData?.alert || trueOriginalDailyData?.alert,
          employeeTrainings: existingDailyData?.employeeTrainings || trueOriginalDailyData?.employeeTrainings,
        });
      });

      newRow.dateDetails = newDateDetails;
      newRow.dailyData = newDailyData;
      return newRow;
    });

    onOptimisticUpdate(updatedGridData);
  }, [gridData, originalGridData, onOptimisticUpdate]);

  // Helper: Check if employee has existing core assignment for a DIFFERENT tail
  const getExistingCoreTail = useCallback((empId: string): string | null => {
    const selectedTailUpper = (selectedTail || '').toUpperCase().trim();
    const empRow = gridData.find(r => r.empId === empId);
    if (!empRow) return null;

    for (const date of effectiveDatesForCards) {
      const dateDetails = empRow.dateDetails.get(date);
      if (dateDetails?.plannedCore) {
        const existingCore = dateDetails.plannedCore.toUpperCase().trim();
        // If employee has a core assignment for a DIFFERENT tail, return it
        if (existingCore && existingCore !== 'AV' && existingCore !== selectedTailUpper) {
          return dateDetails.plannedCore; // Return original case
        }
      }
    }
    return null;
  }, [gridData, effectiveDatesForCards, selectedTail]);

  // Perform actual core addition (called after confirmation or directly)
  const performCoreAddition = useCallback((teamMember: TeamMember, source: string) => {
    setCoreTeam(prev => [...prev, teamMember]);
    trackAddition(teamMember, 'core');
    applyOptimisticUpdate(teamMember.empId, 'add-core', selectedTail, effectiveDatesForCards);
    if (source === 'support') {
      setSupportTeam(prev => prev.filter(m => m.empId !== teamMember.empId));
      trackRemoval(teamMember, 'support');
      applyOptimisticUpdate(teamMember.empId, 'remove-support', selectedTail, effectiveDatesForCards);
    }
    else if (source === 'suggested-eng') setSuggestedEngineers(prev => prev.filter(m => m.empId !== teamMember.empId));
    else if (source === 'suggested-tech') setSuggestedTechnicians(prev => prev.filter(m => m.empId !== teamMember.empId));
  }, [trackAddition, trackRemoval, applyOptimisticUpdate, selectedTail, effectiveDatesForCards]);

  // Handle drag end
  const handleDragEnd = useCallback(() => {
    if (!draggedItem || !activeDropZone) { setDraggedItem(null); setActiveDropZone(null); return; }
    const { member, source } = draggedItem;
    const teamMember = member as TeamMember;

    if (activeDropZone === 'core' && source !== 'core') {
      // Check if employee already has a different core assignment
      const existingCoreTail = getExistingCoreTail(teamMember.empId);
      if (existingCoreTail) {
        // Show warning dialog
        setCoreReassignWarning({ member: teamMember, source, existingCoreTail });
        setDraggedItem(null);
        setActiveDropZone(null);
        return;
      }
      // No existing core or same tail - proceed normally
      performCoreAddition(teamMember, source);
    } else if (activeDropZone === 'support' && source !== 'support') {
      setSupportTeam(prev => [...prev, teamMember]);
      trackAddition(member, 'support');
      applyOptimisticUpdate(teamMember.empId, 'add-support', selectedTail, effectiveDatesForCards);
      if (source === 'core') {
        setCoreTeam(prev => prev.filter(m => m.empId !== member.empId));
        trackRemoval(teamMember, 'core');
        applyOptimisticUpdate(teamMember.empId, 'remove-core', selectedTail, effectiveDatesForCards);
      }
      else if (source === 'suggested-eng') setSuggestedEngineers(prev => prev.filter(m => m.empId !== member.empId));
      else if (source === 'suggested-tech') setSuggestedTechnicians(prev => prev.filter(m => m.empId !== member.empId));
    } else if (activeDropZone === 'suggested') {
      // Use inclusive logic: anyone who is NOT Engineer/CC is a technician
      const isTechnician = (title: string) => title === 'TECH' || title === 'Technician' || !['ENGR', 'CC', 'Engineer'].includes(title);
      if (source === 'core') {
        setCoreTeam(prev => prev.filter(m => m.empId !== member.empId));
        trackRemoval(teamMember, 'core');
        applyOptimisticUpdate(teamMember.empId, 'remove-core', selectedTail, effectiveDatesForCards);
        if (isTechnician(teamMember.title)) setSuggestedTechnicians(prev => [...prev, teamMember]);
        else setSuggestedEngineers(prev => [...prev, teamMember]);
      } else if (source === 'support') {
        setSupportTeam(prev => prev.filter(m => m.empId !== member.empId));
        trackRemoval(teamMember, 'support');
        applyOptimisticUpdate(teamMember.empId, 'remove-support', selectedTail, effectiveDatesForCards);
        if (isTechnician(teamMember.title)) setSuggestedTechnicians(prev => [...prev, teamMember]);
        else setSuggestedEngineers(prev => [...prev, teamMember]);
      }
    }
    setDraggedItem(null);
    setActiveDropZone(null);
  }, [draggedItem, activeDropZone, effectiveDatesForCards, selectedTail, originalCoreTeam, originalSupportTeam, getExistingCoreTail, performCoreAddition, applyOptimisticUpdate]);

  const removeFromTeam = (member: TeamMember, team: 'core' | 'support') => {
    if (team === 'core') {
      setCoreTeam(prev => prev.filter(m => m.empId !== member.empId));
      trackRemoval(member, 'core');
      applyOptimisticUpdate(member.empId, 'remove-core', selectedTail, effectiveDatesForCards);
    } else {
      setSupportTeam(prev => prev.filter(m => m.empId !== member.empId));
      trackRemoval(member, 'support');
      applyOptimisticUpdate(member.empId, 'remove-support', selectedTail, effectiveDatesForCards);
    }
    // Use inclusive logic: anyone who is NOT Engineer/CC is a technician
    const isTechnician = member.title === 'TECH' || member.title === 'Technician' || !['ENGR', 'CC', 'Engineer'].includes(member.title);
    if (isTechnician) setSuggestedTechnicians(prev => [...prev, member]);
    else setSuggestedEngineers(prev => [...prev, member]);
  };

  // Handle right-click context menu on Core/Support cards
  // Positions menu at mouse location, adjusting to stay within viewport
  const handleCardContextMenu = (e: React.MouseEvent, member: TeamMember, source: 'core' | 'support') => {
    e.preventDefault();
    e.stopPropagation();

    // Get viewport dimensions
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;

    // Menu dimensions (approximate)
    const menuWidth = 160;
    const menuHeight = 80;

    // Calculate position, keeping menu within viewport
    let x = e.clientX;
    let y = e.clientY;

    // Adjust if menu would go off right edge
    if (x + menuWidth > viewportWidth) {
      x = viewportWidth - menuWidth - 10;
    }

    // Adjust if menu would go off bottom edge
    if (y + menuHeight > viewportHeight) {
      y = viewportHeight - menuHeight - 10;
    }

    setContextMenu({ x, y, member, source });
  };

  // Close context menu when clicking elsewhere
  useEffect(() => {
    const handleClickOutside = () => setContextMenu(null);
    if (contextMenu) {
      document.addEventListener('click', handleClickOutside);
      return () => document.removeEventListener('click', handleClickOutside);
    }
  }, [contextMenu]);

  // Add employee from Core to Support (without removing from Core)
  const addCoreToSupport = (member: TeamMember) => {
    // Check if already in support
    if (supportTeam.some(m => m.empId === member.empId)) {
      console.log('[ReplanModal] Member already in support:', member.empName);
      setContextMenu(null);
      return;
    }
    // Add to support team
    setSupportTeam(prev => [...prev, member]);
    trackAddition(member, 'support');
    applyOptimisticUpdate(member.empId, 'add-support', selectedTail, effectiveDatesForCards);
    setContextMenu(null);
  };

  // Add employee from Support to Core (without removing from Support)
  const addSupportToCore = (member: TeamMember) => {
    // Check if already in core
    if (coreTeam.some(m => m.empId === member.empId)) {
      console.log('[ReplanModal] Member already in core:', member.empName);
      setContextMenu(null);
      return;
    }
    // Check for existing core assignment to different tail
    const existingCoreTail = getExistingCoreTail(member.empId);
    if (existingCoreTail) {
      setCoreReassignWarning({ member, source: 'support', existingCoreTail });
      setContextMenu(null);
      return;
    }
    // Add to core team
    setCoreTeam(prev => [...prev, member]);
    trackAddition(member, 'core');
    applyOptimisticUpdate(member.empId, 'add-core', selectedTail, effectiveDatesForCards);
    setContextMenu(null);
  };

  const hasChanges = useMemo(() => addedToCoreDetails.size > 0 || removedFromCoreDetails.size > 0 || addedToSupportDetails.size > 0 || removedFromSupportDetails.size > 0, [addedToCoreDetails, removedFromCoreDetails, addedToSupportDetails, removedFromSupportDetails]);

  // Handle commit - use ref to prevent double execution
  const commitInProgressRef = useRef(false);
  const handleCommit = async () => {
    // Use activeScenarioName (the DB name like 'bay_fixes') instead of activeScenario (could be UUID)
    const scenarioNameToUse = activeScenarioName || activeScenario;
    if (!hasChanges || !scenarioNameToUse || isCommitting || commitInProgressRef.current) return;
    commitInProgressRef.current = true;
    setIsCommitting(true);
    console.log('[ReplanModal] Starting commit with scenario:', scenarioNameToUse);
    try {
      await supabase.from('scenario_action_log').update({ isactive: '' }).neq('isactive', '');
      const allRecords: any[] = [];
      const base = scenarioNameToUse.replace(/_latest$/, '');
      const latestScenarioName = `${base}_latest`;

      Array.from(addedToCoreDetails.entries()).forEach(([empId, details]) => {
        details.dates.forEach(date => allRecords.push({ created_at: new Date().toISOString(), scenario_name: latestScenarioName, tail_num: details.tailNum, id: empId, name: details.empName, action: 'ADDED_TO_CORE', assignment_type: 'CORE', isactive: 'active', assignment_date: date }));
      });
      Array.from(removedFromCoreDetails.entries()).forEach(([empId, details]) => {
        details.dates.forEach(date => allRecords.push({ created_at: new Date().toISOString(), scenario_name: latestScenarioName, tail_num: details.tailNum, id: empId, name: details.empName, action: 'REMOVED_FROM_CORE', assignment_type: 'CORE', isactive: 'active', assignment_date: date }));
      });
      Array.from(addedToSupportDetails.entries()).forEach(([empId, details]) => {
        details.dates.forEach(date => allRecords.push({ created_at: new Date().toISOString(), scenario_name: latestScenarioName, tail_num: details.tailNum, id: empId, name: details.empName, action: 'ADDED_TO_SUPPORT', assignment_type: 'SUPPORT', isactive: 'active', assignment_date: date }));
      });
      Array.from(removedFromSupportDetails.entries()).forEach(([empId, details]) => {
        details.dates.forEach(date => allRecords.push({ created_at: new Date().toISOString(), scenario_name: latestScenarioName, tail_num: details.tailNum, id: empId, name: details.empName, action: 'REMOVED_FROM_SUPPORT', assignment_type: 'SUPPORT', isactive: 'active', assignment_date: date }));
      });

      if (allRecords.length > 0) {
        console.log('[ReplanModal] Inserting', allRecords.length, 'records to scenario_action_log');
        const { error } = await supabase.from('scenario_action_log').insert(allRecords);
        if (error) { alert('Error saving changes: ' + error.message); setIsCommitting(false); commitInProgressRef.current = false; return; }
      }
      console.log('[ReplanModal] Commit successful, inserted', allRecords.length, 'records');
      setAddedToCoreDetails(new Map());
      setRemovedFromCoreDetails(new Map());
      setAddedToSupportDetails(new Map());
      setRemovedFromSupportDetails(new Map());

      // IMPORTANT: After commit, update original teams to match current teams
      // This ensures subsequent removals are tracked correctly
      setOriginalCoreTeam(new Map(coreTeam.map(m => [m.empId, m])));
      setOriginalSupportTeam(new Map(supportTeam.map(m => [m.empId, m])));

      // Also reset the refs so next gridData change doesn't overwrite
      prevTailRef.current = selectedTail;
      prevDatesRef.current = effectiveDatesForCards.join(',');

      setIsCommitting(false);
      commitInProgressRef.current = false;
      // Refresh data to show committed changes - don't close modal so user sees the result
      if (onDataRefresh) onDataRefresh();
    } catch (err) {
      console.error('Exception in handleCommit:', err);
      alert('Error saving changes');
      setIsCommitting(false);
      commitInProgressRef.current = false;
    }
  };

  // Close without refreshing - Cancel should not reload data
  const handleClose = () => { onClose(); };

  const getHandlePosition = (idx: number) => futureDates.length <= 1 ? 0 : (idx / (futureDates.length - 1)) * 100;

  if (!isOpen) return null;

  const startPos = getHandlePosition(Math.min(rangeStart, rangeEnd));
  const endPos = getHandlePosition(Math.max(rangeStart, rangeEnd));

  return (
    <div className="w-[380px] shrink-0 bg-white shadow-lg flex flex-col border border-gray-300 rounded-lg h-[calc(100vh-200px)] sticky top-4">
      {/* Header */}
      <div className="bg-gradient-to-r from-teal-500 to-teal-600 p-3 flex items-center justify-between shrink-0">
        <div className="flex items-center gap-2">
          <Calendar className="text-white" size={18} />
          <h3 className="text-sm font-bold text-white">Replan Assignments</h3>
        </div>
        <button onClick={handleClose} className="p-1 hover:bg-white/20 rounded transition-colors">
          <X className="text-white" size={18} />
        </button>
      </div>

      {/* Controls */}
      <div className="p-3 border-b border-gray-200 bg-gray-50 shrink-0 space-y-3">
        {/* Tail Selector */}
        <div>
          <label className="block text-xs font-semibold text-gray-700 mb-1">Tail ({activeTails.length})</label>
          <div className="relative">
            <button onClick={() => setShowTailDropdown(!showTailDropdown)} className="w-full bg-white border border-gray-300 rounded px-2 py-1.5 text-left flex items-center justify-between hover:border-teal-500 text-sm">
              <span className={selectedTail ? 'font-medium' : 'text-gray-400'}>{selectedTail || 'Select...'}</span>
              <ChevronDown className={`w-4 h-4 text-gray-400 ${showTailDropdown ? 'rotate-180' : ''}`} />
            </button>
            {showTailDropdown && (
              <div className="absolute top-full left-0 right-0 mt-1 bg-white border border-gray-300 rounded shadow-lg z-50 max-h-40 overflow-hidden">
                <div className="p-1.5 border-b">
                  <input type="text" placeholder="Search..." value={tailSearchQuery} onChange={(e) => setTailSearchQuery(e.target.value)} className="w-full px-2 py-1 border rounded text-xs" autoFocus />
                </div>
                <div className="overflow-y-auto max-h-28">
                  {filteredTails.map(tail => (
                    <button key={tail.tailNum} onClick={() => { setSelectedTail(tail.tailNum); setShowTailDropdown(false); setTailSearchQuery(''); }} className={`w-full px-2 py-1.5 text-left hover:bg-teal-50 text-sm flex justify-between ${selectedTail === tail.tailNum ? 'bg-teal-100' : ''}`}>
                      <span>{tail.tailNum}</span>
                      {selectedTail === tail.tailNum && <Check className="w-3 h-3 text-teal-600" />}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Date Range Slider */}
        <div>
          <div className="flex justify-between mb-1">
            <label className="text-xs font-semibold text-gray-700">Dates ({selectedDates.length})</label>
            <span className="text-xs text-gray-500">{futureDates.length > 0 ? formatDateForHeader(futureDates[futureDates.length - 1]) : ''}</span>
          </div>
          <div className="bg-white rounded border border-gray-300 p-2">
            {futureDates.length > 0 ? (
              <>
                <div ref={sliderRef} className="relative h-10 flex items-end cursor-pointer pb-1">
                  <div className="absolute -top-1 transform -translate-x-1/2 z-20" style={{ left: `${getHandlePosition(rangeStart)}%` }}>
                    <span className="text-[10px] font-medium text-teal-600 bg-teal-50 px-1 rounded whitespace-nowrap">{formatDateForHeader(futureDates[rangeStart])}</span>
                  </div>
                  {rangeStart !== rangeEnd && (
                    <div className="absolute -top-1 transform -translate-x-1/2 z-20" style={{ left: `${getHandlePosition(rangeEnd)}%` }}>
                      <span className="text-[10px] font-medium text-teal-600 bg-teal-50 px-1 rounded whitespace-nowrap">{formatDateForHeader(futureDates[rangeEnd])}</span>
                    </div>
                  )}
                  <div className="absolute w-full h-1.5 bg-gray-200 rounded-full bottom-1" />
                  <div className="absolute h-1.5 bg-teal-400 rounded-full bottom-1" style={{ left: `${startPos}%`, width: `${endPos - startPos}%` }} />
                  <div className={`absolute w-4 h-4 bg-teal-600 rounded-full shadow cursor-grab z-10 flex items-center justify-center bottom-0 ${isDraggingStart ? 'scale-110' : ''}`} style={{ left: `${getHandlePosition(rangeStart)}%`, marginLeft: '-8px' }} onMouseDown={(e) => handleSliderMouseDown(e, 'start')}>
                    <div className="w-1 h-1 bg-white rounded-full" />
                  </div>
                  {rangeStart !== rangeEnd && (
                    <div className={`absolute w-4 h-4 bg-teal-600 rounded-full shadow cursor-grab z-10 flex items-center justify-center bottom-0 ${isDraggingEnd ? 'scale-110' : ''}`} style={{ left: `${getHandlePosition(rangeEnd)}%`, marginLeft: '-8px' }} onMouseDown={(e) => handleSliderMouseDown(e, 'end')}>
                      <div className="w-1 h-1 bg-white rounded-full" />
                    </div>
                  )}
                </div>
                <div className="flex gap-1 mt-2 flex-wrap">
                  <button onClick={() => { setRangeStart(0); setRangeEnd(0); }} className="px-1.5 py-0.5 text-[10px] bg-gray-100 rounded hover:bg-gray-200">1 Day</button>
                  <button onClick={() => { setRangeStart(0); setRangeEnd(Math.min(6, futureDates.length - 1)); }} className="px-1.5 py-0.5 text-[10px] bg-gray-100 rounded hover:bg-gray-200">1 Week</button>
                  <button onClick={() => { setRangeStart(0); setRangeEnd(futureDates.length - 1); }} className="px-1.5 py-0.5 text-[10px] bg-gray-100 rounded hover:bg-gray-200">All</button>
                </div>
                {selectedDates.length > 0 && (
                  <div className="flex flex-wrap gap-1 mt-2">
                    {selectedDates.slice(0, 7).map(date => (
                      <button key={date} onClick={() => {
                        const newFilterDate = filterDate === date ? null : date;
                        setFilterDate(newFilterDate);
                        // Notify parent of single date selection for highlighting
                        if (onSingleDateSelect) {
                          onSingleDateSelect(newFilterDate);
                        }
                      }} className={`px-1.5 py-0.5 rounded text-[10px] ${filterDate === date ? 'bg-teal-600 text-white' : 'bg-teal-100 text-teal-700 hover:bg-teal-200'}`}>{formatDateForHeader(date)}</button>
                    ))}
                    {selectedDates.length > 7 && <span className="text-[10px] text-gray-500">+{selectedDates.length - 7}</span>}
                  </div>
                )}
              </>
            ) : (
              <div className="text-center text-gray-500 text-xs py-2">No future dates</div>
            )}
          </div>
        </div>
      </div>

      {/* Team Cards */}
      <div className="flex-1 overflow-y-auto p-3">
        {selectedTail ? (
          <div className="space-y-3">
            {/* Core Team */}
            <div className={`border-2 border-dashed rounded p-2 min-h-[60px] ${activeDropZone === 'core' ? 'border-blue-500 bg-blue-50' : 'border-blue-300 bg-blue-50/30'}`}
              onDragOver={(e) => { e.preventDefault(); setActiveDropZone('core'); }} onDragLeave={() => setActiveDropZone(null)} onDrop={(e) => { e.preventDefault(); handleDragEnd(); }}>
              <div className="text-xs font-semibold text-blue-800 mb-2 flex items-center gap-1"><User className="w-3 h-3" />Core ({coreTeam.length})</div>
              <div className="flex flex-wrap gap-1">
                {coreTeam.map(m => (
                  <div key={m.empId} draggable onDragStart={() => setDraggedItem({ member: m, source: 'core' })} onDragEnd={handleDragEnd} onContextMenu={(e) => handleCardContextMenu(e, m, 'core')} className="relative cursor-grab">
                    <div className="border border-blue-400 bg-blue-50 rounded px-2 py-1 pr-5 text-xs">
                      <button onClick={() => removeFromTeam(m, 'core')} className="absolute top-0.5 right-0.5 w-3 h-3 bg-red-500 text-white rounded-full flex items-center justify-center"><X className="w-2 h-2" /></button>
                      <div className="font-medium">{m.empName}</div>
                    </div>
                  </div>
                ))}
                {coreTeam.length === 0 && <div className="text-[10px] text-gray-400 italic">Drop here</div>}
              </div>
            </div>

            {/* Support Team */}
            <div className={`border-2 border-dashed rounded p-2 min-h-[60px] ${activeDropZone === 'support' ? 'border-green-500 bg-green-50' : 'border-green-300 bg-green-50/30'}`}
              onDragOver={(e) => { e.preventDefault(); setActiveDropZone('support'); }} onDragLeave={() => setActiveDropZone(null)} onDrop={(e) => { e.preventDefault(); handleDragEnd(); }}>
              <div className="text-xs font-semibold text-green-800 mb-2 flex items-center gap-1"><User className="w-3 h-3" />Support ({supportTeam.length})</div>
              <div className="flex flex-wrap gap-1">
                {supportTeam.map(m => (
                  <div key={m.empId} draggable onDragStart={() => setDraggedItem({ member: m, source: 'support' })} onDragEnd={handleDragEnd} onContextMenu={(e) => handleCardContextMenu(e, m, 'support')} className="relative cursor-grab">
                    <div className="border border-green-400 bg-green-50 rounded px-2 py-1 pr-5 text-xs">
                      <button onClick={() => removeFromTeam(m, 'support')} className="absolute top-0.5 right-0.5 w-3 h-3 bg-red-500 text-white rounded-full flex items-center justify-center"><X className="w-2 h-2" /></button>
                      <div className="font-medium">{m.empName}</div>
                    </div>
                  </div>
                ))}
                {supportTeam.length === 0 && <div className="text-[10px] text-gray-400 italic">Drop here</div>}
              </div>
            </div>

            {/* Suggested */}
            <div className={`border-2 border-dashed rounded p-2 min-h-[60px] ${activeDropZone === 'suggested' ? 'border-gray-500 bg-gray-100' : 'border-gray-300 bg-gray-50/30'}`}
              onDragOver={(e) => { e.preventDefault(); setActiveDropZone('suggested'); }} onDragLeave={() => setActiveDropZone(null)} onDrop={(e) => { e.preventDefault(); handleDragEnd(); }}>
              <div className="flex items-center justify-between mb-2">
                <div className="text-xs font-semibold text-gray-700">Suggested ({suggestedEngineers.length + suggestedTechnicians.length})</div>
                <input
                  type="text"
                  placeholder="Search..."
                  value={suggestedSearchQuery}
                  onChange={(e) => {
                    setSuggestedSearchQuery(e.target.value);
                    setEngineerPage(0);
                    setTechnicianPage(0);
                  }}
                  className="px-2 py-0.5 text-[10px] border border-gray-300 rounded w-24 focus:outline-none focus:border-gray-400"
                />
              </div>
              {/* Show "no match" message when search has results but filtered is empty */}
              {suggestedSearchQuery.trim() && filteredEngineers.length === 0 && filteredTechnicians.length === 0 && (suggestedEngineers.length > 0 || suggestedTechnicians.length > 0) && (
                <div className="text-[10px] text-orange-600 italic py-2">Employee didn't qualify for suggestions</div>
              )}
              {filteredEngineers.length > 0 && (
                <div className="mb-2">
                  <div className="flex items-center justify-between mb-1">
                    <div className="text-[10px] text-blue-600">Engineers ({filteredEngineers.length})</div>
                    {filteredEngineers.length > SUGGESTIONS_PER_PAGE && (
                      <div className="flex items-center gap-1">
                        <button
                          onClick={() => setEngineerPage(p => Math.max(0, p - 1))}
                          disabled={engineerPage === 0}
                          className={`px-1.5 py-0.5 text-[10px] rounded ${engineerPage === 0 ? 'text-gray-300' : 'text-blue-600 hover:bg-blue-50'}`}
                        >
                          ←
                        </button>
                        <span className="text-[9px] text-gray-500">
                          {engineerPage + 1}/{Math.ceil(filteredEngineers.length / SUGGESTIONS_PER_PAGE)}
                        </span>
                        <button
                          onClick={() => setEngineerPage(p => Math.min(Math.ceil(filteredEngineers.length / SUGGESTIONS_PER_PAGE) - 1, p + 1))}
                          disabled={engineerPage >= Math.ceil(filteredEngineers.length / SUGGESTIONS_PER_PAGE) - 1}
                          className={`px-1.5 py-0.5 text-[10px] rounded ${engineerPage >= Math.ceil(filteredEngineers.length / SUGGESTIONS_PER_PAGE) - 1 ? 'text-gray-300' : 'text-blue-600 hover:bg-blue-50'}`}
                        >
                          →
                        </button>
                      </div>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {filteredEngineers.slice(engineerPage * SUGGESTIONS_PER_PAGE, (engineerPage + 1) * SUGGESTIONS_PER_PAGE).map(m => (
                      <div key={m.empId} draggable onDragStart={() => setDraggedItem({ member: m, source: 'suggested-eng' })} onDragEnd={handleDragEnd} className="cursor-grab">
                        <div className="border border-blue-300 bg-white rounded px-2 py-1 text-xs">{m.empName}</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              {filteredTechnicians.length > 0 && (
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <div className="text-[10px] text-green-600">Technicians ({filteredTechnicians.length})</div>
                    {filteredTechnicians.length > SUGGESTIONS_PER_PAGE && (
                      <div className="flex items-center gap-1">
                        <button
                          onClick={() => setTechnicianPage(p => Math.max(0, p - 1))}
                          disabled={technicianPage === 0}
                          className={`px-1.5 py-0.5 text-[10px] rounded ${technicianPage === 0 ? 'text-gray-300' : 'text-green-600 hover:bg-green-50'}`}
                        >
                          ←
                        </button>
                        <span className="text-[9px] text-gray-500">
                          {technicianPage + 1}/{Math.ceil(filteredTechnicians.length / SUGGESTIONS_PER_PAGE)}
                        </span>
                        <button
                          onClick={() => setTechnicianPage(p => Math.min(Math.ceil(filteredTechnicians.length / SUGGESTIONS_PER_PAGE) - 1, p + 1))}
                          disabled={technicianPage >= Math.ceil(filteredTechnicians.length / SUGGESTIONS_PER_PAGE) - 1}
                          className={`px-1.5 py-0.5 text-[10px] rounded ${technicianPage >= Math.ceil(filteredTechnicians.length / SUGGESTIONS_PER_PAGE) - 1 ? 'text-gray-300' : 'text-green-600 hover:bg-green-50'}`}
                        >
                          →
                        </button>
                      </div>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {filteredTechnicians.slice(technicianPage * SUGGESTIONS_PER_PAGE, (technicianPage + 1) * SUGGESTIONS_PER_PAGE).map(m => (
                      <div key={m.empId} draggable onDragStart={() => setDraggedItem({ member: m, source: 'suggested-tech' })} onDragEnd={handleDragEnd} className="cursor-grab">
                        <div className="border border-green-300 bg-white rounded px-2 py-1 text-xs">{m.empName}</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Action Buttons - aligned below Suggested section */}
            <div className="flex justify-between items-center pt-3 mt-3 border-t border-gray-200">
              <button onClick={handleClose} className="px-3 py-1.5 border border-gray-300 text-gray-700 rounded text-xs hover:bg-gray-100">Cancel</button>
              <div className="flex gap-2 items-center">
                {hasChanges && <span className="text-[10px] text-orange-600">{addedToCoreDetails.size + removedFromCoreDetails.size + addedToSupportDetails.size + removedFromSupportDetails.size} changes</span>}
                <button onClick={handleCommit} disabled={!hasChanges || isCommitting} className={`px-3 py-1.5 rounded text-xs flex items-center gap-1 ${hasChanges && !isCommitting ? 'bg-teal-600 text-white hover:bg-teal-700' : 'bg-gray-300 text-gray-500 cursor-not-allowed'}`}>
                  <Save className="w-3 h-3" />{isCommitting ? '...' : 'Commit'}
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div className="flex items-center justify-center h-32 text-gray-500 text-sm">Select a tail</div>
        )}
      </div>

      {/* Core Reassignment Warning Dialog */}
      {coreReassignWarning && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-[60]">
          <div className="bg-white rounded-lg shadow-xl p-4 max-w-sm mx-4">
            <div className="flex items-center gap-2 text-orange-600 mb-3">
              <AlertTriangle className="w-5 h-5" />
              <span className="font-semibold text-sm">Core Assignment Warning</span>
            </div>
            <p className="text-sm text-gray-700 mb-4">
              <span className="font-medium">{coreReassignWarning.member.empName}</span> is already assigned to core for{' '}
              <span className="font-medium text-blue-600">{coreReassignWarning.existingCoreTail}</span> on the selected dates.
            </p>
            <p className="text-xs text-gray-600 mb-4">
              Do you want to change their core assignment to <span className="font-medium text-teal-600">{selectedTail}</span>?
            </p>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setCoreReassignWarning(null)}
                className="px-3 py-1.5 border border-gray-300 text-gray-700 rounded text-xs hover:bg-gray-100"
              >
                Cancel
              </button>
              <button
                onClick={() => {
                  performCoreAddition(coreReassignWarning.member, coreReassignWarning.source);
                  setCoreReassignWarning(null);
                }}
                className="px-3 py-1.5 bg-orange-500 text-white rounded text-xs hover:bg-orange-600"
              >
                Change Core
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Right-click Context Menu */}
      {contextMenu && (
        <div
          className="fixed bg-white border border-gray-300 rounded shadow-lg z-[70] py-1 min-w-[140px]"
          style={{ left: contextMenu.x, top: contextMenu.y }}
        >
          {contextMenu.source === 'core' ? (
            <>
              <button
                onClick={() => addCoreToSupport(contextMenu.member)}
                disabled={supportTeam.some(m => m.empId === contextMenu.member.empId)}
                className={`w-full px-3 py-1.5 text-left text-xs flex items-center gap-2 ${
                  supportTeam.some(m => m.empId === contextMenu.member.empId)
                    ? 'text-gray-400 cursor-not-allowed'
                    : 'hover:bg-green-50 text-green-700'
                }`}
              >
                <span className="w-2 h-2 rounded-full bg-green-500" />
                Add to Support
              </button>
              <button
                onClick={() => { removeFromTeam(contextMenu.member, 'core'); setContextMenu(null); }}
                className="w-full px-3 py-1.5 text-left text-xs hover:bg-red-50 text-red-600 flex items-center gap-2"
              >
                <X className="w-2 h-2" />
                Remove from Core
              </button>
            </>
          ) : (
            <>
              <button
                onClick={() => addSupportToCore(contextMenu.member)}
                disabled={coreTeam.some(m => m.empId === contextMenu.member.empId)}
                className={`w-full px-3 py-1.5 text-left text-xs flex items-center gap-2 ${
                  coreTeam.some(m => m.empId === contextMenu.member.empId)
                    ? 'text-gray-400 cursor-not-allowed'
                    : 'hover:bg-blue-50 text-blue-700'
                }`}
              >
                <span className="w-2 h-2 rounded-full bg-blue-500" />
                Add to Core
              </button>
              <button
                onClick={() => { removeFromTeam(contextMenu.member, 'support'); setContextMenu(null); }}
                className="w-full px-3 py-1.5 text-left text-xs hover:bg-red-50 text-red-600 flex items-center gap-2"
              >
                <X className="w-2 h-2" />
                Remove from Support
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
