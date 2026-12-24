// The items a `contains` matches beside `unevaluatedItems: false`: which schemas with
// `contains` the type says the matching items of (`saying`), which items before those
// evaluated match (`prefixMarks`), and the arrays `minContains` / `maxContains` count.

import { child, type JsonObject, type Value } from "../input/json.ts";
import { isAnnotation } from "../input/vocab.ts";
import { inter } from "../ty/algebra.ts";
import { array as arrayTy, equal, NEVER, type Ty, UNKNOWN } from "../ty/ty.ts";
import { accepts, listed } from "./accepts.ts";
import type { Ctx } from "./ctx.ts";
import type {
	BranchItems,
	Evaluated,
	Evaluation,
	Holder,
	ItemsCase,
	ItemsEvaluated,
} from "./evaluated.ts";
import { later } from "./lazy.ts";
import { refuted } from "./not.ts";
import { containsBounds } from "./number.ts";

/** `holders`, each schema once. */
export function distinctHolders(holders: Holder[]): Holder[] {
	const seen = new Set<JsonObject>();
	const out: Holder[] = [];
	for (const h of holders) {
		if (seen.has(h.schema)) continue;
		seen.add(h.schema);
		out.push(h);
	}
	return out;
}

/**
 * The one schema whose `contains` every item past those evaluated matches in this case of
 * `unevaluatedItems: false`: where it alone evaluates them. undefined where none does.
 */
export function soleHolder(
	c: Omit<ItemsEvaluated, "cond">,
): Holder | undefined {
	const holders = distinctHolders(c.contained);
	return !c.rest && holders.length === 1 ? holders[0] : undefined;
}

const isHolder = (c: ItemsEvaluated, h: JsonObject): boolean =>
	c.contained.some((x) => x.schema === h);

/** Whether `contains` asks no more than one matching item, so a value fails it only where none matches. */
function asksOne(h: JsonObject): boolean {
	const { min, max } = containsBounds(h);
	return min <= 1 && max === undefined;
}

/**
 * The schemas with `contains` whose matching items the type of `v` says, its
 * `unevaluatedItems` being `false`, read when first asked for; undefined where it says none.
 */
export function saying(
	cx: Ctx,
	v: JsonObject,
	at: string,
	e: Evaluation,
): (() => ReadonlySet<JsonObject>) | undefined {
	if (v.get("unevaluatedItems") !== false) return undefined;
	const ev = e.evaluated();
	const read = ev.rest ? undefined : e.cases();
	if (read === undefined) return undefined;
	// The cases, read here, already tell which `oneOf` members match nowhere (see
	// `evaluates`), before the schemas in `v` read what its type says.
	return later(cx, () => saidHolders(cx, v, at, ev, read.branches, read.cases));
}

/**
 * The schemas with `contains` whose matching items the type says, with `unevaluatedItems:
 * false` (see `unevaluatedItems`). One the value always has (of `v`, its `$ref` target, its
 * `allOf` members): where it alone evaluates the items past those evaluated in every case,
 * and whether each item before them matches is told. One a branch has, where nothing else
 * evaluates the items unless a branch does: where it alone evaluates every item in every
 * case it is in; or where it asks for one matching item at most, it is in a `oneOf` /
 * `anyOf` member of the schema whose members alone evaluate the items, and in every case
 * it is in, the others evaluate as many items without it and, where the one `contains`
 * left evaluates every item (and so is counted), it asks for one matching item at most.
 * Then a value that matches none of its items evaluates the same without it.
 */
