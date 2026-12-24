// Schema Object → `Ty`.
//
// A schema is a conjunction: every keyword constrains the same value. Each group of
// keywords ($ref, const, enum, allOf, the schema's own type keywords, oneOf, anyOf)
// gives one part, and the parts are intersected (parts.ts); `inter` then simplifies the
// combinations TypeScript would print badly (`string & "a"` is `"a"`). Adding a
// keyword means adding a part there, not another special case.
//
// Here is the entry point; what the parts read is beside it: own.ts (the type of each
// kind), reference.ts (`$ref`), array.ts and object.ts (array and object types),
// property-names.ts (`propertyNames`), kinds.ts (which kinds a schema is), passing.ts (how
// other kinds pass a member), keys.ts (keys), not.ts (`not` and `if`), accepts.ts (whether
// a schema admits a value), rejected.ts (the literals a schema rejects), oneof.ts,
// evaluated.ts, unevaluated.ts and contained.ts (`unevaluated*`), number.ts. They convert
// the schemas in a schema with `Ctx.schema` and `Ctx.membersIn`, which call this: none
// imports this module.

import { DiagError } from "../input/diag.ts";
import { child, JsonObject, type Value } from "../input/json.ts";
import { NEVER, type Ty, UNKNOWN } from "../ty/ty.ts";
import { encodedAt } from "./binary.ts";
import { saying } from "./contained.ts";
import type { Ctx } from "./ctx.ts";
import { evaluation, type Reading } from "./evaluated.ts";
import { leftOutGroup } from "./keys.ts";
import { once } from "./lazy.ts";
import { parts } from "./parts.ts";
import { propertyKeys } from "./property-names.ts";

/**
 * Accepts a `$schema` or `jsonSchemaDialect` that names the dialect kanagata reads: JSON
 * Schema 2020-12, or the OAS dialect built on it. Another dialect's keywords mean other
 * things (draft-07's array `items`, `dependencies`), so it is an error.
 */
export function readDialect(at: string, id: Value): void {
	const text = String(id);
	if (
		OAS_DIALECTS.some((prefix) => text.startsWith(prefix)) ||
		text.replace(/#$/, "") === "https://json-schema.org/draft/2020-12/schema"
	)
		return;
	throw new DiagError(
		at,
		`${JSON.stringify(id)} is a dialect kanagata does not read: it reads JSON Schema 2020-12, the OAS dialect`,
	);
}

const OAS_DIALECTS = [
	"https://spec.openapis.org/oas/3.1/dialect/",
	"https://spec.openapis.org/oas/3.2/dialect/",
];

/** Converts a schema: a conversion is given this (`Ctx.schema`). */
export function schema(cx: Ctx, written: Value, at: string): Ty {
	const v = cx.schemaObjects.read(written, at);
	if (v === false) return NEVER;
	if (!(v instanceof JsonObject)) return UNKNOWN; // true, or not a schema
	const dialect = v.get("$schema");
	if (dialect !== undefined) readDialect(child(at, "$schema"), dialect);
	// This schema is where `raw` says; the schemas in it are elsewhere unless they say.
	const { here, encoded } = cx;
	cx.here = cx.raw;
	try {
		return cx.inSchema(() =>
			cx.withRaw(undefined, () => {
				// Most schemas are no resource of their own: they are read where they are.
				return cx.refs.inOwnResource(v, () => {
					// What one around it says of the encoding of the same value's strings holds here.
					cx.encoded =
						(encoded && cx.around.length > 0) || encodedAt(cx, v, cx.here);
					return convert(cx, v, at);
				});
			}),
		);
	} finally {
		cx.here = here;
		cx.encoded = encoded;
	}
}

function convert(cx: Ctx, v: JsonObject, at: string): Ty {
	const keys = {
		left: once(() => leftOutGroup(cx, v)),
		keys: once(() => propertyKeys(cx, v, at)),
	};
	const read: Reading = { ...keys, evaluation: evaluation(cx, v, at, keys) };
	// The schemas in it with `contains` read what its `unevaluatedItems` says of their items.
	const said = saying(cx, v, at, read.evaluation);
	return said === undefined
		? parts(cx, v, at, read)
		: cx.withSaid(v, said, () => parts(cx, v, at, read));
}
