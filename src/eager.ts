// What TypeScript resolves as it resolves a declared type: the references it reaches outside
// object types, and the declared types those reach in turn. The printer writes `lazy` and
// `repeated` where a type reaches the one being declared (see `runs` and `row` in emit.ts).

import type { Ty, View } from "./ty.ts";

/** The declared name of a view of a component schema. */
export type Namer = (schema: string, view: View) => string;

type RefTy = Extract<Ty, { kind: "ref" }>;

/**
 * The references TypeScript may resolve as it resolves a type: those it is a union or
 * intersection of, and those of a tuple's items and rest and of an array's items, which
 * may be arguments of `repeated` or a rest. One inside an object type waits until it is
 * used.
 */
export function eagerRefs(t: Ty, out: RefTy[] = []): RefTy[] {
	if (t.kind === "ref") out.push(t);
	else if (t.kind === "union" || t.kind === "inter")
		for (const i of t.items) eagerRefs(i, out);
	else if (t.kind === "tuple")
		for (const i of t.rest === undefined ? t.items : [...t.items, t.rest])
			eagerRefs(i, out);
	else if (t.kind === "array") eagerRefs(t.elem, out);
	return out;
}

/** The array and tuple types a type is, or is a union or intersection of. */
export function containers(t: Ty): Ty[] {
	if (t.kind === "array" || t.kind === "tuple") return [t];
	return t.kind === "union" || t.kind === "inter"
		? t.items.flatMap(containers)
		: [];
}

/** The declared types each declared type reaches through `eagerRefs`, by name. */
export function reach(
	decls: readonly { name: string; ty: Ty }[],
	name: Namer,
): (from: string) => Set<string> {
	const tys = new Map(decls.map((d) => [d.name, d.ty]));
	const known = new Map<string, Set<string>>();
	return (from) => {
		const done = known.get(from);
		if (done !== undefined) return done;
		const found = new Set<string>();
		const stack = [from];
		while (stack.length > 0)
			for (const r of eagerRefs(tys.get(stack.pop() as string) as Ty)) {
				const n = name(r.schema, r.view);
				if (!found.has(n)) {
					found.add(n);
					stack.push(n);
				}
			}
		known.set(from, found);
		return found;
	};
}
