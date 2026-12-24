// Whether a schema admits a JSON value, where its keywords decide (`accepts`), and the
// values a schema lists (`listed`).

import {
	get,
	isWholeText,
	JsonNumber,
	JsonObject,
	jsonKind,
	stringsIn,
	type Value,
} from "../input/json.ts";
import { assertions, lone, onlyOf, saysNothing } from "../input/vocab.ts";
import { regex } from "../pattern/regex.ts";
import { equalValues, literal, valueIdentity } from "../ty/literal.ts";
import { isValueKind } from "../ty/value-kinds.ts";
import type { Reader } from "./ctx.ts";
import { admitting, count } from "./number.ts";

/** Whether a keyword of a schema says nothing of which values are valid there: `saysNothing`, or `lone`. */
export const idle = (s: JsonObject, k: string): boolean =>
	saysNothing(k) || lone(s, k);

/**
 * The values a schema lists (`enum`, `const`, a `type` of `boolean` and `null` only), through
 * its `$ref` and `$dynamicRef`, or those its `oneOf` / `anyOf` members all list together
 * (`oneOf: [{ const: a, description }, …]`): a list every value it admits is in.
 */
export function listed(
	cx: Reader,
	s: Value | undefined,
	seen: Set<string>,
): Value[] | undefined {
	if (!(s instanceof JsonObject)) return undefined;
	const values = cx.refs.inOwnResource(s, () => {
		for (const values of cx.refs.eachTarget(s, seen, (t) =>
			listed(cx, t.value, seen),
		))
			if (values !== undefined) return values;
		const own = ownValues(s);
		if (own !== undefined) return own;
		for (const key of ["oneOf", "anyOf"]) {
			const members = s.get(key);
			if (!Array.isArray(members)) continue;
			const each = members.map((m) => listed(cx, m, seen));
			if (each.every((v) => v !== undefined)) return each.flat();
		}
		return undefined;
	});
	return values !== undefined && nullAdded(cx, s) && !values.includes(null)
		? [...values, null]
		: values;
}

/**
 * Whether 3.0's `nullable: true` admits `null` beside the values a schema lists: next to
 * `type` without `enum` (3.0 has no `const`), and not next to `$ref`, whose siblings 3.0
 * ignores; or anywhere with `looseNullable` (see `parts`).
 */
const nullAdded = (cx: Reader, s: JsonObject): boolean =>
	!cx.version.refSiblings &&
	s.get("nullable") === true &&
	(cx.options.looseNullable ||
		(s.get("type") !== undefined &&
			s.get("enum") === undefined &&
			s.get("$ref") === undefined));

/** The values a schema itself lists. */
function ownValues(s: JsonObject): Value[] | undefined {
	const c = s.get("const");
	if (c !== undefined) return [c];
	const e = s.get("enum");
	if (Array.isArray(e)) return e;
	const t = s.get("type");
	const named = Array.isArray(t) ? t : [t];
	return named.every((n) => n === "boolean" || n === "null")
		? named.flatMap((n) => (n === "boolean" ? [true, false] : [null]))
		: undefined;
}

/** Keywords `accepts` decides for a literal value (see `admitting`). */
const VALUE_KEYWORDS = new Set([
	...assertions("string"),
	...assertions("number"),
]);

/** Keywords of objects, of arrays: values of other kinds pass them. */
const OBJECT_KEYWORDS = new Set(onlyOf("object"));
const ARRAY_KEYWORDS = new Set(onlyOf("array"));

/**
 * Whether a schema admits a value: false where one of its keywords rejects it, and
 * otherwise undefined where one says what this cannot decide, as a `$ref` does, next to
 * which 3.0 ignores the others. In 3.0, `nullable: true` adds `null` to `type`, or with
 * `looseNullable` to the schema.
 */
export function accepts(
	cx: Reader,
	s: JsonObject,
	x: Value,
): boolean | undefined {
	const kind = jsonKind(x);
	const nullable = !cx.version.refSiblings && s.get("nullable") === true;
	if (x === null && nullable && cx.options.looseNullable) return true;
	if (!cx.version.readsSiblings(s)) return undefined;
	let decided = true;
	for (const [k, y] of s.entries) {
		if (idle(s, k) || VALUE_KEYWORDS.has(k)) continue;
		if (OBJECT_KEYWORDS.has(k) && kind !== "object") continue;
		if (ARRAY_KEYWORDS.has(k) && kind !== "array") continue;
		// An OpenAPI field, which 3.1 and 3.2 do not have: it asks nothing there.
		if (k === "nullable") continue;
		const a =
			x instanceof JsonObject && OBJECT_KEYWORDS.has(k)
				? objectAccepts(cx, s, k, y, x)
				: Array.isArray(x) && ARRAY_KEYWORDS.has(k)
					? arrayAccepts(s, k, x)
					: keywordAccepts(cx, k, y, x, nullable);
		if (a === false) return false;
		if (a === undefined) decided = false;
	}
	if (!admitting(cx, s)(literal(x))) return false;
	// A pattern JavaScript cannot read rejects no string, but may not admit it.
	const pattern = kind === "string" ? s.str("pattern") : undefined;
	if (pattern !== undefined && regex(pattern) === null) return undefined;
	return decided ? true : undefined;
}

