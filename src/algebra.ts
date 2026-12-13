// The algebra of types: `union` and `inter` build them normalized, narrowing sets of
// values by the kinds of value around them (`narrow`).

import {
	isLiteralObject,
	jsonValueKey,
	literalObject,
	valueKey,
} from "./literal.ts";
import {
	admitsText,
	combinations,
	equal,
	type Keyed,
	MAX_COMBINATIONS,
	NEVER,
	NON_NULLISH,
	NULL,
	type Prop,
	type RefTy,
	STRING,
	type Ty,
	UNKNOWN,
} from "./ty.ts";
import {
	KIND_TY,
	kindSet,
	kindsOf,
	meet,
	meets,
	memberKinds,
	ofKinds,
	type ValueKind,
	valueKind,
} from "./value-kinds.ts";

/** `{} | null`: any JSON value. */
const ANY_JSON: Ty = { kind: "union", items: [NON_NULLISH, NULL] };

/**
 * Adds `{} | null` to each key a JSON object must have (`Prop.present`) whose type
 * admits any value (`any`): such a type admits `undefined` in TypeScript, which would
 * stay in the type another member gives (`{ a?: string } & { a: unknown }` reads `a`
 * as `string | undefined`), while JSON has no `undefined`. `unknown` becomes `{} | null`.
 * A type with no such key is kept as it is.
 */
export function presentKeys(t: Ty, any: (t: Ty) => boolean): Ty {
	// Each part gone through; unchanged, the type is itself, and what is known of it stays.
	let changed = false;
	// The items of a long tuple are one type, gone through once.
	let last: Ty | undefined;
	let lastOut = t;
	const go = (u: Ty) => {
		if (u !== last) {
			last = u;
			lastOut = presentKeys(u, any);
		}
		if (lastOut !== u) changed = true;
		return lastOut;
	};
	const props = (ps: Prop[]) =>
		ps.map((p) => {
			const ty = go(p.ty);
			if (!p.present || !any(ty)) return ty === p.ty ? p : { ...p, ty };
			changed = true;
			return { ...p, ty: inter([ty, ANY_JSON]) };
		});
	let out: Ty = t;
	switch (t.kind) {
		case "array": {
			const elem = go(t.elem);
			if (changed) out = { kind: "array", elem };
			break;
		}
		case "tuple": {
			const items = t.items.map(go);
			const rest = t.rest === undefined ? undefined : go(t.rest);
			if (changed)
				out =
					rest === undefined
						? { kind: "tuple", items, min: t.min }
						: { kind: "tuple", items, min: t.min, rest };
			break;
		}
		case "object": {
			const ps = props(t.props);
			if (changed) out = { kind: "object", props: ps };
			break;
		}
		case "map": {
			const ps = props(t.props);
			const keyed = t.keyed?.map((k) => ({ key: k.key, ty: go(k.ty) }));
			const index = t.index === undefined ? undefined : go(t.index);
			if (changed)
				out = {
					kind: "map",
					props: ps,
					...(keyed === undefined ? {} : { keyed }),
					...(index === undefined ? {} : { index }),
				};
			break;
		}
		case "union":
		case "inter": {
			const items = t.items.map(go);
			if (changed) out = { kind: t.kind, items };
			break;
		}
	}
	return out;
}

/**
 * Collects distinct members: literals by their text through a Set (enums can have
 * thousands), other types by their structure: a few one by one (`same`), past `FEW` by
 * their keys (`structure`) through a Set (unions of thousands of tuples are built too).
 */
function distinct(): { out: Ty[]; add: (t: Ty) => void } {
	const out: Ty[] = [];
	// Made when first needed: most unions and intersections have few members, and no literal.
	let texts: Set<string> | undefined;
	let others = 0;
	let keys: Set<string> | undefined;
	const add = (t: Ty): void => {
		if (t.kind === "lit") {
			texts ??= new Set();
			if (texts.has(t.text)) return;
			texts.add(t.text);
		} else if (keys === undefined) {
			for (const o of out) if (same(o, t)) return;
			out.push(t);
			if (++others >= FEW)
				keys = new Set(
					out.flatMap((o) => (o.kind === "lit" ? [] : [structure(o)])),
				);
			return;
		} else {
			const key = structure(t);
			if (keys.has(key)) return;
			keys.add(key);
		}
		out.push(t);
	};
	return { out, add };
}

