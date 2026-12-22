// Whether the type of a form's field or part admits a file (`Blob`), whose own type is sent.

import { itemTypes, type Ty } from "../ty/ty.ts";

/** Whether a type admits a `Blob` as a file: undefined where it admits any value and says none. */
type Files = boolean | undefined;

/** Of a union: what one of its members says. */
function either(said: Files[]): Files {
	return said.includes(true) || (said.includes(undefined) ? undefined : false);
}

/** Of an intersection: a file only where no member rules it out. */
function both(said: Files[]): Files {
	return !said.includes(false) && (said.includes(true) || undefined);
}

/** What a type says, `of` telling it of the members of its unions and intersections. */
function through(t: Ty, of: (m: Ty) => Files): Files {
	if (t.kind === "union") return either(t.items.map((m) => through(m, of)));
	if (t.kind === "inter") return both(t.items.map((m) => through(m, of)));
	return t.kind === "unknown" ? undefined : of(t);
}

const asked = new WeakMap<Ty, { is: Files }>();

/** What a field's or part's type says: an array's, what its items say, each a part. */
function filesIn(t: Ty): Files {
	const before = asked.get(t);
	if (before !== undefined) return before.is;
	const is = through(t, (m) => {
		if (m.kind === "array") return filesIn(m.elem);
		if (m.kind === "tuple") return either(itemTypes(m).map(filesIn));
		return m.kind === "blob";
	});
	asked.set(t, { is });
	return is;
}

/**
 * Whether the type of a form says that its property `key` may be a file. Not where part of
 * the type does not show it: a reference, or an index signature, whose type is also that of
 * the properties beside it.
 */
export function fieldIsFile(form: Ty, key: string): boolean {
	const said = through(form, (m) => {
		if (m.kind !== "object" && m.kind !== "map") return false;
		const own = m.props.find((p) => p.key === key);
		if (own !== undefined) return filesIn(own.ty);
		if (m.kind === "object") return undefined;
		const index = [...(m.keyed ?? []).map((k) => k.ty), m.index];
		return index.some((t) => t !== undefined && filesIn(t) !== false)
			? undefined
			: false;
	});
	return said === true;
}

/**
 * Whether the type of a multipart array, and that of each of its items (`item`), where its
 * `itemSchema` says one, say that the part at position `i` may be a file.
 */
export function partIsFile(
	array: Ty,
	item: Ty | undefined,
	i: number,
): boolean {
	const said = through(array, (m) => {
		if (m.kind === "array") return filesIn(m.elem);
		const at = m.kind === "tuple" ? (m.items[i] ?? m.rest) : undefined;
		return at !== undefined && filesIn(at);
	});
	return both([said, item && filesIn(item)]) === true;
}

/** Whether each part from position `i` on may be a file (see `partIsFile`). */
export function restIsFiles(
	array: Ty,
	item: Ty | undefined,
	i: number,
): boolean {
	// Past the positions with types of their own, all are alike.
	for (let at = i; at <= Math.max(i, positions(array)); at++)
		if (!partIsFile(array, item, at)) return false;
	return true;
}

/** How many positions a type gives an array's items types of their own. */
function positions(t: Ty): number {
	if (t.kind === "tuple") return t.items.length;
	return t.kind === "union" || t.kind === "inter"
		? Math.max(...t.items.map(positions))
		: 0;
}
