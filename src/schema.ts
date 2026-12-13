// Schema Object → `Ty`.
//
// A schema is a conjunction: every keyword constrains the same value. Each group of
// keywords ($ref, const, enum, allOf, the schema's own type keywords, oneOf, anyOf)
// gives one part, and the parts are intersected; `inter` then simplifies the
// combinations TypeScript would print badly (`string & "a"` is `"a"`). Adding a
// keyword means adding a part here, not another special case.
//
// Here are the entry points, the parts, references and the types of each kind; what the
// parts read is beside it: kinds.ts (which kinds a schema is), keys.ts and object.ts
// (keys and object types), not.ts (`not` and `if`), oneof.ts, unevaluated.ts, number.ts.

import { isBinaryMedia } from "./client.ts";
import type { Hoisted } from "./components.ts";
import type { Ctx, RawPosition } from "./ctx.ts";
import { DiagError } from "./diag.ts";
import type { Located } from "./documents.ts";
import {
	child,
	escapeToken,
	get,
	JsonObject,
	parse,
	unescapeToken,
	type Value,
} from "./json.ts";
import {
	closedAmong,
	closedKeys,
	dependencies,
	forbid,
	leftOutGroup,
	leftOutKeys,
	namedKeys,
	outsideKeys,
	requiredKeys,
} from "./keys.ts";
import {
	anyKind,
	contextKinds,
	hasArrayKeywords,
	hasObjectKeywords,
	keywordKinds,
	keywordsOf,
	kindsOfMember,
	passed,
	passing,
	passingTarget,
	text,
	typeKinds,
	valueKinds,
	widen,
} from "./kinds.ts";
import {
	accepts,
	excluded,
	listed,
	mayAdmit,
	notContained,
	refuted,
	refutedPast,
} from "./not.ts";
import {
	admitting,
	boundsPast,
	containsBounds,
	count,
	numeric,
} from "./number.ts";
import {
	object,
	propertyKeys,
	propertyNamesParts,
	readsKeys,
} from "./object.ts";
import { booleansListed, oneOfMembers } from "./oneof.ts";
import { wideForSize } from "./template.ts";
import {
	absent,
	array as arrayTy,
	BLOB,
	BOOLEAN,
	COMBINATIONS_LEFT_OUT,
	equalValues,
	INTEGER,
	inter,
	KIND_TY,
	leavingOut,
	literal,
	MANY_ITEMS,
	MAX_INTEGERS,
	MAX_ITEMS,
	MAX_VALUES,
	MAX_WRITTEN,
	manyNote,
	NEVER,
	NULL,
	NUMBER,
	present,
	ref,
	STRING,
	type TupleTy,
	type Ty,
	UNKNOWN,
	union,
	type ValueKind,
	valueIdentity,
	writtenItems,
} from "./ty.ts";
import {
	type Evaluation,
	evaluation,
	saying,
	unevaluated,
	unevaluatedParts,
} from "./unevaluated.ts";
import { CONDITIONAL, DATA, members, REFS, SUBSCHEMAS } from "./vocab.ts";

const SCHEMA_PREFIX = "#/components/schemas/";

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
 * Whether a schema has bytes where it is: a binary string as a body or a part, or a
 * part that is one for a multipart body; through `$ref` and composition too.
 */
export function binaryAt(
	cx: Ctx,
	v: Value,
	pos: RawPosition,
	seen = new Set<string>(),
): boolean {
	if (!(v instanceof JsonObject)) return false;
	return cx.refs.inOwnResource(v, () => bytesIn(cx, v, pos, seen));
}

function bytesIn(
	cx: Ctx,
	v: JsonObject,
	pos: RawPosition,
	seen: Set<string>,
): boolean {
	if (
		cx.refs
			.eachTarget(v, seen, (t) => binaryAt(cx, t.value, pos, seen))
			.some(Boolean)
	)
		return true;
	if (!cx.version.readsSiblings(v)) return false;
	if (members(v).some((m) => binaryAt(cx, m, pos, seen))) return true;
	const prefix = v.get("prefixItems");
	// The items of a part by name, or of a multipart body that is an array, are parts.
	const items = [v.get("items"), ...(Array.isArray(prefix) ? prefix : [])];
	if (pos === "parts") {
		const props = v.get("properties");
		const pp = v.get("patternProperties");
		return (
			[
				...(props instanceof JsonObject ? props.entries.map(([, s]) => s) : []),
				...(pp instanceof JsonObject ? pp.entries.map(([, s]) => s) : []),
				v.get("additionalProperties"),
			].some((s) => s !== undefined && binaryAt(cx, s, "part", seen)) ||
			items.some((s) => s !== undefined && binaryAt(cx, s, "item", seen))
		);
	}
	const t = v.get("type");
	if (
		(t === "string" || (Array.isArray(t) && t.includes("string"))) &&
		isBinaryString(cx, v)
	)
		return true;
	if (pos !== "part") return false;
	return items.some((s) => s !== undefined && binaryAt(cx, s, "part", seen));
}

/**
 * Resolves the `$ref`s and `$dynamicRef`s of a schema kanagata reads but does not convert
 * (a `not` or an `if` / `then` / `else` it ignores, `contains`), in it and in the schemas
 * they reach but components (which are converted), so that one that does not resolve is
 * an error where it is, as in a schema converted.
 */
