// OpenAPI fields read as their kind, or a located error; properties with their JSDoc.

import type { Reader } from "./ctx.ts";
import { DiagError } from "./diag.ts";
import { child, JsonObject, type Value } from "./json.ts";
import type { Prop, Ty } from "./ty.ts";

/** `v` as an object, or an error: `what` (`a response`) must be one. */
export function objectAt(v: Value, at: string, what: string): JsonObject {
	if (v instanceof JsonObject) return v;
	throw new DiagError(at, `${what} must be an object`);
}

/** An array field (`servers`, `parameters`): its items, none when absent, or an error. */
export function arrayAt(
	v: Value | undefined,
	at: string,
	key: string,
): Value[] {
	if (v === undefined) return [];
	if (Array.isArray(v)) return v;
	throw new DiagError(at, `${key} must be an array`);
}

/** A boolean field (`required`): false when absent, or an error. */
export function booleanAt(owner: JsonObject, at: string, key: string): boolean {
	const v = owner.get(key);
	if (v === undefined || typeof v === "boolean") return v === true;
	throw new DiagError(child(at, key), `${key} must be a boolean`);
}

/** A property with optional documentation. */
export function documented(
	key: string,
	ty: Ty,
	optional: boolean,
	d: string | undefined,
): Prop {
	return d === undefined
		? { key, ty, optional }
		: { key, ty, optional, doc: d };
}

/**
 * The `description` next to a `$ref` to a parameter, request body or header, which
 * replaces the referenced one's in 3.1 and 3.2; 3.0 ignores a Reference Object's other fields.
 */
export function refDescription(cx: Reader, raw: Value): string | undefined {
	if (!cx.version.refSiblings || !(raw instanceof JsonObject)) return undefined;
	return raw.get("$ref") === undefined ? undefined : raw.str("description");
}
