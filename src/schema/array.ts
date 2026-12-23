// Array types: items, counts, `contains`; the arrays of components where arrays meet.

import { SCHEMA_PREFIX } from "../input/components.ts";
import { child, escapeToken, JsonObject, type Value } from "../input/json.ts";
import { members, unevaluated } from "../input/vocab.ts";
import { inter, union } from "../ty/algebra.ts";
import { literal, valueIdentity } from "../ty/literal.ts";
import {
	array as arrayTy,
	MANY_ITEMS,
	MAX_ITEMS,
	MAX_WRITTEN,
	manyNote,
	NEVER,
	type TupleTy,
	type Ty,
	UNKNOWN,
	writtenItems,
} from "../ty/ty.ts";
import { listed } from "./accepts.ts";
import type { Ctx, Reader } from "./ctx.ts";
import { hasArrayKeywords, valueKinds } from "./kinds.ts";
import { once } from "./lazy.ts";
import { notContained, refuted } from "./not.ts";
import { containsBounds, count } from "./number.ts";
import { widen } from "./passing.ts";
import { resolveRefs } from "./unconverted.ts";

/**
 * An array, or a tuple where `prefixItems`, `minItems` or `maxItems` say more: the first
 * `minItems` items are required, `prefixItems` types the first ones and `items` the rest
 * (absent means any; false, next to `prefixItems`, none), and `maxItems` closes the tuple,
 * which TypeScript bounds only item by item. Past `MAX_ITEMS` items, a count is not
 * typed, and `prefixItems` are an array of their types; past `MAX_WRITTEN` items in the
 * tuples of its lengths (`writtenItems`), the items past the required ones are a rest of
 * their types; each with a note.
 */
export function array(cx: Ctx, v: JsonObject, at: string): Ty {
	// unevaluatedItems is items where nothing else evaluates the rest.
	const key = v.get("items") === undefined ? "unevaluatedItems" : "items";
	const items =
		key === "items" ? v.get("items") : unevaluated(v, "unevaluatedItems");
	const prefix = v.get("prefixItems");
	// The items of a part by name are parts: an array repeats the field. Those of a
	// multipart body that is an array are parts by position, each one part.
	const part =
		cx.here === "part" ? "part" : cx.here === "parts" ? "item" : undefined;
	const head = Array.isArray(prefix)
		? cx.withRaw(part, () => list(cx, prefix, child(at, "prefixItems")))
		: [];
	const rest =
		items === undefined
			? UNKNOWN
			: items === false && Array.isArray(prefix)
				? undefined
				: cx.withRaw(part, () => cx.schema(items, child(at, key)));
	const minItems = count(v, "minItems") ?? 0;
	const maxItems = atMost(
		count(v, "maxItems"),
		rest === undefined ? undefined : distinctItems(cx, v, items, head.length),
	);
	if (maxItems !== undefined && maxItems < minItems) return NEVER;
	if (rest === undefined && minItems > head.length) return NEVER;
	if (head.length > MAX_ITEMS) {
		cx.diags.info(
			child(at, "prefixItems"),
			manyNote(MAX_ITEMS, "items", "typed as an array of their types"),
		);
		return arrayTy(union(rest === undefined ? head : [...head, rest]));
	}
	// A count past them is not typed; a closed tuple ends within prefixItems.
	const many = (key: string, n: number | undefined): boolean => {
		const is = rest !== undefined && n !== undefined && n > MAX_ITEMS;
		if (is) cx.diags.info(child(at, key), MANY_ITEMS);
		return is;
	};
	const min = many("minItems", minItems) ? 0 : minItems;
	// The bound uniqueItems gives where maxItems gives none, or a greater one.
	const maxKey = maxItems === count(v, "maxItems") ? "maxItems" : "uniqueItems";
	const max = many(maxKey, maxItems) ? undefined : maxItems;
	if (head.length === 0 && rest !== undefined && min === 0 && max === undefined)
		return arrayTy(rest);
	const length = max ?? Math.max(head.length, min);
	const written = Array.from(
		{ length: rest === undefined ? Math.min(length, head.length) : length },
		(_, i) => head[i] ?? (rest as Ty),
	);
	// A required item that admits no value admits no array, as where arrays meet (`meetArrays`).
	if (written.slice(0, min).some((x) => x.kind === "never")) return NEVER;
	const t: TupleTy =
		max !== undefined || rest === undefined
			? { kind: "tuple", items: written, min }
			: { kind: "tuple", items: written, min, rest };
	if (writtenItems(t) <= MAX_WRITTEN) return t;
	cx.diags.info(
		child(at, "prefixItems"),
		manyNote(
			MAX_WRITTEN,
			"items in the tuples of its lengths",
			"those past the required ones typed as an array of their types",
		),
	);
	const optional = written.slice(min);
	const others = union(rest === undefined ? optional : [...optional, rest]);
	return min === 0
		? arrayTy(others)
		: { kind: "tuple", items: written.slice(0, min), min, rest: others };
}

