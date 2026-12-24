// Conversion state: the parts of a conversion every stage shares, and where the schema being converted is.

import { Components } from "../input/components.ts";
import { Diagnostics } from "../input/diag.ts";
import { Documents, type Location } from "../input/documents.ts";
import { child, type JsonObject, type Value } from "../input/json.ts";
import { Resolver } from "../input/resolver.ts";
import { SchemaObjects } from "../input/schema-object.ts";
import { Version } from "../input/version.ts";
import type { Ty, View } from "../ty/ty.ts";

/** Converts a schema (`schema` in schema.ts, which a conversion is given). */
export type Convert = (cx: Ctx, written: Value, at: string) => Ty;

/** How a document is read beyond what its version says (see `Options`). */
export interface ReadOptions {
	/** Whether 3.0 `nullable: true` means "this schema or null" instead of adding `null` to `type`. */
	readonly looseNullable: boolean;
	/**
	 * Whether `format: binary` says bytes in 3.1 and 3.2, where `format` has no effect on a
	 * string's content; in 3.0 it does, as OpenAPI 3.0 says.
	 */
	readonly binaryFormat: boolean;
}

/**
 * Runs `f` with each of `keys` mapped to `value` in `map`, then restores what each was. A
 * schema can be read again while it is read (a YAML alias is one object wherever it is,
 * and a `$ref` can reach a schema being read), and the inner reading leaves the outer
 * one's entry as it found it.
 */
function withEntries<K, V, T>(
	map: Map<K, V>,
	keys: readonly K[],
	value: V,
	f: () => T,
): T {
	const saved = keys.map((k) => map.get(k));
	for (const k of keys) map.set(k, value);
	try {
		return f();
	} finally {
		keys.forEach((k, i) => {
			const old = saved[i];
			if (old === undefined) map.delete(k);
			else map.set(k, old);
		});
	}
}

const NO_KEYS: ReadonlySet<string> = new Set();

/**
 * Where bytes are bytes: a raw body, a multipart body (whose properties, or items, are
 * its parts), a part by name (whose items are parts too: an array repeats the field), a
 * part by position (an item of a multipart body that is an array, whose own items are
 * not: it is one part).
 */
export type RawPosition = "body" | "parts" | "part" | "item";

/**
 * What reads schemas without converting them needs of a conversion: the document's
 * version and options, the documents and their components, and where a schema is read
 * (`refs`); not the view, the position or what the conversion raises.
 */
export type Reader = Pick<
	Ctx,
	"version" | "options" | "schemaObjects" | "docs" | "refs" | "components"
>;

/**
 * A conversion: the document's version (`version`), the options (`options`), its Schema
 * Objects (`schemaObjects`), the documents read (`docs`), where the schema being
 * converted is read (`refs`), the keys schemas are declared by (`components`), what the
 * conversion raises (`diags`), and what it knows of the schema being converted: the view,
 * its position, and the schemas around it.
 */
export class Ctx {
	readonly version: Version;
	readonly options: ReadOptions;
	readonly schemaObjects: SchemaObjects;
	readonly docs: Documents;
	readonly refs: Resolver;
	readonly components: Components;
	readonly diags = new Diagnostics();
	/** `$ref`s being expanded inline, for cycle detection. */
	readonly #stack: string[] = [];
	readonly #convert: Convert;

	constructor(
		root: Value,
		schemas: ReadonlySet<string>,
		location: Location | undefined,
		options: ReadOptions,
		convert: Convert,
	) {
		this.#convert = convert;
		this.version = new Version(root);
		this.options = options;
		this.schemaObjects = new SchemaObjects(this.version);
		this.docs = new Documents(root, this.version, this.schemaObjects, location);
		this.refs = new Resolver(this.docs, this.version);
		this.components = new Components(
			schemas,
			this.docs,
			this.version,
			this.schemaObjects,
		);
	}

	/**
	 * Converts a schema. The modules that convert the schemas in a schema call this, not
	 * schema.ts, which calls them: so they depend on it one way.
	 */
	schema(written: Value, at: string): Ty {
		return this.#convert(this, written, at);
	}

	/** Members, converted knowing the keys the group leaves out of this view (see `leftOutTarget`). */
	membersIn(
		parent: JsonObject,
		members: Value[],
		group: ReadonlySet<string>,
		at: string,
		tokens: readonly string[] = members.map((_, i) => String(i)),
	): Ty[] {
		// Members are the same value, so they are where it is, and the parent's keywords apply to it too.
		const here = this.here;
		return this.withLeftOut(members, group, () =>
			members.map((m, i) => {
				const where = child(at, tokens[i] as string);
				return this.withAround(parent, () =>
					this.withRaw(here, () =>
						this.diags.inMember(this.memberKey(where, group, parent), () =>
							this.schema(m, where),
						),
					),
				);
			}),
		);
	}

	/**
	 * Which view a schema is converted for: `read` (responses) leaves out writeOnly
	 * properties, `write` (request bodies, parameters) leaves out readOnly ones.
	 */
	mode: View = "read";

	/** Converts in the given view, then restores the previous one. */
	inMode<T>(mode: View, f: () => T): T {
		const saved = this.mode;
		this.mode = mode;
		try {
			return f();
		} finally {
			this.mode = saved;
		}
	}

