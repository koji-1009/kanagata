// Text that meets a file, as TypeScript reads it. A file is a string's bytes, so a value that one
// type says is text and another a file is a file, and `inter` writes such types as one. Those it
// leaves apart (named types, unions, types with index signatures) TypeScript meets itself, and it
// reads `string & Blob` as a type no value is of: there the text admits the file.

import { includes, meet, type Template } from "../pattern/template.ts";
import { admitting, inter, union } from "../ty/algebra.ts";
import { distinct } from "../ty/distinct.ts";
import {
	admitsText,
	BLOB,
	equal,
	itemTypes,
	type Keyed,
	type Prop,
	partsOf,
	type RefTy,
	type Ty,
	UNKNOWN,
	unionMembers,
	type ValueKind,
	withParts,
} from "../ty/ty.ts";
import { memberKinds, remembered } from "../ty/value-kinds.ts";

/**
 * A type whose text admits the files it meets: in an intersection, those the other types have
 * for the same value, key or item, and in an object type, those of the patterns that apply to
 * the same keys. A reference is written out where its component (`component` is its type) has
 * such text, which its name does not say. A form's index signatures come as what its schema says
 * of their keys alone (see `besides`), and admit the other keys they apply to only once each
 * has met the files.
 */
export function withFiles(t: Ty, component: (r: RefTy) => Ty): Ty {
	/** The type of a value that is also of one of `others`: its text is what they have for it, a file or text. */
	const beside = (t: Ty, others: Ty[]): Ty => {
		const each = others.flatMap(alternatives);
		// No file to meet: a type that refers to itself ends here too.
		if (!each.some(hasFile)) return t;
		const file = each.some(isFile);
		const text = each.some((m) => !isFile(m) && mayBe(m, "string"));
		const items = each.flatMap(itemsOf);
		// A component is read once, however many references reach it.
		const known = new Map<Ty, Ty>();
		const read = (u: Ty): Ty => {
			switch (u.kind) {
				case "ref": {
					const type = component(u);
					const out = known.get(type) ?? read(type);
					known.set(type, out);
					return out === type ? u : out;
				}
				case "union":
				case "inter":
					return remade(u, read, all);
				case "array":
				case "tuple":
					return withParts(u, (item) => beside(item, items));
				case "object":
				case "map":
					return byKey(u, (ty, key) => under(ty, key, each));
				default:
					if (!file || !memberKinds(u)?.includes("string")) return u;
					return text ? union([u, BLOB]) : BLOB;
			}
		};
		const out = read(t);
		return out !== t && each.every(isFile) ? BLOB : out;
	};
	/**
	 * The type of a key, or of an index signature's keys, of an object that is also of one of
	 * `others`: beside what they say of the key, or of all these keys, and of each they name.
	 */
	const under = (ty: Ty, key: Key, others: Ty[]): Ty => {
		const out = beside(
			ty,
			others.map((o) => said(o, key)),
		);
		if (typeof key === "string") return out;
		const each = [out];
		for (const k of others.flatMap(named)) {
			const own = beside(ty, [k.ty]);
			// Beside a key that is no file it stays what it is, where a value may be of both. Whether
			// the two share a key takes the longest, so it is asked last, and of a type once.
			if (
				!each.includes(own) &&
				(own !== ty || inter([ty, k.ty]).kind !== "never") &&
				shares(key, k.key)
			)
				each.push(own);
		}
		// `undefined`, which a component's index signature has for an optional property, is added again, last.
		return each.length === 1 && out === ty
			? ty
			: union(each.flatMap(unionMembers).filter((u) => u.kind !== "undefined"));
	};
	/** A type of an intersection, the references whose text meets a file of the others written out. */
	const written = (t: Ty, others: Ty[]): Ty => {
		if (t.kind === "ref") return beside(t, others) === t ? t : component(t);
		return t.kind === "union" || t.kind === "inter"
			? remade(t, (u) => written(u, others), inter)
			: t;
	};
	const go = (t: Ty): Ty => {
		if (!hasFile(t)) return t;
		if (t.kind === "inter") {
			const others = (u: Ty): Ty[] => t.items.filter((o) => o !== u);
			const met = t.items.map((u) => written(u, others(u)));
			// `inter` writes what is written out as one type with what it meets, where it can, each
			// reference once: those a component is made of may be written out in turn.
			if (met.some((u, i) => u !== t.items[i])) return go(inter(met));
			return all(
				t.items.map((u) => others(u).reduce((v, o) => beside(v, [o]), go(u))),
			);
		}
		const out = withParts(t, go);
		if (out.kind !== "map") return out;
		// Each pattern beside those that share some of its keys: where one includes the other, the
		// types have met, as a property's has those of its key.
		const { keyed = [] } = out;
		return byKey(out, (ty, key) =>
			typeof key === "object"
				? under(ty, key, [
						{
							kind: "map",
							props: [],
							keyed: keyed.filter(
								(k) => !admits(k.key, key) && !admits(key, k.key),
							),
						},
					])
				: ty,
		);
	};
	return admittingKeys(go(t));
}

