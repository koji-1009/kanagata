// JSON values as types: the exact type of a value, and keys equal for equal values.

import {
	type JsonNumber,
	JsonObject,
	parse,
	toJson,
	type Value,
} from "./json.ts";
import { lit, NEVER, NULL, type Prop, prop, type Ty, tuple } from "./ty.ts";
import { valueKind } from "./value-kinds.ts";

/**
 * A key that is equal for equal JSON values: a number by its exact value, so `1`,
 * `1.0`, `10e-1` and `-0` / `0` meet, without the rounding of a JavaScript number
 * (`12345678901234567890` and `…891` stay apart).
 */
export function valueKey(m: Ty): string {
	if (m.kind !== "lit") return "null";
	if (valueKind(m) !== "number") return m.text;
	// A number's key is remembered: a range is thousands of them, met again and again.
	let key = numberKeys.get(m);
	if (key === undefined) {
		key = numberKey(m.text);
		numberKeys.set(m, key);
	}
	return key;
}

const numberKeys = new WeakMap<Ty, string>();

function numberKey(text: string): string {
	const [, sign, int, frac = "", exp = "0"] =
		/^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(text) as RegExpExecArray;
	let digits = `${int}${frac}`.replace(/^0+/, "");
	let e = Number(exp) - frac.length;
	if (digits === "") return "#0";
	while (digits.endsWith("0")) {
		digits = digits.slice(0, -1);
		e++;
	}
	return `#${sign}${digits}e${e}`;
}

/** Whether a number's text is a whole number by its exact value (`1e400` is, `1e-400` is not). */
export function isWholeText(text: string): boolean {
	return !numberKey(text).includes("e-");
}

/**
 * The object types `literal` made: of one value each. Another object type of the same
 * properties admits other keys too.
 */
const literalObjects = new WeakSet<Ty>();

/** Whether an object type is of one value (`literalObject`). */
export const isLiteralObject = (t: Ty): boolean => literalObjects.has(t);

/** The object type of one value: these properties, each the type of one value, and no other key. */
export function literalObject(props: Prop[]): Ty {
	const t: Ty = { kind: "object", props };
	literalObjects.add(t);
	return t;
}

/**
 * The key of the one JSON value a type admits, as `literal` makes it: a literal by its value,
 * an object by its keys in any order, an array by its items; undefined for another type.
 */
export function jsonValueKey(t: Ty): string | undefined {
	if (t.kind === "lit") return `lit${valueKey(t)}`;
	if (t.kind === "null") return "null";
	if (t.kind === "map")
		return t.props.length === 0 && t.index === NEVER && t.keyed === undefined
			? "{}"
			: undefined;
	if (t.kind === "tuple") {
		if (t.rest !== undefined || t.min !== t.items.length) return undefined;
		const items = t.items.map(jsonValueKey);
		return items.includes(undefined) ? undefined : `[${items.join(",")}]`;
	}
	if (!literalObjects.has(t)) return undefined;
	const entries: string[] = [];
	for (const p of (t as Extract<Ty, { kind: "object" }>).props) {
		const v = jsonValueKey(p.ty) as string;
		entries.push(`${JSON.stringify(p.key)}:${v}`);
	}
	return `{${entries.sort().join(",")}}`;
}

/** The key of the JSON value of a type `literal` makes (`jsonValueKey`): equal for equal values. */
export const valueIdentity = (t: Ty): string => jsonValueKey(t) as string;

/** The one JSON value of a type `jsonValueKey` gives a key for, as `literal` makes it. */
export function literalValue(t: Ty): Value {
	if (t.kind === "lit") return parse(t.text);
	if (t.kind === "null") return null;
	if (t.kind === "map") return new JsonObject();
	if (t.kind === "tuple") return t.items.map(literalValue);
	const props = (t as Extract<Ty, { kind: "object" }>).props;
	return new JsonObject(props.map((p) => [p.key, literalValue(p.ty)]));
}

/**
 * Whether a type is the JSON value of `v`, a type `literal` made: of that one value (`1`
 * is `1.0`, `{ a, b }` is `{ b, a }`), not a type of more values that admits it.
 */
export function equalValues(v: Ty, t: Ty): boolean {
	return jsonValueKey(v) === jsonValueKey(t);
}

/** The exact type of a JSON value: objects become object types with every key required, arrays become closed tuples. */
export function literal(v: Value): Ty {
	if (v === null) return NULL;
	if (Array.isArray(v)) return tuple(v.map(literal));
	if (v instanceof JsonObject) {
		// `{}` would admit any non-nullish value; an empty const object admits no keys.
		if (v.entries.length === 0) return { kind: "map", props: [], index: NEVER };
		return literalObject(v.entries.map(([k, x]) => prop(k, literal(x))));
	}
	return lit(toJson(v as string | boolean | JsonNumber));
}
