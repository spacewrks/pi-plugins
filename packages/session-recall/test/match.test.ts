// The query's FTS5 expression, and a name's words.
import assert from "node:assert/strict";
import { it } from "node:test";
import { matchOf, nameHas } from "../match.ts";

it("requires every term, keeps phrases and prefixes, and passes no FTS5 syntax through", () => {
	assert.equal(matchOf('deploy "api key" conf*'), '"deploy" AND "api key" AND "conf"*');
	assert.equal(matchOf("next/diff.ts OR text:x) NEAR("), '"next diff ts" AND "OR" AND "text x" AND "NEAR"');
	assert.equal(matchOf(' "" *** '), undefined);
});

it("finds a name by all its words", () => {
	assert.equal(nameHas("Deploy the API", "api deploy"), true);
	assert.equal(nameHas("Deploy the API", "api fix"), false);
	assert.equal(nameHas("Deploy the API", "***"), false);
});