function list(cx: Ctx, items: Value[], at: string): Ty[] {
	return items.map((item, i) => cx.schema(item, child(at, String(i))));
}

/** The lesser of two bounds, either of which may be none. */
const atMost = (a: number | undefined, b: number | undefined) =>
	a === undefined ? b : b === undefined ? a : Math.min(a, b);

/**
 * The most items an array of `uniqueItems: true` holds where its items past the `prefix`
 * ones list their values (`listed`): as many as those values, after the prefix items.
 * undefined for any other array.
 */
function distinctItems(
	cx: Reader,
	v: JsonObject,
	items: Value | undefined,
	prefix: number,
): number | undefined {
	if (v.get("uniqueItems") !== true) return undefined;
	const values = listed(cx, items, new Set());
	if (values === undefined) return undefined;
	return prefix + new Set(values.map((x) => valueIdentity(literal(x)))).size;
}

/**
 * contains requires from minContains (1 if not given) to maxContains items that match it;
 * TypeScript can say how many, and which where every item matches or, for none, where it
 * can say the values contains does not admit. An `unevaluatedItems: false` beside it may
 * say which, and then how many (see `saidHolders`).
 */
export function containsParts(cx: Ctx, v: JsonObject, at: string): Ty[] {
	const parts: Ty[] = [];
	const contains = v.get("contains");
	if (contains !== undefined) {
		resolveRefs(cx, contains, child(at, "contains"));
		// Where the array keywords admit no array, no item matches it, and nothing is to say.
		if (array(cx, v, at).kind === "never") return parts;
		const { min, max } = containsBounds(v);
		const none = max === 0 ? notContained(cx, v, contains) : undefined;
		const items = (n: number): Ty[] => Array.from({ length: n }, () => UNKNOWN);
		// A count of more items than kanagata writes a tuple of is not typed, as in `array`.
		const fits = (key: string, n: number): boolean => {
			if (n <= MAX_ITEMS) return true;
			cx.diags.info(child(at, key), MANY_ITEMS);
			return false;
		};
		// The arrays of min items or more.
		const atLeast = (): Ty =>
			fits("minContains", min)
				? { kind: "tuple", items: items(min), min, rest: UNKNOWN }
				: arrayTy(UNKNOWN);
		// One matching item at least, of a closed tuple: at one of its items.
		const one = once(() =>
			min === 1 && max === undefined
				? matchedOne(cx, v, at, contains)
				: undefined,
		);
		if (max !== undefined && min > max)
			parts.push(widen(cx, v, ["array"], NEVER));
		else if (refuted(cx, contains, []) === NEVER) {
			// Every item matches: the length is from min to max.
			if (max !== undefined && fits("maxContains", max))
				parts.push(
					widen(cx, v, ["array"], { kind: "tuple", items: items(max), min }),
				);
			else if (min > 0) parts.push(widen(cx, v, ["array"], atLeast()));
		} else if (none !== undefined) parts.push(widen(cx, v, ["array"], none));
		else if (one() === "many") parts.push(widen(cx, v, ["array"], atLeast()));
		else if (one() !== undefined)
			parts.push(widen(cx, v, ["array"], one() as Ty));
		else {
			if (min > 0) parts.push(widen(cx, v, ["array"], atLeast()));
			// minContains 0 without maxContains asks nothing; the type of the schema with the
			// unevaluatedItems that says which items match says how many.
			if ((min > 0 || max !== undefined) && !cx.containsSaid(v)) {
				cx.diags.warn(
					child(at, "contains"),
					"contains: which items match it cannot be expressed in TypeScript; only how many is typed",
				);
				if (max !== undefined)
					cx.diags.warn(
						child(at, "maxContains"),
						"maxContains cannot be expressed in TypeScript; ignored",
					);
			}
		}
	}
	return parts;
}

/**
 * The arrays of a closed tuple (`maxItems`, or `prefixItems` and `items: false`) with an
 * item `contains` admits: for each length and each item, the tuple of that length whose
 * item is one `contains` admits as well; `"many"`, with a note, where their items are
 * more than kanagata writes (`MAX_WRITTEN`). undefined for any other array, and where the
 * type of the schema with an `unevaluatedItems` says which items match (`saidHolders`).
 */
function matchedOne(
	cx: Ctx,
	v: JsonObject,
	at: string,
	contains: Value,
): Ty | "many" | undefined {
	if (cx.containsSaid(v)) return undefined;
	const t = array(cx, v, at);
	if (t.kind !== "tuple" || t.rest !== undefined) return undefined;
	const n = t.items.length;
	const from = Math.max(t.min, 1);
	let written = 0;
	for (let length = from; length <= n; length++) written += length * length;
	if (written > MAX_WRITTEN) {
		cx.diags.info(
			child(at, "contains"),
			manyNote(
				MAX_WRITTEN,
				"items in the tuples of each place of its item",
				"only how many is typed",
			),
		);
		return "many";
	}
	const m = cx.schema(contains, child(at, "contains"));
	const out: Ty[] = [];
	for (let length = from; length <= n; length++)
		for (let i = 0; i < length; i++) {
			const items = t.items.slice(0, length);
			items[i] = inter([items[i] as Ty, m]);
			// An item contains admits none of is in no array.
			if (items[i]?.kind !== "never")
				out.push({ kind: "tuple", items, min: length });
		}
	return union(out);
}

