import { describe, expect, it } from "vitest";
import { tools } from "../src/tools";
import { testContext } from "./helpers";

/** Safety rules that must hold for every tool Claude is offered. */
describe("tool list", () => {
	it("has no tool that can send email", () => {
		const names = tools.map((tool) => tool.name);
		expect(names).toContain("jarvis_delete_event");

		expect(names.filter((name) => /send|forward|reply/i.test(name))).toEqual([]);
		// Gmail tools may only ever search, read or create drafts.
		const mailTools = names.filter((name) => /mail/i.test(name));
		expect(mailTools.filter((name) => !/search|read|draft/i.test(name))).toEqual([]);
	});

	it("marks the delete tool as destructive and tells Claude to confirm first", () => {
		const tool = tools.find(({ name }) => name === "jarvis_delete_event");
		const description =
			typeof tool?.description === "function"
				? tool.description(testContext())
				: tool?.description;

		expect(tool?.annotations?.destructiveHint).toBe(true);
		expect(description).toContain(
			"This can't be undone: before calling, say which event you'll delete (title, day and time) and wait for the user to confirm.",
		);
	});
});
