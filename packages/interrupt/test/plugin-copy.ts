// A plugin's source files in a folder outside this repository, for the tests' servers. A build refuses files under a
// `node_modules` inside the plugin's own repository, and that is where the Pi Roam the tests run on is installed: its
// contracts (`/v1/harness`, `/v1/sessions`) could not be copied in. A Pi that runs the plugins lies elsewhere.
import { cpSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

/** Copies the plugin whose `test/` folder holds the file at `url` (its `import.meta.url`); the copy's folder. */
export function pluginCopy(url: string): string {
	const source = fileURLToPath(new URL("../", url));
	const copy = join(realpathSync(mkdtempSync(join(tmpdir(), "pi-roam-plugins-"))), basename(source));
	cpSync(source, copy, { recursive: true, filter: (path) => !path.startsWith(join(source, "test") + sep) });
	process.on("exit", () => rmSync(join(copy, ".."), { recursive: true, force: true }));
	return copy;
}
