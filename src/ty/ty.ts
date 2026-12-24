// Intermediate representation of TypeScript types: its forms, the types every stage
// builds, the most of each part kanagata writes, and what a type's structure says. The
// algebra that builds unions and intersections is in algebra.ts; the kinds of value a
// type admits, value-kinds.ts; JSON values as types, literal.ts.

/** A kind of JSON value; `integer` is the whole numbers among `number`. */
export type ValueKind =
	"string" | "number" | "integer" | "boolean" | "null" | "object" | "array";

export interface Prop {
	readonly key: string;
	readonly ty: Ty;
	readonly optional: boolean;
	readonly doc?: string;
	/** A key a JSON object must have: its value is a JSON value, never `undefined` (see `presentKeys`). */
	readonly present?: true;
}

/** An index signature by a template literal type: `[key: `x-${string}`]: ty`. */
export interface Keyed {
	readonly key: Ty;
	readonly ty: Ty;
}

/** Which view of a component schema a reference means: as returned, or as sent. */
export type View = "read" | "write";

/** Part of a template literal type: one of a finite set of strings, or any text. */
export type Segment = { set: string[] } | { any: true };

/** Any text, as a segment. */
export const ANY: Segment = { any: true };

/**
 * Whether a template literal type's segments admit a string, from segment `i` and its
 * position `at`: a set by one of its strings there, any text by any run of it.
 */
export function inTemplate(seq: Segment[], s: string, i = 0, at = 0): boolean {
	const x = seq[i];
	if (x === undefined) return at === s.length;
	if ("any" in x) {
		for (let end = at; end <= s.length; end++)
			if (inTemplate(seq, s, i + 1, end)) return true;
		return false;
	}
	return x.set.some(
		(e) => s.startsWith(e, at) && inTemplate(seq, s, i + 1, at + e.length),
	);
}

/** Whether a type of some strings admits a string: a template by its segments, a literal by its text. */
export function admitsText(t: Ty, s: string): boolean {
	const text = JSON.stringify(s);
	return unionMembers(t).some((x) =>
		x.kind === "template"
			? inTemplate(x.seq, s)
			: x.kind === "lit" && x.text === text,
	);
}

export type Ty =
	| { readonly kind: "unknown" }
	/** `{}`: any value but `null` and `undefined`. */
	| { readonly kind: "nonNullish" }
	| { readonly kind: "never" }
	| { readonly kind: "null" }
	| { readonly kind: "undefined" }
	| { readonly kind: "string" }
	| { readonly kind: "number" }
	/** A whole number; printed as `number`, but it narrows `enum` / `const` values to whole ones. */
	| { readonly kind: "integer" }
	| { readonly kind: "boolean" }
	| { readonly kind: "blob" }
	/** `Record<string, unknown>`: any object. */
	| { readonly kind: "record" }
	/** Literal in JSON notation: `"admin"` with quotes, `1`, `true`. */
	| { readonly kind: "lit"; readonly text: string }
	/**
	 * A template literal type, as printed: `` `https://${"us" | "eu"}.example.com` ``, and
	 * its segments, which say which strings it admits (see `inTemplate`).
	 */
	| {
			readonly kind: "template";
			readonly text: string;
			readonly seq: Segment[];
	  }
	/**
	 * A component schema, by its key in `components.schemas`; named when emitted. `kinds`
	 * are those of its type, and `size` its combinations (see `combinations`), once all
	 * components are converted (see `withRefKinds`).
	 */
	| {
			readonly kind: "ref";
			readonly schema: string;
			readonly view: View;
			readonly kinds?: ValueKind[] | undefined;
			readonly size?: number;
	  }
	/** `operations[id]` */
	| { readonly kind: "opRef"; readonly id: string }
	| { readonly kind: "array"; readonly elem: Ty }
	/**
	 * The arrays of the first `min` items and any of the others after them, in order,
	 * followed by any number of `rest` items when given: `[] | [A] | [A, B, ...R[]]` for
	 * `min` 0 (written so by `emit`, since an optional item would admit `undefined`).
	 */
	| {
			readonly kind: "tuple";
			readonly items: Ty[];
			readonly min: number;
			readonly rest?: Ty;
	  }
	/** Object literal; `{}` when empty. */
	| { readonly kind: "object"; readonly props: Prop[] }
	/**
	 * Object literal with index signatures: `{ a: A; [key: `x-${string}`]: K; [key: string]: T }`,
	 * `keyed` by template literal types, `index` by any string; each admits the types of the keys
	 * it applies to, as TypeScript requires, but a multipart form's only from `withFiles` on.
	 */
	| {
			readonly kind: "map";
			readonly props: Prop[];
			readonly index?: Ty;
			readonly keyed?: Keyed[];
	  }
	| { readonly kind: "union"; readonly items: Ty[] }
	| { readonly kind: "inter"; readonly items: Ty[] };

