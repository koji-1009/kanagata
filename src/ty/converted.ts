// The component schemas once all are converted, in both views: the cycles TypeScript rejects,
// the kinds their references admit, the keys a JSON object must have, the views that differ.

import { DiagError } from "../input/diag.ts";
import type { Value } from "../input/json.ts";
import { inter } from "./algebra.ts";
import { withRefKinds } from "./ref-kinds.ts";
import {
	admitsAny,
	bareRefs,
	combinations,
	equal,
	NON_NULLISH,
	NULL,
	type Prop,
	type RefTy,
	refs,
	type Ty,
	type ValueKind,
	type View,
} from "./ty.ts";
import { kindsWith } from "./value-kinds.ts";

/** A component schema, or a schema from another file that got a key, converted in both views. */
export interface Converted {
	key: string;
	value: Value;
	/** Where it is defined, for messages. */
	at: string;
	read: Ty;
	write: Ty;
	/** Whether its views met a reference in an intersection (`refsMet`). */
	met: boolean;
}

/** A converted component with its declared name. */
export interface Component extends Converted {
	name: string;
}

/** What types are, read once every component is converted. */
export interface Settled {
	/** A type, without what the kinds of its references rule out (`refKinds`). */
	type: (t: Ty) => Ty;
	/** The type of a reference's component. */
	component: (r: RefTy) => Ty;
}

/** The converted component of each key. */
function byKey<C extends Converted>(
	converted: readonly C[],
): (key: string) => C {
	const keyed = new Map(converted.map((c) => [c.key, c]));
	return (key) => keyed.get(key) as C;
}

/** The type of a reference's component, in the reference's view. */
export function componentTypes(
	converted: readonly Converted[],
): (r: RefTy) => Ty {
	const component = byKey(converted);
	return ({ schema, view }) => component(schema)[view];
}

/**
 * Rejects a schema that reaches itself through unions, intersections and references
 * only (`Tree: { oneOf: [{ type: string }, { $ref: Tree }] }`): TypeScript rejects
 * `type Tree = string | Tree` (TS2456). A reference inside an object, array or tuple
 * type is deferred, so a cycle through one is a type. Each view is checked: one can
 * leave out what breaks a cycle in the other (an `allOf` member that is `never` in one).
 */
export function rejectBareCycles(converted: readonly Converted[]): void {
	const component = byKey(converted);
	const done = new Set<string>();
	const path: string[] = [];
	const visit = (key: string, view: View): void => {
		const id = `${view} ${key}`;
		const start = path.indexOf(id);
		if (start >= 0) {
			const cycle = [...path.slice(start), id]
				.map((p) => p.slice(view.length + 1))
				.join(" → ");
			const sent = view === "write" ? ", in what is sent to the API" : "";
			throw new DiagError(
				component(key).at,
				`circular reference without an object, array or tuple in between, which TypeScript rejects${sent}: ${cycle}`,
			);
		}
		if (done.has(id)) return;
		path.push(id);
		for (const r of bareRefs(component(key)[view])) visit(r.schema, r.view);
		path.pop();
		done.add(id);
	};
	for (const c of converted) visit(c.key, "read");
	for (const c of converted) visit(c.key, "write");
}

/**
 * `withRefKinds`, each reference's component its type in the reference's view, of the
 * kinds read with those of the references in it (`kindsWith`). A component reaches none
 * of them again through unions, intersections and references alone (`rejectBareCycles`).
 */
export function refKinds(converted: readonly Converted[]): (t: Ty) => Ty {
	const type = componentTypes(converted);
	const known = new Map<string, ValueKind[] | undefined>();
	const of = (r: RefTy): ValueKind[] | undefined => {
		const id = `${r.view} ${r.schema}`;
		if (known.has(id)) return known.get(id);
		const kinds = kindsWith(type(r), of);
		known.set(id, kinds);
		return kinds;
	};
	const done = [new Map<Ty, Ty>(), new Map<Ty, Ty>()] as const;
	const kinded = (t: Ty): Ty =>
		withRefKinds(t, { kinds: of, type, size }, done);
	// The combinations of a component's type; one that reaches itself counts once.
	const sizes = new Map<string, number>();
	const size = (r: RefTy): number => {
		const id = `${r.view} ${r.schema}`;
		const known = sizes.get(id);
		if (known !== undefined) return known;
		sizes.set(id, 1);
		const n = combinations(kinded(type(r)), size);
		sizes.set(id, n);
		return n;
	};
	return kinded;
}

/** `presentKeys`, with references resolved to the components' types in their view. */
export function presentIn(components: readonly Component[]): (t: Ty) => Ty {
	const component = byKey(components);
	const known = new Map<string, boolean>();
	const any = (t: Ty): boolean =>
		admitsAny(t, ({ schema, view }) => {
			const id = `${view} ${schema}`;
			const seen = known.get(id);
			if (seen !== undefined) return seen;
			// A component that reaches itself is an object, array or tuple, not any value.
			known.set(id, false);
			const result = any(component(schema)[view]);
			known.set(id, result);
			return result;
		});
	return (t) => presentKeys(t, any);
}

/** `{} | null`: any JSON value. */
const ANY_JSON: Ty = { kind: "union", items: [NON_NULLISH, NULL] };

/**
 * Adds `{} | null` to each key a JSON object must have (`Prop.present`) whose type
 * admits any value (`any`): such a type admits `undefined` in TypeScript, which would
 * stay in the type another member gives (`{ a?: string } & { a: unknown }` reads `a`
 * as `string | undefined`), while JSON has no `undefined`. `unknown` becomes `{} | null`.
 * A type with no such key is kept as it is.
 */
function presentKeys(t: Ty, any: (t: Ty) => boolean): Ty {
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
 * The schemas whose read and write views differ: in their own conversion (ignoring
 * which view their references point to), or through a schema they reference.
 */
export function differingViews(components: readonly Component[]): Set<string> {
	const differing = new Set(
		components.filter((c) => !equal(c.read, c.write, false)).map((c) => c.key),
	);
	const referrers = new Map<string, string[]>();
	for (const c of components)
		for (const r of refs(c.write)) {
			const list = referrers.get(r) ?? [];
			list.push(c.key);
			referrers.set(r, list);
		}
	// The closure over "is referred to by": a Set's iteration visits what is added during it.
	for (const key of differing)
		for (const r of referrers.get(key) ?? []) differing.add(r);
	return differing;
}
