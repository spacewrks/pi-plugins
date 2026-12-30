// What a job is called: a pure function of its arguments.
import assert from "node:assert/strict";
import { it } from "node:test";
import { whatOf } from "../background.ts";

it("names a script by its comment and a command by what it does", () => {
	const names = [
		{ code: "// @options: {}\n// Test and publish\nawait 1;" },
		{ code: "return 1;" },
		{ command: 'cd ~/code/app && export PATH="/a b/bin:$PATH"; set -e\nnpm test' },
		{ command: "cd 'my app'\n# Build it\nmake" },
		{ command: "cd only" },
		{ command: "cdk deploy; ls" },
	].map(whatOf);
	assert.deepEqual(names, ["Test and publish", "return 1;", "npm test", "Build it", "cd only", "cdk deploy; ls"]);
});
