// The kinds of JSON value a type admits, where its form says so.

import { isWholeText } from "../input/json.ts";
import {
	BOOLEAN,
	INTEGER,
	NULL,
	NUMBER,
	RECORD,
	type RefTy,
	STRING,
	type Ty,
	UNKNOWN,
	type ValueKind,
} from "./ty.ts";

/** The type for each kind of value, which `type` names. */
export const KIND_TY: Readonly<Record<ValueKind, Ty>> = {
	string: STRING,
	number: NUMBER,
	integer: INTEGER,
	boolean: BOOLEAN,
	null: NULL,
	object: RECORD,
	array: { kind: "array", elem: UNKNOWN },
};

/** Whether a `type` names a kind of value JSON Schema has. */
export const isValueKind = (k: unknown): k is ValueKind =>
	typeof k === "string" && Object.hasOwn(KIND_TY, k);

/**
 * `f`, remembered for each union and intersection: a type is never changed once built,
 * and the normalization asks again for the same ones, unions of thousands of literals
 * among them. Other types cost less to read again than to look up.
 */
export function remembered<T>(f: (t: Ty) => T): (t: Ty) => T {
	const known = new WeakMap<Ty, T>();
	return (t) => {
		if (t.kind !== "union" && t.kind !== "inter") return f(t);
		if (known.has(t)) return known.get(t) as T;
		const r = f(t);
		known.set(t, r);
		return r;
	};
}

/** The kinds of value an "any value of these kinds" type admits: `string`, `string | null`, `Record`, `unknown[]`. */
export const kindsOf = remembered((t: Ty): ValueKind[] | undefined =>
	kindsBy(t, (m) => {
		if (
			m.kind === "string" ||
			m.kind === "number" ||
			m.kind === "integer" ||
			m.kind === "boolean" ||
			m.kind === "null"
		)
			return m.kind;
		if (m.kind === "record") return "object";
		if (m.kind === "array" && m.elem.kind === "unknown") return "array";
		return undefined;
	}),
);

/** The kind `one` gives each member of a union (or the type), if it gives every one a kind. */
function kindsBy(
	t: Ty,
	one: (m: Ty) => ValueKind | undefined,
): ValueKind[] | undefined {
	if (t.kind !== "union") {
		const k = one(t);
		return k === undefined ? undefined : ONE_KIND[k];
	}
	const kinds: ValueKind[] = [];
	for (const m of t.items) {
		const k = one(m);
		if (k === undefined) return undefined;
		kinds.push(k);
	}
	return kinds;
}

/** Each kind alone, one list for all that ask (none changes it). */
const ONE_KIND: Record<ValueKind, ValueKind[]> = {
	string: ["string"],
	number: ["number"],
	integer: ["integer"],
	boolean: ["boolean"],
	null: ["null"],
	object: ["object"],
	array: ["array"],
};

/**
 * The kind of value a type that lists values admits: a literal by its notation, any
 * tuple as an array, any object or map type as an object (not only those from
 * const / enum, so `type: string` with `properties` meets as `never`).
 */
export function valueKind(t: Ty): ValueKind | undefined {
	if (t.kind === "lit")
		return t.text.startsWith('"')
			? "string"
			: t.text === "true" || t.text === "false"
				? "boolean"
				: "number";
	if (t.kind === "tuple") return "array";
	if (t.kind === "object" || t.kind === "map") return "object";
	return undefined;
}

/**
 * The kinds of value a type admits, where its form says so: `{ a: A }` objects,
 * `string | A[]` strings and arrays, a reference those `ref` gives it. `of` reads the
 * members of an intersection or union (`kindSet` remembers them).
 */
export function kindsWith(
	t: Ty,
	ref: (r: RefTy) => ValueKind[] | undefined,
	of: (u: Ty) => ValueKind[] | undefined = (u) => kindsWith(u, ref, of),
): ValueKind[] | undefined {
	if (t.kind === "inter") {
		// The kinds every member it says them of allows.
		const sets = t.items.map(of).filter((s) => s !== undefined);
		return sets.length === 0
			? undefined
			: sets.reduce((a, b) => a.filter((k) => b.some((o) => meets(k, o))));
	}
	if (t.kind === "ref") return ref(t);
	if (t.kind !== "union") return memberKinds(t);
	const kinds = new Set<ValueKind>();
	for (const m of t.items) {
		const own = of(m);
		if (own === undefined) return undefined;
		for (const k of own) kinds.add(k);
	}
	return [...kinds];
}

/** `kindsWith`, a reference of the kinds it has (`withRefKinds`). */
export const kindSet: (t: Ty) => ValueKind[] | undefined = remembered((t: Ty) =>
	kindsWith(
		t,
		(r) => r.kinds,
		(u) => kindSet(u),
	),
);

/** `kindSet` of a type that is no union. */
export function memberKinds(m: Ty): ValueKind[] | undefined {
	if (m.kind === "inter" || m.kind === "ref") return kindSet(m);
	const k =
		kindsOf(m)?.[0] ??
		valueKind(m) ??
		(m.kind === "array"
			? "array"
			: m.kind === "template" || m.kind === "blob"
				? "string"
				: undefined);
	return k === undefined ? undefined : ONE_KIND[k];
}

/** Whether a type that is no union is of values other than objects, which have no keys. */
export const keyless = (m: Ty): boolean =>
	memberKinds(m)?.includes("object") === false;

/** Whether values of two kinds can be one value: the same kind, or `integer` and `number`. */
export const meets = (a: ValueKind, b: ValueKind): boolean =>
	a === b ||
	(a === "integer" && b === "number") ||
	(a === "number" && b === "integer");

/** The kinds both sets allow; `integer` is within `number`. */
export function meet(a: ValueKind[], b: ValueKind[]): ValueKind[] {
	return a.flatMap((k): ValueKind[] => {
		if (b.includes(k) || (k === "integer" && b.includes("number"))) return [k];
		return k === "number" && b.includes("integer") ? ["integer"] : [];
	});
}

/**
 * Whether a value (`"a"`, `1.5`, `null`, an exact object) is of one of these kinds: a
 * whole number of `integer` too.
 */
export function ofKinds(kinds: readonly ValueKind[], m: Ty): boolean {
	const kind = m.kind === "null" ? "null" : valueKind(m);
	if (
		kind === "number" &&
		m.kind === "lit" &&
		kinds.includes("integer") &&
		isWholeText(m.text)
	)
		return true;
	return kind !== undefined && kinds.includes(kind);
}
