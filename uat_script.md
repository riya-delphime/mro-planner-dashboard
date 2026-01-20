# MRO Planner – User Acceptance Testing (UAT) Scenarios
**Document ID:** UAT-MRO-PLANNER  
**Version:** v1.1 (Modified)  
**Date:** 2026-01-16  
**Environment:** UAT (PROD-like where possible)  
**Build/Release:** <INSERT_BUILD_TAG>  
**Dataset Pack:** <INSERT_UAT_DATASET_ID> (recommended: `UAT_DATASET_V3_2026-01-16`)  

---

## 1. Application Overview
The MRO Planner is an aircraft maintenance planning system with four main modules:

1. **Executive Overview:** KPI dashboards and operational insights  
2. **Visit Details:** Aircraft visit scheduling and management  
3. **Workforce Planning:** Resource allocation and staffing management  
4. **Planning Scenario Builder:** What-if scenario planning and capacity analysis  

---

## 2. UAT Objectives and Success Criteria

### 2.1 Objectives
- Validate end-to-end usability and correctness of core business workflows.
- Confirm role-based access controls for viewing vs editing.
- Confirm key non-functional expectations (load time, responsiveness, error handling).

### 2.2 UAT Pass Criteria (Release Acceptance)
- **P0 test cases:** 100% pass
- **P1 test cases:** ≥ 90% pass
- **No Severity-1 defects open** at sign-off

---

## 3. Roles and Access
Define and use at least the following roles during UAT:
- **Executive Viewer:** Read-only KPIs and alerts
- **Planner:** Edit visits, replan assignments, commit changes
- **Admin (if applicable):** Scenario management, user/admin controls

**RBAC Rule:** A user must not be able to perform actions outside their role via UI or URL manipulation.

---

## 4. UAT Data Preconditions (Make This Explicit)
UAT results are only meaningful if test data is controlled. Ensure the dataset includes:

### 4.1 Visits
- At least 1 visit in each status bucket: **Upcoming / In Progress / Completed / Past**
- At least 1 visit with overlapping dates (to test conflicts)
- At least 1 visit per aircraft/license category (e.g., FAA/EASA/GCAA)

### 4.2 Employees
- At least 1 employee with training expiring within **4 weeks**
- At least 1 employee with training expiring within **8–12 weeks**
- At least 1 employee with **expired** training
- At least 1 employee with **no** training record (empty state handling)
- At least 1 employee rostered **OFF** on target test day(s)

### 4.3 Alerts
- At least 1 **No-show** alert for a target date
- At least 1 **Leave/Sick leave** alert for a target date
- At least 1 scenario with actionable changes (for commit testing)

---

## 5. Evidence and Defect Logging Requirements

### 5.1 Evidence per Test Case
For each executed test case, capture at minimum:
- Screenshot(s) of **before/after** state
- Screenshot of confirmation toast/dialog (if applicable)
- If export exists, attach export file
- Record **timestamp** and **tester name**

### 5.2 Defect Severity
- **Severity 1 (S1):** Blocks business workflow; no workaround; data loss/corruption risk
- **Severity 2 (S2):** Major functional issue with workaround; incorrect outputs
- **Severity 3 (S3):** Minor functional/UI issue; cosmetic or rare edge case

---

## 6. Standard Test Case Template
Use the following structure consistently:

- **Test Case ID:**  
- **Title:**  
- **Module:**  
- **Priority:** P0 / P1 / P2  
- **Role:** Executive Viewer / Planner / Admin  
- **Preconditions:** (include dataset IDs, tails, dates)  
- **Steps:** (numbered)  
- **Expected Results:** (mapped to steps, measurable)  
- **Evidence Required:**  
- **Pass/Fail:**  

---

# 7. UAT Scenarios and Test Cases

---

## Scenario 1: Executive Overview Dashboard

### EO-001 — KPI Dashboard Loading and Display
- **Module:** Executive Overview  
- **Priority:** P0  
- **Role:** Executive Viewer  
- **Preconditions:**
  - App is running in UAT
  - Dataset includes KPI data for the reporting window (e.g., last 6 months) anchored to configured ref date
  - User has access to Executive Overview tab