function resolveRefs(
	cx: Ctx,
	v: Value | undefined,
	at: string,
	seen = new Set<string>(),
): void {
	if (!(v instanceof JsonObject)) return;
	const follow = (r: string): void => {
		const target = cx.docs.locate(r, cx.refs.base, at);
		if (seen.has(target.uri) || cx.components.key(target.value) !== undefined)
			return;
		seen.add(target.uri);
		cx.refs.inTarget(target, () =>
			resolveRefs(cx, target.value, target.where, seen),
		);
	};
	cx.refs.inOwnResource(v, () => {
		const r = v.str("$ref");
		if (r !== undefined) follow(r);
		// In 3.0 the keywords next to $ref are ignored.
		if (!cx.version.readsSiblings(v)) return;
		const dr = v.str("$dynamicRef");
		if (dr !== undefined) follow(dr);
		for (const [k, x] of v.entries) {
			const here = child(at, k);
			const holds = SUBSCHEMAS.get(k);
			if (holds === "schema") resolveRefs(cx, x, here, seen);
			else if (holds === "list" && Array.isArray(x))
				x.forEach((s, i) => {
					resolveRefs(cx, s, child(here, String(i)), seen);
				});
			else if (holds === "map" && x instanceof JsonObject)
				for (const [name, s] of x.entries)
					resolveRefs(cx, s, child(here, name), seen);
		}
		// if / then / else, which ask something together alone (see `conditional`), resolve
		// all the same.
		for (const key of CONDITIONAL)
			resolveRefs(cx, v.get(key), child(at, key), seen);
	});
}