const isFile = (t: Ty): boolean => t.kind === "blob";

/** Whether a type has a file, itself or in what it is made of. The type a reference names has none. */
const hasFile: (t: Ty) => boolean = remembered(
	(t: Ty): boolean => isFile(t) || partsOf(t).some(hasFile),
);

/** Whether a value of a type may be of a kind: not where the type says others only. */
const mayBe = (t: Ty, kind: ValueKind): boolean =>
	memberKinds(t)?.includes(kind) ?? true;

/** The types a value may be of, one of a union's; of an intersection's, those that have a file. */
function alternatives(t: Ty): Ty[] {
	if (t.kind === "union") return t.items.flatMap(alternatives);
	if (t.kind === "inter" && hasFile(t))
		return t.items.filter(hasFile).flatMap(alternatives);
	return [t];
}

/** The types of a value's items, where it is an array: any, where the type does not say them. */
function itemsOf(t: Ty): Ty[] {
	if (t.kind === "array") return [t.elem];
	if (t.kind === "tuple") return itemTypes(t);
	return mayBe(t, "array") ? [UNKNOWN] : [];
}

/** A key: a name, each of a pattern's (a template literal type), or any other. */
type Key = string | Ty | undefined;

/**
 * What an object type says of a key: its property's type, else that of the patterns that admit
 * it, else that of any other key. Any other type says nothing.
 */
function said(t: Ty, key: Key): Ty {
	const own = named(t).find((k) => k.key === key);
	if (own !== undefined) return own.ty;
	const { keyed = [], index = UNKNOWN } = t.kind === "map" ? t : {};
	const by = keyed.filter((k) => admits(k.key, key));
	return by.length > 0 ? inter(by.map((k) => k.ty)) : index;
}

/** Whether a pattern, or any key, has a key, or one of another pattern's. */
function shares(pattern: Ty | undefined, key: string | Ty): boolean {
	if (pattern === undefined) return true;
	if (typeof key === "string") return admitsText(pattern, key);
	// Patterns `meet` cannot read together may have keys of both.
	return meet(template(pattern), template(key))?.length !== 0;
}

/** An object type's properties and index signatures by patterns. */
function named(t: Ty): (Prop | Keyed)[] {
	if (t.kind === "map") return [...t.props, ...(t.keyed ?? [])];
	return t.kind === "object" ? t.props : [];
}

const template = (key: Ty): Template => ({
	seq: (key as Extract<Ty, { kind: "template" }>).seq,
	key,
});

/** Whether a pattern admits a key, or every key of another. */
const admits = (pattern: Ty, key: Key): boolean =>
	typeof key === "string"
		? admitsText(pattern, key)
		: key !== undefined && includes(template(pattern), template(key));

/** An object type of what `part` makes of each key's type. */
const byKey = (t: Ty, part: (ty: Ty, key: Key) => Ty): Ty =>
	withParts(t, (ty, of) => part(ty, of?.key));

/**
 * A type whose index signatures admit what the keys they apply to are, as TypeScript requires:
 * any string's, all; a pattern's, its properties and the patterns it includes, whose types are
 * within its own already but where a file met text.
 */
function admittingKeys(t: Ty): Ty {
	if (t.kind === "union" || t.kind === "inter")
		return remade(t, admittingKeys, all);
	const out = withParts(t, admittingKeys);
	if (out.kind !== "map") return out;
	const { props, keyed = [] } = out;
	return byKey(out, (ty, key) => {
		if (typeof key === "string") return ty;
		const keys =
			key === undefined
				? [...keyed, ...props]
				: [
						...keyed.filter((k) => hasFile(ty) || hasFile(k.ty)),
						...props,
					].filter((k) => admits(key, k.key));
		const wide = admitting(ty, keys);
		return equal(wide, ty) ? ty : wide;
	});
}

/** A union, or an intersection as `together` builds it, of what `part` makes of a type's; itself where none changes. */
function remade(
	t: Extract<Ty, { kind: "union" | "inter" }>,
	part: (u: Ty) => Ty,
	together: (items: Ty[]) => Ty,
): Ty {
	const out = withParts(t, part);
	if (out === t) return t;
	return t.kind === "union" ? union(partsOf(out)) : together(partsOf(out));
}

/** Types that are all of a value, each once, left apart: `inter` would meet them again. */
function all(items: Ty[]): Ty {
	const { out, add } = distinct();
	for (const t of items) (t.kind === "inter" ? t.items : [t]).forEach(add);
	return out.length === 1 ? (out[0] as Ty) : { kind: "inter", items: out };
}