- **Steps:**
  1. Navigate to **Executive Overview** tab.
  2. Wait for page to load completely.
  3. Verify KPI cards/charts render.
  4. Change a dimension filter (e.g., Customer / Aircraft / Engine).
- **Expected Results:**
  1. Page loads and becomes interactive within **≤ 3 seconds** (first-load baseline).
  2. Four KPI visuals display: **Aircraft Completed, Avg Resources, Leave Days, Total Hours**.
  3. Monthly trend is visible for the defined window (e.g., last 6 months) and labels are readable.
  4. Filter change refresh completes within **≤ 2 seconds** and updates the breakdown (no NaN, no empty axes).
  5. No console errors; no infinite spinners.
- **Evidence Required:** Screenshot of initial load + screenshot after filter change + console clean screenshot (optional)
- **Pass/Fail:** ☐ Pass ☐ Fail

---

### EO-002 — Training Expiry Alerts (Filter and Grouping)
- **Module:** Executive Overview  
- **Priority:** P0  
- **Role:** Executive Viewer  
- **Preconditions:**
  - Dataset includes employees with training expiring within 4, 8, 12 weeks; includes at least 1 expired training
- **Steps:**
  1. Navigate to **Executive Overview** tab.
  2. Locate **Training Expiry** section.
  3. Set filter to **4 weeks**, note total alerts and top training types.
  4. Switch to **8 weeks** then **12 weeks**.
- **Expected Results:**
  1. Alerts are grouped by training type; training names are consistently formatted.
  2. Counts update correctly when changing weeks filter (4 → 8 → 12), within **≤ 2 seconds**.
  3. Employee list reflects the selected window and does not duplicate the same employee within the same training group.
  4. If no alerts exist for a filter window, show a clear “No upcoming expiries” empty state (no broken UI).
- **Evidence Required:** Screenshot for each filter setting (4/8/12)
- **Pass/Fail:** ☐ Pass ☐ Fail

---

### EO-003 — Executive Overview Empty State and Error Handling
- **Module:** Executive Overview  
- **Priority:** P1  
- **Role:** Executive Viewer  
- **Preconditions:** Configure filters to a combination expected to return no data (known from dataset)
- **Steps:**
  1. Apply filter combination that yields no data.
  2. Observe KPI area and alerts sections.
- **Expected Results:**
  1. UI shows meaningful empty state messaging (no blank page, no infinite spinner).
  2. No console errors.
- **Evidence Required:** Screenshot of empty state
- **Pass/Fail:** ☐ Pass ☐ Fail

---

## Scenario 2: Visit Details Management

### VD-001 — Create New Aircraft Visit
- **Module:** Visit Details  
- **Priority:** P0  
- **Role:** Planner  
- **Preconditions:**
  - User has access to Visit Details tab
  - Dropdown master data is loaded (customers, aircraft types, engine types, licenses, bays)
- **Steps:**
  1. Navigate to **Visit Details** tab.
  2. Fill required fields:
     - PO Number: `PO-2024-001`
     - Tail Number: `N123AB` (from dropdown)
     - Customer: `American Airlines`
     - Check Type: `C-Check`
     - Aircraft Type: `Boeing 737-800`
     - Engine Type: `CFM56-7B`
     - License Requirements: `FAA, GCAA`
     - Induction Date: `2022-05-15`
     - ETS Date: `2022-05-25`
     - Min Engineers: `2`
     - Min Technicians: `5`
     - Select a bay
  3. Click **Save Visit**.
- **Expected Results:**
  1. Save succeeds with confirmation message.
  2. New visit appears in visits table with correct values.
  3. Visit ID/counter is auto-generated (not user-entered).
  4. Visit status is set correctly (e.g., “Upcoming” given dates relative to ref date).
- **Evidence Required:** Screenshot of form before save + screenshot of table row after save
- **Pass/Fail:** ☐ Pass ☐ Fail

---

### VD-002 — Edit Existing Visit
- **Module:** Visit Details  
- **Priority:** P0  
- **Role:** Planner  
- **Preconditions:** At least one visit exists in dataset
- **Steps:**
  1. Navigate to **Visit Details** tab.
  2. Locate a visit row and click **Edit** (pencil icon).
  3. Modify:
     - Min Engineers: `2 → 3`
     - Update customer notes
     - Add an additional license requirement
  4. Click **Save Changes**.