/** A reference to a component schema. */
export type RefTy = Extract<Ty, { kind: "ref" }>;

export type TupleTy = Extract<Ty, { kind: "tuple" }>;

/** The members of a union; a type that is no union is its one member. */
export function unionMembers(t: Ty): Ty[] {
	return t.kind === "union" ? t.items : [t];
}

export const UNKNOWN: Ty = { kind: "unknown" };
export const NON_NULLISH: Ty = { kind: "nonNullish" };
export const NEVER: Ty = { kind: "never" };
export const NULL: Ty = { kind: "null" };
export const UNDEFINED: Ty = { kind: "undefined" };
export const STRING: Ty = { kind: "string" };
export const NUMBER: Ty = { kind: "number" };
export const INTEGER: Ty = { kind: "integer" };
export const BOOLEAN: Ty = { kind: "boolean" };
export const BLOB: Ty = { kind: "blob" };
export const RECORD: Ty = { kind: "record" };

export const lit = (text: string): Ty => ({ kind: "lit", text });
export const ref = (schema: string, view: View = "read"): Ty => ({
	kind: "ref",
	schema,
	view,
});
export const opRef = (id: string): Ty => ({ kind: "opRef", id });
export const array = (elem: Ty): Ty => ({ kind: "array", elem });
export const object = (props: Prop[]): Ty => ({ kind: "object", props });

// The most of each part kanagata writes one type of. Past them it writes a wider type,
// which admits every value the schema does, and notes it (`Diagnostics.info`): TypeScript rejects
// some such types (a tuple of 10,000 items, TS2799; a union of 100,000 members, TS2590)
// and slows down on others well before. Each is about where TypeScript 7 takes tens of
// milliseconds to check one type.

/** Items of a tuple. */
export const MAX_ITEMS = 9999;

/**
 * Members of a union of values: the strings of a pattern's templates (and those patterns
 * share), the numbers bounds admit but integers in a row.
 */
export const MAX_VALUES = 10_000;

/**
 * Integers in a row bounds admit, which `emit` spells by their digits (`integers<…>`) and
 * TypeScript builds into a union cheaply, below a union of 100,000 (TS2590): 99,999 take
 * it about 190 ms.
 */
export const MAX_INTEGERS = 99_999;

/**
 * The strings of the sets of the templates that key an object type's index signatures,
 * which TypeScript checks each against each other.
 */
export const MAX_KEYS = 300;

/**
 * Combinations of an intersection of unions, which TypeScript builds into the union of
 * them (a template's strings among them), and the cases `unevaluatedItems` reads, a union
 * of each set of branches.
 */
export const MAX_COMBINATIONS = 1000;

/**
 * Items or properties written in the members of one union: a tuple for each length past
 * the required items, an object type for each set of properties, a tuple for each place
 * of the item `contains` admits.
 */
export const MAX_WRITTEN = 20_000;

/** The note for a part typed wider for its size: `more than 9999 items; not typed`. */
export const manyNote = (most: number, what: string, typed: string): string =>
	`more than ${most} ${what}; ${typed}`;

/** The note for a count of more items than kanagata writes a tuple of. */
export const MANY_ITEMS = manyNote(MAX_ITEMS, "items", "not typed");

/** The note for an intersection that left out unions past `MAX_COMBINATIONS`. */
export const COMBINATIONS_LEFT_OUT = manyNote(
	MAX_COMBINATIONS,
	"combinations",
	"some of its parts are not typed",
);

/** A closed tuple whose items are all required. */
export const tuple = (items: Ty[]): Ty => ({
	kind: "tuple",
	items,
	min: items.length,
});

/**
 * The types of a tuple's items and of its rest, once for items in a row of one type: those
 * of a long tuple are one, which may be a union of thousands.
 */
