// `oneOf`: a value only one member admits.
//
// A TypeScript union admits a value any member admits. Where TypeScript can say what a
// member does not admit, each member leaves out what another admits too: among members
// that ask only for keys, the objects with all of another's (`exclusive`), a value two
// members list (`shared`), and otherwise what the other members do not leave (`apart`).

import { get, JsonObject, stringsIn, type Value } from "../input/json.ts";
import {
	isAnnotation,
	lone,
	REFS,
	refsAndAnnotations,
} from "../input/vocab.ts";
import { inter, union } from "../ty/algebra.ts";
import { jsonValueKey, literal, literalValue } from "../ty/literal.ts";
import {
	absent,
	NEVER,
	type Prop,
	type Ty,
	UNKNOWN,
	unionMembers,
	type ValueKind,
} from "../ty/ty.ts";
import { keyless, meets, memberKinds } from "../ty/value-kinds.ts";
import { accepts, sameValue } from "./accepts.ts";
import { isUntypedFile } from "./binary.ts";
import type { Ctx, Reader } from "./ctx.ts";
import { alone, kindsBeside, kindsSaid, typeKinds } from "./kinds.ts";
import { once } from "./lazy.ts";
import { type FileKinds, refuted } from "./not.ts";

/**
 * oneOf admits a value only one member admits, so a value (a literal, `null`, an object
 * or array) two members list is in neither. It is left out of the members that list it;
 * one that admits it by its kind (`string` for `"a"`, an object type for `{ a: 1 }`)
 * keeps it in their union, as TypeScript cannot leave it out of that; `boolean` is
 * `true | false`, which it can. A member counts a value only where its schema (of
 * `schemas`) says it admits it (`accepts`): its type admits more where TypeScript cannot
 * say what a keyword leaves out (an `if` it ignores). Other members, refs among them,
 * are not counted.
 */
export function shared(cx: Reader, schemas: Value[], tys: Ty[]): Ty[] {
	// A value by its value (`1` is `1.0`, `{ a, b }` is `{ b, a }`), so that each is counted once per member.
	const key = jsonValueKey;
	const values = tys.flatMap(unionMembers);
	const members = tys.map((t) => booleansListed(unionMembers(t), values));
	// The members that list each value, and of those listed by two, the members whose
	// schema admits it.
	const count = (admitted: (i: number, m: Ty) => boolean) => {
		const counts = new Map<string, number>();
		for (const [i, ms] of members.entries())
			for (const [k, m] of new Map(ms.map((m) => [key(m), m])))
				if (k !== undefined && admitted(i, m))
					counts.set(k, (counts.get(k) ?? 0) + 1);
		return new Set([...counts].filter(([, n]) => n > 1).map(([k]) => k));
	};
	const listedTwice = count(() => true);
	if (listedTwice.size === 0) return tys;
	const drop = count((i, m) => {
		if (!listedTwice.has(key(m) as string)) return false;
		const s = schemas[i];
		return s instanceof JsonObject && accepts(cx, s, literalValue(m)) === true;
	});
	if (drop.size === 0) return tys;
	return members.map((ms) =>
		union(ms.filter((m) => !drop.has(key(m) as string))),
	);
}

/**
 * The types of a `oneOf`'s members, each admitting the values no other member admits,
 * where TypeScript can say those (`exclusive`, `shared`, `apart`). `left` are the keys
 * left out of this view, `declared` the `properties` of the schema the `oneOf` is in, and
 * `parents` the schemas that read the same value.
 */
export function oneOfMembers(
	cx: Ctx,
	members: Value[],
	tys: Ty[],
	left: ReadonlySet<string>,
	declared: Value | undefined,
	parents: Value[],
	unsaid?: Set<number>,
): Ty[] {
	// A key left out of this view is required on the other side only.
	const keys = members.map((m) =>
		keysOnly(cx, m, undefined, declared)?.filter((k) => !left.has(k)),
	);
	const each = shared(cx, members, exclusive(keys, tys));
	return apart(cx, members, each, parents, left, keys, unsaid, tys);
}

/**
 * oneOf admits a value only one member admits: each member admits the values it admits
 * that every other member does not (`refuted`, in this view), where TypeScript can say
 * those. Not where `exclusive` reads both (each asks only for `keys`), nor where the two
 * types meet nowhere, as no value is of both. `parents` are the schemas that read the
 * same value, `left` the keys left out of this view; `unsaid` gets the members a member
 * is left wider for, as TypeScript cannot say what they do not admit. `whole` are the types
 * of all each member admits, where `tys` leave out what others admit too.
 */
