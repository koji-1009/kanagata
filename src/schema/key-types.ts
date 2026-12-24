// Types of keys, as `propertyNames` admits them: their members, the keys they name, the
// templates they are, whether a key is admitted; the keys a `propertyNames` leaves out.

import { JsonObject, type Value } from "../input/json.ts";
import { asserted } from "../input/vocab.ts";
import type { Template } from "../pattern/template.ts";
import { admitsText, type Ty, unionMembers } from "../ty/ty.ts";
import { accepts } from "./accepts.ts";
import type { Reader } from "./ctx.ts";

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
	return keys.kind === "never" ? [] : unionMembers(keys);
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
export const templateOf = (key: Ty): Template => ({
	seq: (key as Extract<Ty, { kind: "template" }>).seq,
	key,
});

/** Whether the keys `propertyNames` admits (`propertyKeys`) say which keys the object has, as the object type reads them. */
export function readsKeys(keys: Ty | undefined): boolean {
	return keys !== undefined && keys.kind !== "string";
}
