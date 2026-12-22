// Kinds: which kinds of JSON value a schema is, and the values of a kind its keywords say.
//
// `type` names the kinds; without it, object and array keywords make a schema those kinds,
// with strings and numbers for their keywords among them (`keywordKinds`), and `const` /
// `enum` say the kinds of the values they list; where only some members of a `oneOf` or
// `anyOf` name kinds, the value may be of those too (`kindsSaid`). A member without `type`
// whose keywords make it some kinds constrains only values of those kinds
// (`typelessKinds`); how values of the other kinds pass it is in passing.ts.

import type { Located } from "../input/documents.ts";
import { JsonObject, jsonKind, type Value } from "../input/json.ts";
import {
	assertions,
	branches,
	making,
	members,
	SAYING,
	TYPING,
	unevaluated,
} from "../input/vocab.ts";
import { valueType } from "../pattern/template.ts";
import { lit, NEVER, STRING, type Ty, type ValueKind } from "../ty/ty.ts";
import { isValueKind, KIND_TY } from "../ty/value-kinds.ts";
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
function meetKinds(
	lists: readonly (readonly string[])[],
): string[] | undefined {
	return lists.length === 0
		? undefined
		: ALL_KINDS.filter((k) =>
				lists.every(
					(n) => n.includes(k) || (k === "integer" && n.includes("number")),
				),
			);
}

/** What a schema and the schemas it applies to the same value say of its kinds (`kindsSaid`). */
interface Said {
	/** Those their `type`s, `const` and `enum` allow; undefined where these allow any. */
	readonly only: readonly string[] | undefined;
	/** Those some members of a `oneOf` / `anyOf` name where others name none. */
	readonly some: readonly string[];
	/** Those their object and array keywords make it (`ownKinds`). */
	readonly made: readonly string[];
	/**
	 * Those the keywords of their `if` / `then` / `else` make it, which let the other kinds
	 * pass in the schema's own type already; undefined where one of these names a kind.
	 */
	readonly asked: readonly string[] | undefined;
}

/** What `true` says, and anything else read as a schema that admits every value; and `false`, which admits none (`passed`). */
const NOTHING: Said = { only: undefined, some: [], made: [], asked: [] };
/** What a schema reached again inside itself says there. */
const AGAIN: Said = { ...NOTHING };

/**
 * What is said of the kinds of a schema's value at any depth: by the schema, by its `$ref`
 * and `$dynamicRef` targets and `allOf` members, which apply with it (`together`), and by
 * its `oneOf` and `anyOf` members, of which one does (`either`). `but`, one of the schemas
 * it applies or its whole `oneOf` or `anyOf`, is not read.
 *
 * Each schema is read once, however many references reach it; what is read after a cycle
 * was `cut` is not kept, as it may say less for that.
 */
export function kindsSaid(cx: Reader, v: Value, but?: Value): Said {
	const known = new Map<string, Said>();
	let cut = false;
	const read = (s: Value, path: ReadonlySet<string>): Said =>
		s instanceof JsonObject && s !== but
			? cx.refs.inOwnResource(s, () => together(parts(s, path)))
			: NOTHING;
	const target = (t: Located, path: ReadonlySet<string>): Said => {
		const reading = cx.refs.readingOf(t);
		const said = known.get(reading) ?? read(t.value, path);
		if (!cut) known.set(reading, said);
		return said;
	};
	const parts = (s: JsonObject, path: ReadonlySet<string>): Said[] => {
		const out = [...cx.refs.pathTargets(s, path, target, AGAIN)];
		if (out.includes(AGAIN)) cut = true;
		// In 3.0 the keywords next to $ref are ignored.
		if (!cx.version.readsSiblings(s)) return out;
		out.push(
			{ ...NOTHING, only: typeKinds(cx, s) },
			{ ...NOTHING, only: valueKinds(s) },
			{ ...NOTHING, made: ownKinds(s) },
			...members(s, ["allOf"]).map((m) => read(m, path)),
		);
		for (const key of ["oneOf", "anyOf"]) {
			const group = s.get(key);
			if (Array.isArray(group) && group !== but)
				out.push(either(group.map((m) => read(m, path))));
		}
		for (const b of branches(s)) {
			const { only, some, made, asked } = read(b, path);
			const names = only !== undefined || some.length > 0;
			out.push({
				...NOTHING,
				asked: names || asked === undefined ? undefined : [...made, ...asked],
			});
		}
		return out;
	};
	return read(v, new Set());
}

/** What schemas that apply together say, each kind once: they allow the kinds each allows. */
function together(each: readonly Said[]): Said {
	const limits = each.flatMap((s) => (s.only === undefined ? [] : [s.only]));
	const any = (of: (s: Said) => readonly string[]) => [
		...new Set(each.flatMap(of)),
	];
	return {
		only: meetKinds(limits),
		some: any((s) => s.some),
		made: any((s) => s.made),
		asked: each.some((s) => s.asked === undefined)
			? undefined
			: any((s) => s.asked as readonly string[]),
	};
}