function saidHolders(
	cx: Ctx,
	v: JsonObject,
	at: string,
	ev: Evaluated,
	branches: BranchItems[],
	cases: ItemsCase[],
): ReadonlySet<JsonObject> {
	const sole = (c: ItemsEvaluated, h: Holder): boolean =>
		soleHolder(c)?.schema === h.schema &&
		prefixMarks(cx, v, at, h, c.length) !== undefined;
	const always = new Set(ev.contained.map((h) => h.schema));
	const evaluating = branches.filter(
		(b) => b.length > 0 || b.rest || b.contained.length > 0,
	);
	// What evaluates the items in a case without the branches the holder is in.
	const without = (c: ItemsCase, h: JsonObject): boolean => {
		const parts = c.parts.filter((p) => !isHolder(p, h));
		const length = Math.max(ev.length, ...parts.map((p) => p.length));
		// Not every item by the value itself (ev.rest), whose cases are read only then.
		const rest = parts.some((p) => p.rest);
		if (length !== c.length || rest !== c.rest) return false;
		const other = soleHolder({
			length,
			rest,
			contained: [...ev.contained, ...parts.flatMap((p) => p.contained)],
		});
		// Past items evaluated otherwise, the one left is not counted (see `prefixMarks`).
		return other === undefined || length > 0 || asksOne(other.schema);
	};
	const said = distinctHolders(cases.flatMap((c) => c.contained)).filter(
		(h) => {
			const within = cases.filter((c) => isHolder(c, h.schema));
			if (always.has(h.schema)) return within.every((c) => sole(c, h));
			if (ev.length > 0 || ev.contained.length > 0) return false;
			// Without items of its own (above), the holder is sole only where no items precede those it evaluates.
			if (within.every((c) => sole(c, h))) return true;
			const group = branches.find((b) => b.top && isHolder(b, h.schema))?.group;
			return (
				asksOne(h.schema) &&
				group !== undefined &&
				evaluating.every((b) => b.group === group) &&
				within.every((c) => without(c, h.schema))
			);
		},
	);
	// The schema's own contains with maxContains 0 evaluates no item (one that does is in every
	// case): the type says that none matches where the items are the schema's own prefix items
	// alone, each told not to.
	const none =
		v.get("contains") !== undefined &&
		cases.every(
			(c) =>
				!c.rest &&
				c.contained.length === 0 &&
				prefixMarks(
					cx,
					v,
					at,
					{ schema: v, at, place: cx.refs.place },
					c.length,
				)?.every((m) => !m) === true,
		);
	return new Set([...said.map((h) => h.schema), ...(none ? [v] : [])]);
}

/**
 * Whether each of the first `length` items matches the holder's `contains`, where that is
 * told: by the schema's own `prefixItems` (whose items are those of the type), as their
 * types meet nowhere, as every value it lists is or is not admitted, or as `contains`
 * admits every value or says only a kind that the prefix item's type is within.
 * undefined where some is not told.
 */
export function prefixMarks(
	cx: Ctx,
	v: JsonObject,
	at: string,
	h: Holder,
	length: number,
): boolean[] | undefined {
	// The length is the schema's own prefixItems' at least, which it evaluates too.
	const own = v.get("prefixItems");
	const prefix = Array.isArray(own) ? own : [];
	if (prefix.length < length) return undefined;
	const c = h.schema.get("contains") as Value;
	if (cx.refs.inPlace(h.place, () => refuted(cx, c, [])) === NEVER)
		return prefix.map(() => true);
	// Both are read as values in JSON, wherever the array is: a file is a string to `contains`.
	const item = cx.refs.inPlace(h.place, () =>
		cx.schema(c, child(h.at, "contains")),
	);
	const marks = prefix.map((p, i): boolean | undefined => {
		const ty = cx.schema(p, child(child(at, "prefixItems"), String(i)));
		const met = inter([ty, item]);
		if (met.kind === "never") return false;
		// refuted reads every schema but an object and false (whose type meets nothing) as admitting all.
		const s = c as JsonObject;
		const verdicts = listed(cx, p, new Set())?.map((x) => accepts(cx, s, x));
		if (verdicts?.every((x) => x === true)) return true;
		if (verdicts?.every((x) => x === false)) return false;
		const kindOnly = s.entries.every(([k]) => k === "type" || isAnnotation(k));
		return kindOnly && equal(met, ty) ? true : undefined;
	});
	return marks.every((m) => m !== undefined) ? (marks as boolean[]) : undefined;
}

/**
 * The arrays whose matching items are from `min` to `max` (no bound if undefined), where
 * the items the `marks` say match it before every item past them does, which are `item`.
 */
export function containsCount(
	item: Ty,
	marks: boolean[],
	min: number,
	max: number | undefined,
): Ty {
	const length = marks.length;
	// Of the first n items, within the prefix.
	const matching = (n: number) => marks.slice(0, n).filter(Boolean).length;
	const at = (i: number) => (i < length ? UNKNOWN : item);
	// The fewest items with min matching: within the prefix, or past it one by one.
	let lo = 0;
	while (lo < length && matching(lo) < min) lo++;
	lo += Math.max(0, min - matching(lo));
	if (max === undefined) {
		const n = Math.max(length, lo);
		return n === 0
			? arrayTy(item)
			: {
					kind: "tuple",
					items: Array.from({ length: n }, (_, i) => at(i)),
					min: lo,
					rest: item,
				};
	}
	// The most items with max matching at most.
	let hi = length;
	while (matching(hi) > max) hi--;
	if (hi === length) hi += max - matching(length);
	return {
		kind: "tuple",
		items: Array.from({ length: hi }, (_, i) => at(i)),
		min: lo,
	};
}

/** The type of a holder's `contains`: an item it matches, of the array being converted. */
export function containsTy(cx: Ctx, h: Holder): Ty {
	return cx.refs.inPlace(h.place, () =>
		cx.withRaw(cx.itemPosition, () =>
			cx.schema(h.schema.get("contains") as Value, child(h.at, "contains")),
		),
	);
}
