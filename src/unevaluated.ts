// `unevaluatedProperties` / `unevaluatedItems`: their types, from what the schemas beside
// them evaluate (evaluated.ts).
//
// Where nothing next to them evaluates, they are `additionalProperties` / `items`
// (`unevaluated`). Next to an applicator, a key the schema names that nothing evaluates is
// absent or as the keyword says, and the items past those evaluated are as it says, in
// each case of what evaluates them. With `unevaluatedItems: false` it can say which items
// match a `contains` beside it, and then how many (contained.ts).

import { inter, union } from "./algebra.ts";
import {
	containsCount,
	containsTy,
	distinctHolders,
	prefixMarks,
	soleHolder,
} from "./contained.ts";
import type { Ctx } from "./ctx.ts";
import {
	type Evaluation,
	evaluating,
	type ItemsEvaluated,
	MAX_CASES,
} from "./evaluated.ts";
import { child, type JsonObject, type Value } from "./json.ts";
import { namedKeys } from "./keys.ts";
import { containsBounds, matches } from "./number.ts";
import { orOther } from "./passing.ts";
import { schema } from "./schema.ts";
import {
	array as arrayTy,
	MANY_ITEMS,
	MAX_ITEMS,
	manyNote,
	NEVER,
	type Ty,
	UNKNOWN,
} from "./ty.ts";
import { EVALUATING } from "./vocab.ts";

/**
 * `unevaluatedProperties` / `unevaluatedItems` where nothing next to them evaluates: then
 * they are `additionalProperties` / `items`. undefined where they are not that.
 */
export function unevaluated(v: JsonObject, key: string): Value | undefined {
	const x = v.get(key);
	if (x === undefined) return undefined;
	const evaluating = key === "unevaluatedItems" ? EVALUATING_ITEMS : EVALUATING;
	return evaluating.every((k) => v.get(k) === undefined) ? x : undefined;
}

/**
 * What the keys without a property schema are, and the keyword that says it:
 * `additionalProperties`, or else `unevaluatedProperties` where it is that (`unevaluated`);
 * undefined without either.
 */
export function additional(
	v: JsonObject,
): { key: string; value: Value } | undefined {
	const ap = v.get("additionalProperties");
	if (ap !== undefined) return { key: "additionalProperties", value: ap };
	const up = unevaluated(v, "unevaluatedProperties");
	return up === undefined
		? undefined
		: { key: "unevaluatedProperties", value: up };
}

/** The keywords next to `unevaluatedItems` that evaluate for it: `contains` evaluates the items it matches. */
const EVALUATING_ITEMS = [...EVALUATING, "contains"];

/**
 * `unevaluatedProperties` / `unevaluatedItems` next to an applicator: a key the schema
 * names that nothing evaluates wherever it is present is absent or as the keyword says,
 * and items past those evaluated are as it says (none for `false`).
 */
export function unevaluatedParts(
	cx: Ctx,
	v: JsonObject,
	at: string,
	e: Evaluation,
): Ty[] {
	// Where nothing next to them evaluates, they are additionalProperties / items (`unevaluated`).
	const next = (key: string) =>
		unevaluated(v, key) === undefined ? v.get(key) : undefined;
	const up = next("unevaluatedProperties");
	const ui = next("unevaluatedItems");
	const asked = (x: Value | undefined) => x !== undefined && x !== true;
	if (!asked(up) && !asked(ui)) return [];
	const ev = e.evaluated();
	const parts: Ty[] = [];
	if (asked(up) && !ev.all) {
		const ty = schema(cx, up as Value, child(at, "unevaluatedProperties"));
		// The schemas this one is a member of name keys of the same object, which it does not evaluate.
		const keys = new Set(ev.keys);
		for (const s of cx.around) for (const k of namedKeys(cx, s)) keys.add(k);
		for (const key of keys) {
			if (ev.names.has(key) || ev.patterns.some((p) => matches(p, key)))
				continue;
			parts.push(
				orOther(
					cx,
					v,
					["object"],
					union([
						{ kind: "object", props: [{ key, ty, optional: true }] },
						...evaluating(ev, key),
					]),
				),
			);
		}
	}
	const read = asked(ui) && !ev.rest ? e.cases() : undefined;
	// Cases past those kanagata writes (see `itemCases`).
	if (asked(ui) && !ev.rest && read === undefined)
		cx.diags.info(
			child(at, "unevaluatedItems"),
			manyNote(MAX_CASES, "cases", "not typed"),
		);
	if (read !== undefined) {
		const ty = schema(cx, ui as Value, child(at, "unevaluatedItems"));
		parts.push(
			orOther(
				cx,
				v,
				["array"],
				union(
					read.cases.map((c) =>
						c.rest
							? c.cond()
							: inter([
									c.cond(),
									unevaluatedItems(cx, v, at, c, ui as Value, ty),
								]),
					),
				),
			),
		);
	}
	return parts;
}

/**
 * The arrays `unevaluatedItems` admits in one case of what evaluates the items: past those
 * evaluated, an item matches a `contains` there or is of the keyword's type `ty`. Where one
 * `contains` alone evaluates them and the keyword admits none, every item past them matches
 * it; where it is told which items before them match it too (`prefixMarks`), its
 * `minContains` and `maxContains` bound the length.
 */
function unevaluatedItems(
	cx: Ctx,
	v: JsonObject,
	at: string,
	c: ItemsEvaluated,
	ui: Value,
	ty: Ty,
): Ty {
	const sole = ui === false ? soleHolder(c) : undefined;
	const marks =
		sole === undefined ? undefined : prefixMarks(cx, v, at, sole, c.length);
	if (sole !== undefined && marks !== undefined) {
		const { min, max } = containsBounds(sole.schema);
		if (max !== undefined && max < min) return NEVER;
		// A count of more items than kanagata writes a tuple of is not typed.
		const many = (key: string, n: number | undefined) => {
			const is = n !== undefined && n > MAX_ITEMS;
			if (is) cx.diags.info(child(sole.at, key), MANY_ITEMS);
			return is;
		};
		return containsCount(
			containsTy(cx, sole),
			marks,
			many("minContains", min) ? 0 : min,
			many("maxContains", max) ? undefined : max,
		);
	}
	const rest = union([
		...distinctHolders(c.contained).map((h) => containsTy(cx, h)),
		ty,
	]);
	if (rest.kind === "never")
		return { kind: "tuple", items: Array(c.length).fill(UNKNOWN), min: 0 };
	return c.length === 0
		? arrayTy(rest)
		: {
				kind: "tuple",
				items: Array(c.length).fill(UNKNOWN),
				min: 0,
				rest,
			};
}