/** How many members other than literals `distinct` compares one by one. */
const FEW = 16;

/**
 * A key that is equal for types TypeScript reads as one: equal by structure (references to
 * the two views of a schema differ), an object type's properties, a map's index signatures
 * and the members of a union or intersection in any order. Strings in it are JSON, so the
 * key of a member does not run into the next one's. Remembered: a type is never changed
 * once built.
 */
const structure = (t: Ty): string => {
	let key = structures.get(t);
	if (key === undefined) {
		key = structureOf(t);
		structures.set(t, key);
	}
	return key;
};

const structures = new WeakMap<Ty, string>();

function structureOf(t: Ty): string {
	const list = (ts: Ty[]) => ts.map(structure).join(",");
	const set = (keys: string[]) =>
		keys.length < 2 ? (keys[0] ?? "") : keys.sort().join(",");
	const props = (ps: Prop[]) =>
		set(
			ps.map(
				(p) =>
					`${JSON.stringify(p.key)}${p.optional ? "?" : ""}${p.present ? "!" : ""}${p.doc === undefined ? "" : JSON.stringify(p.doc)}:${structure(p.ty)}`,
			),
		);
	switch (t.kind) {
		case "lit":
		case "template":
			return `${t.kind}${JSON.stringify(t.text)}`;
		case "ref":
			return `ref${JSON.stringify(t.schema)}${t.view}`;
		case "opRef":
			return `opRef${JSON.stringify(t.id)}`;
		case "array":
			return `array(${structure(t.elem)})`;
		case "tuple":
			return `tuple${t.min}(${list(t.items)}${t.rest === undefined ? "" : `;${structure(t.rest)}`})`;
		case "object":
			return `object(${props(t.props)})`;
		case "map":
			return `map(${props(t.props)};${set(signatures(t).map((k) => `${structure(k.key)}:${structure(k.ty)}`))})`;
		case "union":
		case "inter":
			return `${t.kind}(${set(t.items.map(structure))})`;
		default:
			return t.kind;
	}
}

type MapTy = Extract<Ty, { kind: "map" }>;

/** A map's index signatures; `[key: string]` is the one keyed by `string`. */
const signatures = (t: MapTy): Keyed[] => [
	...(t.keyed ?? []),
	...(t.index === undefined ? [] : [{ key: STRING, ty: t.index }]),
];

/**
 * Whether two types have one structure (`structure` gives them one key), compared without
 * keys: in order where the order is the type's, as sets where TypeScript reads none.
 */
function same(a: Ty, b: Ty): boolean {
	if (a === b) return true;
	if (a.kind !== b.kind) return false;
	switch (a.kind) {
		case "array":
			return same(a.elem, (b as typeof a).elem);
		case "tuple": {
			const c = b as typeof a;
			return (
				a.min === c.min &&
				a.items.length === c.items.length &&
				a.items.every((t, i) => same(t, c.items[i] as Ty)) &&
				(a.rest === undefined
					? c.rest === undefined
					: c.rest !== undefined && same(a.rest, c.rest))
			);
		}
		case "object":
			return sameProps(a.props, (b as typeof a).props);
		case "map": {
			const c = b as typeof a;
			return (
				sameProps(a.props, c.props) &&
				sameSet(
					signatures(a),
					signatures(c),
					(x, y) => same(x.key, y.key) && same(x.ty, y.ty),
				)
			);
		}
		case "union":
		case "inter": {
			const c = b as typeof a;
			if (a.items.length !== c.items.length) return false;
			const i = a.items.findIndex((t, j) => !same(t, c.items[j] as Ty));
			if (i < 0) return true;
			// Out of order: a member the other lacks tells them apart without keys.
			const t = a.items[i] as Ty;
			if (!c.items.some((u) => same(t, u))) return false;
			return a.items.length < FEW
				? sameSet(a.items, c.items, same)
				: structure(a) === structure(c);
		}
		default:
			return equal(a, b);
	}
}

