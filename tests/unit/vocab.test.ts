import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "vitest";
import { KEYWORDS } from "../../src/input/vocab.ts";

/** The modules that read schemas by their keywords (openapi/, input/documents.ts and input/components.ts read OpenAPI fields too). */
const READERS = [
	"input/version.ts",
	"input/schema-object.ts",
	"input/resolver.ts",
	"input/ids.ts",
	"schema/schema.ts",
	"schema/parts.ts",
	"schema/reference.ts",
	"schema/array.ts",
	"schema/rejected.ts",
	"schema/binary.ts",
	"schema/jsdoc.ts",
	"schema/kinds.ts",
	"schema/passing.ts",
	"schema/keys.ts",
	"schema/not.ts",
	"schema/accepts.ts",
	"schema/oneof.ts",
	"schema/object.ts",
	"schema/keyed-object.ts",
	"schema/counted.ts",
	"schema/property-names.ts",
	"schema/key-types.ts",
	"schema/evaluated.ts",
	"schema/unevaluated.ts",
	"schema/contained.ts",
	"schema/number.ts",
];

test("every keyword a schema reader names is classified", () => {
	const src = new URL("../../src/", import.meta.url);
	assert.deepEqual(
		READERS.filter((f) => !existsSync(new URL(f, src))),
		[],
		"the readers are there",
	);
	const known = new Set(KEYWORDS.map(([k]) => k));
	const named = new Set<string>();
	for (const file of READERS) {
		const text = readFileSync(new URL(file, src), "utf8");
		// `s.get("type")`, `get(s, "allOf")`, `count(v, "minItems")`, `unevaluated(v, "…")`.
		for (const m of text.matchAll(
			/(?:\.get|\.str|\bget|\bcount|\bunevaluated)\((?:\w+, )?"([^"]+)"\)/g,
		))
			named.add(m[1] as string);
	}
	assert.ok(named.size > 30, "the readers' keywords are found");
	assert.deepEqual(
		[...named].filter((k) => !known.has(k)),
		[],
	);
});
