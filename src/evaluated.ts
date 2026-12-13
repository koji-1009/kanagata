// What the schemas beside `unevaluatedProperties` / `unevaluatedItems` evaluate.
//
// What each schema that applies to the value evaluates where it matches is read
// (`evaluates`): its property names, patterns, prefix and every item, the items its
// `contains` matches, and the branches (`oneOf` / `anyOf` members, `if` / `then` / `else`,
// dependent schemas) that evaluate where they match; and the cases of what evaluates the
// items (`itemCases`). unevaluated.ts types the keywords from them.

import { inter } from "./algebra.ts";
import type { Ctx, Reader } from "./ctx.ts";
import { child, JsonObject, type Value } from "./json.ts";
import { keyLiterals } from "./key-types.ts";
import { dependencies, leftOutGroup, requiredKeys } from "./keys.ts";
import { refuted } from "./not.ts";
import { count, matches } from "./number.ts";
import { oneOfMembers } from "./oneof.ts";
import { propertyKeys } from "./property-names.ts";
import type { Place } from "./resolver.ts";
import { membersIn } from "./schema.ts";
import { MAX_COMBINATIONS, present, type Ty, UNKNOWN } from "./ty.ts";

/**
 * The most cases of what evaluates the items (`itemCases`) read where branches have
 * `contains`: each set of them is one, so they double with each such branch. They are
 * members of one union, kept to as many as kanagata writes (`MAX_COMBINATIONS`).
 */
export const MAX_CASES = MAX_COMBINATIONS;

/**
 * What a schema evaluates for `unevaluatedProperties` / `unevaluatedItems` wherever it
 * matches: property names, `patternProperties`, every key (`all`), the first `length`
 * items or every item (`rest`), the items the `contains` of the schemas in `contained`
 * match; and what its `oneOf` / `anyOf` members (of `group`), `if` / `then` / `else` and
 * dependent schemas evaluate where they match, `cond` (`branches`). `keys` are the keys it names,
 * which a type can leave out.
 */
export interface Evaluated {
	names: Set<string>;
	patterns: string[];
	all: boolean;
	length: number;
	rest: boolean;
	contained: Holder[];
	keys: Set<string>;
	branches: {
		cond: () => Ty;
		ev: Evaluated;
		group: Value[] | undefined;
		/** Whether it matches nowhere (a `oneOf` member; see `evaluates`), so it evaluates nothing. */
		nowhere: (() => boolean) | undefined;
	}[];
}

/** The branches of `ev` that can match. */
const matching = (ev: Evaluated): Evaluated["branches"] =>
	ev.branches.filter((b) => b.nowhere?.() !== true);

/** A schema with `contains`, where it is and where it is read (see `Resolver.place`). */
export interface Holder {
	schema: JsonObject;
	at: string;
	place: Place;
}

const nothingEvaluated = (): Evaluated => ({
	names: new Set(),
	patterns: [],
	all: false,
	length: 0,
	rest: false,
	contained: [],
	keys: new Set(),
	branches: [],
});

/** Adds what `b` evaluates to `a`. */
function evaluateBoth(a: Evaluated, b: Evaluated): void {
	for (const n of b.names) a.names.add(n);
	a.patterns.push(...b.patterns);
	a.all ||= b.all;
	a.length = Math.max(a.length, b.length);
	a.rest ||= b.rest;
	a.contained.push(...b.contained);
	for (const k of b.keys) a.keys.add(k);
	a.branches.push(...b.branches);
}

/** Whether a schema evaluates a property or an item somewhere, itself or where a branch matches. */
function evaluatesAny(e: Evaluated): boolean {
	return (
		e.names.size > 0 ||
		e.patterns.length > 0 ||
		e.all ||
		e.length > 0 ||
		e.rest ||
		e.contained.length > 0 ||
		e.branches.length > 0
	);
}

/** `f`, run where it is read now (see `Resolver.place`) when first asked, and remembered. */
export function later<T>(cx: Reader, f: () => T): () => T {
	const place = cx.refs.place;
	let value: T | undefined;
	return () => {
		value ??= cx.refs.inPlace(place, f);
		return value;
	};
}

/**
 * What a schema evaluates for its own `unevaluated*` (`evaluates`) and the cases of what
 * evaluates its items (`itemCases`), each read once, when first asked: its type's parts and
 * the schemas with `contains` it says both read them.
 */
export interface Evaluation {
	readonly evaluated: () => Evaluated;
	readonly cases: () => ReturnType<typeof itemCases>;
}

/** The keys the conversion of a schema reads for its parts (see `Reading` in schema.ts). */
interface Keys {
	readonly left: () => ReadonlySet<string>;
	readonly keys: () => Ty | undefined;
}

