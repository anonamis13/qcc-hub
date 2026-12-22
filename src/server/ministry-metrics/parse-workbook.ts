import ExcelJS from 'exceljs';

/**
 * Parses the "OVERSIGHTS WEEKLY NUMBERS" workbook, which stores one worksheet
 * per Sunday with metrics laid out vertically and services across columns.
 *
 * Blocks are located by their column-A label rather than by row number: the
 * workbook has two layouts (a "DNA" block was added partway through the year)
 * and more rows will be added in future years.
 */

export type ParsedService = {
  service_time: string;
  kind: 'in_person' | 'online_rebroadcast';
  sort_order: number;
  adult_attendance: number | null;
  kids_attendance: number | null;
  online_attendance: number | null;
};

export type ParsedGiving = {
  tithes_offerings: number | null;
  first_time_givers: number | null;
  first_time_givers_amount: number | null;
  donors_giving: number | null;
  tap_form_completions: number | null;
  source_sheet: string;
};

export type ParsedIssue = {
  scope: string;
  severity: 'corrected' | 'warning';
  note: string;
};

export type ParsedWeek = {
  service_date: string;
  sheet_name: string;
  venue: string | null;
  note: string | null;
  status: 'held' | 'no_service';
  services: ParsedService[];
  metrics: Record<string, number | null>;
  giving: ParsedGiving | null;
  issues: ParsedIssue[];
};

/**
 * Facts about specific weeks that the spreadsheet does not record, confirmed
 * with the team. Kept here so the import stays reproducible: re-running the
 * importer reapplies these rather than relying on hand edits to the database.
 */
type SourceCorrection = {
  reason: string;
  status?: 'no_service';
  /** Service times whose online count was entered as 0 but was never measured. */
  clearOnlineFor?: string[];
  /** Any online count of exactly 0 was never measured rather than observed. */
  clearZeroOnline?: boolean;
  /** Service times that were never held but still occupy a column of zeros. */
  dropServices?: string[];
  /** Attendance on the sheet is not this week's; giving is still kept. */
  clearAttendance?: boolean;
  /** Nobody gathered in person; what was recorded is the stream. */
  onlineOnly?: boolean;
  /** The recorded giving figure is not this week's offering. */
  clearGiving?: boolean;
  /** Marks an unusual giving figure as confirmed, so it is not reported as an outlier. */
  givingConfirmed?: boolean;
  /** Overrides which part of the week the recorded reason is about. */
  scope?: string;
};

/**
 * Weeks that are absent from the workbook entirely but whose absence is a known
 * fact rather than missing paperwork. Only applied to years the workbook covers.
 */
const SYNTHETIC_WEEKS: Record<string, { status: 'no_service'; reason: string }> = {
  '2022-12-25': {
    status: 'no_service',
    reason:
      'No services were held on Christmas Day; that year the Christmas services were held on Thursday 22 December.',
  },
  '2021-06-06': {
    status: 'no_service',
    reason: "No Sunday service: that weekend's service was held on Saturday 5 June.",
  },
};

/**
 * Giving columns headed with something other than a date. Keyed by sheet name
 * and the exact header text so the mapping cannot land on another year.
 */
const GIVING_COLUMN_DATES: Record<string, string> = {
  'Service breakdown 12222022|12/19 - 12/25': '2022-12-22',
};

/**
 * Sheets whose own date cell is wrong, confirmed against the giving block and
 * the following week's "Last Week" figures. Keyed by sheet name so the
 * override cannot silently land on the wrong week.
 */
const SHEET_DATE_CORRECTIONS: Record<string, string> = {
  // Dated 3/17 but carries March 24's offering, and Easter's "Last Week" total
  // matches this sheet. March 17's attendance was never recorded.
  'Service breakdown 3242024': '2024-03-24',

  // Three 2023 tabs were copied from the previous week without updating the
  // date cell. In each case the following week's "Last Week" total matches this
  // sheet's own total, placing it on the date its tab is named for.
  'Service breakdown 5142023': '2023-05-14',
  'Service breakdown 6112023': '2023-06-11',
  'Service breakdown 722023': '2023-07-02',
};