const sameProp = (p: Prop, q: Prop): boolean =>
	p.key === q.key &&
	p.optional === q.optional &&
	p.present === q.present &&
	p.doc === q.doc &&
	same(p.ty, q.ty);

/**
 * Whether two object types have the same properties, in any order: in order first; a key
 * is an object type's once, so another property at the same key tells them apart, and a
 * key the other lacks too.
 */
function sameProps(x: Prop[], y: Prop[]): boolean {
	if (x.length !== y.length) return false;
	const i = x.findIndex((p, j) => !sameProp(p, y[j] as Prop));
	if (i < 0) return true;
	const p = x[i] as Prop;
	if (p.key === (y[i] as Prop).key || !y.some((q) => q.key === p.key))
		return false;
	const byKey = new Map(y.map((q) => [q.key, q]));
	return x.every((p) => {
		const q = byKey.get(p.key);
		return q !== undefined && sameProp(p, q);
	});
}

/** Whether two lists have the same members, in any order (each list has a member once). */
const sameSet = <T>(x: T[], y: T[], eq: (a: T, b: T) => boolean): boolean =>
	x.length === y.length && x.every((a) => y.some((b) => eq(a, b)));

/**
 * Builds a normalized union: flattens, removes duplicates, `never` and literals a
 * primitive member already admits (`string | ""` is `string`), collapses to
 * `unknown` if any member is `unknown`, and unwraps a single member.
 */
export function union(items: Ty[]): Ty {
	const members = distinct();
	const push = (t: Ty): void => {
		if (t.kind === "union") t.items.forEach(push);
		else if (t.kind !== "never") members.add(t);
	};
	items.forEach(push);
	let out = members.out;
	if (out.some((t) => t.kind === "unknown")) return UNKNOWN;
	// A literal is no kind type; a union of thousands of them has none to read.
	const kinds = out.flatMap((t) =>
		t.kind === "lit" ? [] : (kindsOf(t) ?? []),
	);
	// `number` admits every whole number; a primitive admits its literals, `string` its
	// templates, `Record<string, unknown>` every object type and `unknown[]` every array.
	if (kinds.length > 0)
		out = out.filter((t) =>
			t.kind === "integer"
				? !kinds.includes("number")
				: t.kind === "template"
					? !kinds.includes("string")
					: t.kind === "object" || t.kind === "map"
						? !kinds.includes("object")
						: t.kind === "tuple" ||
								(t.kind === "array" && t.elem.kind !== "unknown")
							? !kinds.includes("array")
							: t.kind !== "lit" || !ofKinds(kinds, t),
		);
	if (out.length === 0) return NEVER;
	const [only] = out;
	return out.length === 1 && only !== undefined
		? only
		: { kind: "union", items: out };
}

/**
 * Builds a normalized intersection: flattens, removes duplicates and `unknown`,
 * narrows sets of values by the kinds of value around them (see `narrow`),
 * collapses to `never` if any member is `never`, and unwraps a single member.
 */
