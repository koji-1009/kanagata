// The schemas that get a key of their own: the components, the schemas they name by `$ref` alone, and schemas hoisted from other files.

import type { Documents } from "./documents.ts";
import { child, get, JsonObject, unescapeToken, type Value } from "./json.ts";
import type { SchemaObjects } from "./schema-object.ts";
import { decodePath } from "./uri.ts";
import type { Version } from "./version.ts";
import { REFS } from "./vocab.ts";

/** A schema in another file that no component names, given a key of its own as if it were one. */
export interface Hoisted {
	key: string;
	value: Value;
	/** The base URI of the document it is in. */
	base: string;
	/** Where it is, for messages. */
	where: string;
}

/** Where the components' schemas are, as a reference to one starts. */
export const SCHEMA_PREFIX = "#/components/schemas/";

/** Schema keywords a component may have next to `$ref` and still be another name for its target. */
const ALIAS_KEYS = new Set([...REFS, "description", "title"]);

/** The keys schemas are declared by, so that references to them stay named. */
export class Components {
	/** Keys of `#/components/schemas`. */
	readonly keys: ReadonlySet<string>;
	/** Schemas from other files that got a key, in the order they were first referred to. */
	readonly hoisted: Hoisted[] = [];
	readonly #docs: Documents;
	readonly #version: Version;
	readonly #schemaObjects: SchemaObjects;
	/**
	 * Hoisted keys by the schema, whichever URI reaches it (a pointer into its file, or the
	 * file's `$id`).
	 */
	readonly #hoistedKeys = new Map<Value, string>();
	readonly #hoistedNames = new Set<string>();
	#own?: Map<Value, string>;
	#aliases?: Map<Value, string>;

	constructor(
		keys: ReadonlySet<string>,
		docs: Documents,
		version: Version,
		schemaObjects: SchemaObjects,
	) {
		this.keys = keys;
		this.#docs = docs;
		this.#version = version;
		this.#schemaObjects = schemaObjects;
	}

	/**
	 * The key of a schema in another file that no component names: the file name
	 * without its extension (`Order.yaml` → `Order`), or the last token of the pointer
	 * into it (`common.json#/Error` → `Error`); a key that is taken gets a number.
	 */
	hoist(
		value: Value,
		target: { base: string; uri: string; where: string },
	): string {
		const known = this.#hoistedKeys.get(value);
		if (known !== undefined) return known;
		const url = new URL(target.uri);
		const fragment = url.hash.slice(1);
		const file = decodePath(url.pathname.split("/").pop() as string);
		// The pointer resolved, so its tokens decode.
		const name =
			fragment === ""
				? file.replace(/\.(json|ya?ml)$/i, "")
				: (unescapeToken(fragment.split("/").pop() as string) as string);
		const taken = (k: string) => this.keys.has(k) || this.#hoistedNames.has(k);
		let key = name;
		for (let n = 2; taken(key); n++) key = `${name}${n}`;
		this.#hoistedKeys.set(value, key);
		this.#hoistedNames.add(key);
		this.hoisted.push({ key, value, base: target.base, where: target.where });
		return key;
	}

	/** The schema a reference's key names: a component, or one hoisted from another file. */
	schema(key: string): Value | undefined {
		if (!this.keys.has(key))
			return (this.hoisted.find((h) => h.key === key) as Hoisted).value;
		const raw = get(
			get(get(this.#docs.root, "components"), "schemas"),
			key,
		) as Value;
		return this.#schemaObjects.read(
			raw,
			child(SCHEMA_PREFIX.slice(0, -1), key),
		);
	}

	/** Whether a schema a reference reaches is hoisted. */
	isHoisted(target: { value: Value }): boolean {
		return this.#hoistedKeys.has(target.value);
	}

	/**
	 * The key in `components.schemas` of a schema object, so references to it stay
	 * named: the component itself, or the target of a component that is only a `$ref` or a
	 * `$dynamicRef`, as read from the document (with at most `title` and `description`, or
	 * anything next to a 3.0 `$ref`, which is ignored; a schema kept in another file,
	 * `User: { $ref: schemas/User.yaml }`). Schemas are matched by identity.
	 */
	key(v: Value): string | undefined {
		if (this.#own === undefined) {
			const schemas = get(get(this.#docs.root, "components"), "schemas");
			const entries = schemas instanceof JsonObject ? schemas.entries : [];
			this.#own = new Map();
			for (const [key, raw] of entries) {
				const s = this.#schemaObjects.read(
					raw,
					child("#/components/schemas", key),
				);
				if (!this.#own.has(s)) this.#own.set(s, key);
			}
		}
		const own = this.#own.get(v);
		if (own !== undefined) return own;
		if (this.#aliases === undefined) {
			const aliases = new Map<Value, string>();
			this.#aliases = aliases;
			for (const [s, key] of this.#own) {
				const target = this.#target(s);
				if (target !== undefined && !aliases.has(target))
					aliases.set(target, key);
			}
		}
		return this.#aliases.get(v);
	}

	/**
	 * The schema a component that is only a `$ref` or a `$dynamicRef` gives its name (see
	 * `key`), whose type is declared by it. undefined for any other, another name for a
	 * component among them.
	 */
	named(key: string): Value | undefined {
		if (!this.keys.has(key)) return undefined;
		const target = this.#target(this.schema(key) as Value);
		return target !== undefined && this.key(target) === key
			? target
			: undefined;
	}

	/** The schema a component's schema that is only a reference reaches from the document. */
	#target(s: Value): Value | undefined {
		if (
			!(s instanceof JsonObject) ||
			(this.#version.readsSiblings(s) &&
				!s.entries.every(([k]) => ALIAS_KEYS.has(k)))
		)
			return undefined;
		// A target that does not resolve is reported where the component is converted.
		const targets = this.#docs.reached(s, this.#docs.documentBase, []);
		return targets.length === 1 ? targets[0]?.value : undefined;
	}
}
