// Kinds: which kinds of JSON value a schema is, and the values of a kind its keywords say.
//
// `type` names the kinds; without it, object and array keywords make a schema those kinds,
// with strings and numbers for their keywords among them (`keywordKinds`), and `const` /
// `enum` say the kinds of the values they list; where only some members of a `oneOf` or
// `anyOf` name kinds, the value may be of those too (`kindsSaid`). A member without `type`
// whose keywords make it some kinds constrains only values of those kinds
// (`typelessKinds`); how values of the other kinds pass it is in passing.ts.

import { get, JsonObject, jsonKind, type Value } from "../input/json.ts";
import {
	assertions,
	branches,
	making,
	members,
	onlyOf,
	SAYING,
	TYPING,
	unevaluated,
} from "../input/vocab.ts";
import { valueType } from "../pattern/template.ts";
import { union } from "../ty/algebra.ts";
import { lit, NEVER, STRING, type Ty, type ValueKind } from "../ty/ty.ts";
import { isValueKind, KIND_TY, meets } from "../ty/value-kinds.ts";
import type { Ctx, Reader } from "./ctx.ts";
import { count, numeric } from "./number.ts";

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

/** Whether 3.0's `nullable: true` adds `null` to all a schema says, as `looseNullable` reads it (see `parts`). */
export const looseNull = (cx: Reader, s: JsonObject): boolean =>
	cx.options.looseNullable &&
	!cx.version.refSiblings &&
	s.get("nullable") === true;

/** The kinds the schema and the schemas around it can be: those their `type`s all name; any where none has one. */
export function contextKinds(cx: Ctx, v: JsonObject): string[] {
	const named: string[][] = [];
	for (const s of [v, ...cx.around]) {
		const kinds = typeKinds(cx, s);
		if (kinds !== undefined) named.push(kinds);
	}
	return meetKinds(named) ?? ALL_KINDS;
}

/**
 * The kinds a value that a schema without `type` says is a string may be of: those the
 * schemas that apply to it, it among them, allow (`kindsSaid`), or else strings and those
 * some of them say. The other members of a `oneOf` or `anyOf` it is in, `group` or one of
 * these schemas', are of other values.
 */
export function kindsBeside(
	cx: Reader,
	applying: readonly Value[],
	group?: Value,
): string[] {
	const on = new Set(applying);
	const within = applying
		.flatMap((s) => [get(s, "oneOf"), get(s, "anyOf")])
		.filter((g) => Array.isArray(g) && g.some((m) => on.has(m)));
	const but = [...new Set([group, ...within])].filter((g) => g !== undefined);
	const said = together(applying.map((s) => kindsSaidOnce(cx, s, but)));
	return [
		...(said.only ??
			new Set(["string", ...said.some, ...said.made, ...said.asked])),
	];
}

/** What `kindsSaidOnce` read, by what each schema is and what is left aside of it. */
const saidKnown = new WeakMap<Reader["refs"], Map<string, Said>>();

/**
 * `kindsSaid`, read once for a schema: one that applies to a value is asked for every
 * schema without `type` that applies with it, and for every value listed beside these.
 */
function kindsSaidOnce(cx: Reader, value: Value, but: readonly Value[]): Said {
	const known = saidKnown.get(cx.refs) ?? new Map<string, Said>();
	saidKnown.set(cx.refs, known);
	const key = [
		cx.refs.readingOf({ value, base: cx.refs.base }),
		...but.map((g) => cx.refs.numberOf(g)),
	].join(" ");
	const said = known.get(key) ?? kindsSaid(cx, value, but);
	known.set(key, said);
	return said;
}

/** The kinds every list allows, `integer` within `number`; undefined for no list. */
function meetKinds(
	lists: readonly (readonly string[])[],
): string[] | undefined {
	return lists.length === 0
		? undefined
		: ALL_KINDS.filter((k) => lists.every((kinds) => allows(kinds, k)));
}

/** Whether a list of kinds allows every value of one, `integer` within `number`. */
const allows = (kinds: readonly string[], kind: string): boolean =>
	kinds.includes(kind) || (kind === "integer" && kinds.includes("number"));