export function inter(items: Ty[]): Ty {
	const members = distinct();
	const push = (t: Ty): void => {
		if (t.kind === "inter") t.items.forEach(push);
		else if (t.kind !== "unknown") members.add(t);
	};
	items.forEach(push);
	const out = members.out;
	// One type meets nothing: it is as it was built.
	if (out.length === 1) return out[0] as Ty;
	const arrays = out.filter(isArrayTy);
	if (arrays.length > 1)
		return inter([...out.filter((t) => !isArrayTy(t)), meetArrays(arrays)]);
	// A union with arrays meets the other arrays member by member, so that their items
	// read as both say: `(string | unknown[]) & (string | string[])` is `string | string[]`;
	// past MAX_COMBINATIONS combinations of their members they stay as they are (below).
	// One array at most is not in a union (above), so two of them are a union and another.
	const arrayish = out.filter(hasArray);
	if (
		arrayish.length > 1 &&
		arrayish.reduce((n, t) => n * memberCount(t), 1) <= MAX_COMBINATIONS
	) {
		const combos = arrayish.reduce<Ty[][]>(
			(acc, t) =>
				acc.flatMap((c) =>
					(t.kind === "union" ? t.items : [t]).map((m) => [...c, m]),
				),
			[[]],
		);
		return inter([
			...out.filter((t) => !arrayish.includes(t)),
			union(combos.map((c) => inter(c))),
		]);
	}
	const merged = mergeObjects(out);
	if (merged !== out) return inter(merged);
	// A union of object types meets the object type next to it member by member, each
	// one object type: `{ a?: A } & ({ b: B } | { c: C })` is `{ a?: A; b: B } | { a?: A; c: C }`.
	const objects = out.find((t) => t.kind === "object");
	const alternatives = out.find(
		(t): t is Extract<Ty, { kind: "union" }> =>
			t.kind === "union" && t.items.every((m) => m.kind === "object"),
	);
	if (objects !== undefined && alternatives !== undefined) {
		const rest = out.filter((t) => t !== alternatives && t !== objects);
		return inter([
			...rest,
			union(alternatives.items.map((m) => inter([objects, m]))),
		]);
	}
	const narrowed = prune(narrow(out));
	// Narrowing can make members equal (`"a" & ("a" | 1) & string`); normalize again.
	// Each round drops a member or shrinks a set of values, so this ends.
	if (narrowed !== out) return inter(narrowed);
	const byKind = meetByKind(out);
	if (byKind !== undefined) return byKind;
	if (out.some((t) => t.kind === "never")) return NEVER;
	// Members of kinds no value has both of meet nowhere: `null & string[]`.
	const kinds = out.map(kindSet).filter((k) => k !== undefined);
	if (
		kinds.some((a, i) =>
			kinds
				.slice(i + 1)
				.some((b) => !a.some((x) => b.some((y) => meets(x, y)))),
		)
	)
		return NEVER;
	if (out.length === 0) return UNKNOWN;
	// TypeScript builds the union of every combination of the unions' members (and of the
	// strings of templates, and of the components references are): past MAX_COMBINATIONS,
	// those of the most are left out, as many as that takes, but one. Where a reference's are not
	// known yet, nor are the kinds that leave members out, so the intersection waits for
	// them (`withRefKinds`).
	if (out.reduce((n, t) => n * combinations(t), 1) > MAX_COMBINATIONS) {
		if (!final && out.some(refersDeep)) {
			const waiting: Ty = { kind: "inter", items: out };
			deferred.add(waiting);
			metRefs++;
			return waiting;
		}
		widened++;
		const left = [...out];
		while (
			left.length > 1 &&
			left.reduce((n, t) => n * combinations(t), 1) > MAX_COMBINATIONS
		) {
			const most = left.reduce((a, b) =>
				combinations(b) > combinations(a) ? b : a,
			);
			left.splice(left.indexOf(most), 1);
		}
		return inter(left);
	}
	if (meetsNowhere(out)) return NEVER;
	if (out.some(holdsRef)) metRefs++;
	return { kind: "inter", items: out };
}

/**
 * Whether no value is of all these types: every combination of their unions' members,
 * each reference written out where `type` is given, meets nowhere (`inter` is `never`);
 * an intersection `inter` keeps has MAX_COMBINATIONS of them at most. TypeScript keeps
 * such an intersection as it is: `({ b?: never } | { b?: string }) & { b: number }`
 * admits nothing.
 */
export function meetsNowhere(items: Ty[], type?: (r: RefTy) => Ty): boolean {
	const rows = items.map((t) => (t.kind === "union" ? t.items : [t]));
	const written = (m: Ty): Ty =>
		m.kind === "ref" && type !== undefined ? type(m) : m;
	if (!rows.some((ms) => ms.length > 1 || ms.some((m) => written(m) !== m)))
		return false;
	const combos = rows.reduce<Ty[][]>(
		(acc, ms) => acc.flatMap((c) => ms.map((m) => [...c, written(m)])),
		[[]],
	);
	return combos.every((c) => inter(c).kind === "never");
}

