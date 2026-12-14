// `minProperties` / `maxProperties`: the properties of a closed object counted.

import { child } from "../input/json.ts";
import { inter, union } from "../ty/algebra.ts";
import { MAX_WRITTEN, manyNote, NEVER, type Prop, type Ty } from "../ty/ty.ts";
import { count } from "./number.ts";
import type { Draft } from "./object-draft.ts";

/**
 * A closed object, its properties all it can have: `minProperties` requires that many
 * of them (a union over which), `maxProperties` leaves out the others. An open object's
 * other keys count too (`closed` false), so its properties have no fewest.
 */
export function counted(d: Draft, props: Prop[], closed = true): Ty {
	const { cx, v, at } = d;
	if (props.length === 0) return { kind: "map", props: [], index: NEVER };
	const optional = props.filter((p) => p.optional).map((p) => p.key);
	const required = props.length - optional.length;
	const min = closed ? (count(v, "minProperties") ?? 0) : 0;
	const max = count(v, "maxProperties") ?? props.length;
	if (min > Math.min(max, props.length) || required > max) return NEVER;
	const variant = (f: (p: Prop) => Prop): Ty => ({
		kind: "object",
		props: props.map((p) => (p.optional ? f(p) : p)),
	});
	const parts: Ty[] = [];
	// Each set of that many optional properties, an object type of every property each,
	// as many properties as kanagata writes.
	const each = (key: string, size: number, f: (keys: string[]) => Ty) => {
		const most = Math.floor(MAX_WRITTEN / props.length);
		if (choices(optional.length, size, most) <= most)
			parts.push(union(subsets(optional, size).map(f)));
		else
			cx.diags.info(
				child(at, key),
				manyNote(
					MAX_WRITTEN,
					"properties in the object types of its sets",
					"not typed",
				),
			);
	};
	if (min > required)
		each("minProperties", min - required, (keys) =>
			variant((p) =>
				keys.includes(p.key) ? { ...p, optional: false, present: true } : p,
			),
		);
	if (max < props.length)
		each("maxProperties", max - required, (keys) =>
			variant((p) => (keys.includes(p.key) ? p : { ...p, ty: NEVER })),
		);
	return parts.length === 0 ? { kind: "object", props } : inter(parts);
}

/** How many sets of `k` there are of `n`, past `most` any more than it. */
function choices(n: number, k: number, most: number): number {
	let c = 1;
	for (let i = 1; i <= k && c <= most; i++) c = (c * (n - k + i)) / i;
	return c;
}

/** The subsets of `items` with `size` members, in order. */
function subsets<T>(items: T[], size: number): T[][] {
	if (size === 0) return [[]];
	return items.flatMap((item, i) =>
		subsets(items.slice(i + 1), size - 1).map((rest) => [item, ...rest]),
	);
}
