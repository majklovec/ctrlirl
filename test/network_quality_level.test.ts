/**
 * The Quality cell's level: the score as a share of the best link's score in
 * the same push — scores are scaled, so only the ranking against the best
 * link carries meaning.
 */
import { expect, test } from "bun:test";

import { scoreShare } from "../client/modules/network/frontend";

test("the score reads as a share of the best link", () => {
	expect(scoreShare(10382, 10382)).toBe(100);
	expect(scoreShare(4715, 10382)).toBe(45);
	expect(scoreShare(1, 10382)).toBe(0);
});

test("no level without a score to rank", () => {
	expect(scoreShare(undefined, 10382)).toBeUndefined();
	expect(scoreShare(4715, 0)).toBeUndefined();
});
