// How values of other kinds pass a member that constrains some kinds only.
//
// A member without `type` whose keywords make it some kinds (kinds.ts: `typelessKinds`)
// constrains only values of those kinds: values of the other kinds the schema is pass it as
// its keywords and its members' for them say (`passing`, `passed`). own.ts reads the strings,
// numbers, booleans and null of a schema with such keywords the same way.

import type { Located } from "../input/documents.ts";
import { JsonObject, type Value } from "../input/json.ts";
import { inter, union } from "../ty/algebra.ts";
import { literal } from "../ty/literal.ts";
import {
	NEVER,
	NULL,
	type Ty,
	UNKNOWN,
	unionMembers,
	type ValueKind,
} from "../ty/ty.ts";
import { KIND_TY } from "../ty/value-kinds.ts";
import { encodedAt, strings } from "./binary.ts";
import type { Ctx } from "./ctx.ts";
import {
	alone,
	contextKinds,
	kindsOf,
	kindsSaid,
	looseNull,
	ofKind,
	typeKinds,
	typelessKinds,
	valuesListed,
} from "./kinds.ts";
import { once } from "./lazy.ts";
import { excluded, refuted } from "./not.ts";
import { apart, shared } from "./oneof.ts";

/**
 * The values of a kind that a schema admits, but the objects and arrays one that names its
 * kinds does, which are in its own type: every one for `true` (and anything else read as a
 * schema that admits every value), none for `false`; otherwise those its `type`, `const`,
 * `enum` and keywords for the kind admit, its `$ref` target (that alone in 3.0) and
 * `$dynamicRef` target, all its `allOf` members, one of its `anyOf` members and one of its
 * `oneOf` members (a value two of them admit is in none; see `shared` and `apart`), and,
 * where TypeScript can say them, those its `not` leaves (`refuted`, `excluded`) and its
 * `if` / `then` / `else` admit (`refuted`). A `not` or `if` it cannot say is ignored, as
 * the schema's own type ignores it, with a warning. `parents` are the schemas `m` is a
 * member of (not `Ctx.around`: `m` is not being converted), `known` what the schemas its
 * references reach admit.
 */
export function passed(
	cx: Ctx,
	m: Value,
	kind: string,
	parents: Value[],
	known: Map<string, Ty> = new Map(),
): Ty {
	if (!(m instanceof JsonObject))
		return m === false ? NEVER : KIND_TY[kind as ValueKind];
	if (kind === "null" && looseNull(cx, m)) return NULL;
	return cx.refs.inOwnResource(m, () => {
		if (kind !== "string" || cx.encoded || !encodedAt(cx, m, cx.here))
			return ownPassed(cx, m, kind, parents, known);
		// What `known` has was read of strings not encoded.
		cx.encoded = true;
		try {
			return ownPassed(cx, m, kind, parents, new Map());
		} finally {
			cx.encoded = false;
		}
	});
}

function ownPassed(
	cx: Ctx,
	m: JsonObject,
	kind: string,
	parents: Value[],
	known: Map<string, Ty>,
): Ty {
	const inner = (n: Value) => passed(cx, n, kind, [m, ...parents], known);
	const parts: Ty[] = [
		...cx.refs.knownTargets(m, known, UNKNOWN, (t) => inner(t.value)),
	];
	// In 3.0 the keywords next to $ref are ignored.
	if (!cx.version.readsSiblings(m)) return inter(parts);
	const types = typeKinds(cx, m);
	const values = valuesListed(m);
	const named = types !== undefined || values !== undefined;
	if (named && (kind === "object" || kind === "array")) return NEVER;
	if (types !== undefined)
		parts.push(union(types.map((k) => KIND_TY[k as ValueKind])));
	if (values !== undefined) parts.push(union(values.map(literal)));
	const [all, any, one] = ["allOf", "anyOf", "oneOf"].map((key) => {
		const members = m.get(key);
		return Array.isArray(members) ? members : undefined;
	});
	parts.push(
		kind === "string" && types !== undefined
			? strings(cx, m)
			: ofKind(cx, m, kind),
		...(all ?? []).map(inner),
		...(any === undefined ? [] : [union(any.map(inner))]),
	);
	if (one !== undefined) {
		const said = one.map((n) => kindsSaid(cx, n));
		// The objects and arrays one names are in its own type, but no other admits them too.
		const own = said.map(
			({ only }) =>
				(kind === "object" || kind === "array") && only?.includes(kind),
		);
		const tys = one.map((n, i) =>
			own[i] ? KIND_TY[kind as ValueKind] : inner(n),
		);
		const each = apart(cx, one, shared(cx, one, tys), [m, ...parents]);
		// Nor is any left to one where another admits every value of the kind.
		const left = each.filter((_, i) => !own[i] && alone(said, i, kind));
		parts.push(union(left));
	}
	const n = m.get("not");
	const left = n === undefined ? undefined : refuted(cx, n, [m, ...parents]);
	if (left !== undefined) parts.push(left);
	// As `then` says where `if` admits the value, and as `else` says where it does not: for
	// every value where TypeScript cannot say which `if` does not admit (see `conditionalParts`).
	const cond = m.get("if");
	const not =
		cond === undefined ||
		(m.get("then") === undefined && m.get("else") === undefined)
			? undefined
			: (refuted(cx, cond, [m, ...parents]) ??
				((m.get("else") ?? true) === true ? undefined : UNKNOWN));
	// The objects (arrays) an `if` names by `type` are not in the type of `m`, which is of
	// other kinds: any may be one it admits.
	const names =
		(kind === "object" || kind === "array") &&
		cond instanceof JsonObject &&
		typeKinds(cx, cond)?.includes(kind);
	if (not !== undefined)
		parts.push(
			union([
				inter([
					names ? KIND_TY[kind] : inner(cond as Value),
					inner(m.get("then") ?? true),
				]),
				...unionMembers(not).map((x) =>
					inter([x, inner(m.get("else") ?? true)]),
				),
			]),
		);
	const t = inter(parts);
	// `not: { enum }` and `not: { const }` leave out the literals they list.
	const out = excluded(cx, m)?.map((x) => x.ty);
	if (out === undefined) return t;
	return union(
		unionMembers(t).filter(
			(x) =>
				!out.some(
					(o) =>
						o.kind === x.kind &&
						(x.kind !== "lit" || (o as { text: string }).text === x.text),
				),
		),
	);
}