/** The members of a union, one for any other type. */
const memberCount = (t: Ty): number =>
	t.kind === "union" ? t.items.length : 1;

/**
 * Whether references' kinds and combinations are known (`withRefKinds`), so that no
 * intersection waits for them.
 */
let final = false;

/** Builds a type with references' kinds and combinations known (see `final`). */
export function asFinal<T>(build: () => T): T {
	const was = final;
	final = true;
	try {
		return build();
	} finally {
		final = was;
	}
}

/** The intersections built before their references' combinations were known. */
const deferred = new WeakSet<Ty>();

/** Whether an intersection was built before its references' combinations were known. */
export const isDeferred = (t: Ty): boolean => deferred.has(t);

/** Whether a type has a reference, as a part or a member of one, at any depth. */
const refersDeep = (t: Ty): boolean =>
	t.kind === "ref" ||
	((t.kind === "union" || t.kind === "inter") && t.items.some(refersDeep));

/** How many intersections have left out unions past `MAX_COMBINATIONS`. */
let widened = 0;

/**
 * Builds a type, and says whether an intersection in it left out unions past
 * `MAX_COMBINATIONS`, but in types built within it the same way, which say so themselves.
 */
export function leavingOut<T>(build: () => T): [T, boolean] {
	const was = widened;
	widened = 0;
	try {
		const built = build();
		return [built, widened > 0];
	} finally {
		widened = was;
	}
}

/**
 * How many intersections have met a reference whose kinds are not known yet, as a part
 * or a member of one: a type built while it stays the same has none for `withRefKinds`
 * to build again.
 */
let metRefs = 0;

/** `metRefs`, read before and after a type is built. */
export const refsMet = (): number => metRefs;

const unkinded = (t: Ty): boolean => t.kind === "ref" && t.kinds === undefined;

const holdsRef = (t: Ty): boolean =>
	unkinded(t) || (t.kind === "union" && t.items.some(unkinded));

/**
 * Unions whose members are each of one kind meet kind by kind, the members of a kind
 * those of the others that it meets: `({ a?: A } | string) & ({ a: A } | { a?: never } | "")`
 * is `{ a: A } | { a?: never } | ""`. TypeScript does not read every type met with one of
 * another kind as `never`: `string & { a?: never }` admits every string. undefined where a
 * member is of no one kind, or none is a union.
 */
function meetByKind(items: Ty[]): Ty | undefined {
	if (!items.some((t) => t.kind === "union")) return undefined;
	// Each type's members, by kind in the order they come.
	const rows: Map<ValueKind, Ty[]>[] = [];
	for (const t of items) {
		const row = new Map<ValueKind, Ty[]>();
		for (const m of t.kind === "union" ? t.items : [t]) {
			const k = memberKinds(m);
			if (k?.length !== 1) return undefined;
			const kind = k[0] as ValueKind;
			const same = row.get(kind);
			if (same === undefined) row.set(kind, [m]);
			else same.push(m);
		}
		rows.push(row);
	}
	// Of kinds that all meet, each type is met as a whole.
	const kinds = new Set(rows.flatMap((row) => [...row.keys()]));
	if ([...kinds].every((a) => [...kinds].every((b) => meets(a, b))))
		return undefined;
	const [first, ...rest] = rows as [
		Map<ValueKind, Ty[]>,
		...Map<ValueKind, Ty[]>[],
	];
	// `integer` meets `number`: the whole numbers of a type of numbers.
	const meeting = (row: Map<ValueKind, Ty[]>, kind: ValueKind): Ty =>
		union([...row].flatMap(([k, ms]) => (meets(k, kind) ? ms : [])));
	return union(
		[...first].map(([kind, ms]) =>
			inter([union(ms), ...rest.map((row) => meeting(row, kind))]),
		),
	);
}

type ArrayTy = Extract<Ty, { kind: "array" | "tuple" }>;

const isArrayTy = (t: Ty): t is ArrayTy =>
	t.kind === "array" || t.kind === "tuple";

/** An array or tuple, or a union with one. */
const hasArray = (t: Ty): boolean =>
	isArrayTy(t) || (t.kind === "union" && t.items.some(isArrayTy));

