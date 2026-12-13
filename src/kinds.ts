// Kinds: which kinds of JSON value a schema is, and the values of a kind its keywords say.
//
// `type` names the kinds; without it, object and array keywords make a schema those kinds,
// with strings and numbers for their keywords among them (`keywordKinds`), and `const` /
// `enum` say the kinds of the values they list. A member without `type` whose keywords make
// it some kinds constrains only values of those kinds (`typelessKinds`); how values of the
// other kinds pass it is in passing.ts.

import type { Ctx, Reader } from "./ctx.ts";
import { JsonObject, jsonKind, type Value } from "./json.ts";
import { count, numeric } from "./number.ts";
import { valueType } from "./template.ts";
import { lit, NEVER, STRING, type Ty } from "./ty.ts";
import { unevaluated } from "./unevaluated.ts";
import { isValueKind, KIND_TY, type ValueKind } from "./value-kinds.ts";
import {
	assertions,
	branches,
	making,
	members,
	SAYING,
	TYPING,
} from "./vocab.ts";

/** The kinds of JSON value, `integer` among the numbers, in the order types are written. */
const ALL_KINDS = [
	"string",
	"number",
	"integer",
	"boolean",
	"null",
	"array",
	"object",
];

/**
 * A string: `""` where its lengths admit only it (`maxLength: 0`), none where they admit
 * none, and the template literal types of its `pattern` where they say its strings.
 */
export function text(v: JsonObject): Ty {
	const max = count(v, "maxLength");
	if (max !== undefined && (count(v, "minLength") ?? 0) > max) return NEVER;
	if (max === 0) return lit('""');
	const pattern = v.str("pattern");
	return (pattern === undefined ? undefined : valueType(pattern)) ?? STRING;
}

/**
 * The values of a kind as a schema's keywords for it say: its lengths and `pattern` for
 * strings, its bounds for numbers; any value of the kind for the others.
 */
export function ofKind(cx: Reader, s: JsonObject, kind: string): Ty {
	if (kind === "string") return text(s);
	if (kind === "number" || kind === "integer")
		return numeric(cx, s, kind === "integer");
	return KIND_TY[kind as ValueKind];
}

/**
 * The kinds `type` names, and null where 3.0's `nullable: true` adds it; every kind where
 * it names one JSON Schema does not have; undefined without `type`, or next to a 3.0
 * `$ref`, which ignores it.
 */
export function typeKinds(cx: Reader, v: JsonObject): string[] | undefined {
	if (!cx.version.readsSiblings(v)) return undefined;
	const t = v.get("type");
	const kinds =
		typeof t === "string"
			? [t]
			: Array.isArray(t)
				? t.filter((k): k is string => typeof k === "string")
				: undefined;
	if (kinds === undefined) return undefined;
	// A name JSON Schema does not have admits every value (see `typed`).
	if (!kinds.every(isValueKind)) return ALL_KINDS;
	return !cx.version.refSiblings && v.get("nullable") === true
		? [...kinds, "null"]
		: kinds;
}

/** The kinds the schema and the schemas around it can be: those their `type`s all name; any where none has one. */
export function contextKinds(cx: Ctx, v: JsonObject): string[] {
	const named: string[][] = [];
	for (const s of [v, ...cx.around]) {
		const kinds = typeKinds(cx, s);
		if (kinds !== undefined) named.push(kinds);
	}
	return meetKinds(named) ?? ALL_KINDS;
}

/** The kinds every list allows, `integer` within `number`; undefined for no list. */
function meetKinds(lists: string[][]): string[] | undefined {
	return lists.length === 0
		? undefined
		: ALL_KINDS.filter((k) =>
				lists.every(
					(n) => n.includes(k) || (k === "integer" && n.includes("number")),
				),
			);
}

/**
 * The kinds a schema without `type` constrains where its keywords and those of the schemas
 * it applies (`$ref` target, `allOf` / `oneOf` / `anyOf` members, `if` / `then` / `else`)
 * make it those kinds (`ownKinds`), and none of them has `type`, `const` or `enum`; none
 * for any other.
 */
export function typelessKinds(cx: Reader, m: Value): string[] {
	const kinds = madeKinds(cx, m);
	return kinds !== undefined && kinds.all.size === kinds.made.size
		? [...kinds.made]
		: [];
}

/**
 * The kinds a schema's keywords and those of the schemas it applies make it (`made`: its
 * own, its `$ref` and `$dynamicRef` targets' and its members'), and those its `if` /
 * `then` / `else` add (`all`), which let the other kinds pass in its own type already;
 * undefined where one of them says more, or a reference reaches nothing (`typelessKinds`). `true`, and anything
 * else read as a schema that admits every value, makes no kind; nor does `false`, which
 * admits none (`passed`).
 */
