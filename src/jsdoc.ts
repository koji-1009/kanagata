// JSDoc text from `description` and `deprecated`.

import type { Reader } from "./ctx.ts";
import { JsonObject, type Value } from "./json.ts";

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

/** JSDoc text from a description, and `@deprecated` where the object is deprecated. */
export function docText(
	description: string | undefined,
	deprecated = false,
): string | undefined {
	const desc = description?.trim() || undefined;
	if (!deprecated) return desc;
	return desc === undefined ? "@deprecated" : `${desc}\n@deprecated`;
}