/**
 * Object types are one object type: each property's types met, required where one
 * requires it (so that the items of arrays read as both say: TypeScript reads an item
 * of `A[] & B[]` as `A`). A required property that admits nothing admits no object.
 * Returns `items` itself when there is one object type at most.
 */
function mergeObjects(items: Ty[]): Ty[] {
	const objects = items.filter(
		(t): t is Extract<Ty, { kind: "object" }> => t.kind === "object",
	);
	if (objects.length < 2) return items;
	// The one value `literal` made, where every other object type admits it: still that value.
	const value = objects.find(isLiteralObject);
	const admits = (o: Extract<Ty, { kind: "object" }>): boolean =>
		o.props.every((p) => {
			const q = value?.props.find((q) => q.key === p.key);
			return q === undefined
				? p.optional
				: jsonValueKey(inter([q.ty, p.ty])) === jsonValueKey(q.ty);
		});
	if (value !== undefined && objects.every((o) => o === value || admits(o))) {
		// With the descriptions the other object types give its properties.
		const described = literalObject(
			value.props.map((q) => {
				const doc = objects
					.flatMap((o) => o.props)
					.find((p) => p.key === q.key && p.doc !== undefined)?.doc;
				return doc === undefined ? q : { ...q, doc };
			}),
		);
		return [...items.filter((t) => t.kind !== "object"), described];
	}
	const props: Prop[] = [];
	for (const o of objects)
		for (const p of o.props) {
			const i = props.findIndex((q) => q.key === p.key);
			const q = props[i];
			if (q === undefined) {
				props.push(p);
				continue;
			}
			props[i] = {
				...q,
				ty: inter([q.ty, p.ty]),
				optional: q.optional && p.optional,
				...(p.present ? { present: true } : {}),
				...(q.doc === undefined && p.doc !== undefined ? { doc: p.doc } : {}),
			};
		}
	if (props.some((p) => !p.optional && p.ty.kind === "never")) return [NEVER];
	return [
		...items.filter((t) => t.kind !== "object"),
		{ kind: "object", props },
	];
}

/**
 * Arrays and tuples meet item by item: `string[]` and `[unknown, unknown, ...unknown[]]`
 * are `[string, string, ...string[]]`. TypeScript reads an item of their intersection
 * as the tuple's alone (`unknown`). A tuple without `rest` closes the others at its
 * length, and requiring more items than that admits nothing.
 */
function meetArrays(arrays: ArrayTy[]): Ty {
	const rows = arrays.map((t) =>
		t.kind === "tuple" ? t : { items: [], min: 0, rest: t.elem },
	);
	const min = Math.max(...rows.map((r) => r.min));
	const closed = rows.filter((r) => r.rest === undefined);
	const length = Math.min(
		Math.max(...rows.map((r) => r.items.length)),
		...closed.map((r) => r.items.length),
	);
	if (min > length) return NEVER;
	// Below `length`, a closed tuple has the item and an open one its item or `rest`.
	const items = Array.from({ length }, (_, i) =>
		inter(rows.map((r) => r.items[i] ?? (r.rest as Ty))),
	);
	if (items.slice(0, min).some((t) => t.kind === "never")) return NEVER;
	if (closed.length > 0) return { kind: "tuple", items, min };
	const rest = inter(rows.map((r) => r.rest as Ty));
	// No item past them: `[number, ...never[]]` is `[number]`.
	if (length === 0) return { kind: "array", elem: rest };
	return rest.kind === "never"
		? { kind: "tuple", items, min }
		: { kind: "tuple", items, min, rest };
}

/**
 * An intersection of sets of JSON values, by one rule. Kind types (`string`,
 * `number | null`, `Record`) meet: K is the kinds every one allows (`integer`
 * within `number`). Sets of literals meet each other (numbers by value). Then the
 * sets of values keep what K allows, and the kind types go; with no values, one
 * type says what K is. So `type` next to `enum` gives `"a"`, not `string & "a"`,
 * and contradictions (`number & string`, `"a" & "b"`) are `never`. A template
 * is some strings: it meets kinds as `string` does and stands for them,
 * and the values next to it keep the strings it admits.
 * Returns `items` itself when nothing changes.
 */
