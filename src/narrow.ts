// Narrowing the members of an intersection: sets of values by the kinds of value around
// them (`narrow`), unions by the kinds of the other members (`prune`).

import { union } from "./algebra.ts";
import { valueKey } from "./literal.ts";
import { admitsText, NEVER, type Ty } from "./ty.ts";
import {
	KIND_TY,
	kindSet,
	kindsOf,
	meet,
	meets,
	ofKinds,
	type ValueKind,
	valueKind,
} from "./value-kinds.ts";

/**
 * An intersection of sets of JSON values, by one rule. Kind types (`string`,
 * `number | null`, `Record`) meet: K is the kinds every one allows (`integer`
 * within `number`). Sets of literals meet each other (numbers by value). Then the
 * sets of values keep what K allows, and the kind types go; with no values, one
 * type says what K is. So `type` next to `enum` gives `"a"`, not `string & "a"`,
 * and contradictions (`number & string`, `"a" & "b"`) are `never`. A template
 * is some strings: it meets kinds as `string` does and stands for them,
 * and the values next to it keep the strings it admits.
 * Returns `items` itself when nothing changes.
 */
export function narrow(items: Ty[]): Ty[] {
	const strings = items.map(isStrings);
	const templates = items.filter((_, i) => strings[i]);
	const kindSets = items.map((t, i) => (strings[i] ? undefined : kindsOf(t)));
	const present: ValueKind[][] = kindSets.filter((k) => k !== undefined);
	if (templates.length > 0) present.push(["string"]);
	const kinds = present.length === 0 ? undefined : present.reduce(meet);
	const valueSets = items.map((t, i) =>
		kindSets[i] === undefined ? valuesOf(t) : undefined,
	);
	const literalSets = valueSets
		.filter(isLiterals)
		.map((v) => new Set(v.map(valueKey)));
	const keep = (m: Ty) =>
		(kinds === undefined || ofKinds(kinds, m)) &&
		(!isLiteral(m) || literalSets.every((s) => s.has(valueKey(m)))) &&
		templates.every((t) =>
			admitsText(t, JSON.parse((m as { text: string }).text)),
		);
	const hasValues = valueSets.some((v) => v !== undefined);
	let changed = false;
	let literalsSeen = false;
	let kindsSeen = false;
	const out: Ty[] = [];
	items.forEach((t, i) => {
		const values = valueSets[i];
		if (strings[i]) {
			// Values say more; kinds without strings admit none of it.
			if (hasValues || kinds?.length === 0) {
				changed = true;
				if (!hasValues) out.push(NEVER);
			} else out.push(t);
		} else if (values !== undefined) {
			if (isLiterals(values)) {
				// The first set of literals, narrowed by the others, stands for them all.
				if (literalsSeen) {
					changed = true;
					return;
				}
				literalsSeen = true;
			}
			const kept = values.filter(keep);
			if (kept.length === values.length) out.push(t);
			else {
				changed = true;
				out.push(union(kept));
			}
		} else if (kindSets[i] !== undefined) {
			if (hasValues || kindsSeen || templates.length > 0) {
				changed = true;
				return;
			}
			kindsSeen = true;
			if (present.length === 1) out.push(t);
			else {
				changed = true;
				out.push(union((kinds as ValueKind[]).map((k) => KIND_TY[k])));
			}
		} else out.push(t);
	});
	return changed ? out : items;
}

/** Whether a type admits some strings only, a template among them: `` `a${string}` ``, `` `a${string}` | "b" ``. */
function isStrings(t: Ty): boolean {
	const members = t.kind === "union" ? t.items : [t];
	return (
		members.some((m) => m.kind === "template") &&
		members.every((m) => m.kind === "template" || valueKind(m) === "string")
	);
}

/**
 * Drops the members of a union another member of the intersection rules out by kind:
 * `{ a?: string } & (Cat | string)` is `{ a?: string } & Cat`. Returns `items` itself
 * when nothing changes.
 */
export function prune(items: Ty[]): Ty[] {
	if (!items.some((t) => t.kind === "union")) return items;
	const sets = items.map(kindSet);
	let changed = false;
	const out = items.map((t, i) => {
		if (t.kind !== "union") return t;
		const others = sets.filter(
			(s, j): s is ValueKind[] => j !== i && s !== undefined,
		);
		const kept = t.items.filter((m) => {
			const own = kindSet(m);
			return (
				own === undefined ||
				others.every((s) => own.some((k) => s.some((o) => meets(k, o))))
			);
		});
		if (kept.length === t.items.length) return t;
		changed = true;
		return union(kept);
	});
	return changed ? out : items;
}

/** The members of a type that lists values (literals, null, exact objects and tuples), if it is one. */
function valuesOf(t: Ty): Ty[] | undefined {
	const members = t.kind === "union" ? t.items : [t];
	return members.every((m) => valueKind(m) !== undefined || m.kind === "null")
		? members
		: undefined;
}

const isLiteral = (m: Ty): boolean => m.kind === "lit" || m.kind === "null";

const isLiterals = (v: Ty[] | undefined): v is Ty[] =>
	v?.every(isLiteral) === true;