/** `Evaluation` of the schema `v` at `at`, whose conversion reads `own`. */
export function evaluation(
	cx: Ctx,
	v: JsonObject,
	at: string,
	own: Keys,
): Evaluation {
	let ev: Evaluated | undefined;
	let cases: { read: ReturnType<typeof itemCases> } | undefined;
	const evaluated = () => {
		ev ??= evaluates(cx, v, at, own, new Set());
		return ev;
	};
	return {
		evaluated,
		cases: () => {
			cases ??= { read: itemCases(evaluated()) };
			return cases.read;
		},
	};
}

/**
 * What a schema evaluates (see `Evaluated`); its own `unevaluated*` too unless it is the
 * schema they are read for, whose conversion reads its keys (`own`). The conditions are
 * converted when asked for.
 */
function evaluates(
	cx: Ctx,
	s: Value,
	at: string,
	own: Keys | undefined,
	seen: ReadonlySet<string>,
): Evaluated {
	const top = own !== undefined;
	const ev = nothingEvaluated();
	if (!(s instanceof JsonObject)) return ev;
	// What a member evaluates, in its own resource.
	const inner = (m: Value, where: string) =>
		cx.refs.inOwnResource(m, () => evaluates(cx, m, where, undefined, seen));
	// A schema reached again inside itself evaluates nothing more; reached again
	// elsewhere, in another member, it evaluates there too.
	for (const e of cx.refs.pathTargets(s, seen, (t, path) =>
		evaluates(cx, t.value, t.where, undefined, path),
	))
		evaluateBoth(ev, e);
	const props = s.get("properties");
	for (const [k] of props instanceof JsonObject ? props.entries : []) {
		ev.names.add(k);
		ev.keys.add(k);
	}
	const pp = s.get("patternProperties");
	if (pp instanceof JsonObject) ev.patterns.push(...pp.entries.map(([k]) => k));
	// Added to what the $ref target evaluates.
	ev.all ||=
		s.get("additionalProperties") !== undefined ||
		(!top && s.get("unevaluatedProperties") !== undefined);
	const prefix = s.get("prefixItems");
	ev.length = Math.max(ev.length, Array.isArray(prefix) ? prefix.length : 0);
	ev.rest ||=
		s.get("items") !== undefined ||
		(!top && s.get("unevaluatedItems") !== undefined);
	// With maxContains 0 no item matches contains, so it evaluates none.
	if (s.get("contains") !== undefined && count(s, "maxContains") !== 0)
		ev.contained.push({ schema: s, at, place: cx.refs.place });
	for (const k of requiredKeys(cx, s)) ev.keys.add(k);
	for (const [k, names] of dependencies(s)) {
		ev.keys.add(k);
		for (const n of names) ev.keys.add(n);
	}
	const keys = own === undefined ? propertyKeys(cx, s, at) : own.keys();
	for (const k of keyLiterals(keys)) ev.keys.add(k);
	const group = own === undefined ? leftOutGroup(cx, s) : own.left();
	const allOf = s.get("allOf");
	// Members are the same value: the schema's keywords apply to it too.
	const member = (m: Value, where: string) =>
		cx.withAround(s, () => inner(m, where));
	for (const [i, m] of (Array.isArray(allOf) ? allOf : []).entries())
		evaluateBoth(ev, member(m, child(child(at, "allOf"), String(i))));
	// A member, if or dependent schema evaluates where it matches.
	const branch = (
		cond: () => Ty,
		e: Evaluated,
		group?: Value[],
		nowhere?: () => boolean,
	): void => {
		for (const k of e.keys) ev.keys.add(k);
		ev.branches.push({ cond, ev: e, group, nowhere });
	};
	const around = [s, ...cx.around];
	for (const key of ["oneOf", "anyOf"]) {
		const members = s.get(key);
		if (!Array.isArray(members)) continue;
		const tys = later(cx, () =>
			membersIn(cx, s, members, group, child(at, key)),
		);
		// A oneOf member that admits no value the others do not (`oneOfMembers`) matches
		// nowhere; its members' types are read here for that only.
		const alone = later(cx, () =>
			cx.diags.muted(() =>
				oneOfMembers(
					cx,
					members,
					membersIn(cx, s, members, group, child(at, key)),
					group,
					s.get("properties"),
					around,
				),
			),
		);
		for (const [i, m] of members.entries())
			branch(
				() => tys()[i] as Ty,
				member(m, child(child(at, key), String(i))),
				members,
				key === "oneOf" ? () => (alone()[i] as Ty).kind === "never" : undefined,
			);
	}
	const cond = s.get("if");
	if (cond !== undefined) {
		const then = s.get("then") ?? true;
		const otherwise = s.get("else") ?? true;
		const not = refuted(cx, cond, [s, ...cx.around]);
		const tys = later(
			cx,
			() =>
				membersIn(cx, s, [cond, then, otherwise], group, at, [
					"if",
					"then",
					"else",
				]) as [Ty, Ty, Ty],
		);
		// if and then evaluate where if admits the value; else where it does not.
		const both = member(cond, child(at, "if"));
		// Where if evaluates what the schema does not evaluate anyway, then holds there.
		const ifAdds =
			(!ev.all &&
				(both.all ||
					both.patterns.length > 0 ||
					[...both.names].some(
						(n) => !ev.names.has(n) && !ev.patterns.some((p) => matches(p, n)),
					))) ||
			(!ev.rest &&
				(both.rest || both.length > ev.length || both.contained.length > 0)) ||
			both.branches.length > 0;
		const thenEv = member(then, child(at, "then"));
		evaluateBoth(both, thenEv);
		branch(() => inter([tys()[0], tys()[1]]), both);
		// Where no type says which values if does not admit, else evaluates wherever it matches.
		if (not !== undefined || otherwise !== true)
			branch(
				() => inter([not ?? UNKNOWN, tys()[2]]),
				member(otherwise, child(at, "else")),
			);
		// Without else, then is read where if and then evaluate, though no type says where if fails.
		else if (ifAdds || evaluatesAny(thenEv)) cx.diags.thenRead(child(at, "if"));
	}
	const ds = s.get("dependentSchemas");
	for (const [k, d] of ds instanceof JsonObject ? ds.entries : [])
		branch(
			() => ({
				kind: "object",
				props: [present(k, UNKNOWN)],
			}),
			member(d, child(child(at, "dependentSchemas"), k)),
		);
	return ev;
}

