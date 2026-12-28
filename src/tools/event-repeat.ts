import { todayIn } from "../lib/dates";
import type { CalendarEvent, EventPatch } from "../lib/google-calendar";
import {
	buildRrule,
	endRecurrence,
	firstOccurrence,
	speakRepeat,
	validateRepeat,
	type RepeatRule,
} from "../lib/recurrence";
import {
	changeTiming,
	daysBetween,
	shiftTimes,
	startDateOf,
	type EventTimes,
} from "./event-timing";

type RepeatChange =
	| { ok: true; patch: Pick<EventPatch, "start" | "end" | "recurrence">; spoken: string }
	| { ok: false; reply: string };

/**
 * Makes an event repeat, or replaces how it repeats. `newTimes` is its new start
 * and end if those are changing too. If a weekly repeat's chosen days don't
 * include the event's day, the event moves to the first chosen day so Google
 * doesn't keep an extra occurrence on the original day.
 */
export function changeRepeat(
	event: CalendarEvent,
	rule: RepeatRule,
	newTimes: EventTimes | undefined,
	timeZone: string,
): RepeatChange {
	const allDay = newTimes ? "date" in newTimes.start : event.start.allDay;
	const startDate = newTimes ? dateOf(newTimes.start) : startDateOf(event, timeZone);
	const first = firstOccurrence(startDate, rule);
	const problem = validateRepeat(rule, first);
	if (problem) return { ok: false, reply: problem };

	let times = newTimes;
	if (first !== startDate) {
		if (newTimes) {
			times = shiftTimes(newTimes, daysBetween(startDate, first));
		} else {
			const moved = changeTiming(event, { new_date: first }, timeZone);
			if (!moved.ok) return moved;
			times = moved.times;
		}
	}
	return {
		ok: true,
		patch: { ...times, recurrence: [buildRrule(rule, { allDay, timeZone })] },
		spoken: speakRepeat(rule, first),
	};
}

export type StoppedRepeat = "after_today" | "one_off";

/** Stops a series after today. One that hasn't started yet becomes a single event on its first date. */
export function stopRepeat(
	series: CalendarEvent,
	timeZone: string,
): { recurrence: string[]; stopped: StoppedRepeat } {
	const today = todayIn(timeZone);
	if (startDateOf(series, timeZone) > today) return { recurrence: [], stopped: "one_off" };
	const recurrence = endRecurrence(series.recurrence ?? [], today, {
		allDay: series.start.allDay,
		timeZone,
	});
	return { recurrence, stopped: "after_today" };
}

function dateOf(time: EventTimes["start"]): string {
	return "date" in time ? time.date : time.dateTime.slice(0, 10);
}