export function apart(
	cx: Ctx,
	members: Value[],
	tys: Ty[],
	parents: Value[],
	left: ReadonlySet<string> = new Set(),
	keys: readonly (string[] | undefined)[] = [],
	unsaid: Set<number> = new Set(),
	whole: Ty[] = tys,
): Ty[] {
	const known = new Map<number, Ty | undefined>();
	const oneSided = cx.version.requiredOneSided ? left : undefined;
	const file: FileKinds = (s, around) =>
		isUntypedFile(cx, s)
			? kindsBeside(cx, [...parents, ...around, s])
			: undefined;
	const refutes = (j: number): Ty | undefined => {
		if (!known.has(j)) {
			const m = members[j] as Value;
			known.set(j, refuted(cx, m, parents, new Set(), oneSided, file));
		}
		return known.get(j);
	};
	const kinds = members.map((m) => saidKinds(cx, m, file));
	const said = once(() => members.map((m) => kindsSaid(cx, m)));
	// Values of other kinds than objects pass a member that asks only for keys: those of a
	// kind another member admits every value of match both.
	const inBoth = (m: Ty, i: number) =>
		memberKinds(m)?.every((k) => k !== "object" && !alone(said(), i, k));
	// Whether a member asks for all the keys another does and more: what it admits, that
	// other does, so leaving that one's out leaves out this one's.
	const within = once(() =>
		keys.map(
			(own) =>
				own !== undefined &&
				keys.some(
					(ks) =>
						ks !== undefined &&
						ks.length < own.length &&
						ks.every((key) => own.includes(key)),
				),
		),
	);
	return tys.map((ty, i) => {
		const t =
			keys[i] === undefined
				? ty
				: union(unionMembers(ty).filter((m) => !inBoth(m, i)));
		const asked: number[] = [];
		const others = tys.flatMap((narrowed, j) => {
			if (j === i || (keys[i] !== undefined && keys[j] !== undefined))
				return [];
			const u = within()[j] ? narrowed : (whole[j] as Ty);
			if (apartKinds(kinds[i], kinds[j]) || inter([t, u]).kind === "never")
				return [];
			const l = refutes(j);
			if (l === undefined) asked.push(j);
			return l === undefined ? [] : [l];
		});
		const out = others.length === 0 ? t : inter([t, ...others]);
		// A member left wider for what another does not admit, which TypeScript cannot say.
		if (out.kind !== "never") for (const j of asked) unsaid.add(j);
		return out;
	});
}

/**
 * The kinds a schema's `type` says it is, or that of the one schema it is a reference
 * to (see `Resolver.onlyTarget`), or for a `file` without one, those it is of; undefined
 * where none says, or one is reached again.
 */
function saidKinds(
	cx: Ctx,
	s: Value,
	file: FileKinds,
	seen: ReadonlySet<string> = new Set(),
): readonly string[] | undefined {
	if (!(s instanceof JsonObject)) return undefined;
	if (cx.refs.onlyTarget(s) === undefined)
		return file(s, []) ?? typeKinds(cx, s);
	return cx.refs.pathTargets(
		s,
		seen,
		(t, path) =>
			saidKinds(cx, t.value, (x, around) => file(x, [s, ...around]), path),
		undefined,
	)[0];
}

/** Whether no value is of kinds `a` and of kinds `b` both (see `meets`). */
function apartKinds(
	a: readonly string[] | undefined,
	b: readonly string[] | undefined,
): boolean {
	if (a === undefined || b === undefined) return false;
	return !a.some((x) => b.some((y) => meets(x as ValueKind, y as ValueKind)));
}

/** `members`, `boolean` among them as `true` and `false` where `values` has one of them: TypeScript can leave either out. */
export function booleansListed(members: Ty[], values: readonly Ty[]): Ty[] {
	const isBoolean = (t: Ty) =>
		t.kind === "lit" && (t.text === "true" || t.text === "false");
	if (!values.some(isBoolean)) return members;
	return members.flatMap((m) =>
		m.kind === "boolean" ? [literal(true), literal(false)] : [m],
	);
}

/**
 * oneOf admits a value only one member admits. A member that asks nothing but some
 * keys (`{ required: [a] }`) does not admit exactly the objects without one of them.
 * So among such members, each lacks one of the keys each other requires: `b?: never`,
 * or `({ b?: never } | { c?: never })` for `required: [b, c]`, with `b?: unknown;
 * c?: unknown` so that an object literal with one of them is not excess. One that has
 * all of another's keys admits no object. Values of other kinds, which have no keys, and
 * other members stay as they are here (see `apart`). `keys` are those each member asks
 * for, undefined where it asks more.
 */