- **Expected Results:**
  1. Changes save successfully and reflect in the table immediately.
  2. No unintended changes to unrelated fields (tail/customer/dates remain unchanged unless edited).
  3. If audit/history UI exists: edit is recorded with timestamp and user.
     - If no audit UI exists: log this as a product gap; do not treat DB-only checks as UAT acceptance.
- **Evidence Required:** Before/after screenshots of the row + edit confirmation message
- **Pass/Fail:** ☐ Pass ☐ Fail

---

### VD-003 — Delete Visit (Policy-Driven)
- **Module:** Visit Details  
- **Priority:** P1  
- **Role:** Planner / Admin  
- **Preconditions:** At least one deletable visit exists (define policy: only “Upcoming” allowed)
- **Steps:**
  1. Locate a visit eligible for deletion.
  2. Click **Delete** (trash icon).
  3. Confirm deletion in dialog.
- **Expected Results:**
  1. Visit is removed from table (or marked inactive if soft-delete is implemented).
  2. Confirmation message displays.
  3. Visit does not appear in downstream views (Executive Overview / Planning grids), consistent with deletion policy.
- **Evidence Required:** Screenshot of confirmation + table after deletion
- **Pass/Fail:** ☐ Pass ☐ Fail

---

### VD-004 — Copy Visit (Template Behavior)
- **Module:** Visit Details  
- **Priority:** P0  
- **Role:** Planner  
- **Preconditions:** At least one visit exists to copy
- **Steps:**
  1. Locate an existing visit row and click **Copy** icon.
  2. Verify form is populated with copied data and user is scrolled to top (if implemented).
  3. Verify alert message is displayed.
- **Expected Results:**
  1. **Copied fields populated:** Tail Number, Customer, Aircraft Type, Engine Type, License Requirements.
  2. **Fields reset to blank/default:** PO Confirmed, PO Number, Check Type, Notes, Tooling/Constraints, Induction/ETS, Min resources, Day-wise requirements, Bay allocations.
  3. Alert displays: “Aircraft details copied to form. Please set the induction date, ETS date, and resource requirements for the new visit.”
  4. New visit ID remains auto-generated on save (original ID is not reused).
- **Evidence Required:** Screenshot of copied form + alert message
- **Pass/Fail:** ☐ Pass ☐ Fail

---

### VD-005 — Search and Filter Visits
- **Module:** Visit Details  
- **Priority:** P1  
- **Role:** Planner / Executive Viewer (if read access allowed)
- **Preconditions:** Multiple visits exist across customers, tails, and dates
- **Steps:**
  1. Use search to enter tail fragment: `N123`
  2. Search customer fragment: `American`
  3. Search check type: `C-Check`
  4. Sort by date and customer (asc/desc)
  5. Clear search
- **Expected Results:**
  1. Partial matches work (e.g., `N123` matches `N123AB`).
  2. Sorting works in both directions and does not break pagination (if any).
  3. Search is case-insensitive; clear search restores full dataset.
- **Evidence Required:** Screenshot of filtered results + screenshot after clear
- **Pass/Fail:** ☐ Pass ☐ Fail

---

### VD-006 — Visit Form Validation (Negative Tests)
- **Module:** Visit Details  
- **Priority:** P1  
- **Role:** Planner  
- **Preconditions:** None
- **Steps:**
  1. Attempt Save with missing required fields (tail/date/resources).
  2. Set Induction Date later than ETS Date and attempt Save.
- **Expected Results:**
  1. Inline validation errors shown; Save blocked until corrected.
  2. Invalid date range is rejected with clear message.
- **Evidence Required:** Screenshot of validation messages
- **Pass/Fail:** ☐ Pass ☐ Fail

---

## Scenario 3: Workforce Planning

### WP-001 — Daily Planning Grid Display
- **Module:** Workforce Planning  
- **Priority:** P0  
- **Role:** Planner / Executive Viewer (view-only)
- **Preconditions:** Dataset contains visit + employee assignment data for current window
- **Steps:**
  1. Navigate to **Workforce Planning** tab.
  2. Wait for grid to load.
  3. Observe two-panel layout (top: assignments; bottom: overview).