/**
 * A member without `type` whose object or array keywords (`{ required: [a] }`,
 * `{ minItems: 1 }`), or those of its members, make it those kinds constrains only values
 * of those kinds. Where the schema is of other kinds (its `type`, or `nullable: true` in
 * 3.0; `kindsOf` without `type`), their values pass the member as its keywords and its
 * members' for them say. The kinds only the member names, or only the members of the
 * `oneOf` or `anyOf` `group` do, are as these say them.
 */
export function passing(
	cx: Ctx,
	v: JsonObject,
	members: Value[],
	tys: Ty[],
	group?: Value,
): Ty[] {
	const beside = once(() => kindsOf(cx, v, group));
	return tys.map((ty, i) => {
		const m = members[i] as Value;
		const all = group === undefined ? () => kindsOf(cx, v, m) : beside;
		return passedBy(cx, v, m, ty, all);
	});
}

/**
 * `ty`, the type of `m`, a member of `v`: where its keywords make it some kinds only
 * (`typelessKinds`), with the values of the other kinds among `all`, which pass it as its
 * keywords and its members' for them say (`passed`).
 */
function passedBy(
	cx: Ctx,
	v: JsonObject,
	m: Value,
	ty: Ty,
	all: () => string[],
): Ty {
	const kinds = typelessKinds(cx, m);
	return kinds.length === 0
		? ty
		: besides(ty, kinds, all(), (k) => passed(cx, m, k, [v, ...cx.around]));
}

/**
 * The type `ty` of the schema a `$ref` or `$dynamicRef` of `v` reaches, `target`, which
 * applies to the same value as an `allOf` member does (3.1, 3.2): where it makes it some
 * kinds only (`typelessKinds`), the values of the other kinds the schema is pass it as its
 * keywords for them say (see `passing`).
 */
export function passingTarget(
	cx: Ctx,
	v: JsonObject,
	target: Located,
	ty: Ty,
): Ty {
	const kinds = cx.refs.inTarget(target, () => typelessKinds(cx, target.value));
	return kinds.length === 0
		? ty
		: besides(ty, kinds, kindsOf(cx, v, target.value), (k) =>
				cx.refs.inTarget(target, () =>
					passed(cx, target.value, k, [v, ...cx.around]),
				),
			);
}

/**
 * `ty`, a constraint of `v` on values of `kinds` only, with the other kinds the schema is
 * (`kindsOf`), which pass it as the keywords of `v` for them say.
 */
export function widen(cx: Ctx, v: JsonObject, kinds: string[], ty: Ty): Ty {
	return besides(ty, kinds, kindsOf(cx, v), (k) => ofKind(cx, v, k));
}

/** `ty` with the values of the kinds among `all` but `kinds`, each as `pass` says. */
function besides(
	ty: Ty,
	kinds: string[],
	all: string[],
	pass: (kind: string) => Ty,
): Ty {
	return union([ty, ...all.filter((k) => !kinds.includes(k)).map(pass)]);
}

/**
 * A member's type as the values it admits: one whose object or array keywords, or those of
 * its members, make it those kinds (no `type`) admits the values of the other kinds too,
 * of those the schema and the schemas around it can be (their `type`s; any kind where none
 * has one), as its keywords and its members' for them say.
 */
export function anyKind(cx: Ctx, v: JsonObject, m: Value, ty: Ty): Ty {
	return passedBy(cx, v, m, ty, () => contextKinds(cx, v));
}

/**
 * `ty`, a constraint on values of `kinds` only, with the values of the other kinds the
 * schema and the schemas around it can be (their `type`s; any kind where none has one),
 * which pass it as the keywords of `v` for them say.
 */
export function orOther(cx: Ctx, v: JsonObject, kinds: string[], ty: Ty): Ty {
	return besides(ty, kinds, contextKinds(cx, v), (k) => ofKind(cx, v, k));
}