/** What a schema and the schemas it applies to the same value say of its kinds (`kindsSaid`). */
interface Said {
	/** Those their `type`s, `const` and `enum` allow; undefined where these allow any. */
	readonly only: readonly string[] | undefined;
	/** Those some members of a `oneOf` / `anyOf` name where others name none. */
	readonly some: readonly string[];
	/** Those of `some` but where another member of the `oneOf` admits every value one names, so that each is in none, or a schema they apply admits none. */
	readonly left: readonly string[];
	/** Those their object and array keywords make it (`ownKinds`). */
	readonly made: readonly string[];
	/** Those the types of their `if` / `then` / `else` are of (`typedKinds`). */
	readonly asked: readonly string[];
	/** Those they admit every value of, as they ask nothing of it. */
	readonly whole: readonly string[];
	/** Those they admit no value of, as far as these say. */
	readonly none: readonly string[];
}

/** What `true` says, and anything else read as a schema that admits every value. */
const NOTHING: Said = {
	only: undefined,
	some: [],
	left: [],
	made: [],
	asked: [],
	whole: ALL_KINDS,
	none: [],
};

/** What a `type` of these kinds says; `false` is as one of none. */
const typeSays = (only: readonly string[]): Said => ({
	...NOTHING,
	only,
	whole: ALL_KINDS.filter((k) => allows(only, k)),
	none: ALL_KINDS.filter(
		(k) => !only.some((o) => meets(o as ValueKind, k as ValueKind)),
	),
});

/**
 * What is said of the kinds of a schema's value at any depth: by the schema, by its `$ref`
 * and `$dynamicRef` targets and `allOf` members, which apply with it (`together`), and by
 * its `oneOf` and `anyOf` members, of which one does (`either`). Each of `but`, schemas it
 * applies or a whole `oneOf` or `anyOf`, says only which kinds it admits none of, those it
 * names aside: their values pass its other members, for `apart` to leave them out. A schema
 * reached again inside itself says nothing there.
 */
export function kindsSaid(
	cx: Reader,
	v: Value,
	but: readonly (Value | undefined)[] = [],
): Said {
	const known = new Map<string, Said>();
	const saidOf = (s: Value, said: Said): Said =>
		but.includes(s)
			? { ...NOTHING, none: said.none.filter((k) => !said.some.includes(k)) }
			: said;
	const read = (s: Value): Said => {
		if (s === false) return typeSays([]);
		if (!(s instanceof JsonObject)) return NOTHING;
		const said = cx.refs.inOwnResource(s, () => together(parts(s)));
		return saidOf(
			s,
			looseNull(cx, s) ? either([said, typeSays(["null"])]) : said,
		);
	};
	const parts = (s: JsonObject): Said[] => {
		const out = [
			...cx.refs.knownTargets(s, known, NOTHING, (t) => read(t.value)),
		];
		// In 3.0 the keywords next to $ref are ignored.
		if (!cx.version.readsSiblings(s)) return out;
		const types = typeKinds(cx, s);
		if (types !== undefined) out.push(typeSays(types));
		const values = valueKinds(s);
		if (values !== undefined)
			out.push({
				...typeSays(values),
				// The one kind of a single value.
				whole: values.filter((k) => k === "null"),
			});
		out.push(
			{ ...NOTHING, made: ownKinds(s), whole: unasked(s) },
			...members(s, ["allOf"]).map(read),
		);
		for (const key of ["oneOf", "anyOf"]) {
			const group = s.get(key);
			if (Array.isArray(group))
				out.push(saidOf(group, either(group.map(read), key === "oneOf")));
		}
		for (const b of branches(s)) {
			const said = read(b);
			out.push({
				...NOTHING,
				asked: [...typedKinds(said), ...said.asked],
				// Every value is as then or else says, whatever the if.
				whole: b === s.get("if") ? ALL_KINDS : said.whole,
			});
		}
		const n = s.get("not");
		if (n !== undefined) {
			const { whole, none } = read(n);
			out.push({ ...NOTHING, whole: none, none: whole });
		}
		return out;
	};
	return read(v);
}

