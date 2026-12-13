// `propertyNames`: the keys it admits, as a type of keys, and what else it says that
// TypeScript can.

import { accepts } from "./accepts.ts";
import { inter, union } from "./algebra.ts";
import type { Ctx, Reader } from "./ctx.ts";
import { child, JsonObject, type Value } from "./json.ts";
import { count } from "./number.ts";
import { widen } from "./passing.ts";
import { schema } from "./schema.ts";
import { meet, strings, type Template, valueType } from "./template.ts";
import { admitsText, NEVER, STRING, type Ty } from "./ty.ts";
import { asserted } from "./vocab.ts";

/**
 * The keys an object's `propertyNames` admits: every key is a string it must admit, so
 * they are the strings its schema admits, as the schema reads for strings (`string` for
 * any key, literals for keys it names, template literal types, `never` for none).
 * undefined without `propertyNames`, or where its strings are a type that is none of
 * these (an intersection TypeScript keeps, a reference to a schema being read).
 */
export function propertyKeys(
	cx: Ctx,
	v: JsonObject,
	at: string,
): Ty | undefined {
	const names = v.get("propertyNames");
	if (names === undefined) return undefined;
	// Reached again while it is read, it keys an object inside the value read, whose
	// strings that reading says; here it asks nothing more.
	if (cx.readsKeysOf(names)) return STRING;
	// Any string but some: those are no keys (see `object`).
	if (namesLeftOut(names) !== undefined) return STRING;
	// Its references are written out: a key is one of the strings their targets admit.
	const values = cx.withKeysRead(names, () =>
		cx.withRaw(undefined, () => schema(cx, names, child(at, "propertyNames"))),
	);
	return meetKeys(inter([STRING, values]));
}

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

/**
 * What `propertyNames` says that TypeScript can, as parts of the schema beside its object
 * type, which reads its keys (`keys`, from `propertyKeys`): `false` admits no key; a
 * warning where it says more than its keys' type does.
 */
export function propertyNamesParts(
	cx: Ctx,
	v: JsonObject,
	at: string,
	keys: () => Ty | undefined,
): Ty[] {
	const names = v.get("propertyNames");
	if (names === false)
		return [widen(cx, v, ["object"], { kind: "map", props: [], index: NEVER })];
	// Reached again while it is read, it asks nothing more there (see `propertyKeys`): the
	// outer reading warns of what it cannot say.
	if (names === undefined || cx.readsKeysOf(names)) return [];
	// The keys are the strings it admits; a type of strings says the lengths only by the
	// keys it names (and `""`, and those of a template without any text), not by other
	// templates or `string`, nor a pattern no template says (one every string matches is
	// `string`, and asks nothing).
	const read = keys();
	// `true` has no keywords.
	const s = names instanceof JsonObject ? names : new JsonObject();
	const lengths = [
		...((count(s, "minLength") ?? 0) > 0 ? ["minLength"] : []),
		...(count(s, "maxLength") !== undefined ? ["maxLength"] : []),
	];
	const pattern = s.str("pattern");
	// A pattern templates say with more strings is read as a value's is (see `valueType`).
	if (
		read === undefined ||
		(read.kind === "string" &&
			(lengths.length > 0 ||
				(pattern !== undefined && valueType(pattern) === undefined)))
	)
		cx.diags.warn(
			child(at, "propertyNames"),
			"propertyNames cannot be expressed in TypeScript; ignored",
		);
	else if (
		keyTerms(read).some(
			(k) => k.kind === "template" && strings(templateOf(k)) === undefined,
		)
	)
		for (const key of lengths)
			cx.diags.warn(
				child(child(at, "propertyNames"), key),
				`${key} cannot be expressed in TypeScript; ignored`,
			);
	return [];
}

/**
 * A type of keys: where TypeScript keeps the strings as an intersection, of the templates of
 * patterns (`allOf: [{ pattern: "^x-" }, { pattern: "-y$" }]`), the strings all of them
 * admit, as templates (see `meet`): `"x-y" | `x-${string}-y``. undefined where those are
 * too many to read. They are no more strings than kanagata writes: about as many as the
 * combinations of the intersection, `MAX_COMBINATIONS` at most.
 */
function meetKeys(keys: Ty): Ty | undefined {
	if (keys.kind !== "inter") return keys;
	const [first, ...rest] = keys.items.map((item) =>
		keyTerms(item).map((t) =>
			templateOf(t as Extract<Ty, { kind: "template" }>),
		),
	);
	let met = first as Template[];
	for (const terms of rest) {
		const next: Template[] = [];
		for (const a of met)
			for (const b of terms) {
				const both = meet(a, b);
				if (!Array.isArray(both)) return undefined;
				next.push(...both);
			}
		met = next;
	}
	return union(met.map((t) => t.key));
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