const SOURCE_CORRECTIONS: Record<string, SourceCorrection> = {
  '2025-03-16': {
    status: 'no_service',
    reason: 'No services held: the church was moving buildings and took the week off.',
  },
  '2025-07-13': {
    status: 'no_service',
    reason: 'No services held: Serve Day, serving in the community instead of gathering.',
  },
  '2025-02-02': {
    reason:
      'Online counts for the morning services were entered as 0 but the stream was not measured; treated as not recorded rather than as zero viewers.',
    clearOnlineFor: ['09:00', '11:00'],
  },
  '2024-07-14': {
    reason:
      'Serve Day: one gathering at 9:00 before serving in the community. The 11:00 service and the online rebroadcast did not happen, and the stream was not measured.',
    dropServices: ['11:00', '18:00'],
    clearOnlineFor: ['09:00'],
  },
  '2024-09-15': {
    reason:
      'Church birthday and the Brick by Brick building campaign; the unusually large offering is correct as recorded.',
    givingConfirmed: true,
  },
  '2023-07-16': {
    reason:
      'The sheet repeats July 9 in every attendance figure and its "Last Week" row was left blank, so it is a duplicated tab that was never filled in. Attendance is treated as not recorded; the giving recorded for the week is kept.',
    clearAttendance: true,
  },
  // Through the autumn the stream figures were pulled inconsistently and the
  // slots nobody checked were left as 0 rather than blank.
  '2023-09-17': {
    reason: 'Only the 9:00 stream was counted this week; the other services were not measured.',
    clearZeroOnline: true,
  },
  '2023-10-01': {
    reason: 'The morning streams were not measured; only the evening rebroadcast was counted.',
    clearZeroOnline: true,
  },
  '2023-10-15': {
    reason: 'The morning streams were not measured; only the evening rebroadcast was counted.',
    clearZeroOnline: true,
  },
  '2023-12-10': {
    reason: 'No online figures were recorded this week; the zeros are blanks rather than viewers.',
    clearZeroOnline: true,
  },
  '2023-12-17': {
    reason: 'No online figures were recorded this week; the zeros are blanks rather than viewers.',
    clearZeroOnline: true,
  },
  '2022-04-17': {
    reason:
      'Easter service times were written as pairs ("9:30AM/9:00AM") and it is no longer certain whether the services ran at their usual times or shifted. The usual times are shown; the attendance and giving figures are unaffected.',
    scope: 'service_time',
  },
  '2022-07-17': {
    status: 'no_service',
    reason: 'No services held: Serve Day, serving in the community instead of gathering.',
  },
  '2022-12-22': {
    reason:
      'Christmas services, held on the Thursday. The sheet carries an empty third column at 5:00 PM which is not imported.',
    dropServices: ['17:00'],
    scope: 'service_time',
  },
  '2022-10-23': {
    reason: 'The morning streams were not measured; the zeros are blanks rather than viewers.',
    clearZeroOnline: true,
  },
  '2022-12-11': {
    reason: 'No online figures were recorded this week; the zeros are blanks rather than viewers.',
    clearZeroOnline: true,
  },
  '2022-12-18': {
    reason: 'No online figures were recorded this week; the zeros are blanks rather than viewers.',
    clearZeroOnline: true,
  },
  '2021-01-03': {
    reason:
      'The figure recorded against this week looks like a running total rather than one week\'s offering, so it is left blank rather than counted.',
    clearGiving: true,
    scope: 'giving',
  },
  '2021-04-04': {
    reason:
      'A single combined online figure of 631 was repeated across all four morning columns rather than split between them. It is counted once, giving the 738 total the sheet itself reports.',
    clearOnlineFor: ['09:45', '11:30', '13:15'],
  },
  '2021-12-26': {
    reason:
      'No in-person gathering on the Sunday after Christmas; the 148 recorded is the stream.',
    dropServices: ['11:30', '17:00'],
    onlineOnly: true,
    scope: 'attendance',
  },
  '2021-05-30': {
    reason: 'Church at Home week: people were asked to watch the stream rather than gather.',
    scope: 'in_person',
  },
  '2021-06-05': {
    reason:
      "That weekend's service was held on the Saturday, so the attendance is one service rather than a full Sunday.",
    scope: 'in_person',
  },
  '2021-01-10': {
    reason:
      'Online attendance was several times higher through the early part of 2021, when many were still watching rather than gathering; this figure is consistent with the weeks either side of it.',
  },
};