/** What schemas that apply together say, each kind once: they allow the kinds each allows. */
function together(each: readonly Said[]): Said {
	const limits = each.flatMap((s) => (s.only === undefined ? [] : [s.only]));
	const any = (of: (s: Said) => readonly string[]) => [
		...new Set(each.flatMap(of)),
	];
	const none = any((s) => s.none);
	return {
		only: meetKinds(limits),
		some: any((s) => s.some),
		left: any((s) => s.left).filter((k) => !none.includes(k)),
		made: any((s) => s.made),
		asked: any((s) => s.asked),
		whole: ALL_KINDS.filter((k) => each.every((s) => s.whole.includes(k))),
		none,
	};
}

/** How many of the lists a kind is in. */
function timesIn(
	lists: readonly (readonly string[])[],
): (kind: string) => number {
	const times = new Map(
		ALL_KINDS.map((k) => [k, lists.filter((l) => l.includes(k)).length]),
	);
	return (k) => times.get(k) as number;
}

/**
 * What the members of an `anyOf`, or a `oneOf` (`one`), say: they allow the kinds they name
 * together where each names some; otherwise any, those some name among them. A value two
 * members of a `oneOf` admit is in neither: one that names a kind has none of it left
 * where another admits every value of it, and the `oneOf` admits every value of a kind
 * where one member does and the others admit none, and none where two do.
 */
function either(each: readonly Said[], one = false): Said {
	const named = [...new Set(each.flatMap((s) => s.only ?? s.some))];
	const wholes = timesIn(each.map((s) => s.whole));
	const nones = timesIn(each.map((s) => s.none));
	const whole = ALL_KINDS.filter((k) =>
		one ? wholes(k) === 1 && nones(k) === each.length - 1 : wholes(k) > 0,
	);
	const none = ALL_KINDS.filter(
		(k) => nones(k) === each.length || (one && wholes(k) > 1),
	);
	if (each.every((s) => s.only !== undefined))
		return { ...NOTHING, only: named, whole, none };
	const left = each.flatMap((s) =>
		(s.only ?? s.left).filter(
			(k) => !one || wholes(k) === (s.whole.includes(k) ? 1 : 0),
		),
	);
	return {
		...together(each.filter((s) => s.only === undefined)),
		some: named,
		left: [...new Set(left)],
		whole,
		none,
	};
}

/**
 * The kinds the type of a schema of which this is said is of: those it names, or else those
 * its keywords make it and those some members name.
 */
const typedKinds = ({ only, some, made }: Said): readonly string[] =>
	only ?? [...new Set([...made, ...some])];

/**
 * The kinds the object and array keywords of a schema and of the schemas it applies make
 * it, where these do not name the kinds of all its values: values of the other kinds pass
 * it as its keywords for them say (passing.ts). Where its `if`, `then` or `else` are of
 * objects or arrays and its other keywords are not, its own type is of every kind its
 * keywords are of, if they are of several (`keywordsOf`): then those kinds.
 */
export function typelessKinds(cx: Reader, m: Value): string[] {
	const said = kindsSaid(cx, m);
	if (said.only !== undefined || !(m instanceof JsonObject)) return [];
	return kindsUnnamed(said).length === 0 && keywordKinds(cx, m, true).length > 1
		? kindsOf(cx, m)
		: [...said.made];
}

