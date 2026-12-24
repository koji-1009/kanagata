// JSDoc text from `description` and `deprecated`; properties with their JSDoc.

import { JsonObject, str, type Value } from "../input/json.ts";
import type { Prop, Ty } from "../ty/ty.ts";
import type { Reader } from "./ctx.ts";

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

/**
 * JSDoc text from an object's `description` and `deprecated`; `description` may be one
 * that replaces the object's (next to the `$ref` that reached it, in 3.1 and 3.2).
 */
export function doc(
	v: JsonObject,
	description = v.str("description"),
): string | undefined {
	return docText(description, v.get("deprecated") === true);
}

/**
 * A schema's JSDoc: in 3.0 the keywords next to `$ref` are ignored, `description` and
 * `deprecated` among them, as OpenAPI 3.0 says.
 */
export function schemaDoc(cx: Reader, v: Value): string | undefined {
	if (!(v instanceof JsonObject) || !cx.version.readsSiblings(v))
		return undefined;
	return doc(v);
}

/**
 * The JSDoc of a component that gives the schema it refers to its name (`named`, see
 * `Components.named`): that schema's, whose `description` one next to the `$ref` replaces.
 */
export function namedDoc(
	cx: Reader,
	v: Value,
	named: Value | undefined,
): string | undefined {
	if (!(named instanceof JsonObject)) return schemaDoc(cx, v);
	const own = cx.version.readsSiblings(v) ? str(v, "description") : undefined;
	return own === undefined ? schemaDoc(cx, named) : doc(named, own);
}

/** JSDoc text from a description, and `@deprecated` where the object is deprecated. */
export function docText(
	description: string | undefined,
	deprecated = false,
): string | undefined {
	const desc = description?.trim() || undefined;
	if (!deprecated) return desc;
	return desc === undefined ? "@deprecated" : `${desc}\n@deprecated`;
}
