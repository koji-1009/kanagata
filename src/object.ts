// Object types: properties, index signatures, the object keyed by `propertyNames`, and counts.
//
// `properties` and `required` give the properties; a `patternProperties` pattern whose keys
// template literal types say gives index signatures by them (signatures.ts), and other
// patterns and `additionalProperties` the index signature by any string. `propertyNames` keys
// the object by the strings it admits (keyed-object.ts); `minProperties` / `maxProperties`
// count the properties of a closed object (counted.ts). The object type being built is a
// `Draft` (object-draft.ts).

import { inter, union } from "./algebra.ts";
import { counted } from "./counted.ts";
import type { Ctx } from "./ctx.ts";
import { schemaDoc } from "./jsdoc.ts";
import { child, JsonObject, stringsIn, type Value } from "./json.ts";
import { keyedObject } from "./keyed-object.ts";
import { closedKeys } from "./keys.ts";
import { count, matches } from "./number.ts";
import {
	type Draft,
	kept,
	keyValue,
	type PropDraft,
	taken,
} from "./object-draft.ts";
import { namesLeftOut } from "./property-names.ts";
import { type Reading, schema } from "./schema.ts";
import {
	signature,
	signatureType,
	sortPatterns,
	within,
} from "./signatures.ts";
import { type Keyed, NEVER, present, RECORD, type Ty, UNKNOWN } from "./ty.ts";
import { additional as additionalKeys } from "./unevaluated.ts";

/** The object type of a schema, whose conversion reads `read`. */
export function object(
	cx: Ctx,
	v: JsonObject,
	at: string,
	read: Pick<Reading, "left" | "keys">,
): Ty {
	// A multipart body's properties are its parts.
	const part = cx.here === "parts" ? "part" : undefined;
	const required = stringsIn(v.get("required"));
	const left = read.left();
	const props = declaredProps(cx, v, at, part, required, left);
	// A closed object admits only its declared properties, so requiring another admits nothing.
	const closed = closedKeys(v);
	if (closed !== undefined && required.some((n) => !closed.has(n)))
		return NEVER;
	// maxProperties 0 admits no keys: the empty object, or nothing if one is required.
	if (count(v, "maxProperties") === 0)
		return required.some((n) => !left.has(n))
			? NEVER
			: { kind: "map", props: [], index: NEVER };
	const d: Draft = {
		cx,
		v,
		left,
		props,
		additional: additionalType(cx, v, at, part),
		patterns: patternTypes(cx, v, at, part),
		absent: new Set(),
		keyed: [],
		unwritten: [],
		everyKey: [],
		exact: [],
		at,
	};
	// A property a pattern matches has both types.
	for (const p of props) {
		const matched = d.patterns
			.filter(([k]) => matches(k, p.key))
			.map(([, t]) => t);
		if (matched.length > 0) p.ty = inter([p.ty, ...matched]);
	}
	// The keys propertyNames leaves out of any string are none, as `properties: { k: false }` is.
	for (const name of namesLeftOut(v.get("propertyNames") as Value) ?? []) {
		if (required.includes(name)) return NEVER;
		const p = props.find((q) => q.key === name);
		if (p !== undefined) p.ty = NEVER;
		else props.push({ key: name, ty: NEVER, optional: true });
		d.absent.add(name);
	}
	// A required key without a property schema must be present, with that value.
	for (const name of required) {
		if (taken(d, name)) continue;
		const ty = keyValue(d, name);
		if (ty.kind === "never") return NEVER;
		props.push(present(name, ty));
	}
	sortPatterns(d);
	// propertyNames keys the object by the strings it admits (see `propertyKeys`); any
	// string asks nothing.
	const keys = read.keys();
	return keys !== undefined && keys.kind !== "string"
		? keyedObject(d, keys)
		: patternObject(d);
}

/** The properties `properties` declares, but those left out of this view (`left`). */
function declaredProps(
	cx: Ctx,
	v: JsonObject,
	at: string,
	part: "part" | undefined,
	required: readonly string[],
	left: ReadonlySet<string>,
): PropDraft[] {
	const declared = v.get("properties");
	const base = child(at, "properties");
	const props: PropDraft[] = [];
	for (const [key, s] of declared instanceof JsonObject
		? declared.entries
		: []) {
		if (left.has(key)) continue;
		const p: PropDraft = {
			key,
			ty: cx.withRaw(part, () => schema(cx, s, child(base, key))),
			optional: !required.includes(key),
		};
		if (!p.optional) p.present = true;
		const doc = schemaDoc(cx, s);
		if (doc !== undefined) p.doc = doc;
		props.push(p);
	}
	return props;
}

/** What `additionalProperties`, or `unevaluatedProperties` where it is that, says the other keys are. */
function additionalType(
	cx: Ctx,
	v: JsonObject,
	at: string,
	part: "part" | undefined,
): Ty | undefined {
	const extra = additionalKeys(v);
	if (extra === undefined) return undefined;
	if (extra.value === false) return NEVER;
	if (extra.value === true) return UNKNOWN;
	return cx.withRaw(part, () => schema(cx, extra.value, child(at, extra.key)));
}

/** Each `patternProperties` pattern, with its type. */
function patternTypes(
	cx: Ctx,
	v: JsonObject,
	at: string,
	part: "part" | undefined,
): (readonly [string, Ty])[] {
	const pp = v.get("patternProperties");
	if (!(pp instanceof JsonObject)) return [];
	return pp.entries.map(
		([key, s]) =>
			[
				key,
				cx.withRaw(part, () =>
					schema(cx, s, child(child(at, "patternProperties"), key)),
				),
			] as const,
	);
}

/** The object type of the properties, the patterns and additionalProperties. */
function patternObject(d: Draft): Ty {
	const { props, additional, unwritten } = d;
	const byPattern: Keyed[] = [];
	for (const [i, k] of d.keyed.entries())
		signature(
			byPattern,
			k.t.key,
			signatureType(d, d.exact[i] as Ty, within(k.t)),
		);
	if (additional === undefined) {
		// maxProperties says how many of its properties at most are present.
		if (byPattern.length === 0)
			return props.length === 0
				? RECORD
				: counted(d.cx, d.v, d.at, props, false);
		// Without properties, other keys have any value, as for an object without either.
		return props.length === 0
			? { kind: "map", props, keyed: byPattern, index: UNKNOWN }
			: { kind: "map", props, keyed: byPattern };
	}
	// `additionalProperties: false` closes the object; TypeScript can only say so
	// when there are no properties at all, but its counts can say which are present.
	if (
		additional.kind === "never" &&
		byPattern.length === 0 &&
		unwritten.length === 0
	)
		return counted(d.cx, d.v, d.at, kept(d));
	const index =
		additional.kind === "never" && unwritten.length === 0
			? undefined
			: signatureType(
					d,
					union([
						additional,
						...unwritten.map((u) => u.ty),
						...d.exact,
						...props.map((p) => p.ty),
					]),
					() => true,
				);
	return {
		kind: "map",
		props,
		...(byPattern.length === 0 ? {} : { keyed: byPattern }),
		...(index === undefined ? {} : { index }),
	};
}
