// The kinds of value a form's fields and parts may be, as its type says once the components
// it refers to are converted: a form sends a file (`Blob`) in the file's own type, and any
// other value in the one OpenAPI has by default for its kind.

import {
	array,
	type RefTy,
	type TupleTy,
	type Ty,
	tupleShape,
	type ValueKind,
} from "../ty/ty.ts";
import { memberKinds } from "../ty/value-kinds.ts";

/** What a style or a form writes alike: scalars, objects and arrays (`json`), and strings of bytes. */
export type Kind = "scalar" | "json" | "bytes";

/** The type of a form. */
export interface FormType {
	whole: Ty;
	/** The type of each of its items, where its `itemSchema` says one (3.2). */
	item?: Ty | undefined;
	/** The type of a reference's component. */
	component: (r: RefTy) => Ty;
}

/** A kind of value as a type says it, a file apart from other strings. */
type Said = Exclude<ValueKind, "integer"> | "blob";

/** What a form writes a value of each kind as. */
const WRITTEN: Readonly<Record<Said, Kind>> = {
	string: "scalar",
	number: "scalar",
	boolean: "scalar",
	null: "json",
	object: "json",
	array: "json",
	blob: "bytes",
};

/**
 * The kinds a field or part may be. A field that is an array is sent as its items, whose
 * kinds (`string[]`) are apart from those of a field that is none: a value of both types
 * is neither. `unsaid` is where a form does not say the field, `open` too where it may have
 * one it does not say.
 */
type Kinds = ReadonlySet<Said | `${Said}[]` | "unsaid" | "open">;

/** The kinds of an array's items, as those of the field it is. */
const inArray = (items: Kinds): Kinds =>
	new Set([...items].map((k) => `${k as Said}[]` as const));

const SAID = Object.keys(WRITTEN) as Said[];
/** Each kind alone, one set for all that ask (none changes it). */
const ONLY = new Map<Said, Kinds>(SAID.map((k) => [k, new Set([k])]));
const ANY: Kinds = new Set(SAID);
const ANY_FIELD: Kinds = new Set([...ANY, ...inArray(ANY)]);
const NONE: Kinds = new Set();
const UNSAID: Kinds = new Set(["unsaid"]);
const UNSAID_OPEN: Kinds = new Set(["unsaid", "open"]);

/** The kinds any of these has; those of thousands of literals are few sets. */
const some = (each: readonly Kinds[]): Kinds =>
	new Set([...new Set(each)].flatMap((kinds) => [...kinds]));

/** The kinds two both have; where one does not say, those of the other. */
const both = (a: Kinds, b: Kinds): Kinds =>
	new Set(
		[...a, ...b].filter((k) =>
			[a, b].every((kinds) => kinds.has(k) || kinds.has("unsaid")),
		),
	);

/**
 * The kinds `of` gives the types a type is made of by references, unions and intersections:
 * those any of a union's has, and those all of an intersection's have. Each is read once,
 * however many references reach it.
 */
function through(
	t: Ty,
	component: FormType["component"],
	of: (m: Ty) => Kinds,
): Kinds {
	const known = new Map<Ty, Kinds>();
	const go = (u: Ty): Kinds => {
		if (u.kind === "ref") return go(component(u));
		if (u.kind !== "union" && u.kind !== "inter") return of(u);
		const before = known.get(u);
		if (before !== undefined) return before;
		const each = u.items.map(go);
		const kinds = u.kind === "union" ? some(each) : each.reduce(both);
		known.set(u, kinds);
		return kinds;
	};
	return go(t);
}

/** The kinds a value of a type as `through` reads one may be; `never` and `undefined` have none. */
function valueKinds(m: Ty): Kinds {
	if (m.kind === "unknown" || m.kind === "nonNullish") return ANY;
	const kind = m.kind === "blob" ? "blob" : memberKinds(m)?.[0];
	if (kind === undefined) return NONE;
	return ONLY.get(kind === "integer" ? "number" : kind) as Kinds;
}

/**
 * The kinds an array's items from position `from` to `to` may be. An item that admits no
 * value ends every array, and the items of a long tuple, which are one type, are read once.
 */
function itemKinds(
	t: Extract<Ty, { kind: "array" }> | TupleTy,
	component: FormType["component"],
	from = 0,
	to = Infinity,
): Kinds {
	const { items, rest } =
		t.kind === "array" ? { items: [], rest: t.elem } : tupleShape(t);
	const at = items.slice(from, to + 1);
	if (rest !== undefined && to >= items.length) at.push(rest);
	return some(
		[...new Set(at)].map((item) => through(item, component, valueKinds)),
	);
}

/** The kinds a field of a type may be. */
const fieldValueKinds = (t: Ty, component: FormType["component"]): Kinds =>
	through(t, component, (m) => {
		if (m.kind === "array" || m.kind === "tuple")
			return inArray(itemKinds(m, component));
		const kinds = valueKinds(m);
		return kinds === ANY ? ANY_FIELD : kinds;
	});

/**
 * The types of a form that may have a property they do not name. Under an index signature
 * (`map`) it may be of any kind: the type of one is also that of the properties beside it.
 */
const OPEN: ReadonlySet<Ty["kind"]> = new Set([
	"map",
	"record",
	"unknown",
	"nonNullish",
]);

/** What a form's type says of a field. */
export interface FieldKinds {
	/**
	 * What the form writes it as: the field, or, `perItem`, each item of one that is an array.
	 * A null is left out. undefined where no object the type says has the field; a value that
	 * is none (a null for a form) has no fields.
	 */
	said: (perItem: boolean) => Kind[] | undefined;
	/** Whether the form may also have it, of any kind, where its type does not say it. */
	open: boolean;
}

/** What the type of a form says of its property `key`. */
export function fieldKinds(form: FormType, key: string): FieldKinds {
	const { whole, component } = form;
	const kinds = through(whole, component, (m) => {
		const own = "props" in m ? m.props.find((p) => p.key === key) : undefined;
		if (own !== undefined) return fieldValueKinds(own.ty, component);
		if (m.kind === "object") return UNSAID;
		return OPEN.has(m.kind) ? UNSAID_OPEN : NONE;
	});
	const said = [...kinds].filter((k) => k !== "unsaid" && k !== "open");
	return {
		said: (perItem) =>
			said.length === 0 && kinds.has("unsaid")
				? undefined
				: said.flatMap((k) => {
						const kind = k.replace("[]", "") as Said;
						if (kind !== k && !perItem) return ["json"];
						return kind === "null" ? [] : [WRITTEN[kind]];
					}),
		open: kinds.has("open"),
	};
}

/** What a multipart array writes its parts from position `from` to `to` as, a null as JSON. */
export function partKinds(form: FormType, from: number, to: number): Kind[] {
	const { whole, item, component } = form;
	const parts: Ty =
		item === undefined ? whole : { kind: "inter", items: [whole, array(item)] };
	const kinds = through(parts, component, (m) => {
		if (m.kind === "array" || m.kind === "tuple")
			return itemKinds(m, component, from, to);
		return m.kind === "unknown" || m.kind === "nonNullish" ? ANY : NONE;
	});
	return [...kinds].map((k) => WRITTEN[k as Said]);
}
