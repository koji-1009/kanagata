// What the document's OpenAPI version says a schema is, and the options that read it otherwise.

import { DiagError } from "./diag.ts";
import { child, get, JsonObject, str, type Value } from "./json.ts";
import { NOT_IN_30, SUBSCHEMAS_30 } from "./vocab.ts";

/** Whether a document is OpenAPI 3.2, whose fields (`$self`, `query`, …) are read. */
export function isV32(doc: Value): boolean {
	return str(doc, "openapi")?.startsWith("3.2.") === true;
}

/** How a document is read beyond what its version says (see `Options`). */
export interface ReadOptions {
	looseNullable: boolean;
	binaryFormat: boolean;
}

/** The rules of the document's OpenAPI version, and of the options. */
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
	/** Whether 3.0 `nullable: true` means "this schema or null" instead of adding `null` to `type`. */
	readonly looseNullable: boolean;
	/**
	 * Whether `format: binary` says bytes: in 3.0, as OpenAPI 3.0 says; in 3.1 and 3.2, where
	 * `format` has no effect on a string's content, only with `--binary-format`.
	 */
	readonly binaryFormat: boolean;

	/** The version of `root`, whose `openapi` is a supported version. */
	constructor(root: Value, options: ReadOptions) {
		this.v32 = isV32(root);
		this.refSiblings = !(str(root, "openapi") as string).startsWith("3.0.");
		this.requiredOneSided = !this.refSiblings;
		this.looseNullable = options.looseNullable;
		this.binaryFormat = !this.refSiblings || options.binaryFormat;
	}

	/**
	 * Whether a schema's keywords apply: everywhere in 3.1 and 3.2, and in 3.0 where it has
	 * no `$ref`, next to which they are ignored (`description` too; see `schemaDoc`). Every
	 * reader of a schema's keywords asks this, and then reads its `$ref` target alone.
	 */
	readsSiblings(s: Value): boolean {
		return this.refSiblings || get(s, "$ref") === undefined;
	}

	/** Each schema `schemaObject` read in a 3.0 document, and each it gave, to what it gives. */
	readonly #read30 = new Map<Value, Value>();

	/**
	 * A Schema Object as the document's version defines it: in 3.1 and 3.2 as written; in
	 * 3.0 without the keywords a 3.0 Schema Object does not define (`NOT_IN_30`), in it and
	 * in the schemas it holds, so that no reader sees them. A schema without them is itself,
	 * and one with them always gives the same schema, so schemas stay matched by identity
	 * (`Components.key`). Every schema is read through this: the document's (`schema`), the
	 * components (`Components.key`), and every `$ref` target.
	 */
	schemaObject(v: Value, at: string): Value {
		if (this.refSiblings) return v;
		// A 3.0 Schema Object is an object (JSON Schema Wright draft 00); only
		// `additionalProperties` takes a boolean, as a value, not as a schema.
		if (!(v instanceof JsonObject)) {
			if (typeof v === "boolean")
				throw new DiagError(at, "a schema must be an object in OpenAPI 3.0");
			return v;
		}
		const known = this.#read30.get(v);
		if (known !== undefined) return known;
		const type = v.get("type");
		if (type !== undefined && typeof type !== "string")
			throw new DiagError(
				child(at, "type"),
				"type must be a string in OpenAPI 3.0",
			);
		let changed = false;
		const entries: [string, Value][] = [];
		for (const [k, x] of v.entries) {
			const read = NOT_IN_30.has(k)
				? undefined
				: this.#held(k, x, child(at, k));
			if (read !== x) changed = true;
			if (read !== undefined) entries.push([k, read]);
		}
		const out = changed ? new JsonObject(entries) : v;
		this.#read30.set(v, out);
		this.#read30.set(out, out);
		return out;
	}

	/** The value of a 3.0 schema's keyword `k`, the schemas it holds read by `schemaObject`. */
	#held(k: string, x: Value, at: string): Value {
		const holds = SUBSCHEMAS_30.get(k);
		if (holds === "schema")
			return k === "additionalProperties" && typeof x === "boolean"
				? x
				: this.schemaObject(x, at);
		if (holds === "list" && Array.isArray(x)) {
			const out = x.map((s, i) => this.schemaObject(s, child(at, String(i))));
			return out.every((s, i) => s === x[i]) ? x : out;
		}
		if (holds === "map" && x instanceof JsonObject) {
			const out = x.entries.map(([name, s]): [string, Value] => [
				name,
				this.schemaObject(s, child(at, name)),
			]);
			return out.every(([, s], i) => s === (x.entries[i] as [string, Value])[1])
				? x
				: new JsonObject(out);
		}
		return x;
	}
}
