#!/usr/bin/env node
/**
 * mcp-apple-calendar -- MCP server for Apple Calendar (macOS)
 *
 * Tools:
 *   check_calendar_access  -- verify Calendar.app is reachable and auth is valid
 *   list_calendars         -- list all calendars with source labels and selection state
 *   get_config             -- show configured defaults and source labels
 *   set_calendars          -- choose which calendars to query by default
 *   set_calendar_source    -- label a calendar with its account source (iCloud, Exchange, etc.)
 *   get_today              -- return today's events (uses configured calendars by default)
 *   get_events             -- return events for a date range (uses configured calendars by default)
 */

'use strict';

const { Server } = require('@modelcontextprotocol/sdk/server/index.js');
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} = require('@modelcontextprotocol/sdk/types.js');

const { checkAccess, listCalendars, listCalendarsWithMeta, getEventsMulti, CalendarAuthError } = require('./calendar.js');
const { readConfig, writeConfig, clearCalendars, setSource, removeSource, CONFIG_FILE } = require('./config.js');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function startOfDay(d) {
  const r = new Date(d);
  r.setHours(0, 0, 0, 0);
  return r;
}

function endOfDay(d) {
  const r = new Date(d);
  r.setHours(23, 59, 59, 999);
  return r;
}

function parseDate(str) {
  const d = new Date(str);
  if (isNaN(d.getTime())) throw new Error(`Invalid date: "${str}"`);
  return d;
}

function formatEvents(events) {
  if (events.length === 0) return 'No events found.';
  return events
    .map(e => {
      const allDay = e.allDay ? ' (all day)' : '';
      const source = e.source ? ` [${e.source}]` : '';
      const location = e.location ? `\n  Location: ${e.location}` : '';
      return `• ${e.title}${allDay}\n  Start: ${e.start}\n  End:   ${e.end}\n  Calendar: ${e.calendar}${source}${location}`;
    })
    .join('\n\n');
}

/**
 * Resolve the calendar list to query:
 * - explicit arg overrides everything
 * - falls back to saved config
 * - falls back to all available calendars (with a note)
 */
function resolveCalendars(argCalendars) {
  if (argCalendars && argCalendars.length > 0) {
    return { calendars: argCalendars, note: null };
  }
  const config = readConfig();
  if (config.calendars && config.calendars.length > 0) {
    return { calendars: config.calendars, note: null };
  }
  const all = listCalendars();
  return {
    calendars: all,
    note: `No calendars configured. Queried all ${all.length} calendars. Run set_calendars to choose specific ones for faster, more focused results.`,
  };
}

/** Format a calendar name with its source label and selection state. */
function fmtCalendar(name, sources, selected) {
  const source = sources[name] ? ` [${sources[name]}]` : '';
  const check = selected.has(name) ? ' ✓' : '';
  return `• ${name}${source}${check}`;
}

function toolError(message) {
  return { content: [{ type: 'text', text: `Error: ${message}` }], isError: true };
}

function toolSuccess(text) {
  return { content: [{ type: 'text', text }] };
}

// ---------------------------------------------------------------------------
// Tool definitions
// ---------------------------------------------------------------------------

