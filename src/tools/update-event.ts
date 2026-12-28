import { z } from "zod";
import { localParts } from "../lib/dates";
import {
	GoogleCalendarClient,
	type Calendar,
	type CalendarEvent,
	type EventPatch,
} from "../lib/google-calendar";
import { repeatSchema } from "../lib/recurrence";
import { speak, speakError } from "../lib/respond";
import {
	CALENDAR_FAILURE_REPLIES,
	USE_JARVIS_FOR_CALENDAR,
	calendarSettings,
	dateContext,
	dateField,
	findEvent,
	findEventFields,
	resolveCalendar,
	speakTimeRange,
	speakWhen,
	timeField,
	type FoundEvent,
} from "./calendar-common";
import { changeRepeat, stopRepeat, type StoppedRepeat } from "./event-repeat";
import { changeTiming, changesTiming, type EventTimes } from "./event-timing";
import { defineTool } from "./types";

const inputSchema = z.object({
	...findEventFields,
	new_title: z.string().trim().min(1).max(200).optional().describe("New title."),
	new_date: dateField.optional().describe("New day, YYYY-MM-DD."),
	new_start_time: timeField.optional().describe("New start time, 24-hour HH:MM."),
	new_end_time: timeField.optional().describe("New end time, 24-hour HH:MM."),
	new_duration_minutes: z
		.number()
		.int()
		.min(5)
		.max(24 * 60)
		.optional()
		.describe("New length in minutes (instead of new_end_time)."),
	all_day: z
		.boolean()
		.optional()
		.describe("true to make it all-day; false (with new_start_time) to give it a time."),
	move_to_calendar: z
		.string()
		.trim()
		.max(100)
		.optional()
		.describe("Name of another calendar to move it to."),
	location: z.string().trim().max(300).optional().describe("New location ('' to clear)."),
	notes: z.string().trim().max(2000).optional().describe("New notes ('' to clear)."),
	add_meet_link: z
		.boolean()
		.optional()
		.describe("true to add a Google Meet link, false to remove it."),
	repeat: repeatSchema
		.optional()
		.describe("Make the event repeat, or replace how it repeats. Applies to the whole series."),
	stop_repeating: z
		.boolean()
		.optional()
		.describe(
			"true to stop a repeating event: no occurrences after today (past ones are kept).",
		),
});

type UpdateArgs = z.output<typeof inputSchema>;

export const updateEventTool = defineTool({
	name: "jarvis_update_event",
	description: (context) =>
		`Change an existing event on the user's Google Calendar: move it to another time or day, rename ` +
		`it, change its location or notes, add or remove a Google Meet link, move it to another ` +
		`calendar, make it repeat, change how it repeats, or stop it repeating. ` +
		`${USE_JARVIS_FOR_CALENDAR} ${dateContext(context)} Identify the event by its title, plus its ` +
		`current date if the user said. Only fill the fields the user wants changed; when only the ` +
		`time changes, the event keeps its length. For a repeating event, change just that occurrence ` +
		`unless the user says all of them or every one; repeat and stop_repeating always apply to the ` +
		`whole series. If several events match, ask the user which one and call again with its date ` +
		`or start_time.`,
	inputSchema,
	annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
	handler: async (args, { auth, env }) => {
		const problem = requestProblem(args);
		if (problem) return speakError(problem);

		const client = new GoogleCalendarClient(auth, env);
		const found = await findEvent(client, env, args);
		if (!found.ok) return speakError(found.reply);
		const target = await chooseTarget(client, found, args);
		if (!target.ok) return speakError(target.reply);
		const placed = await moveIfAsked(client, env, found, target, args.move_to_calendar);
		if (!placed.ok) return speakError(placed.reply);
		const changes = planChanges(placed.event, args, env.TIME_ZONE);
		if (!changes.ok) return speakError(changes.reply);

		const { patch } = changes;
		const nothingToSend = Object.keys(patch).length === 0;
		if (nothingToSend && !placed.moved && args.add_meet_link !== undefined) {
			return speak(
				args.add_meet_link
					? `"${placed.event.title}" already has a Google Meet link.`
					: `"${placed.event.title}" doesn't have a Google Meet link.`,
			);
		}

		let updated = placed.event;
		if (!nothingToSend) {
			const result = await client.patchEvent(placed.calendar, placed.event.id, patch);
			if (!result.ok) return speakError(CALENDAR_FAILURE_REPLIES[result.reason]);
			updated = result.value;
		}
		return speak(
			describeUpdate(updated, {
				isSeries: target.isSeries,
				movedTo: placed.moved ? placed.calendar.name : undefined,
				changes,
				timeZone: env.TIME_ZONE,
			}),
		);
	},
});

type Failure = { ok: false; reply: string };

/** What's missing or contradictory in the request, or null if it makes sense. */
function requestProblem(args: UpdateArgs): string | null {
	const changesSomething =
		changesTiming(args) ||
		args.new_title !== undefined ||
		args.move_to_calendar !== undefined ||
		args.location !== undefined ||
		args.notes !== undefined ||
		args.add_meet_link !== undefined ||
		args.repeat !== undefined ||
		args.stop_repeating === true;
	if (!changesSomething) return "What should I change about that event?";
	if (args.new_end_time && args.new_duration_minutes) {
		return "Give either a new end time or a new length, not both.";
	}
	if (args.repeat && args.stop_repeating) {
		return "Should it keep repeating with a new pattern, or stop repeating?";
	}
	return null;
}

interface Target {
	event: CalendarEvent;
	/** The event is a whole repeating series. */
	isSeries: boolean;
	/** The event is one occurrence of a series. */
	isOccurrence: boolean;
}