- **Expected Results:**
  1. Grid loads within **≤ 5 seconds** (first-load baseline).
  2. Date ruler highlights the selected/current date column.
  3. Employee names display on the left; tails/bays appear as expected.
  4. Overview totals reconcile with visible assignments (no obvious mismatch).
- **Evidence Required:** Screenshot of full grid and overview
- **Pass/Fail:** ☐ Pass ☐ Fail

---

### WP-002 — Alert Resolution Workflow (No-show / Leave)
- **Module:** Workforce Planning  
- **Priority:** P0  
- **Role:** Planner  
- **Preconditions:** Alerts exist for target date; at least 1 eligible replacement exists
- **Steps:**
  1. Navigate to Workforce Planning and open alerts panel.
  2. Click an alert for a specific tail/day.
  3. Review replacement candidates.
  4. Select a replacement employee and apply fix.
- **Expected Results:**
  1. Alerts display with correct counts.
  2. Candidates list contains only eligible employees (license/availability/training validity rules applied).
  3. Applying the fix updates assignments and reduces alert count for that issue.
  4. UI shows confirmation and refresh completes (no stale state).
- **Evidence Required:** Before/after screenshots + confirmation message
- **Pass/Fail:** ☐ Pass ☐ Fail

---

### WP-003 — Date Navigation and Zone Coloring
- **Module:** Workforce Planning  
- **Priority:** P1  
- **Role:** Planner / Executive Viewer
- **Preconditions:** Multiple dates exist in planning horizon (past + future)
- **Steps:**
  1. Change current date via selector.
  2. Navigate using left/right arrows.
- **Expected Results:**
  1. Selected date column highlights with a full-height band.
  2. Past zone is visually muted; future zone uses lighter styling (consistent with design).
  3. Date boundaries are correct; no off-by-one behavior.
- **Evidence Required:** Screenshot showing past and future zones
- **Pass/Fail:** ☐ Pass ☐ Fail

---

### WP-004 — Replan Workforce Assignments (Multi-day + Commit)
- **Module:** Workforce Planning  
- **Priority:** P0  
- **Role:** Planner  
- **Preconditions:**
  - At least one scenario is active (e.g., `29th_dec`)
  - Dataset includes a tail with assignments across a multi-day future range (e.g., `2022-05-07` to `2022-05-09`)
  - Suggested employees exist and are eligible for the tail/license rules
- **Steps:**
  1. Open Workforce Planning and click **Replan**.
  2. Select a **multi-day** date range (e.g., May 7–9, 2022).
  3. Select a tail from dropdown.
  4. Drag an engineer from **Suggested Engineers** to **Core Team**.
  5. Drag a technician from **Suggested Technicians** to **Support Team**.
  6. Remove a team member using **X**.
  7. Click **Commit** to save changes.
  8. Close the panel; verify grid.
- **Expected Results:**
  1. Replan side panel opens and is usable (no layout truncation).
  2. Multi-day range is clearly displayed (chips/labels) and selection is restricted to allowed dates (typically future only).
  3. Team assignments loaded correspond to selected tail and date range (not only a single date).
  4. Drag-and-drop works without duplicates; removed members return to suggestions.
  5. Change counter increments accurately for add/remove/move actions.
  6. Commit is enabled only when changes exist; becomes disabled during save; success toast appears.
  7. After commit, grid reflects changes across **all selected days** (if multi-day apply is intended).
  8. No partial updates or UI inconsistencies after refresh.
- **Evidence Required:** Screenshot before changes + after commit + grid validation across multiple days
- **Pass/Fail:** ☐ Pass ☐ Fail

---

### WP-005 — Replan Negative Cases (Eligibility and Empty Candidates)
- **Module:** Workforce Planning  
- **Priority:** P1  
- **Role:** Planner  
- **Preconditions:** Configure a tail/day where no eligible candidates exist (by license/availability/training)
- **Steps:**
  1. Open Replan for target tail/day.
  2. Observe suggested candidates.
- **Expected Results:**
  1. Empty candidates state is explained (e.g., “No eligible employees due to license/availability constraints”).
  2. UI remains stable; no broken drag/drop.
