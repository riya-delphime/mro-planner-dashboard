import { useState, useEffect, useMemo } from 'react';
import { BarChart3, Users, Calendar, Clock, AlertTriangle, ChevronDown, Lightbulb } from 'lucide-react';
import {
  getAllKpiData,
  getAvailableDimensions,
  getMonthlyKpiWithBreakdown,
  getTrainingsExpiringInWeeks,
  groupTrainingsByName,
  getEmployeeLeaveRanges,
  type PlanningKpi,
  type MonthlyKpiData,
  type TrainingExpiryGroup,
} from '../lib/kpiData';
import { EmployeeDetailDrawer, type BasicEmployeeInfo } from './EmployeeDetailDrawer';

// Color palette for dimension breakdown bars
const DIMENSION_COLORS = [
  { bg: 'bg-blue-500', gradient: 'from-blue-500 to-blue-600' },
  { bg: 'bg-emerald-500', gradient: 'from-emerald-500 to-emerald-600' },
  { bg: 'bg-amber-500', gradient: 'from-amber-500 to-amber-600' },
  { bg: 'bg-slate-400', gradient: 'from-slate-400 to-slate-500' }, // Others
];

// KPI type mapping - must match exact values from planning_kpi_cube.kpi column
const KPI_TYPES = {
  AIRCRAFT_COMPLETED: 'Aircraft Completed Per Month',
  AVG_RESOURCES: 'Avg Resources Per Aircraft Per Month',
  LEAVE_DAYS: 'Leave Days Per Month',
  TOTAL_HOURS: 'Total Hours Clocked Per Month',
} as const;