/** Whether one keyword of a schema admits a value (see `accepts`). */
function keywordAccepts(
	cx: Reader,
	k: string,
	y: Value,
	x: Value,
	nullable: boolean,
): boolean | undefined {
	if (k === "type") {
		const named = Array.isArray(y) ? y : [y];
		// A name JSON Schema does not have admits every value (see `typeKinds`).
		return (
			named.some((n) => !isValueKind(n) || isOfKind(x, n)) ||
			(x === null && nullable)
		);
	}
	if (k === "const") return sameValue(x, y);
	if (k === "enum" && Array.isArray(y))
		return listedValues(y).has(valueIdentity(literal(x)));
	// not: X admits what X rejects (so not: { not: X } what X admits).
	if (k !== "not" || !(y instanceof JsonObject)) return undefined;
	const a = accepts(cx, y, x);
	return a === undefined ? undefined : !a;
}

/**
 * Whether one object keyword of a schema admits an object: `required`, the property
 * counts, and the values `properties`, `patternProperties` and `additionalProperties`
 * admit, where a pattern is one JavaScript reads; undefined for any other.
 */
function objectAccepts(
	cx: Reader,
	s: JsonObject,
	k: string,
	y: Value,
	x: JsonObject,
): boolean | undefined {
	if (k === "required")
		return stringsIn(y).every((key) => x.get(key) !== undefined);
	if (k === "minProperties" || k === "maxProperties") {
		const n = count(s, k);
		if (n === undefined) return true;
		return k === "minProperties"
			? x.entries.length >= n
			: x.entries.length <= n;
	}
	// The values of the keys a schema applies to, each read as `accepts` reads it.
	const all = (pairs: [Value, Value][]): boolean | undefined => {
		let out: boolean | undefined = true;
		for (const [ps, v] of pairs) {
			const a = ps instanceof JsonObject ? accepts(cx, ps, v) : ps !== false;
			if (a === false) return false;
			if (a === undefined) out = undefined;
		}
		return out;
	};
	const properties = get(s, "properties");
	const patterns = get(s, "patternProperties");
	const res =
		patterns instanceof JsonObject
			? patterns.entries.map(([p, ps]) => [regex(p), ps] as const)
			: [];
	if (k === "properties" && properties instanceof JsonObject)
		return all(
			properties.entries.flatMap(([key, ps]): [Value, Value][] => {
				const v = x.get(key);
				return v === undefined ? [] : [[ps, v]];
			}),
		);
	if (k === "patternProperties" || k === "additionalProperties") {
		if (res.some(([re]) => re === null)) return undefined;
		const matched = (key: string) =>
			res.filter(([re]) => (re as RegExp).test(key));
		if (k === "patternProperties")
			return all(
				x.entries.flatMap(([key, v]) =>
					matched(key).map(([, ps]): [Value, Value] => [ps, v]),
				),
			);
		return all(
			x.entries
				.filter(
					([key]) =>
						get(properties, key) === undefined && matched(key).length === 0,
				)
				.map(([, v]): [Value, Value] => [y, v]),
		);
	}
	return undefined;
}

/**
 * Whether one array keyword of a schema admits an array: the item counts; undefined for
 * any other.
 */
function arrayAccepts(
	s: JsonObject,
	k: string,
	x: Value[],
): boolean | undefined {
	if (k !== "minItems" && k !== "maxItems") return undefined;
	const n = count(s, k);
	if (n === undefined) return true;
	return k === "minItems" ? x.length >= n : x.length <= n;
}

/**
 * The values an `enum` lists, by `valueIdentity`. Remembered: `accepts` reads one for each
 * value another schema lists (see `shared`).
 */
function listedValues(e: Value[]): Set<string> {
	let keys = enums.get(e);
	if (keys === undefined) {
		keys = new Set(e.map((x) => valueIdentity(literal(x))));
		enums.set(e, keys);
	}
	return keys;
}

const enums = new WeakMap<Value[], Set<string>>();

/** Whether a JSON value is of a kind `type` names. */
function isOfKind(x: Value, kind: string): boolean {
	return (
		jsonKind(x) === kind ||
		(kind === "integer" && x instanceof JsonNumber && isWholeText(x.text))
	);
}

/** Whether two JSON values are equal, numbers by value. */
export function sameValue(a: Value, b: Value): boolean {
	return equalValues(literal(a), literal(b));
}