/** Whether a schema's `if` / `then` / `else` ask anything: `if` and `then` or `else`. */
function conditional(v: JsonObject): boolean {
	return (
		v.get("if") !== undefined &&
		(v.get("then") !== undefined || v.get("else") !== undefined)
	);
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
function once<T>(f: () => T): () => T {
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

/**
 * JSDoc text from an object's `description` and `deprecated`; `description` may be one
 * that replaces the object's (next to the `$ref` that reached it, in 3.1 and 3.2).
 */
export function doc(
	v: JsonObject,
	description = v.str("description"),
): string | undefined {
	return docText(description, v.get("deprecated") === true);
}

/**
 * A schema's JSDoc: in 3.0 the keywords next to `$ref` are ignored, `description` and
 * `deprecated` among them, as OpenAPI 3.0 says.
 */
export function schemaDoc(cx: Ctx, v: Value): string | undefined {
	if (!(v instanceof JsonObject) || !cx.version.readsSiblings(v))
		return undefined;
	return doc(v);
}

/** JSDoc text from a description, and `@deprecated` where the object is deprecated. */
export function docText(
	description: string | undefined,
	deprecated = false,
): string | undefined {
	const desc = description?.trim() || undefined;
	if (!deprecated) return desc;
	return desc === undefined ? "@deprecated" : `${desc}\n@deprecated`;
}

/**
 * What a `$ref` or `$dynamicRef` of `v` refers to: the same value, the keywords of `v`
 * around it, but in 3.0, which ignores them next to `$ref`.
 */
function referenced(cx: Ctx, v: JsonObject, ref: string, at: string): Ty {
	// The keys left out beside the target, and those it leaves out itself, which it is
	// written without anyway (`leftOutTarget` leaves them aside).
	const beside = leftOutGroup(cx, v);
	return cx.withAround(
		cx.version.readsSiblings(v) ? v : undefined,
		() => leftOutTarget(cx, ref, at, beside) ?? reference(cx, ref, at),
	);
}

/**
 * A `$ref`'s or `$dynamicRef`'s target written out without the keys the group leaves out
 * of this view, where it names one that it does not leave out itself: the reference's own
 * view would have it. Undefined where the reference stays.
 */
function leftOutTarget(
	cx: Ctx,
	r: string,
	at: string,
	group: ReadonlySet<string>,
): Ty | undefined {
	if (group.size === 0) return undefined;
	const target = cx.docs.locate(r, cx.refs.base, at);
	const { value, uri, where } = target;
	const named = cx.refs.inTarget(target, () => namedKeys(cx, value));
	const own = cx.refs.inTarget(target, () => leftOutKeys(cx, value));
	if (!named.some((k) => group.has(k) && !own.has(k)) || !cx.enter(uri))
		return undefined;
	try {
		return cx.refs.inTarget(target, () =>
			cx.withLeftOut([value], group, () => schema(cx, value, where)),
		);
	} finally {
		cx.leave();
	}
}

/**
 * `nullable: true` (3.0 only; 3.1 has no such keyword) adds `null` to the `type` next
 * to it, and only then; the other keywords still apply to `null` (OAS 3.0.3). With
 * `looseNullable` it adds `null` to whatever the rest of the schema gives (see docs/types.md).
 * An intersection built for it that leaves out unions past `MAX_COMBINATIONS` is noted
 * here; one built for a schema it applies, there.
 */
function parts(cx: Ctx, v: JsonObject, at: string, read: Reading): Ty {
	const [t, left] = leavingOut(() => ownParts(cx, v, at, read));
	if (left) cx.diags.info(at, COMBINATIONS_LEFT_OUT);
	return t;
}

function ownParts(cx: Ctx, v: JsonObject, at: string, read: Reading): Ty {
	const nullable = !cx.version.refSiblings && v.get("nullable") === true;
	const loose = nullable && cx.options.looseNullable;
	const r = v.str("$ref");
	// In 3.1 (JSON Schema 2020-12) the keywords next to $ref apply too; in 3.0 they are
	// ignored, nullable among them unless loose.
	if (r !== undefined && !cx.version.readsSiblings(v)) {
		const t = referenced(cx, v, r, at);
		return loose ? union([t, NULL]) : t;
	}
	const closed = closedKeys(v);
	const admitted = admittedBy(cx, closed);
	const group = read.left();
	// A closed object admits no key its $ref target or members have but it does not;
	// one without properties already says so (`{ [key: string]: never }`). The values of
	// other kinds have no keys.
	const self =
		closed === undefined || closed.size === 0
			? () => own(cx, v, at, read)
			: () => {
					const t = own(cx, v, at, read);
					const keys = outsideKeys(cx, v, closed);
					const each = (m: Ty) =>
						keyless(m)
							? m
							: m.kind === "unknown" // a `type` JSON Schema does not have
								? union([forbid(m, keys), NOT_OBJECT])
								: forbid(m, keys);
					return t.kind === "union" ? union(t.items.map(each)) : each(t);
				};
	const typedNull = nullable && !loose && v.get("type") !== undefined;
	const out = [
		...referenceParts(cx, v, at, admitted),
		...valueParts(cx, v),
		...allOfParts(cx, v, at, group, admitted),
		typedNull ? union([self(), NULL]) : self(),
		...choiceParts(cx, v, at, group, admitted),
		...dependentParts(cx, v, at, group),
		...conditionalParts(cx, v, at, group),
		...unevaluatedParts(cx, v, at, read.evaluation),
		...keywordParts(cx, v, at, read),
	];
	out.push(...arrayTargets(cx, out, at));
	noteSizes(cx, v, at);
	const kept = withoutRejected(cx, v, at, inter(out));
	return loose ? union([kept, NULL]) : kept;
}

/**
 * Notes the keywords of a schema typed wider for their size: a pattern of more strings
 * than `MAX_VALUES`, bounds of more values than kanagata writes (`boundsPast`), a `const`
 * or `enum` value with an array of more items than `MAX_ITEMS` (an array of their values;
 * see `emit`).
 */
function noteSizes(cx: Ctx, v: JsonObject, at: string): void {
	const pattern = v.str("pattern");
	if (pattern !== undefined && wideForSize(pattern))
		cx.diags.info(
			child(at, "pattern"),
			manyNote(MAX_VALUES, "strings", "typed wider"),
		);
	const most = boundsPast(v);
	if (most !== undefined)
		cx.diags.info(
			at,
			manyNote(
				most,
				most === MAX_INTEGERS ? "integers in a row" : "values",
				"typed as a number",
			),
		);
	const long = (x: Value | undefined): boolean =>
		Array.isArray(x)
			? x.length > MAX_ITEMS || x.some(long)
			: x instanceof JsonObject && x.entries.some(([, y]) => long(y));
	const array = manyNote(MAX_ITEMS, "items", "typed as an array");
	if (long(v.get("const"))) cx.diags.info(child(at, "const"), array);
	const e = v.get("enum");
	if (Array.isArray(e) && e.some(long)) cx.diags.info(child(at, "enum"), array);
}

/** Whether a type is of values other than objects, which have no keys. */
const keyless = (t: Ty): boolean => KEYLESS.has(t.kind);

const KEYLESS = new Set([
	"string",
	"template",
	"number",
	"integer",
	"boolean",
	"lit",
	"null",
	"array",
	"tuple",
]);

/** The values that are not objects. */
const NOT_OBJECT = union(
	(["string", "number", "boolean", "null", "array"] as const).map(
		(k) => KIND_TY[k],
	),
);

/** How members of a schema are met by its closed object (`closed`; see `parts`). */
type Admitted = (members: Value[], tys: Ty[]) => Ty[];

/**
 * A member that requires a key the closed object (`closed`) forbids admits no object: its
 * values of the other kinds its `type` or its keywords say it can be. (The values of the
 * other kinds a member without `type` passes are added after: `passing`.)
 */
function admittedBy(cx: Ctx, closed: Set<string> | undefined): Admitted {
	return (members, tys) =>
		closed === undefined
			? tys
			: tys.map((t, i) => {
					const m = members[i] as JsonObject;
					if (requiredKeys(cx, m).every((k) => closed.has(k))) return t;
					const others = kindsOfMember(cx, m).filter((k) => k !== "object");
					return inter([t, union(others.map((k) => KIND_TY[k as ValueKind]))]);
				});
}

/**
 * What a schema's `$ref` and `$dynamicRef` reach (3.1, 3.2): the schema a reference reaches
 * applies to the value as an allOf member does, values of other kinds passing it
 * (`passingTarget`); a schema that is only one is its target.
 */
function referenceParts(
	cx: Ctx,
	v: JsonObject,
	at: string,
	admitted: Admitted,
): Ty[] {
	const out: Ty[] = [];
	const target = (to: string, t: Ty) => {
		const [met] = admitted([v], [t]) as [Ty];
		return cx.refs.onlyTarget(v) === undefined
			? passingTarget(cx, v, cx.docs.locate(to, cx.refs.base, at), met)
			: met;
	};
	const r = v.str("$ref");
	if (r !== undefined) out.push(target(r, referenced(cx, v, r, at)));
	// $dynamicRef is $ref, except where it reaches a $dynamicAnchor: then it reaches the
	// one of that name in the outermost resource the value was reached through.
	const dr = v.str("$dynamicRef");
	if (dr !== undefined) {
		const { base, scope } = cx.refs;
		const found = cx.docs.locate(dr, base, at);
		const to = cx.docs.dynamicAnchorOf(found, scope) ?? dr;
		out.push(target(to, referenced(cx, v, to, at)));
	}
	return out;
}

/** The values `const` and `enum` list, but the objects the schema rejects (`objectsAdmitted`). */
function valueParts(cx: Ctx, v: JsonObject): Ty[] {
	const out: Ty[] = [];
	const admits = objectsAdmitted(cx, v);
	const c = v.get("const");
	if (c !== undefined) out.push(admits(c) ? literal(c) : NEVER);
	const e = v.get("enum");
	if (Array.isArray(e)) out.push(union(e.filter(admits).map(literal)));
	return out;
}

/**
 * Whether no keyword rejects an object a schema lists (`accepts`): of the schema, the
 * schemas around it, and their `allOf` members and the schemas they reach, which are the
 * same value. An object type cannot leave out an object it does not admit (`{ kind: y }`
 * without the key `required` asks for), as the literals of other kinds are left out of the
 * type (`withoutRejected`).
 */
function objectsAdmitted(cx: Ctx, v: JsonObject): (x: Value) => boolean {
	let schemas: JsonObject[] | undefined;
	return (x) => {
		if (!(x instanceof JsonObject)) return true;
		schemas ??= [
			...new Set([v, ...cx.around].flatMap((s) => withAllOf(cx, s))),
		];
		return schemas.every((s) => accepts(cx, s, x) !== false);
	};
}

/** The `allOf` members, values of the other kinds passing a member of some kinds only (`passing`). */
function allOfParts(
	cx: Ctx,
	v: JsonObject,
	at: string,
	group: ReadonlySet<string>,
	admitted: Admitted,
): Ty[] {
	const allOf = v.get("allOf");
	if (!Array.isArray(allOf)) return [];
	const members = membersIn(cx, v, allOf, group, child(at, "allOf"));
	return passing(cx, v, allOf, admitted(allOf, members));
}

/**
 * The union of the `oneOf` and of the `anyOf` members. `discriminator` is not read: it
 * must not change what the schema accepts (OAS 3.0.4, 3.1.1), and a member is narrowed by
 * the property only where the member itself fixes it.
 */
function choiceParts(
	cx: Ctx,
	v: JsonObject,
	at: string,
	group: ReadonlySet<string>,
	admitted: Admitted,
): Ty[] {
	const out: Ty[] = [];
	for (const key of ["oneOf", "anyOf"]) {
		const members = v.get(key);
		if (!Array.isArray(members)) continue;
		const tys = passing(
			cx,
			v,
			members,
			closedAmong(
				cx,
				members,
				admitted(members, membersIn(cx, v, members, group, child(at, key))),
			),
		);
		if (key === "anyOf") {
			out.push(union(tys));
			continue;
		}
		const unsaid = new Set<number>();
		const each = oneOfMembers(
			cx,
			members,
			tys,
			group,
			v.get("properties"),
			[v, ...cx.around],
			unsaid,
		);
		// What converting a member that matches nowhere raises says nothing of the type, unless
		// another is left wider for it.
		for (const [i, t] of each.entries())
			if (t.kind === "never" && !unsaid.has(i))
				cx.diags.matchesNowhere(
					cx.memberKey(child(child(at, key), String(i)), group, v),
				);
		out.push(union(each));
	}
	return out;
}

/** A key present asks what its dependent schema asks: without the key, or that schema. */
function dependentParts(
	cx: Ctx,
	v: JsonObject,
	at: string,
	group: ReadonlySet<string>,
): Ty[] {
	const ds = v.get("dependentSchemas");
	if (!(ds instanceof JsonObject)) return [];
	const tys = membersIn(
		cx,
		v,
		ds.entries.map(([, s]) => s),
		group,
		child(at, "dependentSchemas"),
		ds.entries.map(([k]) => k),
	);
	return ds.entries.map(([key], i) =>
		widen(cx, v, ["object"], union([absent(key), tys[i] as Ty])),
	);
}

/**
 * A note on each count of `cond` (an `if` or `not` whose values `refuted` says) whose
 * arrays left out are any array, past those kanagata writes a tuple of: its own, and
 * those of the schemas it leaves what they leave of, its `allOf` / `anyOf` / `oneOf`
 * members and the schemas its references reach, where they are.
 */
function countsPast(
	cx: Ctx,
	cond: Value,
	at: string,
	seen = new Set<string>(),
): void {
	if (!(cond instanceof JsonObject)) return;
	cx.refs.inOwnResource(cond, () => {
		cx.refs.eachTarget(cond, seen, (t) =>
			countsPast(cx, t.value, t.where, seen),
		);
		if (!cx.version.readsSiblings(cond)) return;
		for (const k of ["minItems", "maxItems"]) {
			const n = count(cond, k);
			if (n !== undefined && refutedPast(k, n))
				cx.diags.info(child(at, k), MANY_ITEMS);
		}
		for (const key of ["allOf", "anyOf", "oneOf"]) {
			const members = cond.get(key);
			if (Array.isArray(members))
				for (const [i, m] of members.entries())
					countsPast(cx, m, child(child(at, key), String(i)), seen);
		}
	});
}

/**
 * The value is as `then` says where `if` admits it, and as `else` says where it does not.
 * Where TypeScript cannot say which values `if` does not admit, `else` is read for every
 * value, with a warning; without `else`, that asks nothing, and the warning says so.
 */
function conditionalParts(
	cx: Ctx,
	v: JsonObject,
	at: string,
	group: ReadonlySet<string>,
): Ty[] {
	if (!conditional(v)) {
		for (const key of CONDITIONAL) resolveRefs(cx, v.get(key), child(at, key));
		return [];
	}
	const cond = v.get("if") as Value;
	// 3.1 and 3.2, which have `if`, require a key left out of this view in it too.
	const said = refuted(cx, cond, [v, ...cx.around]);
	if (said !== undefined) countsPast(cx, cond, child(at, "if"));
	const otherwise = v.get("else") ?? true;
	if (said === undefined && otherwise === true) {
		cx.diags.ifIgnored(child(at, "if"));
		for (const key of CONDITIONAL) resolveRefs(cx, v.get(key), child(at, key));
		return [];
	}
	if (said === undefined) cx.diags.elseRead(child(at, "if"));
	const not = said ?? UNKNOWN;
	const branches = [cond, v.get("then") ?? true, v.get("else") ?? true];
	const [i, t, e] = membersIn(cx, v, branches, group, at, CONDITIONAL).map(
		(ty, k) => anyKind(cx, v, branches[k] as Value, ty),
	);
	// Each kind `if` does not admit meets `else` on its own, so that `else` reads as that kind.
	const nots = not.kind === "union" ? not.items : [not];
	return [
		union([inter([i as Ty, t as Ty]), ...nots.map((n) => inter([n, e as Ty]))]),
	];
}

const NOT_IGNORED = "not cannot be expressed in TypeScript; ignored";
const VALUE_KEPT =
	"not: leaving out this value cannot be expressed in TypeScript; ignored";

/** The values a `not: { enum }` or `not: { const }` leaves out (`excluded`), and where that `not` is. */
type Exclusion = { at: string; values: { ty: Ty; at: string }[] };

/**
 * The values the `not: { enum }` and `not: { const }` of a schema and of the `allOf`
 * members written in it, at any depth, leave out (`excluded`); not those of a `not` whose
 * values left `refuted` says, which is a part of the type already (`notParts`). `parents`
 * are the schemas around `v`.
 */
function exclusions(
	cx: Ctx,
	v: JsonObject,
	at: string,
	parents: readonly JsonObject[],
): readonly Exclusion[] {
	const n = v.get("not");
	const all = v.get("allOf");
	if (n === undefined && all === undefined) return NO_EXCLUSIONS;
	const out: Exclusion[] = [];
	if (n !== undefined && refuted(cx, n, [v, ...parents]) === undefined) {
		const values = excluded(cx, v);
		if (values !== undefined) out.push({ at: child(at, "not"), values });
	}
	for (const [i, m] of (Array.isArray(all) ? all : []).entries())
		if (m instanceof JsonObject && cx.version.readsSiblings(m))
			out.push(
				...exclusions(cx, m, child(child(at, "allOf"), String(i)), [
					v,
					...parents,
				]),
			);
	return out;
}

/**
 * `t`, the schema's parts met, without the literals (from const, enum, members) its own
 * keywords reject, and those its `not: { enum }` and its `allOf` members' list: a member's
 * own type keeps a value of a kind it admits other than by listing it, which the schema's
 * type may list. The warnings for a member's `not` are those for the schema's type.
 */
function withoutRejected(cx: Ctx, v: JsonObject, at: string, t: Ty): Ty {
	const sources = exclusions(cx, v, at, cx.around);
	const out =
		sources.length === 0
			? NO_TYS
			: sources.flatMap((s) => s.values.map((x) => x.ty));
	// The literals are the members of the type, or of a union it is the intersection of
	// (with a reference to an allOf member).
	const parts = t.kind === "inter" ? t.items : [t];
	const membersOf = (p: Ty) => (p.kind === "union" ? p.items : [p]);
	// The keywords are read where there are literals to drop: the schema's, and those of
	// its allOf members and the schemas they reach, which are the same value.
	const literals = parts.some((p) =>
		membersOf(p).some((m) => m.kind === "lit" || m.kind === "null"),
	);
	const schemas = literals ? withAllOf(cx, v) : [];
	const own = allAdmitting(schemas.map((s) => admitting(cx, s)));
	const once = choicesAdmitting(cx, schemas);
	const admits = (m: Ty) => own(m) && once(m);
	const admitted = (p: Ty) =>
		membersOf(p).every(admits) ? p : union(membersOf(p).filter(admits));
	if (t.kind === "inter" && !t.items.every((p) => admitted(p) === p))
		t = inter(t.items.map(admitted));
	const members = booleansListed(membersOf(t), out);
	// A member is left out where it is one of those values: an object type admits other
	// objects than the one `not` lists, and `1.0` is `1`.
	const listed = (m: Ty) => out.some((x) => equalValues(x, m));
	const keep = (m: Ty) => admits(m) && !listed(m);
	const kept = members.every(keep) ? t : union(members.filter(keep));
	// A value `not` lists that a member it does not leave out may admit other than by
	// listing it (`string` for "a", a reference) stays in that member: `not` is ignored
	// where it leaves out nothing, and for those values where it leaves out others.
	const kindsOf = (key: string) => {
		const s = componentSchema(cx, key);
		return s instanceof JsonObject ? typeKinds(cx, s) : undefined;
	};
	for (const src of sources) {
		const stay = src.values.filter((x) =>
			members.some((m) => !listed(m) && mayAdmit(m, x.ty, kindsOf)),
		);
		const lists = (m: Ty) => src.values.some((x) => equalValues(x.ty, m));
		const whole = stay.length > 0 && !members.some(lists);
		// A member's type gave its own warnings: those this type does not give are taken back.
		if (src.at !== child(at, "not")) {
			if (!whole) cx.diags.unwarn(src.at, NOT_IGNORED);
			for (const x of src.values)
				if (whole || !stay.includes(x))
					cx.diags.unwarn(`${src.at}/${x.at}`, VALUE_KEPT);
		}
		if (whole) cx.diags.warn(src.at, NOT_IGNORED);
		else for (const x of stay) cx.diags.warn(`${src.at}/${x.at}`, VALUE_KEPT);
	}
	return kept;
}

/**
 * A schema, its `allOf` members and the schemas its references reach, at any depth: the
 * same value, which all their keywords ask of, each read once. Next to a 3.0 `$ref` the
 * keywords are ignored, and the schema it reaches is read.
 */
function withAllOf(
	cx: Ctx,
	v: JsonObject,
	seen = new Set<string>(),
): JsonObject[] {
	const out = cx.version.readsSiblings(v) ? [v] : [];
	for (const reached of cx.refs.eachTarget(v, seen, (t) =>
		t.value instanceof JsonObject ? withAllOf(cx, t.value, seen) : [],
	))
		out.push(...reached);
	const all = out[0] === v ? v.get("allOf") : undefined;
	for (const m of Array.isArray(all) ? all : [])
		if (m instanceof JsonObject) out.push(...withAllOf(cx, m, seen));
	return out;
}

/** Whether every one of these admits a type. */
const allAdmitting =
	(admits: ((t: Ty) => boolean)[]) =>
	(t: Ty): boolean =>
		admits.every((a) => a(t));

/**
 * Whether the `oneOf` and `anyOf` of these schemas admit a literal or `null`, as their
 * members' keywords decide it (`accepts`): oneOf admits a value only one member admits,
 * and neither one no member admits. A value the schema's own keywords narrow its kind to
 * (`maxLength: 0` for `""`, an `enum`) is one the members' types do not list, so `shared`
 * and the members' types do not leave it out.
 */
function choicesAdmitting(cx: Ctx, schemas: JsonObject[]): (t: Ty) => boolean {
	const groups = schemas.flatMap((s) =>
		["oneOf", "anyOf"].flatMap((key) => {
			const ms = s.get(key);
			return Array.isArray(ms) ? [{ one: key === "oneOf", ms }] : [];
		}),
	);
	return (t) => {
		if (t.kind !== "lit" && t.kind !== "null") return true;
		const x = t.kind === "lit" ? parse(t.text) : null;
		return groups.every(({ one, ms }) => {
			const verdicts = ms.map((m) =>
				m instanceof JsonObject ? accepts(cx, m, x) : m !== false,
			);
			if (verdicts.every((a) => a === false)) return false;
			return !one || verdicts.filter((a) => a === true).length < 2;
		});
	};
}

/** The schema a reference's key names: a component, or one hoisted from another file. */
function componentSchema(cx: Ctx, key: string): Value | undefined {
	if (!cx.components.keys.has(key))
		return (cx.components.hoisted.find((h) => h.key === key) as Hoisted).value;
	const raw = get(
		get(get(cx.docs.root, "components"), "schemas"),
		key,
	) as Value;
	return cx.schemaObjects.read(raw, child(SCHEMA_PREFIX.slice(0, -1), key));
}

/**
 * What most schemas, which have no `not`, exclude: one list for all of them. A list made
 * anew for each can be of another kind of array than those `withoutRejected` was
 * compiled for, and the engine then compiles it again.
 */
const NO_EXCLUSIONS: readonly Exclusion[] = [];
const NO_TYS: readonly Ty[] = [];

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
function arrayTargets(cx: Ctx, out: Ty[], at: string): Ty[] {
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
			cx.refs.inTarget(located, () => schema(cx, value, where)),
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
 */
function namesArrays(
	cx: Ctx,
	v: Value,
	seen: ReadonlySet<string> = new Set(),
): boolean {
	if (!(v instanceof JsonObject)) return false;
	return cx.refs.inOwnResource(v, () => ownNamesArrays(cx, v, seen));
}

function ownNamesArrays(
	cx: Ctx,
	v: JsonObject,
	seen: ReadonlySet<string>,
): boolean {
	const viaRef = cx.refs
		.pathTargets(v, seen, (t, path) => namesArrays(cx, t.value, path))
		.some(Boolean);
	// In 3.0 the keywords next to $ref are ignored.
	if (viaRef || !cx.version.readsSiblings(v)) return viaRef;
	const type = v.get("type");
	if (type === "array" || (Array.isArray(type) && type.includes("array")))
		return true;
	if (valueKinds(v)?.includes("array") === true) return true;
	if (type === undefined && hasArrayKeywords(v)) return true;
	return members(v).some((m) => namesArrays(cx, m, seen));
}

/**
 * What `dependentRequired`, `propertyNames`, `contains` and `not` say that TypeScript
 * can, as parts of the schema; a warning where they say more.
 */
function keywordParts(cx: Ctx, v: JsonObject, at: string, read: Reading): Ty[] {
	return [
		...dependentRequiredParts(cx, v, read.left),
		...propertyNamesParts(cx, v, at, read.keys),
		...containsParts(cx, v, at),
		...notParts(cx, v, at, read.left()),
	];
}

/**
 * A key present requires the keys its `dependentRequired` lists: it is absent, or they are
 * all present. A key left out of this view (`left`) is required on the other side only.
 */
function dependentRequiredParts(
	cx: Ctx,
	v: JsonObject,
	left: () => ReadonlySet<string>,
): Ty[] {
	const parts: Ty[] = [];
	for (const [key, deps] of dependencies(v)) {
		const names = deps.filter((d) => !left().has(d));
		if (names.length === 0) continue;
		parts.push(
			widen(
				cx,
				v,
				["object"],
				union([
					absent(key),
					{ kind: "object", props: names.map((n) => present(n, UNKNOWN)) },
				]),
			),
		);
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
	const m = schema(cx, contains, child(at, "contains"));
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

/**
 * contains requires from minContains (1 if not given) to maxContains items that match it;
 * TypeScript can say how many, and which where every item matches or, for none, where it
 * can say the values contains does not admit. An `unevaluatedItems: false` beside it may
 * say which, and then how many (see `saidHolders`).
 */
function containsParts(cx: Ctx, v: JsonObject, at: string): Ty[] {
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
 * The values `not` leaves, where TypeScript can say them (`refuted`); a warning where it
 * cannot, but for `not: { enum }`, which `withoutRejected` reads. In 3.0 a key left out
 * of this view (`left`) is required on the other side only.
 */
function notParts(
	cx: Ctx,
	v: JsonObject,
	at: string,
	left: ReadonlySet<string>,
): Ty[] {
	const n = v.get("not");
	if (n === undefined) return [];
	resolveRefs(cx, n, child(at, "not"));
	const t = refuted(
		cx,
		n,
		[v, ...cx.around],
		new Set(),
		cx.version.requiredOneSided ? left : undefined,
	);
	if (t !== undefined) {
		countsPast(cx, n, child(at, "not"));
		return [t];
	}
	if (excluded(cx, v) === undefined)
		cx.diags.warn(child(at, "not"), NOT_IGNORED);
	return [];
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
function own(cx: Ctx, v: JsonObject, at: string, read: Reading): Ty {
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

function list(cx: Ctx, items: Value[], at: string): Ty[] {
	return items.map((item, i) => schema(cx, item, child(at, String(i))));
}

/**
 * A component schema becomes a reference (named when emitted), and so does a schema
 * in another file, under a key of its own; any other target is expanded inline.
 */
function reference(cx: Ctx, r: string, at: string): Ty {
	const locate = () => cx.docs.locate(r, cx.refs.base, at);
	// Strings read for keys are what the target admits, not a named type (see `propertyKeys`).
	if (cx.readingKeys) {
		const located = locate();
		return expand(cx, located, cx.components.key(located.value));
	}
	// Where bytes are bytes, a schema with them is written out here: its named type,
	// which is the same wherever it is used, has text.
	const here = cx.here;
	if (here !== undefined) {
		const located = locate();
		if (cx.refs.inTarget(located, () => binaryAt(cx, located.value, here)))
			return expand(cx, located, cx.components.key(located.value));
	}
	if (
		r.startsWith(SCHEMA_PREFIX) &&
		cx.refs.inDocument &&
		!cx.refs.dynamicScope
	) {
		const name = componentName(r.slice(SCHEMA_PREFIX.length));
		if (name !== undefined) {
			if (!cx.components.keys.has(name))
				throw new DiagError(at, `$ref target not found: ${r}`);
			return ref(name, cx.mode);
		}
	}
	const located = locate();
	const { value: target, base } = located;
	// A named type is the target as reached from the document. Where a $dynamicRef in it
	// reaches another $dynamicAnchor from here, it is written out here.
	if (cx.refs.dynamicScope && rescoped(cx, target, base))
		return expand(cx, located, cx.components.key(target));
	// An $anchor, $id or file naming a component schema refers to that type (except
	// in the component's own definition, which is what defines it).
	const key = cx.components.key(target);
	if (key !== undefined) {
		if (at !== child("#/components/schemas", key)) return ref(key, cx.mode);
	} else if (cx.docs.isFile(base) || cx.components.isHoisted(located)) {
		return ref(cx.components.hoist(target, located), cx.mode);
	}
	return expand(cx, located, key);
}

/**
 * The component the rest of a `#/components/schemas/…` `$ref` names: undefined where it
 * goes on into the component, or where its percent-encoding is malformed (`locate` says so).
 */
function componentName(rest: string): string | undefined {
	if (rest.includes("/")) return undefined;
	try {
		return unescapeToken(rest);
	} catch {
		return undefined;
	}
}

/**
 * Whether a `$dynamicRef` in a schema (through its `$ref`s) reaches another
 * `$dynamicAnchor` from where it is now than from the document, through its own resource.
 */
function rescoped(cx: Ctx, target: Value, base: string): boolean {
	for (const name of dynamicNames(cx, target, base, new Set()))
		if (
			cx.docs.dynamicTarget(name, [...cx.refs.scope, base]) !==
			cx.docs.dynamicTarget(name, [base])
		)
			return true;
	return false;
}

/** The names of the `$dynamicAnchor`s the `$dynamicRef`s in a schema reach, through its `$ref`s. */
function dynamicNames(
	cx: Ctx,
	v: Value,
	base: string,
	seen: Set<string>,
): Set<string> {
	const out = new Set<string>();
	const walk = (x: Value, base: string): void => {
		if (Array.isArray(x)) {
			for (const y of x) walk(y, base);
			return;
		}
		if (!(x instanceof JsonObject)) return;
		const here = cx.docs.ownResource(x) ?? base;
		for (const key of REFS) {
			const r = x.str(key);
			const target = r === undefined ? undefined : cx.docs.tryLocate(r, here);
			if (target === undefined) continue;
			if (key === "$dynamicRef" && cx.docs.isDynamicAnchor(target.uri))
				out.add(new URL(target.uri).hash.slice(1));
			if (!seen.has(target.uri)) {
				seen.add(target.uri);
				walk(target.value, target.base);
			}
		}
		for (const [k, y] of x.entries) if (!DATA.has(k)) walk(y, here);
	};
	walk(v, base);
	return out;
}

/** A `$ref`'s target written out where it is used, in the position the `$ref` is in. */
function expand(cx: Ctx, located: Located, key: string | undefined): Ty {
	const { value: target, base, uri, where } = located;
	const { components } = cx;
	// A schema reached again while it is expanded inline is a cycle: a component is
	// its name, another schema gets one, as a schema in another file does.
	if (!cx.enter(uri))
		return ref(key ?? components.hoist(target, located), cx.mode);
	try {
		const t = cx.refs.inResource(base, () =>
			cx.withRaw(cx.here, () => schema(cx, target, where)),
		);
		// It reached itself, so it has a name now: every view refers to it by that.
		return components.isHoisted(located)
			? ref(components.hoist(target, located), cx.mode)
			: t;
	} finally {
		cx.leave();
	}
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

/**
 * Raw bytes: `format: binary` (3.0, or with `binaryFormat`), or (3.1, 3.2) a string not
 * encoded as text (no `contentEncoding`, or MIME's identity `binary`; base64 and the like
 * are text) whose content is binary: a binary `contentMediaType`, or none with
 * `contentEncoding`, which OAS takes as `application/octet-stream`.
 */
function isBinaryString(cx: Ctx, v: JsonObject): boolean {
	// 3.0 says `format: binary` is bytes; 3.1 and 3.2 only with the option.
	if (
		(!cx.version.refSiblings || cx.options.binaryFormat) &&
		v.str("format") === "binary"
	)
		return true;
	const encoding = v.get("contentEncoding");
	if (encoding !== undefined && encoding !== "binary") return false;
	const media = v.str("contentMediaType");
	return media === undefined ? encoding === "binary" : isBinaryMedia(media);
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
	cx: Ctx,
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
 * An array, or a tuple where `prefixItems`, `minItems` or `maxItems` say more: the first
 * `minItems` items are required, `prefixItems` types the first ones and `items` the rest
 * (absent means any; false, next to `prefixItems`, none), and `maxItems` closes the tuple,
 * which TypeScript bounds only item by item. Past `MAX_ITEMS` items, a count is not
 * typed, and `prefixItems` are an array of their types; past `MAX_WRITTEN` items in the
 * tuples of its lengths (`writtenItems`), the items past the required ones are a rest of
 * their types; each with a note.
 */
function array(cx: Ctx, v: JsonObject, at: string): Ty {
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
				: cx.withRaw(part, () => schema(cx, items, child(at, key)));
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