export function itemTypes(t: TupleTy): Ty[] {
	const items = t.items.filter((item, i) => item !== t.items[i - 1]);
	return t.rest === undefined ? items : [...items, t.rest];
}

/** The types a type is made of: a union's or intersection's, and those of its items, properties and index signatures. */
export function partsOf(t: Ty): Ty[] {
	switch (t.kind) {
		case "array":
			return [t.elem];
		case "tuple":
			return itemTypes(t);
		case "object":
			return t.props.map((p) => p.ty);
		case "map":
			return [
				...[...t.props, ...(t.keyed ?? [])].map((p) => p.ty),
				...(t.index === undefined ? [] : [t.index]),
			];
		case "union":
		case "inter":
			return t.items;
		default:
			return [];
	}
}

/**
 * A type made of what `part` makes of the types it is made of, a property's and that of an
 * index signature by a template given with it. The type itself where none changes: what is
 * known of it stays.
 */
export function withParts(t: Ty, part: (u: Ty, of?: Prop | Keyed) => Ty): Ty {
	let changed = false;
	const go = (u: Ty, of?: Prop | Keyed): Ty => {
		const out = part(u, of);
		if (out !== u) changed = true;
		return out;
	};
	const each = <P extends Prop | Keyed>(list: P[]): P[] =>
		list.map((p) => {
			const ty = go(p.ty, p);
			return ty === p.ty ? p : { ...p, ty };
		});
	let out = t;
	switch (t.kind) {
		case "array":
			out = { kind: "array", elem: go(t.elem) };
			break;
		case "tuple": {
			// The items of a long tuple are one type, gone through once.
			const items: Ty[] = [];
			for (const [i, u] of t.items.entries())
				items.push(u === t.items[i - 1] ? (items[i - 1] as Ty) : go(u));
			out = { ...t, items, ...(t.rest && { rest: go(t.rest) }) };
			break;
		}
		case "object":
			out = { kind: "object", props: each(t.props) };
			break;
		case "map":
			out = {
				kind: "map",
				props: each(t.props),
				...(t.keyed && { keyed: each(t.keyed) }),
				...(t.index && { index: go(t.index) }),
			};
			break;
		case "union":
		case "inter":
			out = { kind: t.kind, items: t.items.map((u) => go(u)) };
			break;
	}
	return changed ? out : t;
}

/** A required property without documentation. */
export const prop = (key: string, ty: Ty): Prop => ({
	key,
	ty,
	optional: false,
});

/** A key a JSON object must have, of this type (see `Prop.present`). */
export const present = (key: string, ty: Ty): Prop => ({
	key,
	ty,
	optional: false,
	present: true,
});

/** A key an object does not have: `key?: never`. */
export const neverProp = (key: string): Prop => ({
	key,
	ty: NEVER,
	optional: true,
});

/** The objects without this key: `{ key?: never }`. */
export const absent = (key: string): Ty => ({
	kind: "object",
	props: [neverProp(key)],
});

/**
 * Structural equality. References to two views of a schema differ where `views` says the
 * views differ (`true`), or never (`false`).
 */
export function equal(a: Ty, b: Ty, views = true): boolean {
	if (a === b) return true;
	const eq = (x: Ty, y: Ty) => equal(x, y, views);
	// Both lists have the same length when their items are compared. The items of a long
	// array are one type (`array`): the same two are compared once.
	const list = (x: Ty[], y: Ty[]) =>
		x.length === y.length &&
		x.every(
			(t, i) =>
				(i > 0 && t === x[i - 1] && y[i] === y[i - 1]) || eq(t, y[i] as Ty),
		);
	const props = (x: Prop[], y: Prop[]) =>
		x.length === y.length &&
		x.every((p, i) => {
			const q = y[i] as Prop;
			return (
				p.key === q.key &&
				p.optional === q.optional &&
				p.doc === q.doc &&
				p.present === q.present &&
				eq(p.ty, q.ty)
			);
		});
	switch (a.kind) {
		case "lit":
		case "template":
			return b.kind === a.kind && a.text === (b as { text: string }).text;
		case "ref":
			return (
				b.kind === "ref" &&
				a.schema === b.schema &&
				(a.view === b.view || !views)
			);
		case "opRef":
			return b.kind === "opRef" && a.id === b.id;
		case "array":
			return b.kind === "array" && eq(a.elem, b.elem);
		case "tuple":
			return (
				b.kind === "tuple" &&
				a.min === b.min &&
				list(a.items, b.items) &&
				(a.rest === undefined
					? b.rest === undefined
					: b.rest !== undefined && eq(a.rest, b.rest))
			);
		case "object":
			return b.kind === "object" && props(a.props, b.props);
		case "map": {
			if (b.kind !== "map" || !props(a.props, b.props)) return false;
			const keyed = (m: typeof a) => [
				...(m.keyed ?? []).flatMap((k) => [k.key, k.ty]),
				...(m.index === undefined ? [] : [STRING, m.index]),
			];
			return list(keyed(a), keyed(b));
		}
		case "union":
		case "inter":
			return b.kind === a.kind && list(a.items, b.items);
		default:
			return a.kind === b.kind;
	}
}

