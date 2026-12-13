// References with their components' kinds and combinations, once all components are
// converted: the intersections and unions around them built again.

import { asFinal, inter, isDeferred, meetsNowhere, union } from "./algebra.ts";
import { NEVER, type Prop, type RefTy, type Ty } from "./ty.ts";
import { memberKinds, type ValueKind } from "./value-kinds.ts";

/**
 * What a reference's component is: its type, the kinds of value it admits and its
 * combinations (see `combinations`), in the reference's view.
 */
interface Components {
	kinds: (r: RefTy) => ValueKind[] | undefined;
	type: (r: RefTy) => Ty;
	size: (r: RefTy) => number;
}

/**
 * The type with each reference an intersection meets of the kinds of its component's
 * type, and those intersections and the unions around them built again, which leave
 * out what those kinds rule out: `(Base | string) & Extra` is `Base & Extra` where `Extra`
 * is an object type. Elsewhere a reference's kinds change nothing (a union reads none),
 * so it stays as it is. A reference that a part of another kind would meet as TypeScript
 * does not read it is written out there (`writtenOut`). `met` says whether `t` is met
 * there, through unions and intersections; `done` holds the types gone through already,
 * outside an intersection and in one, so that each is gone through once. A type nothing
 * in changes is itself. A reference met also has its combinations, and an intersection
 * whose combinations waited for them (`isDeferred`) is built again, of them at most.
 */
export function withRefKinds(
	t: Ty,
	components: Components,
	done: readonly [Map<Ty, Ty>, Map<Ty, Ty>],
	met = false,
): Ty {
	return asFinal(() => refKinded(t, components, done, met));
}

function refKinded(
	t: Ty,
	components: Components,
	done: readonly [Map<Ty, Ty>, Map<Ty, Ty>],
	met: boolean,
): Ty {
	if (t.kind === "ref") {
		if (!met) return t;
		const kinds = components.kinds(t);
		const size = components.size(t);
		return kinds === undefined && size === 1 ? t : { ...t, kinds, size };
	}
	// Most types are of no parts, which nothing changes.
	if (!PARTED.has(t.kind)) return t;
	const seen = done[met ? 1 : 0];
	const known = seen.get(t);
	if (known !== undefined) return known;
	going.add(t);
	try {
		return refKindedParts(t, components, done, met, seen);
	} finally {
		going.delete(t);
	}
}

/**
 * The types being gone through: a reference whose component's type is one of them is not
 * written out there, which would go through that type again inside itself (`T` being
 * `string | (T & U)[]`).
 */
const going = new Set<Ty>();

function refKindedParts(
	t: Ty,
	components: Components,
	done: readonly [Map<Ty, Ty>, Map<Ty, Ty>],
	met: boolean,
	seen: Map<Ty, Ty>,
): Ty {
	let changed = false;
	const go = (u: Ty, inside = false) => {
		const out = refKinded(u, components, done, inside);
		if (out !== u) changed = true;
		return out;
	};
	const props = (ps: Prop[]) =>
		ps.map((p) => {
			const ty = go(p.ty);
			return ty === p.ty ? p : { ...p, ty };
		});
	let out: Ty = t;
	switch (t.kind) {
		case "array": {
			const elem = go(t.elem);
			if (changed) out = { kind: "array", elem };
			break;
		}
		case "tuple": {
			const items = t.items.map((u) => go(u));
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
		case "union": {
			const items = t.items.map((u) => go(u, met));
			if (changed) out = union(items);
			break;
		}
		case "inter": {
			let items = t.items.map((u) => go(u, true));
			// What a reference written out is made of may be written out in turn.
			let written = writtenOut(items, components);
			while (written !== undefined) {
				items = written.map((u) => go(u, true));
				changed = true;
				written = writtenOut(items, components);
			}
			if (changed || isDeferred(t)) out = inter(items);
			// With references written out, it may meet nowhere (`meetsNowhere`).
			if (out.kind === "inter" && meetsNowhere(out.items, writable(components)))
				out = NEVER;
			break;
		}
	}
	seen.set(t, out);
	return out;
}

/**
 * The parts of an intersection with each reference of several kinds written out (its
 * component's type) where another part has a kind that meets one of them as TypeScript
 * does not read it: an object type and a value of another kind than `null`. TypeScript
 * meets each member of the reference's type with the other parts on its own, and
 * `string & { y?: string }` admits every string, so `Value & { y?: string }` with `Value`
 * being `{ x?: number } | string` is `{ x?: number; y?: string }`. It reads `null` met
 * with an object type, and two other kinds, as `never`. undefined where none is.
 */
function writtenOut(items: Ty[], components: Components): Ty[] | undefined {
	const rows = items.map((t) => (t.kind === "union" ? t.items : [t]));
	const kinds = rows.map((ms) => ms.flatMap((m) => memberKinds(m) ?? []));
	const apart = (k: ValueKind, o: ValueKind) =>
		(k === "object" && o !== "object" && o !== "null") ||
		(o === "object" && k !== "object" && k !== "null");
	let written = false;
	const out = items.map((t, i) => {
		const others = kinds.flatMap((ks, j) => (j === i ? [] : ks));
		let own = false;
		const ms = (rows[i] as Ty[]).map((m) => {
			const ks = m.kind === "ref" ? m.kinds : undefined;
			if (
				ks === undefined ||
				ks.length < 2 ||
				!ks.some((k) => others.some((o) => apart(k, o)))
			)
				return m;
			const type = components.type(m as RefTy);
			if (going.has(type)) return m;
			own = true;
			return type;
		});
		if (!own) return t;
		written = true;
		return union(ms);
	});
	return written ? out : undefined;
}

/** A reference's component's type, but one being gone through (see `going`): the reference. */
const writable =
	(components: Components) =>
	(r: RefTy): Ty => {
		const type = components.type(r);
		return going.has(type) ? r : type;
	};

/** The kinds of type made of other types. */
const PARTED = new Set<Ty["kind"]>([
	"array",
	"tuple",
	"object",
	"map",
	"union",
	"inter",
]);