/** The array types a component admits, and the types of the other values it admits. */
type Arrays = { ty: Ty; rest: Ty[] };

/**
 * The types of the components among `out` that admit arrays, where an array meets
 * them: the reference stays, and its type beside it lets the items read as it says
 * (`Tags & ([] | [unknown])` is `Tags & ([] | [string])`). TypeScript reads an item of an
 * intersection of arrays as one member's alone. Where something there admits arrays
 * only, a component's other values (`null` of `string[] | null`) meet none of it: the
 * intersection leaves its arrays alone.
 */
export function arrayTargets(cx: Ctx, out: Ty[], at: string): Ty[] {
	// Each part is an array or a reference at most: one part is never two of them.
	if (out.length < 2) return [];
	const isArray = (t: Ty) => t.kind === "array" || t.kind === "tuple";
	const arrays = out.filter(
		(t) => isArray(t) || (t.kind === "union" && t.items.some(isArray)),
	);
	const refs = out.filter(
		(t): t is Extract<Ty, { kind: "ref" }> =>
			t.kind === "ref" && cx.components.keys.has(t.schema),
	);
	if (refs.length + arrays.length < 2) return [];
	const targets: Arrays[] = [];
	for (const t of refs) {
		const target = arrayOf(cx, t.schema, at);
		if (target !== undefined) targets.push(target);
	}
	if (targets.length + arrays.length < 2) return [];
	return targets.map((t) => union([t.ty, ...t.rest]));
}

/** The arrays of a component that names arrays, through the components it is a `$ref` to. */
function arrayOf(cx: Ctx, name: string, at: string): Arrays | undefined {
	const located = cx.docs.locate(
		SCHEMA_PREFIX + escapeToken(name),
		cx.docs.documentBase,
		at,
	);
	const { value, uri, where } = located;
	// Only a schema that names arrays has array types; others are not converted for them.
	if (
		!cx.refs.inTarget(located, () => namesArrays(cx, value)) ||
		!cx.enter(uri)
	)
		return undefined;
	try {
		return arraysIn(
			cx,
			cx.refs.inTarget(located, () => cx.schema(value, where)),
			at,
		);
	} finally {
		cx.leave();
	}
}

/** The arrays of a type: an array or tuple, those of a component it refers to, or those among a union's members. */
function arraysIn(cx: Ctx, t: Ty, at: string): Arrays | undefined {
	if (t.kind === "array" || t.kind === "tuple") return { ty: t, rest: [] };
	if (t.kind === "ref" && cx.components.keys.has(t.schema))
		return arrayOf(cx, t.schema, at);
	if (t.kind !== "union") return undefined;
	const arrays: Ty[] = [];
	const rest: Ty[] = [];
	for (const m of t.items) {
		const found = arraysIn(cx, m, at);
		if (found === undefined) rest.push(m);
		else {
			arrays.push(found.ty);
			rest.push(...found.rest);
		}
	}
	return arrays.length === 0 ? undefined : { ty: union(arrays), rest };
}

/**
 * Whether a schema names arrays, so that its type may have array types: by a `type` that
 * names `array`, `const` / `enum` with an array, array keywords without `type`, a `$ref`
 * or `$dynamicRef` to such a schema, or an `allOf`, `oneOf` or `anyOf` member that is one.
 * Each schema references reach is read once (`seen`, by `Resolver.readingOf`).
 */
function namesArrays(cx: Reader, v: Value, seen = new Set<string>()): boolean {
	if (!(v instanceof JsonObject)) return false;
	return cx.refs.inOwnResource(v, () => ownNamesArrays(cx, v, seen));
}

function ownNamesArrays(cx: Reader, v: JsonObject, seen: Set<string>): boolean {
	const viaRef = cx.refs.reached(v).some((t) =>
		cx.refs.inTarget(t, () => {
			const reading = cx.refs.readingOf(t);
			if (seen.has(reading)) return false;
			seen.add(reading);
			return namesArrays(cx, t.value, seen);
		}),
	);
	// In 3.0 the keywords next to $ref are ignored.
	if (viaRef || !cx.version.readsSiblings(v)) return viaRef;
	const type = v.get("type");
	if (type === "array" || (Array.isArray(type) && type.includes("array")))
		return true;
	if (valueKinds(v)?.includes("array") === true) return true;
	if (type === undefined && hasArrayKeywords(v)) return true;
	return members(v).some((m) => namesArrays(cx, m, seen));
}
