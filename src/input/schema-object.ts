// Schema Objects as the document's OpenAPI version defines them.

import { DiagError } from "./diag.ts";
import { child, JsonObject, type Value } from "./json.ts";
import type { Version } from "./version.ts";
import { NOT_IN_30, SUBSCHEMAS_30 } from "./vocab.ts";

/** The document's Schema Objects, each read once as its version defines it. */
export class SchemaObjects {
	readonly #version: Version;
	/** Each schema `read` in a 3.0 document, and each it gave, to what it gives. */
	readonly #read30 = new Map<Value, Value>();

	constructor(version: Version) {
		this.#version = version;
	}

	/**
	 * A Schema Object as the document's version defines it: in 3.1 and 3.2 as written; in
	 * 3.0 without the keywords a 3.0 Schema Object does not define (`NOT_IN_30`) or that are
	 * next to a `$ref`, which ignores them, in it and in the schemas it holds, so that no
	 * reader sees them. A schema without them is itself,
	 * and one with them always gives the same schema, so schemas stay matched by identity
	 * (`Components.key`). Every schema is read through this: the document's (`schema`), the
	 * components (`Components.key`), and every `$ref` target.
	 */
	read(v: Value, at: string): Value {
		if (this.#version.refSiblings) return v;
		// A 3.0 Schema Object is an object (JSON Schema Wright draft 00); only
		// `additionalProperties` takes a boolean, as a value, not as a schema.
		if (!(v instanceof JsonObject)) {
			if (typeof v === "boolean")
				throw new DiagError(at, "a schema must be an object in OpenAPI 3.0");
			return v;
		}
		const known = this.#read30.get(v);
		if (known !== undefined) return known;
		// Next to a $ref nothing applies, but `nullable` where an option reads it (`looseNullable`).
		const alone = typeof v.get("$ref") === "string";
		const type = alone ? undefined : v.get("type");
		if (type !== undefined && typeof type !== "string")
			throw new DiagError(
				child(at, "type"),
				"type must be a string in OpenAPI 3.0",
			);
		let changed = false;
		const entries: [string, Value][] = [];
		for (const [k, x] of v.entries) {
			const left = alone ? k !== "$ref" && k !== "nullable" : NOT_IN_30.has(k);
			const read = left ? undefined : this.#held(k, x, child(at, k));
			if (read !== x) changed = true;
			if (read !== undefined) entries.push([k, read]);
		}
		const out = changed ? new JsonObject(entries) : v;
		this.#read30.set(v, out);
		this.#read30.set(out, out);
		return out;
	}

	/** The value of a 3.0 schema's keyword `k`, the schemas it holds `read`. */
	#held(k: string, x: Value, at: string): Value {
		const holds = SUBSCHEMAS_30.get(k);
		if (holds === "schema")
			return k === "additionalProperties" && typeof x === "boolean"
				? x
				: this.read(x, at);
		if (holds === "list" && Array.isArray(x)) {
			const out = x.map((s, i) => this.read(s, child(at, String(i))));
			return out.every((s, i) => s === x[i]) ? x : out;
		}
		if (holds === "map" && x instanceof JsonObject) {
			const out = x.entries.map(([name, s]): [string, Value] => [
				name,
				this.read(s, child(at, name)),
			]);
			return out.every(([, s], i) => s === (x.entries[i] as [string, Value])[1])
				? x
				: new JsonObject(out);
		}
		return x;
	}
}