/** Unwraps formulas, shared formulas, rich text and hyperlink cell values. */
function raw(cell: ExcelJS.Cell | undefined): unknown {
  const v = cell?.value;
  if (v === null || v === undefined) return null;
  if (typeof v === 'object') {
    const o = v as unknown as Record<string, unknown>;
    if (Array.isArray(o.richText)) {
      return (o.richText as Array<{ text: string }>).map((r) => r.text).join('');
    }
    if ('formula' in o || 'sharedFormula' in o) return o.result ?? null;
    if (v instanceof Date) return v;
    if ('text' in o) return o.text;
  }
  return v;
}

function asNumber(cell: ExcelJS.Cell | undefined): number | null {
  const v = raw(cell);
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') {
    const s = v.trim();
    // Life Group attendance was recorded as "attended/enrolled" for part of the
    // year and as a bare count afterwards; only attendance is kept.
    const ratio = s.match(/^(\d+(?:\.\d+)?)\s*\/\s*\d+(?:\.\d+)?$/);
    if (ratio) return Number(ratio[1]);
    if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  }
  return null;
}

function asText(cell: ExcelJS.Cell | undefined): string | null {
  const v = raw(cell);
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (v === null) return null;
  const s = String(v).trim();
  return s === '' ? null : s;
}

/**
 * A written date anywhere in a cell's text. The note that accompanies a date
 * sits on either side of it depending on the year ("9/14/2025 (7 year
 * birthday)" but "Easter Sunday 3/31/24"), and the year is sometimes written
 * with two digits.
 */
const WRITTEN_DATE = /(?:^|[^\d/])(\d{1,2})\/(\d{1,2})\/(\d{2,4})(?![\d/])/;

function isoFromCell(cell: ExcelJS.Cell | undefined): string | null {
  const v = raw(cell);
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'string') {
    const m = v.trim().match(WRITTEN_DATE);
    if (m) {
      const [, mm, dd, year] = m;
      const yyyy = year.length <= 2 ? String(2000 + Number(year)) : year;
      return `${yyyy}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}`;
    }
  }
  return null;
}

/** Event note sharing a cell with a date, e.g. "Easter Sunday 3/31/24". */
function annotation(cell: ExcelJS.Cell | undefined): string | null {
  const v = raw(cell);
  if (typeof v !== 'string') return null;
  const m = v.trim().match(WRITTEN_DATE);
  if (!m) return null;
  const rest = v
    .trim()
    .replace(m[0], ' ')
    .replace(/^[\s\-–(]+|[\s\-–)]+$/g, '');
  return rest === '' ? null : rest;
}

function findRow(ws: ExcelJS.Worksheet, re: RegExp): number | null {
  let found: number | null = null;
  ws.eachRow({ includeEmpty: false }, (row, rn) => {
    if (found !== null) return;
    const v = raw(row.getCell(1));
    if (typeof v === 'string' && re.test(v.trim())) found = rn;
  });
  return found;
}

/**
 * Value of the "Attendance" row immediately following a bare ministry heading
 * (YTH, YA, Courses, DNA each occupy a heading row plus a value row).
 */
function attendanceUnder(ws: ExcelJS.Worksheet, heading: RegExp): number | null {
  const rn = findRow(ws, heading);
  if (rn === null) return null;
  for (let r = rn + 1; r <= Math.min(rn + 3, ws.rowCount); r++) {
    const label = asText(ws.getRow(r).getCell(1));
    if (label && /^Attendance$/i.test(label)) {
      return asNumber(ws.getRow(r).getCell(2));
    }
  }
  return null;
}

