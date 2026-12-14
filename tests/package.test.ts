// What the package publishes: src/ is the library, compiled one to one into dist/.

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { test } from "vitest";

const root = new URL("../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), "utf8");
const pkg = JSON.parse(read("package.json"));

/** The bin and exports entries: the files an app or a shell loads. */
const entries: string[] = [
	pkg.bin.kanagata,
	...Object.values<Record<string, string>>(pkg.exports).flatMap(Object.values),
];

test("every entry point is a dist/ file built from a source in src/", () => {
	for (const entry of entries) {
		const m = /^(?:\.\/)?dist\/(.+)\.(?:d\.ts|js)$/.exec(entry);
		assert.ok(m, `${entry} is not in dist/`);
		assert.ok(existsSync(new URL(`src/${m[1]}.ts`, root)), entry);
	}
});

test("the package ships the entry points and the client's source, which init copies", () => {
	const shipped = (path: string) =>
		(pkg.files as string[]).some((f) => path === f || path.startsWith(`${f}/`));
	for (const entry of entries)
		assert.ok(shipped(entry.replace(/^\.\//, "")), entry);
	assert.ok(shipped("src/client.ts"), "src/client.ts");
});

/** The names src/client.ts exports, and whether their doc comment marks them `@internal`. */
function clientExports(): Map<string, boolean> {
	const exports = new Map<string, boolean>();
	for (const m of read("src/client.ts").matchAll(
		/(\/\*\*(?:(?!\*\/)[\s\S])*\*\/\s*)?^export (?:type|interface|const|function|class) (\w+)/gm,
	))
		exports.set(m[2] as string, m[1]?.includes("@internal") === true);
	return exports;
}

test("kanagata/client is the client's exports but the internal ones", async () => {
	const exports = clientExports();
	const pub = [...exports].filter(([, internal]) => !internal).map(([n]) => n);
	const internal = [...exports].filter(([, i]) => i).map(([n]) => n);
	// The entry re-exports exactly the public ones.
	const entry = [
		...read("src/client-entry.ts").matchAll(
			/^export (?:type )?\{([^}]*)\} from "\.\/client\.ts";$/gm,
		),
	].flatMap((m) =>
		(m[1] as string)
			.split(",")
			.map((n) => n.trim())
			.filter((n) => n !== ""),
	);
	assert.deepEqual(entry.sort(), [...pub].sort());
	// So the internal ones are not there at run time either.
	const runtime = Object.keys(await import("../src/client-entry.ts"));
	assert.ok(runtime.length > 0, "the entry exports values");
	assert.deepEqual(
		runtime.filter((n) => !pub.includes(n)),
		[],
	);
	// What the generator shares with the client, so types and runtime agree, is internal.
	const shared = new Set<string>();
	for (const file of readdirSync(new URL("src/", root), {
		encoding: "utf8",
		recursive: true,
	}))
		if (file.endsWith(".ts"))
			for (const m of read(`src/${file}`).matchAll(
				/import \{([^}]*)\} from "\.\.?\/client\.ts"/g,
			))
				for (const name of (m[1] as string).split(","))
					if (name.trim() !== "") shared.add(name.trim());
	assert.deepEqual([...shared].sort(), internal.sort());
});
