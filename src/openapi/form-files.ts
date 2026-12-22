// Whether the type of a form's field or part admits a file (`Blob`), whose own type is sent.
// Each says so only where the type shows it: a reference and an index signature do not (the
// type of the latter is also that of the properties beside it).

import { itemTypes, type Ty } from "../ty/ty.ts";

/** Whether a type admits a file: undefined where it rules none out and says none. */
type Files = boolean | undefined;

/** Of a union: what one of its members says. */
function either(said: Files[]): Files {
	return said.includes(true) || (said.includes(undefined) ? undefined : false);
}

/** Of an intersection: a file only where no member rules it out. */
function both(said: Files[]): Files {
	return !said.includes(false) && (said.includes(true) || undefined);
}

const asked = new WeakMap<Ty, { is: Files }>();

/** Whether a type admits a `Blob` itself. A file is a string to JSON Schema. */
function file(t: Ty): Files {
	const before = asked.get(t);
	if (before !== undefined) return before.is;
	let is: Files;
	if (t.kind === "union") is = either(t.items.map(file));
	else if (t.kind === "inter") is = both(t.items.map(file));
	else if (t.kind !== "unknown" && t.kind !== "string") is = t.kind === "blob";
	asked.set(t, { is });
	return is;
}

/** Whether a type admits an array of files. */
function files(t: Ty): Files {
	if (t.kind === "union") return either(t.items.map(files));
	if (t.kind === "inter") return both(t.items.map(files));
	if (t.kind === "array") return file(t.elem);
	if (t.kind === "tuple") return either(itemTypes(t).map(file));
	return t.kind === "unknown" ? undefined : false;
}

/**
 * What the type of a form or an array says of a field or part, `of` telling it of the
 * members of its unions and intersections. Two unions that meet may say it in members that
 * do not: that is not shown.
 */
function within(t: Ty, of: (m: Ty) => Files): Files {
	if (t.kind === "union") return either(t.items.map((m) => within(m, of)));
	if (t.kind !== "inter") return of(t);
	if (t.items.filter((m) => m.kind === "union").length > 1) return false;
	return both(t.items.map((m) => within(m, of)));
}

/** Whether the type of a form says that its property `key` may be a file, or an array of them. */
export function fieldIsFile(form: Ty, key: string): boolean {
	return [file, files].some(
		(ask) =>
			within(form, (m) => {
				if (m.kind !== "object" && m.kind !== "map") return false;
				const own = m.props.find((p) => p.key === key);
				if (own !== undefined) return ask(own.ty);
				if (m.kind === "object") return undefined;
				// A file it says may be one of the properties beside it only.
				const index = [...(m.keyed ?? []).map((k) => k.ty), m.index];
				const other = either(index.map((t) => t !== undefined && ask(t)));
				return other === undefined ? undefined : false;
			}) === true,
	);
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
	const said = within(array, (m) => {
		if (m.kind === "array") return file(m.elem);
		const at = m.kind === "tuple" ? (m.items[i] ?? m.rest) : undefined;
		return at !== undefined && file(at);
	});
	return both([said, item && file(item)]) === true;
}

/** Whether each part from position `i` on may be a file (see `partIsFile`). */
export function restIsFiles(
	array: Ty,
	item: Ty | undefined,
	i: number,
): boolean {
	const { own, length } = extent(array);
	// Past the positions with types of their own, all are alike.
	const end = Math.min(Math.max(i, own) + 1, length);
	for (let at = i; at < end; at++)
		if (!partIsFile(array, item, at)) return false;
	return i < end;
}

/**
 * How many positions a type gives an array's items types of their own, and its greatest
 * length: none where it is no array, tuple or union of them.
 */
function extent(t: Ty): { own: number; length: number } {
	if (t.kind === "array") return { own: 0, length: Infinity };
	if (t.kind === "tuple") {
		const own = t.items.length;
		return { own, length: t.rest === undefined ? own : Infinity };
	}
	if (t.kind !== "union") return { own: 0, length: 0 };
	return t.items.map(extent).reduce((a, b) => ({
		own: Math.max(a.own, b.own),
		length: Math.max(a.length, b.length),
	}));
}