export function ExecutiveOverview() {
  // State for KPI data
  const [kpiData, setKpiData] = useState<PlanningKpi[]>([]);
  const [availableDimensions, setAvailableDimensions] = useState<string[]>(['All']);
  const [selectedDimension, setSelectedDimension] = useState<string>('All');
  const [isLoadingKpi, setIsLoadingKpi] = useState(true);

  // State for training data
  const [trainingGroups, setTrainingGroups] = useState<TrainingExpiryGroup[]>([]);
  const [selectedWeeks, setSelectedWeeks] = useState<number>(4);
  const [isLoadingTraining, setIsLoadingTraining] = useState(true);
  const [trainingAlertTab, setTrainingAlertTab] = useState<'alerts' | 'recommendations'>('alerts');

  // State for employee detail drawer
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [selectedEmployee, setSelectedEmployee] = useState<BasicEmployeeInfo | null>(null);

  // Fetch KPI data on mount
  useEffect(() => {
    async function fetchKpiData() {
      setIsLoadingKpi(true);
      try {
        const [data, dimensions] = await Promise.all([
          getAllKpiData(),
          getAvailableDimensions(),
        ]);
        setKpiData(data);
        setAvailableDimensions(dimensions);
      } catch (error) {
        console.error('Failed to fetch KPI data:', error);
      } finally {
        setIsLoadingKpi(false);
      }
    }
    fetchKpiData();
  }, []);

  // Fetch training data when weeks selection changes
  useEffect(() => {
    async function fetchTrainingData() {
      setIsLoadingTraining(true);
      try {
        // Fetch trainings and leave ranges in parallel
        const [trainings, leaveMap] = await Promise.all([
          getTrainingsExpiringInWeeks(selectedWeeks),
          getEmployeeLeaveRanges('2022-04-30'), // Use CURRENT_DATE as reference
        ]);

        // Group trainings and merge leave data
        const grouped = groupTrainingsByName(trainings);

        console.log('[ExecutiveOverview] Leave map size:', leaveMap.size);
        console.log('[ExecutiveOverview] Leave map entries:', Array.from(leaveMap.entries()));

        // Add leave ranges to each employee in each group
        grouped.forEach(group => {
          group.employees.forEach(emp => {
            console.log('[ExecutiveOverview] Looking up emp.id:', emp.id);
            const leaves = leaveMap.get(emp.id);
            console.log('[ExecutiveOverview] Found leaves:', leaves);
            if (leaves) {
              emp.leaveRanges = leaves;
            }
          });
        });

        console.log('[ExecutiveOverview] Final grouped data:', grouped);
        setTrainingGroups(grouped);
      } catch (error) {
        console.error('Failed to fetch training data:', error);
        setTrainingGroups([]);
      } finally {
        setIsLoadingTraining(false);
      }
    }
    fetchTrainingData();
  }, [selectedWeeks]);

  // Process KPI data for each chart
  const aircraftData = useMemo(() =>
    getMonthlyKpiWithBreakdown(kpiData, KPI_TYPES.AIRCRAFT_COMPLETED, selectedDimension),
    [kpiData, selectedDimension]
  );

  const resourcesData = useMemo(() =>
    getMonthlyKpiWithBreakdown(kpiData, KPI_TYPES.AVG_RESOURCES, selectedDimension),
    [kpiData, selectedDimension]
  );

  const leavesData = useMemo(() =>
    getMonthlyKpiWithBreakdown(kpiData, KPI_TYPES.LEAVE_DAYS, selectedDimension),
    [kpiData, selectedDimension]
  );

  const hoursData = useMemo(() =>
    getMonthlyKpiWithBreakdown(kpiData, KPI_TYPES.TOTAL_HOURS, selectedDimension),
    [kpiData, selectedDimension]
  );

  // Calculate totals for KPI cards
  const totals = useMemo(() => {
    const avgResourcesSum = resourcesData.reduce((sum, d) => sum + d.total, 0);
    const avgResourcesCount = resourcesData.filter(d => d.total > 0).length;

    return {
      aircraft: aircraftData.reduce((sum, d) => sum + d.total, 0),
      avgResources: avgResourcesCount > 0
        ? (avgResourcesSum / avgResourcesCount).toFixed(1)
        : '0',
      leaves: leavesData.reduce((sum, d) => sum + d.total, 0),
      hours: hoursData.reduce((sum, d) => sum + d.total, 0),
    };
  }, [aircraftData, resourcesData, leavesData, hoursData]);

  // Calculate max values for bar scaling
  const maxValues = useMemo(() => ({
    aircraft: Math.max(...aircraftData.map(d => d.total), 1),
    resources: Math.max(...resourcesData.map(d => d.total), 1),
    leaves: Math.max(...leavesData.map(d => d.total), 1),
    hours: Math.max(...hoursData.map(d => d.total), 1),
  }), [aircraftData, resourcesData, leavesData, hoursData]);

  // Handle employee chip click to open drawer
  const handleEmployeeClick = (empId: string, empName: string) => {
    setSelectedEmployee({
      empId,
      name: empName,
      role: 'Unknown',  // We don't have role info in training alerts
      team: 'Unknown',  // We don't have team info in training alerts
    });
    setIsDrawerOpen(true);
  };

  // Interface for training-leave conflict recommendation
  interface TrainingLeaveRecommendation {
    empId: string;
    empName: string;
    trainingName: string;
    trainingExpiryDate: string;  // DD/MM format - training expiry date
    leaveStartDate: string;      // DD/MM format - leave start date
    leaveEndDate: string;        // DD/MM format - leave end date
  }

  // Compute training-leave conflict recommendations
  // A conflict occurs when training expiry falls within an upcoming leave interval
  const trainingLeaveRecommendations = useMemo((): TrainingLeaveRecommendation[] => {
    const recommendations: TrainingLeaveRecommendation[] = [];

    // Parse leave ranges string "01/05-04/05, 15/05-20/05" into date ranges
    const parseLeaveRanges = (leaveRangesStr: string): { start: Date; end: Date; startDisplay: string; endDisplay: string }[] => {
      if (!leaveRangesStr) return [];

      const ranges: { start: Date; end: Date; startDisplay: string; endDisplay: string }[] = [];
      const rangeStrs = leaveRangesStr.split(',').map(s => s.trim());

      for (const rangeStr of rangeStrs) {
        const match = rangeStr.match(/(\d{2})\/(\d{2})-(\d{2})\/(\d{2})/);
        if (match) {
          const [, startDay, startMonth, endDay, endMonth] = match;
          // Assuming year 2022 based on the reference date used in the app
          const year = 2022;
          const startDate = new Date(year, parseInt(startMonth) - 1, parseInt(startDay));
          const endDate = new Date(year, parseInt(endMonth) - 1, parseInt(endDay));
          ranges.push({
            start: startDate,
            end: endDate,
            startDisplay: `${startDay}/${startMonth}`,
            endDisplay: `${endDay}/${endMonth}`,
          });
        }
      }
      return ranges;
    };

    // Parse expiry date from DD/MM format to Date object
    const parseExpiryDate = (expiryStr: string): Date | null => {
      const match = expiryStr.match(/(\d{2})\/(\d{2})/);
      if (match) {
        const [, day, month] = match;
        return new Date(2022, parseInt(month) - 1, parseInt(day));
      }
      return null;
    };

    // Check each training group for conflicts
    for (const group of trainingGroups) {
      for (const emp of group.employees) {
        if (!emp.leaveRanges) continue;

        const expiryDate = parseExpiryDate(emp.expiryDate);
        if (!expiryDate) continue;

        const leaveRanges = parseLeaveRanges(emp.leaveRanges);

        // Check if expiry date falls within any leave interval
        for (const leave of leaveRanges) {
          if (expiryDate >= leave.start && expiryDate <= leave.end) {
            recommendations.push({
              empId: emp.id,
              empName: emp.name,
              trainingName: group.trainingName,
              trainingExpiryDate: emp.expiryDate,
              leaveStartDate: leave.startDisplay,
              leaveEndDate: leave.endDisplay,
            });
            break; // Only one recommendation per (employee, training) pair
          }
        }
      }
    }

    return recommendations;
  }, [trainingGroups]);

  // Format year-month for display (2022-02 -> Feb 2022)
  const formatYearMonth = (ym: string) => {
    const [year, month] = ym.split('-');
    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return `${monthNames[parseInt(month) - 1]} ${year}`;
  };

  // Render a horizontal bar with optional dimension breakdown
  const renderBar = (
    data: MonthlyKpiData,
    maxValue: number,
    colorGradient: string,
    hoverBg: string,
    textColor: string,
    unit: string
  ) => {
    const hasBreakdown = data.breakdown.length > 0;
    const totalWidth = (data.total / maxValue) * 100;

    return (
      <div className={`${hoverBg} p-2 rounded-xl transition-colors`}>
        <div className="flex items-center justify-between mb-2">
          <span className="font-semibold text-sm text-slate-700">{formatYearMonth(data.yearMonth)}</span>
          <span className={`font-bold ${textColor} text-lg`}>
            {data.total.toLocaleString()} {unit}
          </span>
        </div>
        <div className="relative h-8 bg-slate-100 rounded-xl overflow-hidden shadow-inner">
          {hasBreakdown ? (
            // Stacked bar with dimension breakdown
            <div className="absolute inset-y-0 left-0 flex h-full" style={{ width: `${totalWidth}%` }}>
              {data.breakdown.map((segment, idx) => {
                const segmentWidth = data.total > 0 ? (segment.value / data.total) * 100 : 0;
                const colorClass = DIMENSION_COLORS[Math.min(idx, DIMENSION_COLORS.length - 1)].bg;
                return (
                  <div
                    key={segment.dimValue}
                    className={`${colorClass} h-full transition-all duration-500 first:rounded-l-xl last:rounded-r-xl relative group cursor-pointer hover:opacity-80`}
                    style={{ width: `${segmentWidth}%` }}
                  >
                    {/* Tooltip on hover */}
                    <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 px-3 py-1.5 bg-slate-800 text-white text-xs rounded-lg opacity-0 group-hover:opacity-100 transition-opacity whitespace-nowrap z-20 shadow-lg pointer-events-none">
                      <div className="font-semibold">{segment.dimValue}</div>
                      <div>{segment.value.toLocaleString()} {unit}</div>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            // Simple bar without breakdown
            <div
              className={`absolute inset-y-0 left-0 bg-gradient-to-r ${colorGradient} transition-all duration-500 rounded-xl`}
              style={{ width: `${totalWidth}%` }}
            />
          )}
        </div>
        {/* Legend for breakdown */}
        {hasBreakdown && (
          <div className="flex flex-wrap gap-3 mt-2">
            {data.breakdown.map((segment, idx) => {
              const colorClass = DIMENSION_COLORS[Math.min(idx, DIMENSION_COLORS.length - 1)].bg;
              return (
                <div key={segment.dimValue} className="flex items-center gap-1.5 text-xs">
                  <div className={`w-2.5 h-2.5 ${colorClass} rounded`} />
                  <span className="text-slate-600 font-medium">{segment.dimValue}</span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-6">
      {/* Header with Dimension Filter */}
      <div className="glass-effect rounded-2xl p-6 shadow-soft-lg border border-white/20">
        <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between mb-6">
          <h2 className="text-xl md:text-2xl font-bold bg-gradient-to-r from-slate-800 to-slate-600 bg-clip-text text-transparent">
            Executive Overview Dashboard
          </h2>

          <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3">
            <label className="font-semibold text-sm text-slate-600">Break down by:</label>

            <div className="relative w-full sm:w-auto">
              <select
                value={selectedDimension}
                onChange={(e) => setSelectedDimension(e.target.value)}
                className="w-full sm:w-auto appearance-none px-4 py-2 pr-10
                  border-2 border-slate-200 rounded-xl font-semibold
                  text-slate-700 bg-white hover:border-blue-400
                  focus:border-blue-500 focus:ring-2 focus:ring-blue-200
                  transition-all cursor-pointer"
              >
                {availableDimensions.map(dim => (
                  <option key={dim} value={dim}>
                    {dim === 'All' ? 'No Breakdown' : dim}
                  </option>
                ))}
              </select>
              <ChevronDown className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400 pointer-events-none" />
            </div>
          </div>
        </div>

        {/* KPI Summary Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 md:gap-6">
          <div className="bg-gradient-to-br from-blue-500 to-cyan-500 rounded-2xl p-6 shadow-soft-lg hover:shadow-xl transition-all duration-300 transform hover:-translate-y-1">
            <div className="flex items-center gap-2 mb-3">
              <BarChart3 className="w-6 h-6 text-white/90" />
              <div className="text-sm font-semibold text-white/90 uppercase tracking-wide">Total Aircraft</div>
            </div>
            <div className="text-4xl font-bold text-white mb-2">
              {isLoadingKpi ? '...' : totals.aircraft}
            </div>
            <div className="text-xs text-white/70 font-medium">Last 6 months</div>
          </div>

          <div className="bg-gradient-to-br from-emerald-500 to-teal-500 rounded-2xl p-6 shadow-soft-lg hover:shadow-xl transition-all duration-300 transform hover:-translate-y-1">
            <div className="flex items-center gap-2 mb-3">
              <Users className="w-6 h-6 text-white/90" />
              <div className="text-sm font-semibold text-white/90 uppercase tracking-wide">Avg Resources</div>
            </div>
            <div className="text-4xl font-bold text-white mb-2">
              {isLoadingKpi ? '...' : totals.avgResources}
            </div>
            <div className="text-xs text-white/70 font-medium">Per aircraft/month</div>
          </div>

          <div className="bg-gradient-to-br from-amber-500 to-orange-500 rounded-2xl p-6 shadow-soft-lg hover:shadow-xl transition-all duration-300 transform hover:-translate-y-1">
            <div className="flex items-center gap-2 mb-3">
              <Calendar className="w-6 h-6 text-white/90" />
              <div className="text-sm font-semibold text-white/90 uppercase tracking-wide">Total Leaves</div>
            </div>
            <div className="text-4xl font-bold text-white mb-2">
              {isLoadingKpi ? '...' : totals.leaves}
            </div>
            <div className="text-xs text-white/70 font-medium">Last 6 months</div>
          </div>

          <div className="bg-gradient-to-br from-violet-500 to-purple-500 rounded-2xl p-6 shadow-soft-lg hover:shadow-xl transition-all duration-300 transform hover:-translate-y-1">
            <div className="flex items-center gap-2 mb-3">
              <Clock className="w-6 h-6 text-white/90" />
              <div className="text-sm font-semibold text-white/90 uppercase tracking-wide">Total Hours</div>
            </div>
            <div className="text-4xl font-bold text-white mb-2">
              {isLoadingKpi ? '...' : totals.hours.toLocaleString()}
            </div>
            <div className="text-xs text-white/70 font-medium">Last 6 months</div>
          </div>
        </div>
      </div>

      {/* KPI Charts - Row 1 */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 md:gap-6">
        {/* Aircraft Completed Chart */}
        <div className="glass-effect rounded-2xl shadow-soft-lg border border-white/20 overflow-hidden">
          <div className="bg-gradient-to-r from-blue-600 to-cyan-600 text-white p-4 font-bold text-lg">
            Aircraft Completed Per Month
            {selectedDimension !== 'All' && (
              <span className="text-sm font-normal ml-2 opacity-80">by {selectedDimension}</span>
            )}
          </div>
          <div className="p-6">
            {isLoadingKpi ? (
              <div className="flex items-center justify-center h-64">
                <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-500" />
              </div>
            ) : aircraftData.length === 0 ? (
              <div className="flex items-center justify-center h-64 text-slate-500">
                No data available
              </div>
            ) : (
              <div className="space-y-4">
                {aircraftData.map((data, idx) => (
                  <div key={idx}>
                    {renderBar(data, maxValues.aircraft, 'from-blue-500 to-cyan-500', 'hover:bg-blue-50/50', 'text-blue-600', 'Aircraft')}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Avg Resources Chart */}
        <div className="glass-effect rounded-2xl shadow-soft-lg border border-white/20 overflow-hidden">
          <div className="bg-gradient-to-r from-emerald-600 to-teal-600 text-white p-4 font-bold text-lg">
            Avg Resources Per Aircraft Per Month
            {selectedDimension !== 'All' && (
              <span className="text-sm font-normal ml-2 opacity-80">by {selectedDimension}</span>
            )}
          </div>
          <div className="p-6">
            {isLoadingKpi ? (
              <div className="flex items-center justify-center h-64">
                <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-emerald-500" />
              </div>
            ) : resourcesData.length === 0 ? (
              <div className="flex items-center justify-center h-64 text-slate-500">
                No data available
              </div>
            ) : (
              <div className="space-y-4">
                {resourcesData.map((data, idx) => (
                  <div key={idx}>
                    {renderBar(data, maxValues.resources, 'from-emerald-500 to-teal-500', 'hover:bg-emerald-50/50', 'text-emerald-600', 'Resources')}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* KPI Charts - Row 2 */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 md:gap-6">
        {/* Leave Days Chart */}
        <div className="glass-effect rounded-2xl shadow-soft-lg border border-white/20 overflow-hidden">
          <div className="bg-gradient-to-r from-amber-600 to-orange-600 text-white p-4 font-bold text-lg">
            Leave Days Per Month
            {selectedDimension !== 'All' && (
              <span className="text-sm font-normal ml-2 opacity-80">by {selectedDimension}</span>
            )}
          </div>
          <div className="p-6">
            {isLoadingKpi ? (
              <div className="flex items-center justify-center h-64">
                <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-amber-500" />
              </div>
            ) : leavesData.length === 0 ? (
              <div className="flex items-center justify-center h-64 text-slate-500">
                No data available
              </div>
            ) : (
              <div className="space-y-4">
                {leavesData.map((data, idx) => (
                  <div key={idx}>
                    {renderBar(data, maxValues.leaves, 'from-amber-500 to-orange-500', 'hover:bg-orange-50/50', 'text-orange-600', 'Days')}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Total Hours Chart */}
        <div className="glass-effect rounded-2xl shadow-soft-lg border border-white/20 overflow-hidden">
          <div className="bg-gradient-to-r from-violet-600 to-purple-600 text-white p-4 font-bold text-lg">
            Total Hours Clocked Per Month
            {selectedDimension !== 'All' && (
              <span className="text-sm font-normal ml-2 opacity-80">by {selectedDimension}</span>
            )}
          </div>
          <div className="p-6">
            {isLoadingKpi ? (
              <div className="flex items-center justify-center h-64">
                <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-violet-500" />
              </div>
            ) : hoursData.length === 0 ? (
              <div className="flex items-center justify-center h-64 text-slate-500">
                No data available
              </div>
            ) : (
              <div className="space-y-4">
                {hoursData.map((data, idx) => (
                  <div key={idx}>
                    {renderBar(data, maxValues.hours, 'from-violet-500 to-purple-500', 'hover:bg-purple-50/50', 'text-purple-600', 'Hours')}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Training Renewals Section */}
      <div className="glass-effect rounded-2xl shadow-soft-lg border border-white/20 overflow-hidden">
      <div className="bg-gradient-to-r from-rose-600 to-red-600 text-white px-4 py-3 md:p-4 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
          <div className="flex items-center gap-3">
            <AlertTriangle className="w-7 h-7" />
            <span className="font-bold text-lg">Training Alerts</span>
          </div>
          <div className="flex items-center gap-3">
            <label className="text-sm font-medium text-white/90">Time Window:</label>
            <div className="relative">
              <select
                value={selectedWeeks}
                onChange={(e) => setSelectedWeeks(Number(e.target.value))}
                className="appearance-none px-4 py-2 pr-10 border-2 border-white/30 rounded-xl font-semibold text-rose-900 bg-white hover:border-white/50 focus:border-white focus:ring-2 focus:ring-white/30 transition-all cursor-pointer"
              >
                <option value={2}>Next 2 Weeks</option>
                <option value={4}>Next 4 Weeks</option>
                <option value={6}>Next 6 Weeks</option>
              </select>
              <ChevronDown className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-rose-400 pointer-events-none" />
            </div>
          </div>
        </div>

        {/* Tab Navigation */}
        <div className="flex overflow-x-auto md:overflow-visible border-b border-slate-200 bg-slate-50">
          <button
            onClick={() => setTrainingAlertTab('alerts')}
            className={`flex-shrink-0 md:flex-1 px-4 md:px-6 py-3 text-sm font-semibold transition-all whitespace-nowrap ${
              trainingAlertTab === 'alerts'
                ? 'text-rose-600 border-b-2 border-rose-500 bg-white'
                : 'text-slate-500 hover:text-slate-700 hover:bg-slate-100'
            }`}
          >
            <div className="flex items-center justify-center gap-2">
              <AlertTriangle className="w-4 h-4" />
              Training Renewals Due
              {trainingGroups.length > 0 && (
                <span className="px-2 py-0.5 text-xs font-bold bg-rose-100 text-rose-700 rounded-full">
                  {trainingGroups.reduce((sum, g) => sum + g.count, 0)}
                </span>
              )}
            </div>
          </button>
          <button
            onClick={() => setTrainingAlertTab('recommendations')}
            className={`flex-shrink-0 md:flex-1 px-4 md:px-6 py-3 text-sm font-semibold transition-all whitespace-nowrap ${
              trainingAlertTab === 'recommendations'
                ? 'text-amber-600 border-b-2 border-amber-500 bg-white'
                : 'text-slate-500 hover:text-slate-700 hover:bg-slate-100'
            }`}
          >
            <div className="flex items-center justify-center gap-2">
              <Lightbulb className="w-4 h-4" />
              Training & Leave Recommendations
              {trainingLeaveRecommendations.length > 0 && (
                <span className="px-2 py-0.5 text-xs font-bold bg-amber-100 text-amber-700 rounded-full">
                  {trainingLeaveRecommendations.length}
                </span>
              )}
            </div>
          </button>
        </div>

        <div className="p-6">
          {/* Training Alerts Tab Content */}
          {trainingAlertTab === 'alerts' && (
            <>
              {isLoadingTraining ? (
                <div className="flex items-center justify-center h-32">
                  <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-rose-500" />
                </div>
              ) : trainingGroups.length === 0 ? (
                <div className="flex items-center justify-center h-32 text-slate-500">
                  No training renewals due in the next {selectedWeeks} weeks
                </div>
              ) : (
                <div className="space-y-4">
                  {trainingGroups.map((group, idx) => (
                    <div
                      key={idx}
                      className="border-2 border-rose-200 bg-gradient-to-br from-rose-50 to-red-50 rounded-2xl p-5 hover:border-rose-400 hover:shadow-lg transition-all duration-300"
                    >
                      <div className="flex items-start justify-between mb-3">
                        <div className="flex-1">
                          <div className="font-bold text-lg text-rose-900">{group.trainingName}</div>
                          <div className="text-sm text-rose-700 mt-1 font-medium">
                            <span className="font-semibold">{group.count} employees</span> require renewal
                          </div>
                        </div>
                        <div className="px-5 py-2 bg-gradient-to-br from-rose-600 to-red-600 text-white rounded-full font-bold text-lg shadow-lg">
                          {group.count}
                        </div>
                      </div>
                      <div className="border-t-2 border-rose-200 pt-3 mt-3">
                        <div className="text-xs font-semibold text-rose-800 mb-2 uppercase tracking-wide">
                          Affected Employees:
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {group.employees.slice(0, 6).map((emp, empIdx) => (
                            <div
                              key={empIdx}
                              onClick={() => handleEmployeeClick(emp.id, emp.name)}
                              className="px-3 py-2 bg-white border-2 border-rose-300 rounded-lg hover:bg-rose-50 hover:border-rose-400 hover:shadow-md transition-all cursor-pointer"
                            >
                              <div className="flex items-center gap-2">
                                <span className="text-xs font-semibold text-rose-900">
                                  {emp.name}
                                </span>
                                <span className="text-xs text-rose-600 font-mono">
                                  ({emp.id})
                                </span>
                              </div>
                              <div className="mt-1 text-xs text-rose-600 bg-rose-50 px-2 py-0.5 rounded">
                                Expiry: {emp.expiryDate}
                              </div>
                              {emp.leaveRanges && (
                                <div className="mt-1 text-xs text-amber-700 bg-amber-50 px-2 py-0.5 rounded">
                                  Upcoming Leaves: {emp.leaveRanges}
                                </div>
                              )}
                            </div>
                          ))}
                          {group.employees.length > 6 && (
                            <span className="px-3 py-1.5 bg-rose-200 border-2 border-rose-400 rounded-lg text-xs font-bold text-rose-900 self-center">
                              +{group.employees.length - 6} more
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}

          {/* Training & Leave Recommendations Tab Content */}
          {trainingAlertTab === 'recommendations' && (
            <>
              {isLoadingTraining ? (
                <div className="flex items-center justify-center h-32">
                  <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-amber-500" />
                </div>
              ) : trainingLeaveRecommendations.length === 0 ? (
                <div className="flex items-center justify-center h-32 text-slate-500">
                  No training-leave conflicts detected.
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-3 mb-4">
                    <div className="flex items-center gap-2">
                      <Lightbulb className="w-5 h-5 text-amber-600" />
                      <span className="font-semibold">Action Required:</span>
                    </div>
                    <p className="mt-1 text-amber-700">
                      The following employees have training expiring during their scheduled leave.
                      Complete training before the leave start date to avoid compliance gaps.
                    </p>
                  </div>
                  {trainingLeaveRecommendations.map((rec, idx) => (
                    <div
                      key={idx}
                      onClick={() => handleEmployeeClick(rec.empId, rec.empName)}
                      className="border-2 border-amber-200 bg-gradient-to-br from-amber-50 to-yellow-50 rounded-xl p-4 hover:border-amber-400 hover:shadow-lg transition-all duration-300 cursor-pointer"
                    >
                      <div className="flex items-start gap-3">
                        <div className="flex-shrink-0 w-8 h-8 bg-amber-100 rounded-full flex items-center justify-center">
                          <span className="text-amber-700 font-bold text-sm">{idx + 1}</span>
                        </div>
                        <div className="flex-1">
                          <p className="text-sm text-slate-800">
                            <span className="font-semibold text-amber-900">{rec.empName}</span>
                            <span className="text-slate-500 font-mono ml-1">({rec.empId})</span>
                            <span className="text-slate-600"> needs to complete training </span>
                            <span className="font-semibold text-amber-800">"{rec.trainingName}"</span>
                            <span className="text-slate-600"> before </span>
                            <span className="font-bold text-rose-600">{rec.leaveStartDate}</span>
                          </p>
                          <div className="flex flex-wrap gap-3 mt-2 text-xs">
                            <span className="px-2 py-1 bg-rose-100 text-rose-700 rounded">
                              Training expires: <span className="font-semibold">{rec.trainingExpiryDate}</span>
                            </span>
                            <span className="px-2 py-1 bg-blue-100 text-blue-700 rounded">
                              Leave: <span className="font-semibold">{rec.leaveStartDate} - {rec.leaveEndDate}</span>
                            </span>
                          </div>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Active Filter Indicator */}
      {selectedDimension !== 'All' && (
        <div className="glass-effect border-2 border-blue-300 rounded-2xl p-5 shadow-soft">
          <div className="flex items-center gap-3">
            <div className="w-3 h-3 bg-blue-500 rounded-full animate-pulse"></div>
            <span className="font-semibold text-blue-900">
              Charts broken down by {selectedDimension} - Showing Top 3 + Others
            </span>
          </div>
        </div>
      )}

      {/* Employee Detail Drawer */}
      <EmployeeDetailDrawer
        isOpen={isDrawerOpen}
        onClose={() => setIsDrawerOpen(false)}
        employee={selectedEmployee}
        selectedDate="2022-04-30"
      />
    </div>
  );
}