/** "All of them", and any repeat change, edit the series itself, not one occurrence. */
async function chooseTarget(
	client: GoogleCalendarClient,
	found: Extract<FoundEvent, { ok: true }>,
	args: UpdateArgs,
): Promise<({ ok: true } & Target) | Failure> {
	const wantsSeries =
		args.scope === "all" || args.repeat !== undefined || args.stop_repeating === true;
	let { event } = found;
	if (wantsSeries && event.recurringEventId) {
		const series = await client.getEvent(found.calendar, event.recurringEventId);
		if (!series.ok) return { ok: false, reply: CALENDAR_FAILURE_REPLIES[series.reason] };
		event = series.value;
	}
	const isSeries = Boolean(event.recurrence?.length);

	if (isSeries && args.new_date) {
		return {
			ok: false,
			reply: "I can change the time of every occurrence, but not move the whole series to another day. I can delete it and add it again instead.",
		};
	}
	if (args.stop_repeating && !isSeries) {
		return { ok: false, reply: `"${event.title}" doesn't repeat.` };
	}
	return {
		ok: true,
		event,
		isSeries,
		isOccurrence: Boolean(event.recurringEventId) && !isSeries,
	};
}

/** Moves the event to the named calendar, if one was given and it isn't there already. */
async function moveIfAsked(
	client: GoogleCalendarClient,
	env: Env,
	found: Extract<FoundEvent, { ok: true }>,
	target: Target,
	calendarName: string | undefined,
): Promise<{ ok: true; event: CalendarEvent; calendar: Calendar; moved: boolean } | Failure> {
	const unmoved = {
		ok: true,
		event: target.event,
		calendar: found.calendar,
		moved: false,
	} as const;
	if (!calendarName) return unmoved;
	const destination = resolveCalendar(
		found.calendars,
		calendarName,
		env.DEFAULT_CALENDAR,
		calendarSettings(env).aliases,
	);
	if (!destination.ok) return destination;
	const { calendar } = destination;
	if (calendar.id === found.calendar.id) return unmoved;

	if (!calendar.canWrite) {
		return { ok: false, reply: `I can't add events to ${calendar.name}; it's read-only.` };
	}
	if (target.isOccurrence) {
		return {
			ok: false,
			reply: "Google only moves a whole repeating event to another calendar. Should I move all of them?",
		};
	}
	const result = await client.moveEvent(found.calendar, target.event.id, calendar);
	if (!result.ok) return { ok: false, reply: CALENDAR_FAILURE_REPLIES[result.reason] };
	return { ok: true, event: result.value, calendar, moved: true };
}

interface PlannedChanges {
	patch: EventPatch;
	/** The new repeat pattern in words, if it's changing. */
	repeatText?: string;
	stopped?: StoppedRepeat;
}

/** Works out what to send to Google. Fields that wouldn't change anything are left out. */
function planChanges(
	event: CalendarEvent,
	args: UpdateArgs,
	timeZone: string,
): ({ ok: true } & PlannedChanges) | Failure {
	const patch: EventPatch = {};
	if (args.new_title !== undefined) patch.title = args.new_title;
	if (args.location !== undefined) patch.location = args.location;
	if (args.notes !== undefined) patch.notes = args.notes;
	if (args.add_meet_link === true && !event.hasMeet) patch.addMeet = true;
	if (args.add_meet_link === false && event.hasMeet) patch.removeMeet = true;

	let times: EventTimes | undefined;
	if (changesTiming(args)) {
		const timing = changeTiming(event, args, timeZone);
		if (!timing.ok) return timing;
		({ times } = timing);
		Object.assign(patch, times);
	}
	if (args.repeat) {
		const repeat = changeRepeat(event, args.repeat, times, timeZone);
		if (!repeat.ok) return repeat;
		return { ok: true, patch: { ...patch, ...repeat.patch }, repeatText: repeat.spoken };
	}
	if (args.stop_repeating) {
		const { recurrence, stopped } = stopRepeat(event, timeZone);
		return { ok: true, patch: { ...patch, recurrence }, stopped };
	}
	return { ok: true, patch };
}

function describeUpdate(
	event: CalendarEvent,
	options: {
		isSeries: boolean;
		/** The calendar it moved to, if it moved. */
		movedTo: string | undefined;
		changes: PlannedChanges;
		timeZone: string;
	},
): string {
	const { patch, repeatText, stopped } = options.changes;
	let when: string;
	if (stopped === "after_today") {
		when = "it no longer repeats after today";
	} else if (stopped === "one_off") {
		when = `it no longer repeats; it's just on ${speakWhen(event, options.timeZone)}`;
	} else if (repeatText) {
		when = `it now repeats ${repeatText}, starting ${speakWhen(event, options.timeZone)}`;
	} else if (options.isSeries) {
		const times =
			event.start.allDay || event.end.allDay
				? "all day"
				: speakTimeRange(
						localParts(new Date(event.start.dateTime), options.timeZone).time,
						localParts(new Date(event.end.dateTime), options.timeZone).time,
					);
		when = `every occurrence is now ${times}`;
	} else {
		when = `it's now on ${speakWhen(event, options.timeZone)}`;
	}
	const extras = [
		options.movedTo ? `in ${options.movedTo}` : "",
		patch.addMeet ? "with a Google Meet link" : "",
		patch.removeMeet ? "without a Meet link" : "",
	].filter(Boolean);
	return `Updated "${event.title}": ${when}${extras.length ? `, ${extras.join(", ")}` : ""}.`;
}