/** The conditions under which some branch of `ev` evaluates `key`. */
export function evaluating(ev: Evaluated, key: string): Ty[] {
	return matching(ev).flatMap(({ cond, ev: e }) =>
		e.all || e.names.has(key) || e.patterns.some((p) => matches(p, key))
			? [cond()]
			: evaluating(e, key).map((c) => inter([cond(), c])),
	);
}

/**
 * What evaluates the items where `cond` holds: the first `length`, or every one (`rest`),
 * and those the `contains` of the schemas in `contained` match.
 */
export interface ItemsEvaluated {
	cond: () => Ty;
	length: number;
	rest: boolean;
	contained: Holder[];
}

/**
 * A branch and what evaluates the items where it matches: whether it is one of the
 * schema's own (`top`, not a member's), and the `oneOf` / `anyOf` members the top branch
 * it is in is one of (`group`; undefined for `if` / `then` / `else` and dependent schemas).
 */
export interface BranchItems extends ItemsEvaluated {
	top: boolean;
	group: Value[] | undefined;
}

/** A case of what evaluates the items: the branches that match in it (`parts`). */
export interface ItemsCase extends ItemsEvaluated {
	parts: BranchItems[];
}

/** Each branch of `ev` and what evaluates the items where it matches, with what the branches it is in evaluate. */
function evaluatingItems(
	ev: Evaluated,
	length: number,
	contained: Holder[],
	top = true,
	group: Value[] | undefined = undefined,
): BranchItems[] {
	return matching(ev).flatMap((b) => {
		const n = Math.max(length, b.ev.length);
		const c = [...contained, ...b.ev.contained];
		const g = top ? b.group : group;
		const own = { cond: b.cond, length: n, rest: b.ev.rest, contained: c };
		return [
			{ ...own, top, group: g },
			...evaluatingItems(b.ev, n, c, false, g).map((x) => ({
				...x,
				cond: () => inter([b.cond(), x.cond()]),
			})),
		];
	});
}

/**
 * What evaluates the items of a value `ev` is read for, in each case that can be: where
 * it matches, and where each set of branches whose `contains` evaluates (which can match
 * together) and one other branch matches. A branch that evaluates a prefix or every item
 * needs no other such branch beside it: the longest is enough. undefined where branches
 * with `contains` make more than `MAX_CASES` cases.
 */
function itemCases(
	ev: Evaluated,
): { branches: BranchItems[]; cases: ItemsCase[] } | undefined {
	const branches = evaluatingItems(ev, ev.length, []);
	const counting = branches.filter((b) => b.contained.length > 0);
	const others = branches.filter((b) => b.contained.length === 0);
	const size = 2 ** counting.length * (others.length + 1);
	if (counting.length > 0 && size > MAX_CASES) return undefined;
	const both = (a: ItemsCase, b: BranchItems): ItemsCase => ({
		cond: () => inter([a.cond(), b.cond()]),
		length: Math.max(a.length, b.length),
		rest: a.rest || b.rest,
		contained: [...a.contained, ...b.contained],
		parts: [...a.parts, b],
	});
	let cases: ItemsCase[] = [
		{
			cond: () => UNKNOWN,
			length: ev.length,
			rest: ev.rest,
			contained: ev.contained,
			parts: [],
		},
	];
	for (const b of counting) cases = [...cases, ...cases.map((c) => both(c, b))];
	return {
		branches,
		cases: cases.flatMap((c) => [c, ...others.map((b) => both(c, b))]),
	};
}
