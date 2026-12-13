import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "vitest";

test("the modules of src/ import one another one way", () => {
	const src = new URL("../../src/", import.meta.url);
	const files = readdirSync(src).filter((f) => f.endsWith(".ts"));
	// Each module's imports of another, types too: `import … from "./x.ts"`.
	const imports = new Map(
		files.map((f) => [
			f,
			[
				...readFileSync(new URL(f, src), "utf8").matchAll(
					/^import\s[^;]*?from\s+"\.\/([^"]+)";/gms,
				),
			].map((m) => m[1] as string),
		]),
	);
	assert.ok(
		[...imports.values()].some((i) => i.length > 0),
		"the imports are found",
	);
	// A module reached again on the way from itself is in a cycle.
	const done = new Set<string>();
	const cycles: string[] = [];
	const visit = (f: string, path: string[]): void => {
		const start = path.indexOf(f);
		if (start >= 0) {
			cycles.push([...path.slice(start), f].join(" → "));
			return;
		}
		if (done.has(f)) return;
		for (const i of imports.get(f) as string[]) visit(i, [...path, f]);
		done.add(f);
	};
	for (const f of files) visit(f, []);
	assert.deepEqual(cycles, []);
});