function narrow(items: Ty[]): Ty[] {
	const strings = items.map(isStrings);
	const templates = items.filter((_, i) => strings[i]);
	const kindSets = items.map((t, i) => (strings[i] ? undefined : kindsOf(t)));
	const present: ValueKind[][] = kindSets.filter((k) => k !== undefined);
	if (templates.length > 0) present.push(["string"]);
	const kinds = present.length === 0 ? undefined : present.reduce(meet);
	const valueSets = items.map((t, i) =>
		kindSets[i] === undefined ? valuesOf(t) : undefined,
	);
	const literalSets = valueSets
		.filter(isLiterals)
		.map((v) => new Set(v.map(valueKey)));
	const keep = (m: Ty) =>
		(kinds === undefined || ofKinds(kinds, m)) &&
		(!isLiteral(m) || literalSets.every((s) => s.has(valueKey(m)))) &&
		templates.every((t) =>
			admitsText(t, JSON.parse((m as { text: string }).text)),
		);
	const hasValues = valueSets.some((v) => v !== undefined);
	let changed = false;
	let literalsSeen = false;
	let kindsSeen = false;
	const out: Ty[] = [];
	items.forEach((t, i) => {
		const values = valueSets[i];
		if (strings[i]) {
			// Values say more; kinds without strings admit none of it.
			if (hasValues || kinds?.length === 0) {
				changed = true;
				if (!hasValues) out.push(NEVER);
			} else out.push(t);
		} else if (values !== undefined) {
			if (isLiterals(values)) {
				// The first set of literals, narrowed by the others, stands for them all.
				if (literalsSeen) {
					changed = true;
					return;
				}
				literalsSeen = true;
			}
			const kept = values.filter(keep);
			if (kept.length === values.length) out.push(t);
			else {
				changed = true;
				out.push(union(kept));
			}
		} else if (kindSets[i] !== undefined) {
			if (hasValues || kindsSeen || templates.length > 0) {
				changed = true;
				return;
			}
			kindsSeen = true;
			if (present.length === 1) out.push(t);
			else {
				changed = true;
				out.push(union((kinds as ValueKind[]).map((k) => KIND_TY[k])));
			}
		} else out.push(t);
	});
	return changed ? out : items;
}

/** Whether a type admits some strings only, a template among them: `` `a${string}` ``, `` `a${string}` | "b" ``. */
function isStrings(t: Ty): boolean {
	const members = t.kind === "union" ? t.items : [t];
	return (
		members.some((m) => m.kind === "template") &&
		members.every((m) => m.kind === "template" || valueKind(m) === "string")
	);
}

/**
 * Drops the members of a union another member of the intersection rules out by kind:
 * `{ a?: string } & (Cat | string)` is `{ a?: string } & Cat`. Returns `items` itself
 * when nothing changes.
 */
function prune(items: Ty[]): Ty[] {
	if (!items.some((t) => t.kind === "union")) return items;
	const sets = items.map(kindSet);
	let changed = false;
	const out = items.map((t, i) => {
		if (t.kind !== "union") return t;
		const others = sets.filter(
			(s, j): s is ValueKind[] => j !== i && s !== undefined,
		);
		const kept = t.items.filter((m) => {
			const own = kindSet(m);
			return (
				own === undefined ||
				others.every((s) => own.some((k) => s.some((o) => meets(k, o))))
			);
		});
		if (kept.length === t.items.length) return t;
		changed = true;
		return union(kept);
	});
	return changed ? out : items;
}

/** The members of a type that lists values (literals, null, exact objects and tuples), if it is one. */
function valuesOf(t: Ty): Ty[] | undefined {
	const members = t.kind === "union" ? t.items : [t];
	return members.every((m) => valueKind(m) !== undefined || m.kind === "null")
		? members
		: undefined;
}

const isLiteral = (m: Ty): boolean => m.kind === "lit" || m.kind === "null";

const isLiterals = (v: Ty[] | undefined): v is Ty[] =>
	v?.every(isLiteral) === true;