function kindsUnnamed({ only, made, asked }: Said): string[] {
	const passes =
		only === undefined &&
		["object", "array"].every((k) => made.includes(k) || !asked.includes(k));
	return passes ? [...made] : [];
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

/** The kinds none of a schema's keywords for the values of one kind are for. */
const unasked = (s: JsonObject): string[] =>
	ALL_KINDS.filter((k) => !has(s, ASKING[k] ?? []));

/** The keywords for the values of one kind, which values of the others pass. */
const ASKING: Readonly<Record<string, readonly string[]>> = {
	string: onlyOf("string"),
	number: onlyOf("number"),
	integer: onlyOf("number"),
	array: onlyOf("array"),
	object: onlyOf("object"),
};

/** The keywords that make a member without `type` an object or an array only (see `ownKinds`). */
const OBJECT_MEMBER = making("object", "member");
const ARRAY_MEMBER = making("array", "member");

/**
 * The values of the kinds a member's own type is of (`typedKinds`) but objects, which alone
 * have keys, and of the kinds `own` leaves it.
 */
export const notObjects = (
	cx: Reader,
	m: Value,
	own: (kind: string) => boolean = () => true,
): Ty =>
	union(
		typedKinds(kindsSaid(cx, m))
			.filter((k) => k !== "object" && own(k))
			.map((k) => KIND_TY[k as ValueKind]),
	);

/**
 * Whether the `i`th member of a `oneOf` may admit a value of a kind alone, by what `each`
 * says of its kinds: not where another admits every one, as a value two members admit is in
 * neither.
 */
export const alone = (
	each: readonly Said[],
	i: number,
	kind: string,
): boolean => !each.some((s, j) => j !== i && s.whole.includes(kind));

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
 * The kinds a schema is of, whose values the parts of it that constrain some kinds only let
 * pass: those its `type` names; without it, those the schemas it applies allow; or else
 * those its keywords are of, with the schemas its references reach (`keywordKinds`), and
 * those some members name (`kindsSaid`), but for those a part of it admits none of and
 * those only its part `but` names: that one says their values.
 */
export function kindsOf(cx: Reader, v: JsonObject, but?: Value): string[] {
	const types = typeKinds(cx, v);
	if (types !== undefined) return types;
	const { only, left } = kindsSaid(cx, v, [but]);
	return [...(only ?? new Set([...keywordKinds(cx, v, true), ...left]))];
}

/** The values `const` or `enum` lists; undefined without them. */
export function valuesListed(v: JsonObject): Value[] | undefined {
	const c = v.get("const");
	const values = c === undefined ? v.get("enum") : [c];
	return Array.isArray(values) ? values : undefined;
}

/** The kinds of the values `const` or `enum` lists, which say the kinds as `type` does; undefined without them. */
export function valueKinds(v: JsonObject): string[] | undefined {
	const values = valuesListed(v);
	return values && [...new Set(values.map(jsonKind))];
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
 * The kinds a schema without `type` whose keywords say some is of (`own`): those it, the
 * schemas it applies and those around it allow, or else those its keywords are of and those
 * some members name; undefined where its keywords say one kind, as `own` reads them then.
 */
export function keywordsOf(cx: Ctx, v: JsonObject): string[] | undefined {
	const said = kindsSaid(cx, v);
	const keyed = keywordKinds(cx, v, true);
	// The schemas around a member that names no kind let its values of other kinds pass.
	const passes =
		cx.around.length > 0 &&
		said.some.length === 0 &&
		kindsUnnamed(said).length > 0;
	const around = passes
		? []
		: cx.around.flatMap((s) => [typeKinds(cx, s), valueKinds(s)]);
	const only = meetKinds(
		[said.only, ...around].filter((kinds) => kinds !== undefined),
	);
	if (only !== undefined)
		return [
			...keyed.filter((k) => only.includes(k)),
			...only.filter((k) => !keyed.includes(k)),
		];
	const context = contextKinds(cx, v);
	const several = keyed.filter(
		(k) => k === "object" || k === "array" || (!passes && context.includes(k)),
	);
	return several.length > 1
		? [...new Set([...several, ...said.left])]
		: undefined;
}

/** Keywords that only apply to arrays and that the type reads; their presence implies `type: array`. */
export function hasArrayKeywords(v: JsonObject): boolean {
	return has(v, ARRAY_TYPE) || unevaluated(v, "unevaluatedItems") !== undefined;
}

/** The keywords that make a schema without `type` an object or an array, as `type` would. */
const OBJECT_TYPE = making("object", "type");
const ARRAY_TYPE = making("array", "type");
