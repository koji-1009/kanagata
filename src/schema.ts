// Schema Object → `Ty`.
//
// A schema is a conjunction: every keyword constrains the same value. Each group of
// keywords ($ref, const, enum, allOf, the schema's own type keywords, oneOf, anyOf)
// gives one part, and the parts are intersected; `inter` then simplifies the
// combinations TypeScript would print badly (`string & "a"` is `"a"`). Adding a
// keyword means adding a part here, not another special case.
//
// Here are the entry point, the parts and the type of each kind; what the parts read is
// beside it: reference.ts (`$ref`), array.ts and object.ts (array and object types),
// property-names.ts (`propertyNames`), kinds.ts (which kinds a schema is), passing.ts (how
// other kinds pass a member), keys.ts (keys), not.ts (`not` and `if`), accepts.ts (whether
// a schema admits a value), rejected.ts (the literals a schema rejects), oneof.ts,
// evaluated.ts and unevaluated.ts (`unevaluated*`), number.ts.

import { inter, leavingOut, union } from "./algebra.ts";
import { array, arrayTargets, containsParts } from "./array.ts";
import { isBinaryString } from "./binary.ts";
import type { Ctx } from "./ctx.ts";
import { DiagError } from "./diag.ts";
import { type Evaluation, evaluation } from "./evaluated.ts";
import { child, JsonObject, type Value } from "./json.ts";
import {
	closedAmong,
	closedKeys,
	dependencies,
	forbid,
	leftOutGroup,
	outsideKeys,
	requiredKeys,
} from "./keys.ts";
import {
	contextKinds,
	hasArrayKeywords,
	hasObjectKeywords,
	keywordKinds,
	keywordsOf,
	kindsOfMember,
	text,
} from "./kinds.ts";
import { literal } from "./literal.ts";
import { excluded, refuted, refutedPast } from "./not.ts";
import { boundsPast, count, numeric } from "./number.ts";
import { object } from "./object.ts";
import { oneOfMembers } from "./oneof.ts";
import { anyKind, passed, passing, passingTarget, widen } from "./passing.ts";
import {
	propertyKeys,
	propertyNamesParts,
	readsKeys,
} from "./property-names.ts";
import { referenced, resolveRefs } from "./reference.ts";
import { NOT_IGNORED, objectsAdmitted, withoutRejected } from "./rejected.ts";
import { wideForSize } from "./template.ts";
import {
	absent,
	BLOB,
	BOOLEAN,
	COMBINATIONS_LEFT_OUT,
	INTEGER,
	MANY_ITEMS,
	MAX_INTEGERS,
	MAX_ITEMS,
	MAX_VALUES,
	manyNote,
	NEVER,
	NULL,
	NUMBER,
	present,
	STRING,
	type Ty,
	UNKNOWN,
} from "./ty.ts";
import { saying, unevaluatedParts } from "./unevaluated.ts";
import { KIND_TY, type ValueKind } from "./value-kinds.ts";
import { CONDITIONAL } from "./vocab.ts";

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
export function once<T>(f: () => T): () => T {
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
