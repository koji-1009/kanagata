// YAML documents too large to write as spec cases.

import assert from "node:assert/strict";
import { test } from "vitest";
import { generate } from "../../src/index.ts";

test("aliases are read without searching the document for the node each names", () => {
	// A search for each takes far longer than a test may (vitest's testTimeout).
	const properties = Array.from({ length: 10_000 }, (_, i) => `k${i}: *id`);
	const { code } = generate(`openapi: 3.1.0
components:
  schemas:
    Id: &id { type: string }
    Row:
      type: object
      properties:
        ${properties.join("\n        ")}
`);
	assert.match(code, /^ {2}k9999\?: string;$/m);
});
