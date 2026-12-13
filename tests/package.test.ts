// What the package publishes: src/ is the library, compiled one to one into dist/.

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { test } from "vitest";

const root = new URL("../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), "utf8");
const pkg = JSON.parse(read("package.json"));
const build = JSON.parse(read("tsconfig.build.json"));

/** The source a published dist/ file is compiled from. */
function source(published: string): string {
	const m = /^(?:\.\/)?dist\/(.+)\.(?:d\.ts|js)$/.exec(published);
	assert.ok(m, `${published} is not in dist/`);
	return `src/${m[1]}.ts`;
}

test("the build is ES2022, the client's syntax baseline README states", () => {
	assert.equal(build.compilerOptions.target, "es2022");
});

test("every entry point is a dist/ file built from a source in src/", () => {
	assert.deepEqual(pkg.exports, {
		".": { types: "./dist/index.d.ts", default: "./dist/index.js" },
		"./client": {
			types: "./dist/client-entry.d.ts",
			default: "./dist/client-entry.js",
		},
	});
	const entries = [
		pkg.bin.kanagata,
		...Object.values<Record<string, string>>(pkg.exports).flatMap(
			Object.values,
		),
	];
	for (const entry of entries)
		assert.ok(existsSync(new URL(source(entry), root)), entry);
});

test("the package ships dist/ and the client's source, which init copies", () => {
	assert.deepEqual(pkg.files, ["dist", "src/client.ts"]);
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
	const pub = [...exports]
		.filter(([, internal]) => !internal)
		.map(([name]) => name);
	assert.deepEqual(pub, [
		"Method",
		"PathsOf",
		"ParseAs",
		"ArrayFormat",
		"ObjectFormat",
		"FetchOptions",
		"RequestOptions",
		"ArgsOf",
		"Result",
		"ResultOf",
		"StatusResult",
		"NotStatusResult",
		"ClientConfig",
		"DataCall",
		"Client",
		"createClient",
		"PathParameterError",
		"ResponseBodyError",
	]);
	// The entry re-exports exactly those, so the internal ones are not there at run time either.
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
	assert.deepEqual(Object.keys(await import("../src/client-entry.ts")).sort(), [
		"PathParameterError",
		"ResponseBodyError",
		"createClient",
	]);
	// What the generator shares with the client, so types and runtime agree, is internal.
	const shared = new Set<string>();
	for (const file of readdirSync(new URL("src/", root)))
		for (const m of read(`src/${file}`).matchAll(
			/import \{([^}]*)\} from "\.\/client\.ts"/g,
		))
			for (const name of (m[1] as string).split(","))
				if (name.trim() !== "") shared.add(name.trim());
	assert.deepEqual(
		[...shared].sort(),
		[...exports]
			.filter(([, internal]) => internal)
			.map(([name]) => name)
			.sort(),
	);
});

test("the client imports nothing, so an app bundles only the client", () => {
	assert.doesNotMatch(
		read("src/client.ts"),
		/^\s*import\b|\bfrom\s+["']|\bimport\(/m,
	);
});