function madeKinds(
	cx: Reader,
	m: Value,
	seen: ReadonlySet<string> = new Set(),
): { made: Set<string>; all: Set<string> } | undefined {
	if (m instanceof JsonObject && cx.version.readsSiblings(m) && has(m, SAYING))
		return undefined;
	const kinds = { made: new Set<string>(), all: new Set<string>() };
	if (!(m instanceof JsonObject)) return kinds;
	return cx.refs.inOwnResource(m, () => ownMadeKinds(cx, m, seen, kinds));
}

function ownMadeKinds(
	cx: Reader,
	m: JsonObject,
	seen: ReadonlySet<string>,
	kinds: { made: Set<string>; all: Set<string> },
): { made: Set<string>; all: Set<string> } | undefined {
	const add = (n: Value, made: boolean, s = seen): boolean => {
		const inner = madeKinds(cx, n, s);
		for (const k of inner?.all ?? []) kinds.all.add(k);
		if (made) for (const k of inner?.made ?? []) kinds.made.add(k);
		return inner !== undefined;
	};
	const refs =
		(m.get("$ref") === undefined ? 0 : 1) +
		(m.get("$dynamicRef") === undefined ? 0 : 1);
	// Each reference must reach its target; one seen on the way adds nothing.
	const read = cx.refs.pathTargets(
		m,
		seen,
		(t, path) => add(t.value, true, path),
		true,
	);
	if (read.length !== refs || !read.every(Boolean)) return undefined;
	// In 3.0 the keywords next to $ref are ignored.
	if (!cx.version.readsSiblings(m)) return kinds;
	for (const k of ownKinds(m)) {
		kinds.made.add(k);
		kinds.all.add(k);
	}
	return members(m).every((n) => add(n, true)) &&
		branches(m).every((n) => add(n, false))
		? kinds
		: undefined;
}

/**
 * The kinds a schema's keywords make it: object for `dependentRequired`,
 * `dependentSchemas`, `propertyNames` and those that make a value one; array for
 * `contains` and those that make a value one.
 */
function ownKinds(m: JsonObject): string[] {
	const kinds: string[] = [];
	if (hasObjectKeywords(m) || has(m, OBJECT_MEMBER)) kinds.push("object");
	if (hasArrayKeywords(m) || has(m, ARRAY_MEMBER)) kinds.push("array");
	return kinds;
}

/** Whether a schema has one of these keywords. */
const has = (s: JsonObject, keys: readonly string[]): boolean =>
	keys.some((k) => s.get(k) !== undefined);

/** The keywords that make a member without `type` an object or an array only (see `ownKinds`). */
const OBJECT_MEMBER = making("object", "member");
const ARRAY_MEMBER = making("array", "member");

/** The kinds a member constrains: those its `type` names, or else `typelessKinds`. */
export function kindsOfMember(cx: Reader, m: JsonObject): string[] {
	return typeKinds(cx, m) ?? typelessKinds(cx, m);
}

/** The keywords on strings and on numbers. */
const STRING_KEYWORDS = assertions("string");
const NUMBER_KEYWORDS = assertions("number");

/**
 * The kinds the keywords of a schema without `type` say it is, read with those of the
 * schemas it applies without `type`, `$ref`, `$dynamicRef`, `const` or `enum` (`allOf` /
 * `oneOf` / `anyOf` members, `if` / `then` / `else`, at any depth), which ask the same
 * value: where they make it an object or an array (`ownKinds`), those kinds, and strings
 * and numbers for their keywords among them. None otherwise: string and number keywords
 * alone say nothing of the kind. With `targets`, the schemas it applies through `$ref` and
 * `$dynamicRef` are read too, as those without are: the targets of its own and of those
 * schemas, and members that have references, where they have no `type`, `const` or `enum`
 * (one next to a 3.0 `$ref` is ignored).
 */
export function keywordKinds(
	cx: Reader,
	v: JsonObject,
	targets = false,
): string[] {
	const kinds = new Set<string>();
	const seen = new Set<string>();
	const typeless = (m: Value): m is JsonObject =>
		m instanceof JsonObject &&
		(targets
			? !cx.version.readsSiblings(m) || !has(m, SAYING)
			: !has(m, TYPING));
	const read = (s: JsonObject) => {
		if (targets)
			// One with type, const or enum says no more: it is not read, wherever it is reached.
			cx.refs.eachTarget(s, seen, (t) => {
				if (typeless(t.value)) read(t.value);
			});
		// In 3.0 the keywords next to $ref are ignored.
		if (!cx.version.readsSiblings(s)) return;
		for (const k of ownKinds(s)) kinds.add(k);
		if (has(s, STRING_KEYWORDS)) kinds.add("string");
		if (has(s, NUMBER_KEYWORDS)) kinds.add("number").add("integer");
		for (const m of members(s)) if (typeless(m)) read(m);
		for (const b of branches(s)) if (typeless(b)) read(b);
	};
	read(v);
	return kinds.has("object") || kinds.has("array") ? [...kinds] : [];
}

