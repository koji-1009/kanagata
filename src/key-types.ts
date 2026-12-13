// Types of keys, as `propertyNames` admits them: their members, the keys they name, the
// templates they are, whether a key is admitted; the keys a `propertyNames` leaves out.

import { accepts } from "./accepts.ts";
import type { Reader } from "./ctx.ts";
import { JsonObject, type Value } from "./json.ts";
import type { Template } from "./template.ts";
import { admitsText, type Ty } from "./ty.ts";
import { asserted } from "./vocab.ts";

/**
 * The keys a `propertyNames` of any string but some leaves out: `{ not: { enum: [id, type] } }`
 * or `{ not: { const: id } }`, with `type: string` at most beside it. undefined for any other.
 */
export function namesLeftOut(names: Value): string[] | undefined {
	if (!(names instanceof JsonObject)) return undefined;
	const keys = asserted(names);
	const n = names.get("not");
	if (
		!keys.includes("not") ||
		!keys.every((k) => k === "not" || k === "type") ||
		(keys.includes("type") && names.get("type") !== "string") ||
		!(n instanceof JsonObject)
	)
		return undefined;
	const [only, ...more] = asserted(n);
	const listed =
		more.length > 0
			? undefined
			: only === "const"
				? [n.get("const")]
				: only === "enum"
					? n.get("enum")
					: undefined;
	return Array.isArray(listed) && listed.every((x) => typeof x === "string")
		? listed
		: undefined;
}

/** The members of a type of keys: none for `never`. */
export function keyTerms(keys: Ty): Ty[] {
	return keys.kind === "union"
		? keys.items
		: keys.kind === "never"
			? []
			: [keys];
}

/** The keys a type of keys names one by one. */
export function keyLiterals(keys: Ty | undefined): string[] {
	return (keys === undefined ? [] : keyTerms(keys)).flatMap((k) =>
		k.kind === "lit" ? [JSON.parse(k.text) as string] : [],
	);
}

/**
 * Whether a `propertyNames` admits a key: as its keywords decide for the string, or, where
 * they say what that cannot decide, as the type of its keys says (`admitsText`).
 */
export function keyAdmits(
	cx: Reader,
	names: Value,
	keys: Ty,
): (key: string) => boolean {
	return (key) =>
		(names instanceof JsonObject ? accepts(cx, names, key) : undefined) ??
		admitsText(keys, key);
}

/** The template a template literal type of keys is, as `object` compares templates: its segments. */
export function templateOf(t: Extract<Ty, { kind: "template" }>): Template {
	return { seq: t.seq, key: t };
}

/** Whether the keys `propertyNames` admits (`propertyKeys`) say which keys the object has, as the object type reads them. */
export function readsKeys(keys: Ty | undefined): boolean {
	return keys !== undefined && keys.kind !== "string";
}