/**
 * Normalizes a service time read from row 2. Times in the 23:00 hour are an
 * AM/PM entry slip for the 11:30 service, present in every sheet from the
 * three-service launch onward.
 */
function normalizeServiceTime(d: Date): { time: string; corrected: boolean } {
  let h = d.getUTCHours();
  const m = d.getUTCMinutes();
  let corrected = false;
  if (h >= 22) {
    h -= 12;
    corrected = true;
  }
  return {
    time: `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`,
    corrected,
  };
}

/**
 * Service times are usually time values, but weeks with an unusual schedule
 * were sometimes typed as text pairing the normal time with that week's, such
 * as "9:00 AM/5:00 PM". The first time is the one the service ran at.
 */
function serviceTimeFromText(s: string): string | null {
  const m = s.match(/(\d{1,2})(?::(\d{2}))?(?::\d{2})?\s*([AaPp])\.?[Mm]/);
  if (!m) return null;
  let h = Number(m[1]);
  if (h < 1 || h > 12) return null;
  if (m[3].toLowerCase() === 'p' && h !== 12) h += 12;
  if (m[3].toLowerCase() === 'a' && h === 12) h = 0;
  return `${String(h).padStart(2, '0')}:${m[2] ?? '00'}`;
}

const WEEK_METRIC_ROWS: Array<[string, RegExp]> = [
  ['lg_attendance', /^LG Attendance/i],
  // The young adults' group row was called "YA Group Attendance", then "YA
  // Attendance (3rd Thursday)", before settling on "YA LG Attendance". All
  // three sit in the same slot, immediately above "LG Attendance".
  ['ya_lg_attendance', /^YA (LG|Group) Attendance|^YA Attendance \(/i],
  ['family_lg_attendance', /^Family LG Attendance/i],
  ['baptisms', /^Baptisms/i],
  // Called "First Timers" before the guest wording settled.
  ['first_time_guests', /^First Time Guest|^First Timers$/i],
  ['dream_team_checkins', /^Dream Team check-?ins/i],
];

const MINISTRY_HEADINGS: Array<[string, RegExp]> = [
  ['yth_attendance', /^YTH$/i],
  ['ya_attendance', /^YA$/i],
  ['courses_attendance', /^Courses$/i],
  ['dna_attendance', /^DNA$/i],
];

function parseSheet(ws: ExcelJS.Worksheet): ParsedWeek | null {
  // The date the sheet claims for itself, used to match rows within the sheet,
  // and the date the week is actually filed under.
  const statedDate = isoFromCell(ws.getRow(1).getCell(3));
  if (!statedDate) return null;
  const serviceDate = SHEET_DATE_CORRECTIONS[ws.name] ?? statedDate;

  const issues: ParsedIssue[] = [];
  if (serviceDate !== statedDate) {
    issues.push({
      scope: 'service_date',
      severity: 'corrected',
      note: `Sheet "${ws.name}" is dated ${statedDate} but records ${serviceDate}; imported as ${serviceDate}.`,
    });
  }

  // Title and date cells carry ad-hoc event notes ("Snow Storm", "SERVE DAY").
  const titleNote = (() => {
    const title = asText(ws.getRow(1).getCell(1));
    if (!title) return null;
    const m = title.match(/^QUEEN CITY CHURCH\s*[-–]\s*(.+)$/i);
    return m ? m[1].trim() : null;
  })();
  // The venue cell doubles as a place to record the week's event or guest
  // speaker, e.g. "MEMORIAL HALL - PS STEVE".
  const venueCell = asText(ws.getRow(2).getCell(1));
  const venueParts = venueCell ? venueCell.split(/\s+[-–]\s+/) : [];
  const venue = venueParts.length ? venueParts[0].trim() : null;
  const venueNote = venueParts.length > 1 ? venueParts.slice(1).join(' - ').trim() : null;

  const note = [titleNote, annotation(ws.getRow(1).getCell(3)), venueNote]
    .filter(Boolean)
    .join('; ') || null;

  // Service columns are those in row 2 holding a time value; column B is "Total".
  const serviceColumns: Array<{ col: number; time: string }> = [];
  for (let col = 3; col <= 10; col++) {
    const v = raw(ws.getRow(2).getCell(col));

    if (typeof v === 'string') {
      const fromText = serviceTimeFromText(v);
      if (fromText) {
        issues.push({
          scope: `service:${fromText}`,
          severity: 'corrected',
          note: `Service time written as "${v.trim()}" rather than a time; read as ${fromText}.`,
        });
        serviceColumns.push({ col, time: fromText });
      }
      continue;
    }

    if (!(v instanceof Date)) continue;
    const { time, corrected } = normalizeServiceTime(v);
    if (corrected) {
      issues.push({
        scope: `service:${time}`,
        severity: 'corrected',
        note: `Service time recorded as ${String(v.getUTCHours()).padStart(2, '0')}:${String(
          v.getUTCMinutes()
        ).padStart(2, '0')} in the spreadsheet; interpreted as ${time}.`,
      });
    }
    serviceColumns.push({ col, time });
  }

  const adultRow = findRow(ws, /^Adult Attendance/i);
  const kidsRow = findRow(ws, /^Kids Attendance/i);
  const onlineRow = findRow(ws, /^Online Attendance/i);

  const services: ParsedService[] = serviceColumns.map((sc, idx) => {
    const adult = adultRow ? asNumber(ws.getRow(adultRow).getCell(sc.col)) : null;
    const kids = kidsRow ? asNumber(ws.getRow(kidsRow).getCell(sc.col)) : null;
    const online = onlineRow ? asNumber(ws.getRow(onlineRow).getCell(sc.col)) : null;

    // Classified from the data rather than the clock. The evening slot is
    // normally the online rebroadcast, but real evening services do happen
    // (the January conference, Christmas), and a lone kids count of 0 is not
    // evidence that anyone gathered in person.
    const hour = Number(sc.time.slice(0, 2));
    const gatheredInPerson = (adult ?? 0) > 0 || (kids ?? 0) > 0;
    const kind: ParsedService['kind'] = gatheredInPerson
      ? 'in_person'
      : hour >= 16
        ? 'online_rebroadcast'
        : 'in_person';

    return {
      service_time: sc.time,
      kind,
      sort_order: idx,
      adult_attendance: adult,
      kids_attendance: kids,
      online_attendance: online,
    };
  });

  const statedTotals = (
    [
      ['Adult attendance', adultRow, 'adult_attendance'],
      ['Kids attendance', kidsRow, 'kids_attendance'],
      ['Online attendance', onlineRow, 'online_attendance'],
    ] as Array<[string, number | null, keyof ParsedService]>
  ).map(([label, rowNum, field]) => ({
    label,
    field,
    stated: rowNum === null ? null : asNumber(ws.getRow(rowNum).getCell(2)),
  }));

  const metrics: Record<string, number | null> = {};
  for (const [key, re] of WEEK_METRIC_ROWS) {
    const rn = findRow(ws, re);
    metrics[key] = rn === null ? null : asNumber(ws.getRow(rn).getCell(2));
  }
  for (const [key, re] of MINISTRY_HEADINGS) {
    metrics[key] = attendanceUnder(ws, re);
  }

  // Life Groups were called Small Groups, laid out as a heading plus an
  // "Attendance" row rather than a single "LG Attendance" row.
  if (metrics.lg_attendance == null) {
    metrics.lg_attendance = attendanceUnder(ws, /^(Small )?Groups\b/i);
  }

  // "Decisions" in column B is a running cumulative total. The weekly figure is
  // on the following row whose label matches this sheet's own date.
  metrics.decisions = (() => {
    const rn = findRow(ws, /^Decisions$/i);
    if (rn === null) return null;

    const onDateRow = (() => {
      for (let r = rn + 1; r <= Math.min(rn + 4, ws.rowCount); r++) {
        if (isoFromCell(ws.getRow(r).getCell(1)) === statedDate) {
          return asNumber(ws.getRow(r).getCell(2));
        }
      }
      return null;
    })();

    // Where a "To date" row carries the running total, the "Decisions" row
    // itself holds the week's figure; otherwise it is the running total and
    // the week's figure sits on the row labelled with the date.
    let hasToDate = false;
    for (let r = rn + 1; r <= Math.min(rn + 4, ws.rowCount); r++) {
      const label = asText(ws.getRow(r).getCell(1));
      if (label && /^To date$/i.test(label)) hasToDate = true;
    }
    if (hasToDate) return asNumber(ws.getRow(rn).getCell(2)) ?? onDateRow;

    return onDateRow;
  })();

  // The giving block repeats the whole month on every sheet, with one column per
  // Sunday. Only the column matching this sheet's date is read here; conflicts
  // between sheets are resolved by the caller.
  const giving = (() => {
    const fundsRow = findRow(ws, /^FUNDS$/i);
    if (fundsRow === null) return null;
    let col: number | null = null;
    for (let c = 2; c <= 10; c++) {
      if (isoFromCell(ws.getRow(fundsRow).getCell(c)) === statedDate) {
        col = c;
        break;
      }
    }
    if (col === null) return null;

    const valueAt = (re: RegExp) => {
      const rn = findRow(ws, re);
      return rn === null ? null : asNumber(ws.getRow(rn).getCell(col as number));
    };

    return {
      tithes_offerings: valueAt(/^Tithes & Offerings$/i),
      first_time_givers: valueAt(/^First Time Givers$/i),
      first_time_givers_amount: valueAt(/^First Time Givers Amount$/i),
      donors_giving: valueAt(/^Number of (donors|units) giving$/i),
      tap_form_completions: valueAt(/^Tap Form Completions$/i),
      source_sheet: ws.name,
    } satisfies ParsedGiving;
  })();

  const week: ParsedWeek = {
    service_date: serviceDate,
    sheet_name: ws.name,
    venue,
    note,
    status: 'held',
    services,
    metrics,
    giving,
    issues,
  };

  applySourceCorrection(week);
  recordTotalMismatches(week, statedTotals);
  return week;
}

/**
 * The spreadsheet's own totals in column B were not always extended when a
 * service was added, so they can understate a week. Totals are recomputed from
 * the per-service cells and any disagreement is recorded. Run after
 * corrections, so a figure a correction has already resolved is not reported.
 */
function recordTotalMismatches(
  week: ParsedWeek,
  statedTotals: Array<{ label: string; field: keyof ParsedService; stated: number | null }>
) {
  for (const { label, field, stated } of statedTotals) {
    const parts = week.services
      .map((s) => s[field])
      .filter((v): v is number => typeof v === 'number');
    if (stated === null || parts.length === 0) continue;
    const sum = parts.reduce((a, b) => a + b, 0);
    if (Math.abs(sum - stated) > 0.5) {
      week.issues.push({
        scope: field,
        severity: 'corrected',
        note: `${label} reported as ${stated} in the spreadsheet but the per-service figures total ${sum}; the spreadsheet formula omitted a service column. Imported as ${sum}.`,
      });
    }
  }
}

function applySourceCorrection(week: ParsedWeek) {
  const correction = SOURCE_CORRECTIONS[week.service_date];
  if (!correction) return;

  if (correction.status === 'no_service') {
    week.status = 'no_service';
    // A week with no gathering still has giving, which stays on the record.
    week.services = [];
  }

  if (correction.clearAttendance) week.services = [];

  if (correction.dropServices) {
    week.services = week.services
      .filter((s) => !correction.dropServices!.includes(s.service_time))
      .map((s, idx) => ({ ...s, sort_order: idx }));
  }

  for (const s of week.services) {
    if (correction.clearOnlineFor?.includes(s.service_time)) s.online_attendance = null;
    if (correction.clearZeroOnline && s.online_attendance === 0) s.online_attendance = null;
    if (correction.onlineOnly) s.kind = 'online_rebroadcast';
  }

  const scope = correction.scope
    ?? (correction.status === 'no_service'
      ? 'status'
      : correction.clearAttendance
        ? 'attendance'
        : correction.givingConfirmed
          ? 'giving'
          : 'online_attendance');

  week.issues.push({ scope, severity: 'warning', note: correction.reason });
}

export type GivingConflict = {
  date: string;
  chosen: { value: number; sheet: string };
  rejected: Array<{ value: number; sheet: string }>;
};

export type ParseResult = {
  weeks: ParsedWeek[];
  skippedSheets: string[];
  givingConflicts: GivingConflict[];
};

/**
 * Every giving column on a sheet, keyed by the Sunday it belongs to. Each sheet
 * repeats its whole month, so one date appears on several sheets.
 */
function givingColumnsOf(ws: ExcelJS.Worksheet): Map<string, ParsedGiving> {
  const out = new Map<string, ParsedGiving>();
  const fundsRow = findRow(ws, /^FUNDS$/i);
  if (fundsRow === null) return out;

  const rowOf = (re: RegExp) => findRow(ws, re);
  const rows = {
    tithes: rowOf(/^Tithes & Offerings$/i),
    ftg: rowOf(/^First Time Givers$/i),
    ftgAmount: rowOf(/^First Time Givers Amount$/i),
    donors: rowOf(/^Number of (donors|units) giving$/i),
    tap: rowOf(/^Tap Form Completions$/i),
  };

  const at = (rn: number | null, col: number) =>
    rn === null ? null : asNumber(ws.getRow(rn).getCell(col));

  for (let col = 2; col <= 10; col++) {
    const header = ws.getRow(fundsRow).getCell(col);
    const headerText = asText(header);
    const date =
      isoFromCell(header) ??
      (headerText ? GIVING_COLUMN_DATES[`${ws.name}|${headerText}`] ?? null : null);
    if (!date) continue;
    out.set(date, {
      tithes_offerings: at(rows.tithes, col),
      first_time_givers: at(rows.ftg, col),
      first_time_givers_amount: at(rows.ftgAmount, col),
      donors_giving: at(rows.donors, col),
      tap_form_completions: at(rows.tap, col),
      source_sheet: ws.name,
    });
  }
  return out;
}

/**
 * Collapses sheets that were duplicated rather than filled in: where two sheets
 * land on the same date and report the same attendance, one is a copy and is
 * dropped. Sheets that disagree are left alone so the report still raises them.
 */
function dedupeWeeks(weeks: ParsedWeek[]): ParsedWeek[] {
  const fingerprint = (w: ParsedWeek) =>
    JSON.stringify([
      w.status,
      w.services.map((s) => [
        s.service_time,
        s.adult_attendance,
        s.kids_attendance,
        s.online_attendance,
      ]),
    ]);

  const byDate = new Map<string, ParsedWeek[]>();
  for (const w of weeks) {
    if (!byDate.has(w.service_date)) byDate.set(w.service_date, []);
    byDate.get(w.service_date)!.push(w);
  }

  const out: ParsedWeek[] = [];
  for (const [, group] of byDate) {
    if (group.length === 1 || new Set(group.map(fingerprint)).size > 1) {
      out.push(...group);
      continue;
    }
    const kept = group[group.length - 1];
    kept.issues.push({
      scope: 'sheet',
      severity: 'corrected',
      note: `Also appears on ${group.length - 1} duplicate sheet(s) (${group
        .slice(0, -1)
        .map((w) => `"${w.sheet_name}"`)
        .join(', ')}) with identical figures; imported once.`,
    });
    out.push(kept);
  }

  return out.sort((a, b) => a.service_date.localeCompare(b.service_date));
}

/** Accepts a path on disk or the raw bytes of an uploaded workbook. */
export async function parseWorkbook(source: string | Buffer): Promise<ParseResult> {
  const wb = new ExcelJS.Workbook();
  if (typeof source === 'string') {
    await wb.xlsx.readFile(source);
  } else {
    await wb.xlsx.load(source);
  }

  const weeks: ParsedWeek[] = [];
  const skippedSheets: string[] = [];

  // date -> every reported giving figure, in sheet order
  const givingIndex = new Map<string, Array<{ giving: ParsedGiving; sheetIndex: number }>>();

  wb.worksheets.forEach((ws, sheetIndex) => {
    const parsed = parseSheet(ws);
    if (parsed) weeks.push(parsed);
    else skippedSheets.push(ws.name);

    for (const [date, giving] of givingColumnsOf(ws)) {
      if (giving.tithes_offerings == null) continue;
      if (!givingIndex.has(date)) givingIndex.set(date, []);
      givingIndex.get(date)!.push({ giving, sheetIndex });
    }
  });

  weeks.sort((a, b) => a.service_date.localeCompare(b.service_date));

  // A Sunday can appear in the giving blocks without having a sheet of its own,
  // meaning the offering was recorded but the attendance sheet was never made.
  // The week is kept with no services so it reads as "not recorded" rather than
  // as a week with no gathering or an attendance of zero.
  if (weeks.length > 0) {
    const first = weeks[0].service_date;
    const last = weeks[weeks.length - 1].service_date;
    const haveWeek = new Set(weeks.map((w) => w.service_date));

    for (const [date, reported] of givingIndex) {
      if (haveWeek.has(date) || date < first || date > last) continue;
      if (!reported.some((r) => (r.giving.tithes_offerings ?? 0) > 0)) continue;

      weeks.push({
        service_date: date,
        sheet_name: reported[reported.length - 1].giving.source_sheet,
        venue: null,
        note: null,
        status: 'held',
        services: [],
        metrics: {},
        giving: null,
        issues: [
          {
            scope: 'attendance',
            severity: 'warning',
            note: 'Giving was recorded for this Sunday but no attendance sheet exists for it; attendance is imported as not recorded.',
          },
        ],
      });
    }
    weeks.sort((a, b) => a.service_date.localeCompare(b.service_date));
  }

  // Known gaps that no sheet covers, added only for years this workbook holds.
  const yearsCovered = new Set(weeks.map((w) => w.service_date.slice(0, 4)));
  const haveDate = new Set(weeks.map((w) => w.service_date));
  for (const [date, spec] of Object.entries(SYNTHETIC_WEEKS)) {
    if (haveDate.has(date) || !yearsCovered.has(date.slice(0, 4))) continue;
    weeks.push({
      service_date: date,
      sheet_name: '(not in workbook)',
      venue: null,
      note: null,
      status: spec.status,
      services: [],
      metrics: {},
      giving: null,
      issues: [{ scope: 'status', severity: 'warning', note: spec.reason }],
    });
  }
  weeks.sort((a, b) => a.service_date.localeCompare(b.service_date));

  // Where copies of the same Sunday disagree, the latest sheet wins: later
  // sheets reflect corrections made after the original entry.
  const givingConflicts: GivingConflict[] = [];
  for (const week of weeks) {
    const reported = givingIndex.get(week.service_date);
    if (!reported || reported.length === 0) continue;

    // Each sheet carries its whole month, so a sheet written before a Sunday
    // holds a zero for it. Those are placeholders, not reported totals, and
    // must never outrank a real figure from a later sheet.
    const counted = reported.filter((r) => (r.giving.tithes_offerings ?? 0) > 0);
    const pool = counted.length > 0 ? counted : reported;
    const newest = pool.reduce((a, b) => (b.sheetIndex > a.sheetIndex ? b : a));

    const rejected = pool
      .filter((r) => r.giving.tithes_offerings !== newest.giving.tithes_offerings)
      .map((r) => ({
        value: r.giving.tithes_offerings as number,
        sheet: r.giving.source_sheet,
      }));

    if (rejected.length > 0) {
      givingConflicts.push({
        date: week.service_date,
        chosen: {
          value: newest.giving.tithes_offerings as number,
          sheet: newest.giving.source_sheet,
        },
        rejected,
      });
    }
    week.giving = newest.giving;
  }

  for (const week of weeks) {
    if (SOURCE_CORRECTIONS[week.service_date]?.clearGiving) week.giving = null;
  }

  return { weeks: dedupeWeeks(weeks), skippedSheets, givingConflicts };
}