const TOOLS = [
  {
    name: 'check_calendar_access',
    description:
      'Check whether Calendar.app is reachable and accounts are authenticated. ' +
      'Run this first if other calendar tools are timing out or returning errors.',
    inputSchema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'list_calendars',
    description:
      'List all calendars in Calendar.app with their source label (if set) and whether they are selected as defaults. ' +
      'Use set_calendar_source to label calendars by account, and set_calendars to change the selection.',
    inputSchema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'get_config',
    description:
      'Show the currently configured default calendars and all source labels.',
    inputSchema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'set_calendars',
    description:
      'Update which calendars to query by default. ' +
      'Pass calendars to set the full list, or use add/remove to toggle individual ones. ' +
      'Pass calendars=[] to reset and query all.',
    inputSchema: {
      type: 'object',
      properties: {
        calendars: {
          type: 'array',
          items: { type: 'string' },
          description: 'Set the full list. Pass [] to reset. Mutually exclusive with add/remove.',
        },
        add: {
          type: 'array',
          items: { type: 'string' },
          description: 'Add these calendars to the current selection.',
        },
        remove: {
          type: 'array',
          items: { type: 'string' },
          description: 'Remove these calendars from the current selection.',
        },
      },
      required: [],
    },
  },
  {
    name: 'set_calendar_source',
    description:
      'Label a calendar with its account source (e.g. "iCloud", "Exchange", "Google", "Other"). ' +
      'This label appears in list_calendars and get_config to help distinguish same-named calendars. ' +
      'Pass label="" to remove an existing label.',
    inputSchema: {
      type: 'object',
      properties: {
        calendar: {
          type: 'string',
          description: 'Calendar name (from list_calendars).',
        },
        label: {
          type: 'string',
          description: 'Source label, e.g. "iCloud", "Exchange", "Google". Pass "" to remove.',
        },
      },
      required: ['calendar', 'label'],
    },
  },
  {
    name: 'get_today',
    description:
      "Return today's events, sorted by start time. " +
      'Uses configured default calendars. Pass calendars to override for this call only.',
    inputSchema: {
      type: 'object',
      properties: {
        calendars: {
          type: 'array',
          items: { type: 'string' },
          description: 'Override: specific calendar names for this call only.',
        },
      },
      required: [],
    },
  },
  {
    name: 'get_events',
    description:
      'Return events for a date range, sorted by start time. ' +
      'Dates are YYYY-MM-DD. end_date defaults to start_date if omitted. ' +
      'Uses configured default calendars. Pass calendars to override for this call only.',
    inputSchema: {
      type: 'object',
      properties: {
        start_date: { type: 'string', description: 'Start date YYYY-MM-DD.' },
        end_date: { type: 'string', description: 'End date YYYY-MM-DD (inclusive). Defaults to start_date.' },
        calendars: {
          type: 'array',
          items: { type: 'string' },
          description: 'Override: specific calendar names for this call only.',
        },
      },
      required: ['start_date'],
    },
  },
];

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------

