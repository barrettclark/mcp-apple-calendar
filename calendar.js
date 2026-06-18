/**
 * calendar.js -- EventKit-based calendar helpers for mcp-apple-calendar
 *
 * Calls the compiled cal-helper Swift binary which uses EventKit directly.
 * No AppleScript, no Calendar.app dependency, no timeout issues.
 */

'use strict';

const { execFileSync } = require('child_process');
const path = require('path');

const HELPER = path.join(__dirname, 'cal-helper');

class CalendarAuthError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CalendarAuthError';
  }
}

/**
 * Run cal-helper with given args. Returns parsed JSON output.
 * Throws CalendarAuthError on access denied, Error on other failures.
 */
function runHelper(args, timeoutMs = 15000) {
  try {
    const stdout = execFileSync(HELPER, args, {
      timeout: timeoutMs,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    return JSON.parse(stdout);
  } catch (err) {
    const stderr = (err.stderr || '').toString();
    const msg = stderr || err.message || '';

    if (msg.includes('access denied') || msg.includes('access error') || msg.includes('not authorized')) {
      throw new CalendarAuthError(
        'Calendar access denied. Grant access in System Settings > Privacy & Security > Calendars, then restart.'
      );
    }
    if (err.code === null || msg.includes('ETIMEDOUT')) {
      throw new CalendarAuthError(
        'Calendar query timed out. Try again -- if this persists, check Calendar access in System Settings.'
      );
    }
    throw new Error(`cal-helper error: ${msg.trim()}`);
  }
}

/**
 * Check that cal-helper can access Calendar.
 * Returns { ok: true } or throws CalendarAuthError.
 */
function checkAccess() {
  runHelper(['list-calendars'], 10000);
  return { ok: true };
}

/**
 * List all calendar names.
 * Returns string[]
 */
function listCalendars() {
  const cals = runHelper(['list-calendars']);
  return cals.map(c => c.title);
}

/**
 * List all calendars with full metadata (title, source, sourceType, color, calendarIdentifier).
 * Returns array of objects.
 */
function listCalendarsWithMeta() {
  return runHelper(['list-calendars']);
}

/**
 * Get events for given calendar names between startDate and endDate (JS Date objects).
 * Returns array of { title, start, end, allDay, calendar, source, sourceType, isRecurring, location }
 */
function getEventsMulti(calendarNames, startDate, endDate) {
  const startStr = formatDate(startDate);
  const endStr = formatDate(endDate);
  const args = [
    'get-events',
    '--start', startStr,
    '--end', endStr,
    '--calendars', calendarNames.join(','),
  ];

  const raw = runHelper(args, 30000);

  return raw.map(e => ({
    title: e.title,
    start: formatForDisplay(new Date(e.start)),
    end: formatForDisplay(new Date(e.end)),
    allDay: e.isAllDay,
    calendar: e.calendar,
    source: e.source,
    sourceType: e.sourceType,
    isRecurring: e.isRecurring,
    location: e.location || '',
  }));
}

// ---------------------------------------------------------------------------
// Date formatting helpers
// ---------------------------------------------------------------------------

function formatDate(d) {
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function formatForDisplay(d) {
  const DAYS = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
  const MONTHS = ['January','February','March','April','May','June',
                  'July','August','September','October','November','December'];
  const dow = DAYS[d.getDay()];
  const month = MONTHS[d.getMonth()];
  const day = d.getDate();
  const year = d.getFullYear();
  let h = d.getHours();
  const min = String(d.getMinutes()).padStart(2, '0');
  const sec = String(d.getSeconds()).padStart(2, '0');
  const ampm = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${dow}, ${month} ${day}, ${year} at ${h}:${min}:${sec} ${ampm}`;
}

module.exports = { checkAccess, listCalendars, listCalendarsWithMeta, getEventsMulti, CalendarAuthError };
