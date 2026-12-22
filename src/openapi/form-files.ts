// Whether the type of a form leaves a field or part nothing but a file (`Blob`), whose own
// type is sent. It does so only where the type shows it: a reference and an index signature
// do not (the type of the latter is also that of the properties beside it).

import { array, type TupleTy, type Ty, tupleShape } from "../ty/ty.ts";

/** The type of a form, and that of each of its items, where its `itemSchema` says one (3.2). */
export interface FormTypes {
	whole: Ty;
	item: Ty | undefined;
}

/**
 * What a value is sent as: a form's field, whose array is a part for each item, such an
 * item, or a part by position. A null field or item is left out; a null part is sent.
 */
type SentAs = "field" | "item" | "part";

/** Whether a type admits anything but a file that is sent. */
function admitsOther(t: Ty, as: SentAs): boolean {
	switch (t.kind) {
		case "blob":
		case "undefined":
		case "never":
			return false;
		case "null":
			return as === "part";
		case "union":
			return t.items.some((m) => admitsOther(m, as));
		case "inter":
			return t.items.every((m) => admitsOther(m, as));
		case "array":
			return as !== "field" || admitsOther(t.elem, "item");
		case "tuple":
			return as !== "field" || itemsAt(t).some((m) => admitsOther(m, "item"));
		default:
			return true;
	}
}

/**
 * The types of a tuple's items from position `from` to `to`, those of a long one, which
 * are one type, once. An item that admits no value ends the arrays.
 */
function itemsAt(t: TupleTy, from = 0, to = Infinity): Ty[] {
	const { items, rest } = tupleShape(t);
	const at = items.slice(from, to + 1);
	if (rest !== undefined && to >= items.length) at.push(rest);
	return [...new Set(at)];
}

/** Whether a form's field or part may be anything but a file: undefined where it says none. */
type Other = boolean | undefined;

/** `Other` of a form of two types at once. */
const met = (a: Other, b: Other): Other =>
	a === undefined ? b : a && b !== false;

/**
 * `Other` of each form a type admits, once for those alike: null is none, and `of` says it
 * of a type that is no union or intersection.
 */
function eachForm(t: Ty, of: (m: Ty) => Other): Other[] {
	if (t.kind === "null") return [];
	if (t.kind !== "union" && t.kind !== "inter") return [of(t)];
	const forms = t.items.map((m) => eachForm(m, of));
	const all =
		t.kind === "union"
			? forms.flat()
			: forms.reduce((a, b) => a.flatMap((x) => b.map((y) => met(x, y))));
	return [...new Set(all)];
}

/** Whether the forms that say a field or part leave it nothing but a file. */
const isFile = (forms: Other[]): boolean =>
	forms.includes(false) && !forms.includes(true);

/** Whether the type of a form leaves its property `key` nothing but a file, or an array of them. */
export function fieldIsFile(form: Ty, key: string): boolean {
	return isFile(
		eachForm(form, (m) => {
			const own = "props" in m ? m.props.find((p) => p.key === key) : undefined;
			if (own !== undefined) return admitsOther(own.ty, "field");
			return m.kind === "object" ? undefined : true;
		}),
	);
}

/**
 * Whether the type of a multipart array leaves its parts from position `from` to `to`
 * nothing but files.
 */
export function partsAreFiles(
	{ whole, item }: FormTypes,
	from: number,
	to: number,
): boolean {
	const form: Ty =
		item === undefined ? whole : { kind: "inter", items: [whole, array(item)] };
	return isFile(
		eachForm(form, (m) => {
			if (m.kind === "array") return admitsOther(m.elem, "part");
			if (m.kind !== "tuple") return true;
			return itemsAt(m, from, to).some((part) => admitsOther(part, "part"));
		}),
	);
}
