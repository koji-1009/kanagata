// OpenAPI fields read as their kind, or a located error.

import { DiagError } from "../input/diag.ts";
import { child, JsonObject, type Value } from "../input/json.ts";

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