- **Evidence Required:** Screenshot of empty candidate state
- **Pass/Fail:** ☐ Pass ☐ Fail

---

## Scenario 4: Planning Scenario Builder

### PSB-001 — Load Existing Scenario
- **Module:** Planning Scenario Builder  
- **Priority:** P0  
- **Role:** Planner / Admin  
- **Preconditions:** Saved scenarios exist in database
- **Steps:**
  1. Navigate to **Planning Scenario Builder** tab.
  2. Open settings icon and select an existing scenario from dropdown.
  3. Wait for scenario to load.
- **Expected Results:**
  1. Scenario loads within **≤ 3 seconds**.
  2. Aircraft schedules populate correctly.
  3. Scenario name displays in header and remains consistent after refresh.
- **Evidence Required:** Screenshot of loaded scenario and header
- **Pass/Fail:** ☐ Pass ☐ Fail

---

### PSB-002 — Create New Scenario
- **Module:** Planning Scenario Builder  
- **Priority:** P0  
- **Role:** Planner / Admin  
- **Preconditions:** Base visit data is available
- **Steps:**
  1. Select **Create New Scenario**.
  2. Enter scenario name: `May 2022 Heavy Maintenance`.
  3. Add aircraft from visit planning data.
  4. Configure day-wise resource requirements.
  5. Save scenario.
- **Expected Results:**
  1. Scenario saves successfully with confirmation.
  2. Scenario appears in saved scenarios list.
  3. On reload, scenario content persists exactly as saved.
- **Evidence Required:** Screenshot of save confirmation + scenario in list + reload confirmation
- **Pass/Fail:** ☐ Pass ☐ Fail

---

### PSB-003 — Manual Aircraft Addition
- **Module:** Planning Scenario Builder  
- **Priority:** P1  
- **Role:** Planner / Admin  
- **Preconditions:** Map key options available (or manual mode supports free entry)
- **Steps:**
  1. Click **Add Aircraft**.
  2. Fill details:
     - Tail Number: `N999ZZ`
     - Customer: `Delta Airlines`
     - Aircraft Type: `Airbus A320`
     - Engine Type: `CFM56-5B`
     - License: `A320-CFM56-FAA`
     - Check Type: `A-Check`
     - Dates: Induction `2022-06-01`, ETS `2022-06-05`
     - Resources: Engineers `2`, Technicians `4`
  3. Save aircraft addition.
- **Expected Results:**
  1. Aircraft appears in planning grid for the scenario.
  2. Resource requirements persist after refresh/reload.
  3. Date range is validated; invalid ranges are rejected with clear messages.
- **Evidence Required:** Screenshot of aircraft row in grid + reload proof
- **Pass/Fail:** ☐ Pass ☐ Fail

---

### PSB-004 — Scenario Naming and Duplication Rules (Negative)
- **Module:** Planning Scenario Builder  
- **Priority:** P1  
- **Role:** Planner / Admin  
- **Preconditions:** A scenario named `May 2022 Heavy Maintenance` already exists
- **Steps:**
  1. Attempt to create a scenario with the same name.
- **Expected Results:**
  1. System blocks duplicate name or versions it according to defined policy.
  2. User receives clear guidance on next action.
- **Evidence Required:** Screenshot of duplicate handling message
- **Pass/Fail:** ☐ Pass ☐ Fail

---

# 8. UAT Execution Log (Optional but Recommended)

| Test Case ID | Tester | Date/Time | Role | Result | Defect ID | Notes |
|------------:|--------|-----------|------|--------|----------|------|
| EO-001 | <NAME> | <TS> | Executive Viewer | Pass/Fail | <ID> | <NOTES> |
| EO-002 | <NAME> | <TS> | Executive Viewer | Pass/Fail | <ID> | <NOTES> |
| VD-001 | <NAME> | <TS> | Planner | Pass/Fail | <ID> | <NOTES> |
| ... | ... | ... | ... | ... | ... | ... |

---

# 9. Sign-off
- **Business Owner:** ________________________  Date: __________  
- **Product Owner:** _________________________  Date: __________  
- **Tech Owner:** ____________________________  Date: __________  
- **UAT Lead:** ______________________________  Date: __________  

---
