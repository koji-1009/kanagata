// What the document's OpenAPI version says a schema is.

import { get, str, type Value } from "./json.ts";

/** Whether a document is OpenAPI 3.2, whose fields (`$self`, `query`, …) are read. */
export function isV32(doc: Value): boolean {
	return str(doc, "openapi")?.startsWith("3.2.") === true;
}

/** The rules of the document's OpenAPI version. */
export class Version {
	/** Whether the document is OpenAPI 3.2, whose fields (`$self`, `query`, …) are read. */
	readonly v32: boolean;
	/**
	 * Whether keywords next to `$ref` apply (OpenAPI 3.1 and 3.2, whose Schema Objects are
	 * JSON Schema 2020-12) or are ignored (3.0); see `readsSiblings`.
	 */
	readonly refSiblings: boolean;
	/**
	 * Whether a `required` property left out of a view takes effect on the other side only,
	 * as OpenAPI 3.0 says; in 3.1 and 3.2 `readOnly` and `writeOnly` are annotations.
	 */
	readonly requiredOneSided: boolean;

	/** The version of `root`, whose `openapi` is a supported version. */
	constructor(root: Value) {
		this.v32 = isV32(root);
		this.refSiblings = !(str(root, "openapi") as string).startsWith("3.0.");
		this.requiredOneSided = !this.refSiblings;
	}

	/**
	 * Whether a schema's keywords apply: everywhere in 3.1 and 3.2, and in 3.0 where it has
	 * no `$ref`, next to which they are ignored (`description` too; see `schemaDoc`). There a
	 * schema has none (`SchemaObjects.read`) but `nullable`, which `looseNullable` reads, so
	 * a reader that asks this reads its `$ref` target alone.
	 */
	readsSiblings(s: Value): boolean {
		return this.refSiblings || get(s, "$ref") === undefined;
	}
}
