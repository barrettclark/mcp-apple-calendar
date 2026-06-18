#!/usr/bin/env swift
//
// cal-helper.swift -- EventKit-based calendar query tool for mcp-apple-calendar
//
// Usage:
//   cal-helper list-calendars
//   cal-helper get-events --start YYYY-MM-DD --end YYYY-MM-DD [--calendars "Cal1,Cal2"]
//
// Output: JSON to stdout, errors to stderr, exit 0 on success.
//
// Requires Calendar access (TCC). On first run macOS will prompt for permission.
// Grant access in System Settings > Privacy & Security > Calendars.

import Foundation
import EventKit

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

let store = EKEventStore()
let iso = ISO8601DateFormatter()

func jsonString(_ value: Any) -> String {
    let data = try! JSONSerialization.data(withJSONObject: value, options: [.prettyPrinted, .sortedKeys])
    return String(data: data, encoding: .utf8)!
}

func fail(_ message: String) -> Never {
    fputs("error: \(message)\n", stderr)
    exit(1)
}

func requestAccess() {
    let sema = DispatchSemaphore(value: 0)
    var granted = false
    var accessError: Error?

    if #available(macOS 14.0, *) {
        store.requestFullAccessToEvents { ok, err in
            granted = ok
            accessError = err
            sema.signal()
        }
    } else {
        store.requestAccess(to: .event) { ok, err in
            granted = ok
            accessError = err
            sema.signal()
        }
    }

    sema.wait()

    if let err = accessError {
        fail("Calendar access error: \(err.localizedDescription)")
    }
    if !granted {
        fail("Calendar access denied. Grant access in System Settings > Privacy & Security > Calendars.")
    }
}

func sourceTypeName(_ type: EKSourceType) -> String {
    switch type {
    case .local:       return "Local"
    case .exchange:    return "Exchange"
    case .calDAV:      return "CalDAV"
    case .mobileMe:    return "iCloud"
    case .subscribed:  return "Subscribed"
    case .birthdays:   return "Birthdays"
    @unknown default:  return "Unknown"
    }
}

func calendarDict(_ cal: EKCalendar) -> [String: Any] {
    var d: [String: Any] = [
        "title": cal.title,
        "calendarIdentifier": cal.calendarIdentifier,
        "source": cal.source?.title ?? "",
        "sourceType": sourceTypeName(cal.source?.sourceType ?? .local),
        "color": colorHex(cal.cgColor),
    ]
    return d
}

func colorHex(_ cgColor: CGColor?) -> String {
    guard let c = cgColor, let components = c.components, components.count >= 3 else { return "" }
    let r = Int(components[0] * 255)
    let g = Int(components[1] * 255)
    let b = Int(components[2] * 255)
    return String(format: "#%02X%02X%02X", r, g, b)
}

func eventDict(_ event: EKEvent) -> [String: Any] {
    var d: [String: Any] = [
        "title": event.title ?? "",
        "start": iso.string(from: event.startDate),
        "end": iso.string(from: event.endDate),
        "isAllDay": event.isAllDay,
        "calendar": event.calendar?.title ?? "",
        "calendarIdentifier": event.calendar?.calendarIdentifier ?? "",
        "source": event.calendar?.source?.title ?? "",
        "sourceType": sourceTypeName(event.calendar?.source?.sourceType ?? .local),
        "isRecurring": event.hasRecurrenceRules,
        "location": event.location ?? "",
        "notes": event.notes ?? "",
        "url": event.url?.absoluteString ?? "",
    ]
    return d
}

func parseDate(_ str: String, endOfDay: Bool = false) -> Date {
    let fmt = DateFormatter()
    fmt.dateFormat = "yyyy-MM-dd"
    fmt.locale = Locale(identifier: "en_US_POSIX")
    guard let d = fmt.date(from: str) else { fail("Invalid date: \(str). Use YYYY-MM-DD.") }
    if endOfDay {
        return Calendar.current.date(bySettingHour: 23, minute: 59, second: 59, of: d)!
    }
    return d
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

func cmdListCalendars() {
    requestAccess()
    let cals = store.calendars(for: .event)
    let output = cals.map { calendarDict($0) }
    print(jsonString(output))
}

func cmdGetEvents(args: [String: String]) {
    guard let startStr = args["--start"] else { fail("--start required") }
    guard let endStr   = args["--end"]   else { fail("--end required") }

    requestAccess()

    let startDate = parseDate(startStr)
    let endDate   = parseDate(endStr, endOfDay: true)

    // Filter to requested calendars if specified
    var calendars: [EKCalendar]? = nil
    if let calNames = args["--calendars"] {
        let names = Set(calNames.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) })
        let all = store.calendars(for: .event)
        let matched = all.filter { names.contains($0.title) }
        if matched.isEmpty { fail("No matching calendars found for: \(calNames)") }
        calendars = matched
    }

    let pred = store.predicateForEvents(withStart: startDate, end: endDate, calendars: calendars)
    let events = store.events(matching: pred)
        .sorted { $0.startDate < $1.startDate }

    let output = events.map { eventDict($0) }
    print(jsonString(output))
}

// ---------------------------------------------------------------------------
// Argument parsing
// ---------------------------------------------------------------------------

var args = CommandLine.arguments.dropFirst() // drop executable path
guard let command = args.first else {
    fail("Usage: cal-helper <list-calendars|get-events> [options]")
}
args = args.dropFirst()

// Parse --key value pairs
var opts: [String: String] = [:]
var i = args.startIndex
while i < args.endIndex {
    let arg = args[i]
    if arg.hasPrefix("--") {
        let nextI = args.index(after: i)
        if nextI < args.endIndex && !args[nextI].hasPrefix("--") {
            opts[arg] = args[nextI]
            i = args.index(after: nextI)
        } else {
            opts[arg] = "true"
            i = args.index(after: i)
        }
    } else {
        i = args.index(after: i)
    }
}

switch command {
case "list-calendars":
    cmdListCalendars()
case "get-events":
    cmdGetEvents(args: opts)
default:
    fail("Unknown command: \(command). Use list-calendars or get-events.")
}
