import { addDays, addMinutes, localParts, longDate, minutesOfDay } from "../lib/dates";
import type { CalendarEvent, NewEvent } from "../lib/google-calendar";
import { speakTimeRange } from "./calendar-common";

const DEFAULT_DURATION_MINUTES = 60;

interface TimingArgs {
	date: string;
	start_time?: string;
	end_time?: string;
	duration_minutes?: number;
}

/** A start and end in the form Google takes. */
export type EventTimes = Pick<NewEvent, "start" | "end">;

interface Timing {
	event: EventTimes;
	allDay: boolean;
	/** "Friday, November 6, 7 to 8 PM" or "Friday, November 6, all day". */
	when: string;
}

/**
 * Turns a date plus optional times into Google's start/end. Timed events are sent
 * as wall-clock time plus the time zone, so Google handles daylight saving.
 */
export function buildTiming(args: TimingArgs, timeZone: string): Timing {
	if (!args.start_time) {
		return {
			// Google's all-day end date is exclusive.
			event: { start: { date: args.date }, end: { date: addDays(args.date, 1) } },
			allDay: true,
			when: `${longDate(args.date)}, all day`,
		};
	}

	const start = { date: args.date, time: args.start_time };
	let end: { date: string; time: string };
	if (args.end_time) {
		const endsNextDay = minutesOfDay(args.end_time) <= minutesOfDay(args.start_time);
		end = { date: endsNextDay ? addDays(args.date, 1) : args.date, time: args.end_time };
	} else {
		end = addMinutes(
			args.date,
			args.start_time,
			args.duration_minutes ?? DEFAULT_DURATION_MINUTES,
		);
	}

	return {
		event: {
			start: { dateTime: `${start.date}T${start.time}:00`, timeZone },
			end: { dateTime: `${end.date}T${end.time}:00`, timeZone },
		},
		allDay: false,
		when: `${longDate(start.date)}, ${speakTimeRange(start.time, end.time)}`,
	};
}

/** The timing inputs of jarvis_update_event. Anything left out keeps its current value. */
interface TimingChanges {
	new_date?: string;
	new_start_time?: string;
	new_end_time?: string;
	new_duration_minutes?: number;
	all_day?: boolean;
}

export function changesTiming(changes: TimingChanges): boolean {
	return (
		changes.new_date !== undefined ||
		changes.new_start_time !== undefined ||
		changes.new_end_time !== undefined ||
		changes.new_duration_minutes !== undefined ||
		changes.all_day !== undefined
	);
}

/** Applies the requested changes to the event's current timing; unchanged parts are kept. */
export function changeTiming(
	event: CalendarEvent,
	changes: TimingChanges,
	timeZone: string,
): { ok: true; times: EventTimes } | { ok: false; reply: string } {
	const current = event.start.allDay
		? { date: event.start.date, time: undefined }
		: localParts(new Date(event.start.dateTime), timeZone);
	const date = changes.new_date ?? current.date;
	const makeAllDay = changes.all_day ?? (event.start.allDay && !changes.new_start_time);

	if (makeAllDay) {
		// Keep a multi-day all-day event's length when moving it.
		const days =
			event.start.allDay && event.end.allDay
				? daysBetween(event.start.date, event.end.date)
				: 1;
		return {
			ok: true,
			times: { start: { date }, end: { date: addDays(date, Math.max(1, days)) } },
		};
	}

	const startTime = changes.new_start_time ?? current.time;
	if (!startTime) return { ok: false, reply: "What time should it start?" };
	const timing = buildTiming(
		{
			date,
			start_time: startTime,
			end_time: changes.new_end_time,
			duration_minutes: changes.new_end_time
				? undefined
				: (changes.new_duration_minutes ?? lengthInMinutes(event)),
		},
		timeZone,
	);
	return { ok: true, times: timing.event };
}

/** Moves a start and end by whole days. */
export function shiftTimes(times: EventTimes, days: number): EventTimes {
	const shift = (time: EventTimes["start"]): EventTimes["start"] =>
		"date" in time
			? { date: addDays(time.date, days) }
			: {
					...time,
					dateTime: `${addDays(time.dateTime.slice(0, 10), days)}${time.dateTime.slice(10)}`,
				};
	return { start: shift(times.start), end: shift(times.end) };
}

/** The day an event starts, in the user's time zone. */
export function startDateOf(event: CalendarEvent, timeZone: string): string {
	return event.start.allDay
		? event.start.date
		: localParts(new Date(event.start.dateTime), timeZone).date;
}

export function daysBetween(start: string, end: string): number {
	return Math.round(
		(Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000,
	);
}

/** A timed event's length, or undefined for an all-day event. */
function lengthInMinutes(event: CalendarEvent): number | undefined {
	if (event.start.allDay || event.end.allDay) return undefined;
	return Math.round(
		(Date.parse(event.end.dateTime) - Date.parse(event.start.dateTime)) / 60_000,
	);
}