function exclusive(keys: (string[] | undefined)[], tys: Ty[]): Ty[] {
	const without = (key: string, ty: Ty): Prop => ({ key, ty, optional: true });
	return tys.map((t, i) => {
		const own = keys[i];
		if (own === undefined) return t;
		const rest = unionMembers(t).filter(keyless);
		// Each key another member requires: never here, or unknown where only one of several must lack.
		const others = new Map<string, Ty>();
		const either: Ty[] = [];
		const missing = keys.flatMap((other, j) =>
			j === i || other === undefined
				? []
				: [other.filter((k) => !own.includes(k))],
		);
		if (missing.some((m) => m.length === 0)) return union(rest);
		for (const m of missing)
			if (m.length === 1) others.set(m[0] as string, NEVER);
		for (const m of missing) {
			// It lacks one of them already where it lacks a key alone.
			if (m.some((k) => others.get(k) === NEVER)) continue;
			for (const k of m) others.set(k, UNKNOWN);
			either.push(union(m.map(absent)));
		}
		if (others.size === 0) return t;
		const props = [...others].map(([k, ty]) => without(k, ty));
		return union([inter([t, { kind: "object", props }, ...either]), ...rest]);
	});
}

/**
 * The keys a schema requires, when that is all it asks of an object: `required` (none
 * for an empty one), `type: object` and properties that admit any value or, in the
 * member itself, restate the property `declared` beside the `oneOf`, with annotations, an
 * object with one of them at least (none where `required` is absent); a `$ref` or
 * `$dynamicRef`, with annotations at most, to such a schema (see `Resolver.onlyTarget`); or in
 * 3.1 and 3.2, such keywords next to references to such schemas, which require their keys
 * too. One reached again on the way (`seen`), which is an error, is none.
 */
function keysOnly(
	cx: Reader,
	s: Value,
	seen: ReadonlySet<string> = new Set(),
	declared?: Value,
): string[] | undefined {
	if (!(s instanceof JsonObject)) return undefined;
	// The keys each reference's target requires; undefined where one requires more, or is
	// reached again on the way.
	const reached = (): string[] | undefined => {
		const each = cx.refs.pathTargets(
			s,
			seen,
			(t, path) => keysOnly(cx, t.value, path),
			undefined,
		);
		return each.includes(undefined) ? undefined : (each as string[][]).flat();
	};
	// In 3.0 the keywords next to $ref are ignored.
	if (cx.refs.onlyTarget(s) !== undefined) return reached();
	const allowed = s.entries.every(
		([k, x]) =>
			REFS.has(k) ||
			k === "required" ||
			isAnnotation(k) ||
			lone(s, k) ||
			(k === "type" && x === "object") ||
			(k === "properties" &&
				x instanceof JsonObject &&
				x.entries.every(
					([key, ps]) =>
						admitsAnyValue(cx, ps) || restates(ps, get(declared, key)),
				)),
	);
	const keys = allowed ? reached() : undefined;
	// Annotations alone admit every value, not only objects.
	const object =
		cx.refs.reached(s).length > 0 ||
		["required", "type", "properties"].some((k) => s.get(k) !== undefined);
	if (keys === undefined || !object) return undefined;
	const own = stringsIn(s.get("required"));
	// A key the target and the keywords next to it both require is one key.
	return [...new Set([...keys, ...own])];
}

/**
 * Whether a property schema of a `oneOf` member asks nothing its declaration beside the
 * `oneOf` (`declared`) does not: it has the same keywords with equal values, annotations
 * aside. Both are in the same schema resource, so equal references reach the same schema.
 * Fewer keywords may ask more, as `additionalProperties: false` without `properties`; a
 * `lone` `if` counts, which evaluates beside `unevaluatedProperties`.
 */
function restates(s: Value, declared: Value | undefined): boolean {
	if (!(s instanceof JsonObject && declared instanceof JsonObject))
		return false;
	const within = (a: JsonObject, b: JsonObject) =>
		a.entries.every(([k]) => {
			if (isAnnotation(k)) return true;
			const x = b.get(k);
			return x !== undefined && sameValue(a.get(k) as Value, x);
		});
	return within(s, declared) && within(declared, s);
}

/**
 * Whether a schema admits every value: `true`, annotations alone, or a `$ref` or
 * `$dynamicRef` to such a schema next to them (next to anything, for a 3.0 `$ref`). A
 * schema reached again on the way (`seen`), which is an error, is not one.
 */
function admitsAnyValue(
	cx: Reader,
	s: Value,
	seen: ReadonlySet<string> = new Set(),
): boolean {
	if (s === true) return true;
	if (!(s instanceof JsonObject)) return false;
	if (cx.version.readsSiblings(s) && !refsAndAnnotations(s)) return false;
	return cx.refs
		.pathTargets(s, seen, (t, path) => admitsAnyValue(cx, t.value, path), false)
		.every(Boolean);
}