/**
 * The kinds the `type`s and `const` / `enum` of the schema (without `type`) and of the
 * schemas it applies allow, at any depth: its own `const` / `enum`, those of its `$ref` and
 * `$dynamicRef` targets and of each `allOf` member, and of every `oneOf` / `anyOf` member
 * together (none where one says none); with `around`, those of the schemas it is a member
 * of too. undefined where none of them says any.
 */
export function saidKinds(
	cx: Ctx,
	v: JsonObject,
	around: boolean,
): string[] | undefined {
	// What a schema's `type`s and `const` / `enum` say, and its targets' and members'.
	const says = (s: Value, seen: ReadonlySet<string>): string[] | undefined => {
		if (!(s instanceof JsonObject)) return undefined;
		return cx.refs.inOwnResource(s, () => saysHere(s, seen));
	};
	const saysHere = (
		s: JsonObject,
		seen: ReadonlySet<string>,
	): string[] | undefined => {
		const named: string[][] = [];
		const add = (k: string[] | undefined) => {
			if (k !== undefined) named.push(k);
		};
		// The target is the same value; in 3.0 the keywords next to $ref are ignored.
		for (const k of cx.refs.pathTargets(s, seen, (t, path) =>
			says(t.value, path),
		))
			add(k);
		if (!cx.version.readsSiblings(s)) return meetKinds(named);
		add(typeKinds(cx, s));
		add(valueKinds(s));
		const allOf = s.get("allOf");
		for (const m of Array.isArray(allOf) ? allOf : []) add(says(m, seen));
		for (const key of ["oneOf", "anyOf"]) {
			const members = s.get(key);
			if (!Array.isArray(members)) continue;
			const each = members.map((m) => says(m, seen));
			if (each.every((k) => k !== undefined)) add([...new Set(each.flat())]);
		}
		return meetKinds(named);
	};
	const named: string[][] = [];
	const own = says(v, new Set());
	if (own !== undefined) named.push(own);
	if (around)
		for (const s of cx.around)
			for (const t of [typeKinds(cx, s), valueKinds(s)])
				if (t !== undefined) named.push(t);
	return meetKinds(named);
}

/** The kinds of the values `const` or `enum` lists, which say the kinds as `type` does; undefined without them. */
export function valueKinds(v: JsonObject): string[] | undefined {
	const c = v.get("const");
	const values = c === undefined ? v.get("enum") : [c];
	if (!Array.isArray(values)) return undefined;
	return [...new Set(values.map(jsonKind))];
}

/** Keywords that only apply to objects; their presence implies `type: object`. */
export function hasObjectKeywords(v: JsonObject): boolean {
	return (
		has(v, OBJECT_TYPE) ||
		unevaluated(v, "unevaluatedProperties") !== undefined ||
		// maxProperties 0 says what keys an object has (none); other counts admit every object.
		count(v, "maxProperties") === 0
	);
}

/**
 * The kinds a schema without `type` is of, its keywords being of the kinds `keyed`
 * (`own`); undefined where its keywords say one kind, as `own` reads them then.
 */
export function keywordsOf(
	cx: Ctx,
	v: JsonObject,
	keyed: string[],
): string[] | undefined {
	const passes = cx.around.length > 0 && typelessKinds(cx, v).length > 0;
	const said = saidKinds(cx, v, !passes);
	if (said !== undefined)
		return [
			...keyed.filter((k) => said.includes(k)),
			...said.filter((k) => !keyed.includes(k)),
		];
	const context = contextKinds(cx, v);
	const several = keyed.filter(
		(k) => k === "object" || k === "array" || (!passes && context.includes(k)),
	);
	return several.length > 1 ? several : undefined;
}

/** Keywords that only apply to arrays and that the type reads; their presence implies `type: array`. */
export function hasArrayKeywords(v: JsonObject): boolean {
	return has(v, ARRAY_TYPE) || unevaluated(v, "unevaluatedItems") !== undefined;
}

/** The keywords that make a schema without `type` an object or an array, as `type` would. */
const OBJECT_TYPE = making("object", "type");
const ARRAY_TYPE = making("array", "type");
