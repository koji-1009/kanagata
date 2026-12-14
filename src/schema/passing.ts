// How values of other kinds pass a member that constrains some kinds only.
//
// A member without `type` whose keywords make it some kinds (kinds.ts: `typelessKinds`)
// constrains only values of those kinds: values of the other kinds the schema is pass it as
// its keywords and its members' for them say (`passing`, `passed`).

import type { Located } from "../input/documents.ts";
import { JsonObject, type Value } from "../input/json.ts";
import { inter, union } from "../ty/algebra.ts";
import {
	NEVER,
	type Ty,
	UNKNOWN,
	unionMembers,
	type ValueKind,
} from "../ty/ty.ts";
import { KIND_TY } from "../ty/value-kinds.ts";
import type { Ctx } from "./ctx.ts";
import {
	contextKinds,
	keywordKinds,
	ofKind,
	saidKinds,
	typeKinds,
	typelessKinds,
} from "./kinds.ts";
import { excluded, refuted } from "./not.ts";
import { apart, shared } from "./oneof.ts";

/**
 * The values of a kind that a member `typelessKinds` reads admits: every one for `true`
 * (and anything else read as a schema that admits every value), none for `false`;
 * otherwise those its keywords for the kind admit, its `$ref` target (that alone in 3.0)
 * and `$dynamicRef` target,
 * all its `allOf` members, one of its `anyOf` members and one of its `oneOf` members (a
 * value two of them admit is in none; see `shared` and `apart`), and, where TypeScript
 * can say them, those its `not` leaves (`refuted`, `excluded`) and its `if` / `then` /
 * `else` admit (`refuted`). A `not` or `if` it cannot say is ignored, as the member's own
 * type ignores it, with a warning. `parents` are the schemas `m` is a member of (not
 * `Ctx.around`: `m` is not being converted).
 */
export function passed(
	cx: Ctx,
	m: Value,
	kind: string,
	parents: Value[],
	seen: ReadonlySet<string> = new Set(),
): Ty {
	if (!(m instanceof JsonObject))
		return m === false ? NEVER : KIND_TY[kind as ValueKind];
	return cx.refs.inOwnResource(m, () => ownPassed(cx, m, kind, parents, seen));
}

function ownPassed(
	cx: Ctx,
	m: JsonObject,
	kind: string,
	parents: Value[],
	seen: ReadonlySet<string>,
): Ty {
	const inner = (n: Value, s = seen) => passed(cx, n, kind, [m, ...parents], s);
	const parts: Ty[] = [
		...cx.refs.pathTargets(m, seen, (t, path) => inner(t.value, path)),
	];
	// In 3.0 the keywords next to $ref are ignored.
	if (!cx.version.readsSiblings(m)) return inter(parts);
	const each = (key: string): Ty[] | undefined => {
		const members = m.get(key);
		return Array.isArray(members) ? members.map((n) => inner(n)) : undefined;
	};
	const any = each("anyOf");
	const one = each("oneOf");
	parts.push(
		ofKind(cx, m, kind),
		...(each("allOf") ?? []),
		...(any === undefined ? [] : [union(any)]),
		...(one === undefined
			? []
			: [
					union(
						apart(
							cx,
							m.get("oneOf") as Value[],
							shared(cx, m.get("oneOf") as Value[], one),
							[m, ...parents],
						),
					),
				]),
	);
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
	if (not !== undefined)
		parts.push(
			union([
				inter([inner(cond as Value), inner(m.get("then") ?? true)]),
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
 * 3.0; `keywordKinds` without `type`), their values pass the member as its keywords and
 * its members' for them say.
 */
export function passing(
	cx: Ctx,
	v: JsonObject,
	members: Value[],
	tys: Ty[],
): Ty[] {
	return tys.map((ty, i) => passedBy(cx, v, members[i] as Value, ty, widen));
}

/**
 * `ty`, the type of `m`, a member of `v`: where its keywords make it some kinds only
 * (`typelessKinds`), with the values of the other kinds `spread` names (`widen`,
 * `orOther`), which pass it as its keywords and its members' for them say (`passed`).
 */
function passedBy(
	cx: Ctx,
	v: JsonObject,
	m: Value,
	ty: Ty,
	spread: typeof widen,
): Ty {
	const kinds = typelessKinds(cx, m);
	return kinds.length === 0
		? ty
		: spread(cx, v, kinds, ty, (k) => passed(cx, m, k, [v, ...cx.around]));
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
		: widen(cx, v, kinds, ty, (k) =>
				cx.refs.inTarget(target, () =>
					passed(cx, target.value, k, [v, ...cx.around], new Set([target.uri])),
				),
			);
}

/**
 * `ty`, a constraint on values of `kinds` only, with the other kinds the schema is (those
 * `type` names; without it, `saidKinds` or `keywordKinds` with the schemas its references
 * reach), which pass it as `pass` says (the keywords of the member or reference `ty` is of,
 * and its members': `passed`), or as the keywords of `v` for them say. Its keywords make
 * it the kinds of `ty`'s, or those of its own `kinds` names (an object for
 * `dependentSchemas`), among others: where they make it one kind, no other passes.
 */
export function widen(
	cx: Ctx,
	v: JsonObject,
	kinds: string[],
	ty: Ty,
	pass: (kind: string) => Ty = (k) => ofKind(cx, v, k),
): Ty {
	const named =
		typeKinds(cx, v) ?? saidKinds(cx, v, false) ?? keywordKinds(cx, v, true);
	return besides(ty, kinds, named, pass);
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
	return passedBy(cx, v, m, ty, orOther);
}

/**
 * `ty`, a constraint on values of `kinds` only, with the values of the other kinds the
 * schema and the schemas around it can be (their `type`s; any kind where none has one),
 * which pass it as `pass` says (the keywords of the member `ty` is of, and its members':
 * `passed`), or as the keywords of `v` for them say.
 */
export function orOther(
	cx: Ctx,
	v: JsonObject,
	kinds: string[],
	ty: Ty,
	pass: (kind: string) => Ty = (k) => ofKind(cx, v, k),
): Ty {
	return besides(ty, kinds, contextKinds(cx, v), pass);
}
