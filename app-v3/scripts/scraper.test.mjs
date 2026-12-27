// From app-v3, run with Node 24: node --test scripts/scraper.test.mjs
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { before, test } from "node:test";

// Use the real runScrape with in-memory substitutes for WXT storage and Sentry.
const target = { searchUrl: "https://www.upwork.com/nx/search/jobs/" };
export const settingsStorage = {
	getValue: async () => ({ searchTargets: [target] }),
	setValue: async (settings) => { status = settings.lastRunStatus; },
};
export const sanitizeSettings = (settings) => settings;
export const appendActivityLog = (level, message) => {
	if (level === "error") failures.push(message);
};
export const captureContextException = (_, error) => captured.push(error);
export const JOB_HISTORY_MAX = 0, jobHistoryStorage = {}, seenJobIdsStorage = {};
export const webhookErrorsStorage = {}, webhookFailureCountsStorage = {};
export const classifyWebhookError = () => assert.fail("Unexpected webhook");

let runScrape, status, failures, captured;
before(async () => {
	const scraper = new URL("../utils/scraper.ts", import.meta.url).href;
	const hooks = registerHooks({
		resolve(specifier, context, next) {
			if (context.parentURL === scraper && ["./storage", "./sentry"].includes(specifier)) {
				return { url: import.meta.url, shortCircuit: true };
			}
			return next(specifier, context);
		},
	});
	try {
		({ runScrape } = await import(scraper));
	} finally {
		hooks.deregister();
	}
});

const frameError = "Frame with ID 0 is showing error page";
const removed = new Error("Frame with ID 0 was removed.");
const ready = [{ result: { hasJobCards: true, sawCloudflareMarker: false } }];
const network = "Chrome error page (network failure)";
const unexpected = new Error("Frame with ID 0 is not ready");

for (const [name, replies, expected, exception] of [
	["error document during page check", [new Error(frameError)], network],
	["error document during content script injection", [ready, new Error(frameError)], network],
	["numeric frame ID and optional period as a string", ["Frame with ID 12 is showing error page."], network],
	["visible chrome-error URL prevents injection", [], network],
	["removed frame retries once then sees an error page", [removed, new Error(frameError)], network],
	["two frame removals stop after one retry", [removed, removed], "Frame was removed before script execution completed"],
	["other injection errors still reach Sentry", [unexpected], String(unexpected), unexpected],
]) {
	test(name, async (t) => {
		status = undefined;
		failures = [];
		captured = [];
		const closed = [];
		let calls = 0;
		const url = replies.length ? target.searchUrl : "chrome-error://chromewebdata/";
		globalThis.browser = {
			windows: { getLastFocused: async () => ({ id: 1 }) },
			tabs: {
				create: async () => ({ id: 42 }),
				get: async () => ({ status: "complete", url }),
				remove: async (id) => closed.push(id),
			},
			scripting: {
				executeScript: async () => {
					const reply = replies[calls++];
					if (Array.isArray(reply)) return reply;
					throw reply;
				},
			},
		};
		t.after(() => { delete globalThis.browser; });
		if (exception) t.mock.method(console, "error", () => {});
		await runScrape({ manual: true });
		assert.equal(calls, replies.length);
		assert.deepEqual(closed, [42]);
		assert.equal(status, "error");
		assert.deepEqual(captured, exception ? [exception] : []);
		assert.deepEqual(failures, [`Scrape failed: ${expected}`]);
	});
}
