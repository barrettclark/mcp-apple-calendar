/**
 * config.js -- persistent calendar selection config
 *
 * Stores config in ~/.config/mcp-apple-calendar/config.json:
 * {
 *   "calendars": ["Calendar", "Barrett"],   // default calendars to query
 *   "sources": { "Calendar": "Exchange", "Barrett": "iCloud", ... }  // user-defined source labels
 * }
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const CONFIG_DIR = path.join(os.homedir(), '.config', 'mcp-apple-calendar');
const CONFIG_FILE = path.join(CONFIG_DIR, 'config.json');

/**
 * Read the current config.
 * Returns { calendars: string[] | null, sources: object }
 */
function readConfig() {
  try {
    const raw = fs.readFileSync(CONFIG_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      calendars: Array.isArray(parsed.calendars) ? parsed.calendars : null,
      sources: (parsed.sources && typeof parsed.sources === 'object') ? parsed.sources : {},
    };
  } catch (_) {
    return { calendars: null, sources: {} };
  }
}

/**
 * Write config, merging with existing values.
 */
function writeConfig({ calendars, sources } = {}) {
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  const existing = readConfig();
  const updated = {
    calendars: calendars !== undefined ? calendars : existing.calendars,
    sources: sources !== undefined ? sources : existing.sources,
  };
  // Remove null calendars key to keep file clean
  if (updated.calendars === null) delete updated.calendars;
  if (Object.keys(updated.sources).length === 0) delete updated.sources;
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(updated, null, 2), 'utf8');
}

/**
 * Clear the calendar selection (resets to "use all"). Preserves sources.
 */
function clearCalendars() {
  writeConfig({ calendars: null });
}

/**
 * Set the source label for a single calendar.
 */
function setSource(calendarName, label) {
  const existing = readConfig();
  const sources = { ...existing.sources, [calendarName]: label };
  writeConfig({ sources });
}

/**
 * Remove the source label for a single calendar.
 */
function removeSource(calendarName) {
  const existing = readConfig();
  const sources = { ...existing.sources };
  delete sources[calendarName];
  writeConfig({ sources });
}

module.exports = { readConfig, writeConfig, clearCalendars, setSource, removeSource, CONFIG_FILE };
