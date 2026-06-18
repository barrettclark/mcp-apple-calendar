/**
 * Smoke test -- exercises calendar.js and config.js directly.
 */
'use strict';

const { checkAccess, listCalendars, listCalendarsWithMeta, getEventsMulti, CalendarAuthError } = require('./calendar.js');
const { readConfig, writeConfig, clearCalendars, setSource, removeSource } = require('./config.js');

async function run() {
  // --- check_calendar_access ---
  console.log('--- check_calendar_access ---');
  try {
    checkAccess();
    console.log('OK: Calendar access confirmed via EventKit');
  } catch (err) {
    if (err instanceof CalendarAuthError) {
      console.error('AUTH ERROR:', err.message);
      process.exit(1);
    }
    throw err;
  }

  // --- list_calendars ---
  console.log('\n--- list_calendars ---');
  const cals = listCalendarsWithMeta();
  cals.forEach(c => console.log(`  ${c.title} [${c.source} / ${c.sourceType}]`));

  // --- config round-trip ---
  console.log('\n--- config round-trip ---');
  clearCalendars();
  writeConfig({ calendars: ['Calendar', 'Barrett'] });
  setSource('Calendar', 'Exchange');
  console.log('config:', JSON.stringify(readConfig().calendars));
  removeSource('Calendar');
  clearCalendars();

  // --- get_today ---
  console.log('\n--- get_today (Calendar + Barrett) ---');
  const now = new Date();
  const start = new Date(now); start.setHours(0, 0, 0, 0);
  const end = new Date(now); end.setHours(23, 59, 59, 999);
  const events = getEventsMulti(['Calendar', 'Barrett'], start, end);
  if (events.length === 0) {
    console.log('No events today');
  } else {
    events.forEach(e => console.log(`  ${e.start} | ${e.title} [${e.source}]`));
  }

  console.log('\nAll tests passed.');
}

run().catch(err => {
  console.error('FAIL:', err.message);
  process.exit(1);
});