const server = new Server(
  { name: 'mcp-apple-calendar', version: '1.0.0' },
  { capabilities: { tools: {} } }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args = {} } = request.params;

  try {
    // ------------------------------------------------------------------
    if (name === 'check_calendar_access') {
      try {
        checkAccess();
        return toolSuccess('Calendar.app is reachable and accounts appear authenticated.');
      } catch (err) {
        if (err instanceof CalendarAuthError) return toolError(err.message);
        throw err;
      }
    }

    // ------------------------------------------------------------------
    if (name === 'list_calendars') {
      const cals = listCalendarsWithMeta();
      if (cals.length === 0) return toolSuccess('No calendars found.');
      const config = readConfig();
      const selected = new Set(config.calendars || []);
      // Group by source for display
      const bySource = {};
      for (const cal of cals) {
        const src = cal.source || 'Unknown';
        if (!bySource[src]) bySource[src] = [];
        bySource[src].push(cal);
      }
      const lines = [];
      for (const [src, group] of Object.entries(bySource)) {
        lines.push(`${src}:`);
        for (const cal of group) {
          const check = selected.has(cal.title) ? ' ✓' : '';
          const userLabel = config.sources[cal.title] ? ` [${config.sources[cal.title]}]` : '';
          lines.push(`  • ${cal.title}${userLabel}${check}`);
        }
      }
      const footer = selected.size > 0
        ? `\nSelected (✓): ${[...selected].join(', ')}\nUse set_calendars to change. Use set_calendar_source to add custom labels.`
        : '\nNo calendars selected as defaults yet. Use set_calendars to configure.';
      return toolSuccess(lines.join('\n') + footer);
    }

    // ------------------------------------------------------------------
    if (name === 'get_config') {
      const config = readConfig();
      const hasCals = config.calendars && config.calendars.length > 0;
      const hasSources = Object.keys(config.sources).length > 0;

      const lines = [];
      lines.push(`Config file: ${CONFIG_FILE}\n`);

      lines.push('Default calendars:');
      if (hasCals) {
        config.calendars.forEach(c => {
          const src = config.sources[c] ? ` [${config.sources[c]}]` : '';
          lines.push(`  • ${c}${src}`);
        });
      } else {
        lines.push('  (none configured -- queries all calendars)');
      }

      lines.push('\nSource labels:');
      if (hasSources) {
        Object.entries(config.sources).forEach(([cal, src]) => lines.push(`  • ${cal}: ${src}`));
      } else {
        lines.push('  (none set -- use set_calendar_source to label calendars by account)');
      }

      return toolSuccess(lines.join('\n'));
    }

    // ------------------------------------------------------------------
    if (name === 'set_calendars') {
      const available = new Set(listCalendars());

      if (Array.isArray(args.calendars)) {
        if (args.calendars.length === 0) {
          clearCalendars();
          return toolSuccess('Calendar selection cleared. get_today and get_events will now query all calendars.');
        }
        const invalid = args.calendars.filter(c => !available.has(c));
        if (invalid.length > 0) {
          return toolError(`Unknown calendar(s): ${invalid.join(', ')}.\nRun list_calendars to see available names.`);
        }
        writeConfig({ calendars: args.calendars });
        const config = readConfig();
        return toolSuccess(
          `Default calendars updated:\n` +
          args.calendars.map(c => fmtCalendar(c, config.sources, new Set(args.calendars))).join('\n') +
          `\n\nSaved to ${CONFIG_FILE}`
        );
      }

      if (args.add || args.remove) {
        const current = new Set(readConfig().calendars || [...available]);
        const toAdd = args.add || [];
        const toRemove = args.remove || [];
        const invalidAdd = toAdd.filter(c => !available.has(c));
        if (invalidAdd.length > 0) {
          return toolError(`Unknown calendar(s) to add: ${invalidAdd.join(', ')}.\nRun list_calendars to see available names.`);
        }
        toAdd.forEach(c => current.add(c));
        toRemove.forEach(c => current.delete(c));
        const updated = [...current];
        if (updated.length === 0) {
          clearCalendars();
          return toolSuccess('All calendars removed. get_today and get_events will now query all calendars.');
        }
        writeConfig({ calendars: updated });
        const config = readConfig();
        return toolSuccess(
          `Default calendars updated:\n` +
          updated.map(c => fmtCalendar(c, config.sources, new Set(updated))).join('\n') +
          `\n\nSaved to ${CONFIG_FILE}`
        );
      }

      return toolError('Provide calendars (full list), add, or remove.');
    }

    // ------------------------------------------------------------------
    if (name === 'set_calendar_source') {
      const { calendar, label } = args;
      if (!calendar) return toolError('calendar is required.');
      if (label === undefined) return toolError('label is required (pass "" to remove).');

      const available = new Set(listCalendars());
      if (!available.has(calendar)) {
        return toolError(`Unknown calendar: "${calendar}".\nRun list_calendars to see available names.`);
      }

      if (label === '') {
        removeSource(calendar);
        return toolSuccess(`Source label removed for "${calendar}".`);
      }

      setSource(calendar, label);
      return toolSuccess(`"${calendar}" labeled as "${label}". Saved to ${CONFIG_FILE}`);
    }

    // ------------------------------------------------------------------
    if (name === 'get_today') {
      const now = new Date();
      const { calendars, note } = resolveCalendars(args.calendars);
      const events = getEventsMulti(calendars, startOfDay(now), endOfDay(now));
      let output = formatEvents(events);
      if (note) output += `\n\n⚠️ ${note}`;
      return toolSuccess(output);
    }

    // ------------------------------------------------------------------
    if (name === 'get_events') {
      if (!args.start_date) return toolError('start_date is required.');
      const startDate = startOfDay(parseDate(args.start_date));
      const endDate = endOfDay(parseDate(args.end_date || args.start_date));
      if (endDate < startDate) return toolError('end_date must be on or after start_date.');
      const { calendars, note } = resolveCalendars(args.calendars);
      const events = getEventsMulti(calendars, startDate, endDate);
      let output = formatEvents(events);
      if (note) output += `\n\n⚠️ ${note}`;
      return toolSuccess(output);
    }

    // ------------------------------------------------------------------
    return toolError(`Unknown tool: ${name}`);

  } catch (err) {
    if (err instanceof CalendarAuthError) return toolError(err.message);
    return toolError(err.message || String(err));
  }
});

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  process.stderr.write('mcp-apple-calendar running\n');
}

main().catch(err => {
  process.stderr.write(`Fatal: ${err.message}\n`);
  process.exit(1);
});
