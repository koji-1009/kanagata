// The object type `propertyNames` keys by the strings it admits (`propertyKeys`, in
// property-names.ts): its properties, the keys it names, and index signatures by its templates.

import { child, type Value } from "../input/json.ts";
import { includes, meet, strings, type Template } from "../pattern/template.ts";
import { inter, union } from "../ty/algebra.ts";
import {
	type Keyed,
	MAX_KEYS,
	MAX_VALUES,
	manyNote,
	NEVER,
	neverProp,
	type Ty,
	UNKNOWN,
} from "../ty/ty.ts";
import { counted } from "./counted.ts";
import { keyAdmits, keyLiterals, keyTerms, templateOf } from "./key-types.ts";
import { forbid, valueKeys } from "./keys.ts";
import { type Draft, kept, keyValue, nameAll, named } from "./object-draft.ts";
import {
	keyTotal,
	MANY_KEYED,
	signature,
	signatureType,
	types,
	within,
} from "./signatures.ts";

/**
 * The keys the schemas that apply to the same value name, through it and the schemas it is
 * a member of, which its `propertyNames` does not admit: keys of the same object, which
 * cannot be there.
 */
function outside(d: Draft, admits: (key: string) => boolean): string[] {
	const { cx, v } = d;
	return [
		...new Set([v, ...cx.around].flatMap((s) => valueKeys(cx, s))),
	].filter(
		(k) => !d.left.has(k) && !admits(k) && !d.props.some((p) => p.key === k),
	);
}

/**
 * A closed object of its properties but those no value is admitted for, without the keys
 * `propertyNames` does not admit (`outside`); one without properties it admits a value of
 * admits no key.
 */
function closedOver(d: Draft, admits: (key: string) => boolean): Ty {
	const props = kept(d);
	const none = props.every((p) => p.optional && p.ty.kind === "never");
	const t = counted(d, none ? [] : props);
	return t.kind === "map" ? t : forbid(t, outside(d, admits));
}

/**
 * The object type `propertyNames` keys by the strings it admits (`keys`): a property it
 * does not admit cannot be there, a key it names is a property with the value the patterns
 * or additionalProperties give it, and the others index signatures by its templates.
 */
export function keyedObject(d: Draft, keys: Ty): Ty {
	const admits = keyAdmits(d.cx, d.v.get("propertyNames") as Value, keys);
	if (d.props.some((p) => !p.optional && !admits(p.key))) return NEVER;
	for (const p of d.props) if (!admits(p.key)) p.ty = NEVER;
	for (const name of keyLiterals(keys)) named(d, name, keyValue(d, name));
	const own = keyTerms(keys)
		.flatMap((k) => (k.kind === "template" ? [templateOf(k)] : []))
		.filter((t) => {
			if (strings(t) === undefined) return true;
			nameAll(d, t, admits);
			return false;
		});
	// Where it names every key, those are the properties: no other key is admitted.
	if (own.length === 0) return closedOver(d, admits);
	// A pattern's signature is by the keys propertyNames admits too: all of its own where
	// they are, else the keys each template of propertyNames shares with it, written as
	// templates (see `meet`). Where those are too many to read, or more strings than
	// kanagata writes, it stays. Their types are written once every property is named, which
	// they admit.
	const shared: { t: Template; ty: Ty }[] = [];
	for (const [i, k] of d.keyed.entries()) {
		const exact = { t: k.t, ty: d.exact[i] as Ty };
		const both = own.some((n) => includes(n, k.t))
			? [k.t]
			: own.map((n) => meet(n, k.t));
		if (both.some((m) => m === "many"))
			d.cx.diags.info(
				child(child(d.at, "patternProperties"), k.pattern),
				manyNote(MAX_VALUES, "keys", "typed by the pattern's keys"),
			);
		if (both.some((m) => m === undefined || m === "many")) shared.push(exact);
		else
			for (const t of (both as (Template | Template[])[]).flat())
				if (t === k.t) shared.push(exact);
				else if (strings(t) !== undefined) nameAll(d, t, admits);
				else shared.push({ t, ty: inter(types(d, t)) });
	}
	// A pattern's keys can be ones propertyNames does not admit, where its signature stays.
	if (shared.length > 0) d.props.push(...outside(d, admits).map(neverProp));
	const signatures: Keyed[] = [];
	for (const { t, ty } of shared)
		signature(signatures, t.key, signatureType(d, ty, within(t)));
	// A template whose keys a pattern's include has that pattern's signature, and one a
	// pattern of every key, or one no template says, matches has their types:
	// additionalProperties applies to none of them. Any other template's have the type of the
	// patterns that match some of them too, as far as is known; `signatureType` adds the
	// properties'.
	const others = (t: Template): Ty[] => [
		...d.unwritten.map((u) => u.ty),
		...signatures
			.filter((s) => {
				const both = meet(templateOf(s.key), t);
				return !Array.isArray(both) || both.length > 0;
			})
			.map((s) => s.ty),
	];
	const out = [...signatures];
	for (const t of own) {
		if (d.keyed.some((k) => k.all.some((o) => includes(o, t)))) continue;
		// Where any other key is closed, so are its keys, unless a pattern no template
		// says may match them.
		if (d.additional?.kind === "never" && d.unwritten.length === 0) continue;
		const all = types(d, t);
		const ty =
			all.length > 0
				? inter(all)
				: union([d.additional ?? UNKNOWN, ...others(t)]);
		signature(out, t.key, signatureType(d, ty, within(t)));
	}
	if (out.length === 0) return closedOver(d, admits);
	const props = [...d.props, ...outside(d, admits).map(neverProp)];
	if (keyTotal(out.map((s) => s.key)) <= MAX_KEYS)
		return { kind: "map", props, keyed: out };
	// Past the keys kanagata keys an object type by, any key has their types.
	d.cx.diags.info(child(d.at, "propertyNames"), MANY_KEYED);
	return {
		kind: "map",
		props,
		index: signatureType(d, union(out.map((s) => s.ty)), () => true),
	};
}