/**
 * What the members of a `oneOf` or `anyOf` say: they allow the kinds they name together
 * where each names some; otherwise any, those some name among them.
 */
function either(each: readonly Said[]): Said {
	const named = each.flatMap((s) => s.only ?? []);
	return each.every((s) => s.only !== undefined)
		? { ...NOTHING, only: named }
		: together([
				{ ...NOTHING, some: named },
				...each.filter((s) => s.only === undefined),
			]);
}

/**
 * The kinds the object and array keywords of a schema and of the schemas it applies make
 * it, where these do not name the kinds of all its values: values of the other kinds pass
 * it as its keywords for them say (passing.ts). None where an `if`, `then` or `else` names
 * a kind or makes the value one of another.
 */
export const typelessKinds = (cx: Reader, m: Value): string[] =>
	alwaysNamed(cx, m) ? [] : kindsUnnamed(kindsSaid(cx, m));

/**
 * Whether a schema names the kinds of all its values, or one its references reach, an
 * `allOf` member or every member of a `oneOf` or `anyOf` does: what most say, told without
 * reading all they apply (`kindsSaid`). `known` are the answers by schema, false for one
 * reached again inside itself.
 */
function alwaysNamed(
	cx: Reader,
	m: Value,
	known: Map<string, boolean> = new Map(),
): boolean {
	if (!(m instanceof JsonObject)) return false;
	const named = (n: Value) => alwaysNamed(cx, n, known);
	const target = (t: Located): boolean => {
		const reading = cx.refs.readingOf(t);
		const asked = known.get(reading);
		if (asked !== undefined) return asked;
		known.set(reading, false);
		const answer = named(t.value);
		known.set(reading, answer);
		return answer;
	};
	return cx.refs.inOwnResource(
		m,
		() =>
			(cx.version.readsSiblings(m) &&
				(namesKinds(m) ||
					members(m, ["allOf"]).some(named) ||
					["oneOf", "anyOf"].some((key) => {
						const group = m.get(key);
						return Array.isArray(group) && group.every(named);
					}))) ||
			cx.refs.eachTarget(m, new Set(), target).includes(true),
	);
}

function kindsUnnamed({ only, made, asked }: Said): string[] {
	const passes =
		only === undefined && asked?.every((k) => made.includes(k)) === true;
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

/** Whether a schema names its kinds itself, by `type`, `const` or `enum`. */
export const namesKinds = (s: JsonObject): boolean => has(s, SAYING);

/** The keywords that make a member without `type` an object or an array only (see `ownKinds`). */
const OBJECT_MEMBER = making("object", "member");
const ARRAY_MEMBER = making("array", "member");

/**
 * The kinds a member's own type is of: those it names, or else those its keywords make it
 * and those some of its members name (`kindsSaid`).
 */
export function kindsOfMember(cx: Reader, m: JsonObject): string[] {
	const { only, some, made } = kindsSaid(cx, m);
	return [...(only ?? new Set([...made, ...some]))];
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
			? !cx.version.readsSiblings(m) || !namesKinds(m)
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
 * those some members name (`kindsSaid`), but for those only its part `but` names: that one
 * says their values.
 */
export function kindsOf(cx: Reader, v: JsonObject, but?: Value): string[] {
	const types = typeKinds(cx, v);
	if (types !== undefined) return types;
	const { only, some } = kindsSaid(cx, v, but);
	return [...(only ?? new Set([...keywordKinds(cx, v, true), ...some]))];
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
 * The kinds a schema without `type` whose keywords say some is of (`own`): those it, the
 * schemas it applies and those around it allow, or else those its keywords are of and those
 * some members name; undefined where its keywords say one kind, as `own` reads them then.
 */
export function keywordsOf(cx: Ctx, v: JsonObject): string[] | undefined {
	const said = kindsSaid(cx, v);
	const keyed = keywordKinds(cx, v, true);
	// The schemas around a member let its values of other kinds pass.
	const passes = cx.around.length > 0 && kindsUnnamed(said).length > 0;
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
		? [...new Set([...several, ...said.some])]
		: undefined;
}

/** Keywords that only apply to arrays and that the type reads; their presence implies `type: array`. */
export function hasArrayKeywords(v: JsonObject): boolean {
	return has(v, ARRAY_TYPE) || unevaluated(v, "unevaluatedItems") !== undefined;
}

/** The keywords that make a schema without `type` an object or an array, as `type` would. */
const OBJECT_TYPE = making("object", "type");
const ARRAY_TYPE = making("array", "type");
