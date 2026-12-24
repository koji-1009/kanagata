// The type a schema's own type keywords give: `type`, or the kinds its object, array, string
// and number keywords are of.

import type { JsonObject } from "../input/json.ts";
import { union } from "../ty/algebra.ts";
import {
	BOOLEAN,
	INTEGER,
	NULL,
	NUMBER,
	STRING,
	type Ty,
	UNKNOWN,
	type ValueKind,
} from "../ty/ty.ts";
import { KIND_TY } from "../ty/value-kinds.ts";
import { array } from "./array.ts";
import { strings, untypedBinary } from "./binary.ts";
import type { Ctx } from "./ctx.ts";
import type { Reading } from "./evaluated.ts";
import { readsKeys } from "./key-types.ts";
import {
	contextKinds,
	hasArrayKeywords,
	hasObjectKeywords,
	keywordKinds,
	keywordsOf,
	kindsSaid,
	ofKind,
	text,
} from "./kinds.ts";
import { once } from "./lazy.ts";
import { numeric } from "./number.ts";
import { object } from "./object.ts";
import { passed } from "./passing.ts";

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
	const of = keywordKinds(cx, v).length === 0 ? undefined : keywordsOf(cx, v);
	const said = once(() => kindsSaid(cx, v));
	// The parts beside this one say the values of each kind, but for those only some members
	// of a group name: the type of the others there has none (`passing`), though they may
	// admit them, so a `oneOf` is read again for these, all its members as they say.
	const kind = (k: string): Ty =>
		k === "object" || k === "array"
			? typed(cx, v, k, at, read)
			: [...said().some, ...said().asked].includes(k)
				? passed(cx, v, k, [...cx.around])
				: ofKind(cx, v, k);
	if (of !== undefined) return union(of.map(kind));
	const one =
		hasObjectKeywords(v) || readsKeys(read.keys())
			? "object"
			: hasArrayKeywords(v)
				? "array"
				: undefined;
	if (one !== undefined)
		return union([...new Set([one, ...said().left])].map(kind));
	const file = untypedBinary(cx, v);
	if (file !== undefined) return file;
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
			return strings(cx, v);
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
