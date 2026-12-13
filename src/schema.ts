// Schema Object → `Ty`.
//
// A schema is a conjunction: every keyword constrains the same value. Each group of
// keywords ($ref, const, enum, allOf, the schema's own type keywords, oneOf, anyOf)
// gives one part, and the parts are intersected (parts.ts); `inter` then simplifies the
// combinations TypeScript would print badly (`string & "a"` is `"a"`). Adding a
// keyword means adding a part there, not another special case.
//
// Here are the entry point, the members and the type of each kind; what the parts read is
// beside it: reference.ts (`$ref`), array.ts and object.ts (array and object types),
// property-names.ts (`propertyNames`), kinds.ts (which kinds a schema is), passing.ts (how
// other kinds pass a member), keys.ts (keys), not.ts (`not` and `if`), accepts.ts (whether
// a schema admits a value), rejected.ts (the literals a schema rejects), oneof.ts,
// evaluated.ts, unevaluated.ts and contained.ts (`unevaluated*`), number.ts.

import { union } from "./algebra.ts";
import { array } from "./array.ts";
import { isBinaryString } from "./binary.ts";
import { saying } from "./contained.ts";
import type { Ctx } from "./ctx.ts";
import { DiagError } from "./diag.ts";
import { type Evaluation, evaluation } from "./evaluated.ts";
import { child, JsonObject, type Value } from "./json.ts";
import { readsKeys } from "./key-types.ts";
import { leftOutGroup } from "./keys.ts";
import {
	contextKinds,
	hasArrayKeywords,
	hasObjectKeywords,
	keywordKinds,
	keywordsOf,
	text,
} from "./kinds.ts";
import { numeric } from "./number.ts";
import { object } from "./object.ts";
import { parts } from "./parts.ts";
import { passed } from "./passing.ts";
import { propertyKeys } from "./property-names.ts";
import {
	BLOB,
	BOOLEAN,
	INTEGER,
	NEVER,
	NULL,
	NUMBER,
	STRING,
	type Ty,
	UNKNOWN,
} from "./ty.ts";
import { KIND_TY, type ValueKind } from "./value-kinds.ts";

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

/** Converts a schema. */
export function schema(cx: Ctx, written: Value, at: string): Ty {
	const v = cx.schemaObjects.read(written, at);
	if (v === false) return NEVER;
	if (!(v instanceof JsonObject)) return UNKNOWN; // true, or not a schema
	const dialect = v.get("$schema");
	if (dialect !== undefined) readDialect(child(at, "$schema"), dialect);
	// This schema is where `raw` says; the schemas in it are elsewhere unless they say.
	const saved = cx.here;
	cx.here = cx.raw;
	try {
		return cx.inSchema(() =>
			cx.withRaw(undefined, () => {
				// Most schemas are no resource of their own: they are read where they are.
				return cx.refs.inOwnResource(v, () => convert(cx, v, at));
			}),
		);
	} finally {
		cx.here = saved;
	}
}

/**
 * What the conversion of a schema reads for several of its parts, each once, when first
 * asked: the keys left out of this view for its group (`leftOutGroup`), the keys its
 * `propertyNames` admits (`propertyKeys`), and what it evaluates for its own
 * `unevaluated*` (`Evaluation`).
 */
export interface Reading {
	readonly left: () => ReadonlySet<string>;
	readonly keys: () => Ty | undefined;
	readonly evaluation: Evaluation;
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

/** `f`, run when first asked, and remembered. */
export function once<T>(f: () => T): () => T {
	let done = false;
	let value: T;
	return () => {
		if (!done) {
			value = f();
			done = true;
		}
		return value;
	};
}

/** Members, converted knowing the keys the group leaves out of this view (see `leftOutTarget`). */
export function membersIn(
	cx: Ctx,
	parent: JsonObject,
	members: Value[],
	group: ReadonlySet<string>,
	at: string,
	tokens: readonly string[] = members.map((_, i) => String(i)),
): Ty[] {
	// Members are the same value, so they are where it is, and the parent's keywords apply to it too.
	const here = cx.here;
	return cx.withLeftOut(members, group, () =>
		members.map((m, i) => {
			const where = child(at, tokens[i] as string);
			return cx.withAround(parent, () =>
				cx.withRaw(here, () =>
					cx.diags.inMember(cx.memberKey(where, group, parent), () =>
						schema(cx, m, where),
					),
				),
			);
		}),
	);
}

/** The type given by `type`, or inferred from object / array keywords; `unknown` when neither says anything. */
export function own(cx: Ctx, v: JsonObject, at: string, read: Reading): Ty {
	const type = v.get("type");
	if (typeof type === "string") return typed(cx, v, type, at, read);
	if (Array.isArray(type))
		return union(type.map((t) => typed(cx, v, t as string, at, read)));
	// Object and array keywords say the value is of the kinds its keywords are of, each as
	// its keywords and its members' say, unless a `type` in its `allOf` members says the
	// kinds: then those kinds, the keywords constraining their own. So does a `type` around
	// it, except for a member whose other kinds the schemas around it pass (`passing`,
	// `typelessKinds`): it is of its object and array kinds.
	// Keywords of no kind say none (most schemas without `type`: references, compositions).
	// Where they say some, the schemas its references reach say kinds of the value too.
	const of =
		keywordKinds(cx, v).length === 0
			? undefined
			: keywordsOf(cx, v, keywordKinds(cx, v, true));
	if (of !== undefined)
		return union(
			of.map((k) =>
				k === "object" || k === "array"
					? typed(cx, v, k, at, read)
					: passed(cx, v, k, [...cx.around]),
			),
		);
	if (hasObjectKeywords(v) || readsKeys(read.keys()))
		return object(cx, v, at, read);
	if (hasArrayKeywords(v)) return array(cx, v, at);
	// Keywords for strings and numbers without type constrain those kinds alone.
	const s = text(v);
	const n = numeric(cx, v, false);
	const kinds = contextKinds(cx, v);
	// The integers between the bounds say more where integers, not numbers, are a kind there.
	if (
		s === STRING &&
		n === NUMBER &&
		(kinds.includes("number") || numeric(cx, v, true) === INTEGER)
	)
		return UNKNOWN;
	return union(
		kinds.map((k) =>
			k === "string"
				? s
				: k === "number"
					? n
					: k === "integer"
						? numeric(cx, v, true)
						: KIND_TY[k as ValueKind],
		),
	);
}

function typed(
	cx: Ctx,
	v: JsonObject,
	t: string,
	at: string,
	read: Reading,
): Ty {
	switch (t) {
		case "string":
			// Bytes are a Blob as a body or a part; in JSON, a form or a parameter, text.
			return isBinaryString(cx, v) &&
				(cx.here === "body" || cx.here === "part" || cx.here === "item")
				? BLOB
				: text(v);
		case "integer":
			return numeric(cx, v, true);
		case "number":
			return numeric(cx, v, false);
		case "boolean":
			return BOOLEAN;
		case "null":
			return NULL;
		case "array":
			return array(cx, v, at);
		case "object":
			return object(cx, v, at, read);
		default:
			return UNKNOWN; // a type JSON Schema does not have says nothing
	}
}