/** Every component schema a type refers to. */
export function refs(t: Ty, out = new Set<string>()): Set<string> {
	if (t.kind === "ref") out.add(t.schema);
	for (const part of partsOf(t)) refs(part, out);
	return out;
}

/**
 * The component schemas a type is made of directly: through unions and intersections,
 * not inside an object, array or tuple type, where TypeScript defers a reference.
 */
export function bareRefs(
	t: Ty,
	out: { schema: string; view: View }[] = [],
): { schema: string; view: View }[] {
	if (t.kind === "ref") out.push({ schema: t.schema, view: t.view });
	else if (t.kind === "union" || t.kind === "inter")
		for (const i of t.items) bareRefs(i, out);
	return out;
}

/**
 * Whether a type admits any value: `unknown`, a union with a member that does, an
 * intersection of such types, or a reference to a component whose type (`resolve`) does.
 */
export function admitsAny(
	t: Ty,
	resolve: (r: { schema: string; view: View }) => boolean,
): boolean {
	switch (t.kind) {
		case "unknown":
			return true;
		case "ref":
			return resolve(t);
		case "union":
			return t.items.some((i) => admitsAny(i, resolve));
		case "inter":
			return t.items.every((i) => admitsAny(i, resolve));
		default:
			return false;
	}
}

/**
 * The members TypeScript reads a type as where it meets another: a union's, an
 * intersection's combinations, a template's strings of its sets (`` `${"a" | "b"}-${string}` ``
 * is two), and a reference's those of its component (`size`, or `of`); one for any other.
 */
export function combinations(
	t: Ty,
	of: (r: RefTy) => number = (r) => r.size ?? 1,
): number {
	switch (t.kind) {
		case "union":
			return t.items.reduce((n, m) => n + combinations(m, of), 0);
		case "inter":
			return t.items.reduce((n, m) => n * combinations(m, of), 1);
		case "ref":
			return of(t);
		case "template": {
			let n = 1;
			for (const s of t.seq) if ("set" in s) n *= s.set.length;
			return n;
		}
		default:
			return 1;
	}
}

/**
 * How a tuple is written as the members of a union (see `emit`): its items up to the first
 * past `min` that admits no value, which ends the arrays, the rest where none does, and
 * `k`, where the items equal to the last (to the rest, where there is one) start, those
 * a closed tuple bounds by `length` and an open one leaves to the rest. The shorter
 * arrays are a tuple for each length from `min` to `k - 1`.
 */
export function tupleShape(t: TupleTy): {
	items: Ty[];
	rest: Ty | undefined;
	k: number;
} {
	const cut = t.items.findIndex(
		(item, i) => i >= t.min && item.kind === "never",
	);
	const items = cut === -1 ? t.items : t.items.slice(0, cut);
	const rest = cut === -1 ? t.rest : undefined;
	const last = rest ?? items[items.length - 1];
	let k = items.length;
	while (k > t.min && last !== undefined && equal(items[k - 1] as Ty, last))
		k--;
	return { items, rest, k };
}

/**
 * The items of the tuples a tuple is written with (`tupleShape`): one for each length from
 * `min` to `k`, where the equal items that end it start.
 */
export function writtenItems(t: TupleTy): number {
	const { k } = tupleShape(t);
	let n = 0;
	for (let length = t.min; length <= k; length++) n += length;
	return n;
}