	/**
	 * Which member of `parent` at `at` is converted, knowing that the group leaves out
	 * `group`: in this view, where it is, in this base URI and dynamic scope, and with the
	 * schemas around it. Converted again with the same key, it is the same type.
	 */
	memberKey(
		at: string,
		group: ReadonlySet<string>,
		parent: JsonObject,
	): string {
		return [
			this.mode,
			this.here ?? "",
			this.refs.base,
			this.refs.scope.join(" "),
			[...this.around, parent].map((s) => this.refs.numberOf(s)).join(" "),
			at,
			[...group].sort().join(" "),
		].join("\n");
	}

	/**
	 * Where the schema converted next is: a raw body (a wildcard media type), a multipart
	 * body's parts, or one part. A binary string is a `Blob` there, and text elsewhere
	 * (inside JSON, a form, a parameter).
	 */
	raw: RawPosition | undefined = undefined;
	/** Where the schema being converted is: `raw` when its conversion began. */
	here: RawPosition | undefined = undefined;
	/**
	 * Whether the schema being converted, or one around it, says that its strings are encoded
	 * as text, where they may be bytes (`encodedAt` in binary.ts).
	 */
	encoded = false;

	/** Converts with `raw` as the position of the next schema, then restores it. */
	withRaw<T>(pos: RawPosition | undefined, f: () => T): T {
		const saved = this.raw;
		this.raw = pos;
		try {
			return f();
		} finally {
			this.raw = saved;
		}
	}

	/**
	 * The schemas around the one being converted whose keywords apply to the same value:
	 * it is their member (`allOf`, `if`, …) or `$ref` target, innermost last. A property's
	 * or item's schema is another value, with none around it.
	 */
	around: readonly JsonObject[] = [];
	/** What `around` is for the schema converted next. */
	#nextAround: readonly JsonObject[] | undefined;

	/**
	 * Converts with `parent` (none if undefined) around the schema converted next, after
	 * the schemas around the one being converted, then restores.
	 */
	withAround<T>(parent: JsonObject | undefined, f: () => T): T {
		const saved = this.#nextAround;
		this.#nextAround =
			parent === undefined ? this.around : [...this.around, parent];
		try {
			return f();
		} finally {
			this.#nextAround = saved;
		}
	}

	/** Converts a schema with what `withAround` gave it, or nothing, around it. */
	inSchema<T>(f: () => T): T {
		const saved = this.around;
		this.around = this.#nextAround ?? [];
		this.#nextAround = undefined;
		try {
			return f();
		} finally {
			this.around = saved;
		}
	}

	/**
	 * The `propertyNames` schemas being read for the strings they admit, which are an
	 * object's keys: their references are written out rather than named.
	 */
	readonly #keysRead = new Map<Value, true>();

	/** Whether a `propertyNames` is being read for its keys. */
	get readingKeys(): boolean {
		return this.#keysRead.size > 0;
	}

	/** Whether this `propertyNames` is being read already: its reading reached itself. */
	readsKeysOf(names: Value): boolean {
		return this.#keysRead.has(names);
	}

	/** Reads a `propertyNames` for its keys, then restores. */
	withKeysRead<T>(names: Value, f: () => T): T {
		return withEntries(this.#keysRead, [names], true, f);
	}

	/** The keys left out of each `properties` read, by the view and where it is read (see `leftOutOf`). */
	readonly #leftOutOf = new Map<string, ReadonlySet<string>>();

	/**
	 * The keys of a `properties` left out of this view: `f`, run once for each view and place
	 * it is read in, but again after one that did not find a reference's target.
	 */
	leftOutOf(
		props: JsonObject,
		f: () => ReadonlySet<string>,
	): ReadonlySet<string> {
		const place = { value: props, base: this.refs.base };
		const reading = `${this.mode} ${this.refs.readingOf(place)}`;
		const known = this.#leftOutOf.get(reading);
		if (known !== undefined) return known;
		const { missed } = this.docs;
		const keys = f();
		if (this.docs.missed === missed) this.#leftOutOf.set(reading, keys);
		return keys;
	}

	/** Properties left out of the current view by the other members of the `allOf` a schema is in. */
	readonly #leftOut = new Map<Value, ReadonlySet<string>>();

	leftOutIn(v: Value): ReadonlySet<string> {
		return this.#leftOut.get(v) ?? NO_KEYS;
	}

	/** Converts `allOf` members knowing the properties the group leaves out. */
	withLeftOut<T>(
		members: readonly Value[],
		keys: ReadonlySet<string>,
		f: () => T,
	): T {
		return withEntries(this.#leftOut, members, keys, f);
	}

	/**
	 * The schemas with `contains` whose matching items the type of a schema being converted
	 * says (by its `unevaluatedItems: false`), by that schema; read when first asked for.
	 */
	readonly #said = new Map<JsonObject, () => ReadonlySet<JsonObject>>();

	/** Whether the type of the schema being converted or of one around it says which items match `holder`'s `contains`. */
	containsSaid(holder: JsonObject): boolean {
		return [holder, ...this.around].some(
			(s) => this.#said.get(s)?.().has(holder) === true,
		);
	}

	/** Converts `s` knowing the schemas with `contains` whose matching items its type says. */
	withSaid<T>(
		s: JsonObject,
		holders: () => ReadonlySet<JsonObject>,
		f: () => T,
	): T {
		return withEntries(this.#said, [s], holders, f);
	}

	/** Marks `r` as being expanded. Returns false if it already is (a cycle). */
	enter(r: string): boolean {
		if (this.#stack.includes(r)) return false;
		this.#stack.push(r);
		return true;
	}

	leave(): void {
		this.#stack.pop();
	}
}
