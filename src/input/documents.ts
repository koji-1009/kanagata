// The documents read, their schema resources and anchors, and what a `$ref` reaches from a base URI.

import { DiagError } from "./diag.ts";
import { GenerateError } from "./error.ts";
import { type Declared, type Index, indexIds, isName } from "./ids.ts";
import {
	get,
	JsonObject,
	pointer,
	str,
	unescapeToken,
	type Value,
} from "./json.ts";
import type { SchemaObjects } from "./schema-object.ts";
import {
	decodePath,
	notUriReference,
	resolveId,
	selfBase,
	withoutFragment,
} from "./uri.ts";
import { isV32, type Version } from "./version.ts";

/** The base URI of the document itself: a placeholder no `$id` can collide with by accident. */
const DOCUMENT = "https://kanagata.invalid/document";

/** Where the document is, and how to load another document a `$ref` points to. */
export interface Location {
	/** The document's absolute URL; relative `$ref`s resolve against it. */
	url: string;
	/** The parsed document at an absolute URL (no fragment). Throws GenerateError for a document that does not parse, any other error when it cannot be read. */
	load: (url: string) => Value;
}

/** What a `$ref` reaches: the value, the base URI it lives under, and where it is, for messages. */
export interface Located {
	value: Value;
	base: string;
	uri: string;
	where: string;
}

/** Another file read, known by the URL it is read from. */
interface File extends Declared {
	root: Value;
}

/** What a URI names: the document or another file, as a whole, or a schema resource (`$id`) in it. */
interface Named {
	value: Value;
	/** The URI it is known by: the document's base URI, the file's URL, or the resource's. */
	uri: string;
	/** What the `$ref`s at its root resolve against. */
	base: string;
	/** The file it is in; undefined in the document. */
	file: File | undefined;
}

/** What a schema without a reference reaches. */
const NONE: readonly Located[] = [];

/**
 * The document and the other documents its `$ref`s lead to: their schema resources
 * (`$id`) and anchors, and what a `$ref` reaches from a base URI.
 */
export class Documents {
	readonly root: Value;
	/** The document's URL: from its Location, or a placeholder when it has none. */
	readonly documentUrl: string;
	/** The document's base URI: its `$self` (3.2), resolved against its URL, or the URL. */
	readonly documentBase: string;
	readonly #version: Version;
	readonly #schemaObjects: SchemaObjects;
	readonly #load: ((url: string) => Value) | undefined;

	constructor(
		root: Value,
		version: Version,
		schemaObjects: SchemaObjects,
		location: Location | undefined,
	) {
		this.root = root;
		this.#version = version;
		this.#schemaObjects = schemaObjects;
		this.documentUrl =
			location === undefined
				? DOCUMENT
				: withoutFragment(new URL(location.url));
		this.#load = location?.load;
		const base = version.v32
			? selfBase(root, this.documentUrl)
			: this.documentUrl;
		if (base === undefined)
			throw new DiagError("#/$self", "$self must be a URI reference");
		this.documentBase = base;
	}

	/**
	 * How a location is written in messages: a JSON Pointer in the document (`#/a`), a
	 * path relative to it for another file (`defs/a.yaml#/b`), the URI otherwise.
	 */
	where(resource: string, fragment?: string): string {
		const hash = fragment === undefined ? "" : `#${fragment}`;
		if (resource === this.documentBase) return hash;
		const url = new URL(resource);
		const doc = new URL(this.documentUrl);
		if (url.protocol !== "file:" || doc.protocol !== "file:")
			return `${resource}${hash}`;
		// Directories in common are left out, the file's name never: `../api` for the
		// document's own directory, `./` for it as a directory.
		const from = doc.pathname.split("/").slice(0, -1).map(decodePath);
		const to = url.pathname.split("/").map(decodePath);
		const name = to.pop() as string;
		let same = 0;
		while (same < from.length && from[same] === to[same]) same++;
		const up = from.slice(same).map(() => "..");
		const path = [...up, ...to.slice(same), name].join("/");
		return `${path === "" ? "./" : path}${hash}`;
	}

	/**
	 * The `$dynamicAnchor` of this name a `$dynamicRef` reaches in a dynamic scope: the
	 * outermost resource's, the document's first; undefined where none has one.
	 */
	dynamicTarget(name: string, scope: readonly string[]): string | undefined {
		const dynamic = this.#ids().dynamic;
		return [this.documentBase, ...scope]
			.map((r) => `${r}#${name}`)
			.find((uri) => dynamic.has(uri));
	}

	/**
	 * What `$dynamicRef`s reach in a dynamic scope, all that a schema read there reads of
	 * it: the `$dynamicAnchor` of each name that a `$dynamicRef` has, several resources have
	 * and the document does not, as any other is reached from every scope alike. The first
	 * is how many `$dynamicAnchor`s and `$dynamicRef`s are known: one found while a schema
	 * is read counts there too. It is looked up once for the resources of a scope, whose
	 * names may be thousands.
	 */
	dynamicTargets(scope: readonly string[]): string {
		const { dynamic, dynamicNames, dynamicOwners, dynamicRefs } = this.#ids();
		if (dynamic.size === 0 || dynamicRefs.size === 0) return "";
		const known = String(dynamic.size + dynamicRefs.size);
		const resources = new Set(scope);
		const key = [known, ...resources].join(" ");
		const before = this.#dynamicTargets.get(key);
		if (before !== undefined) return before;
		const reached = new Map<string, string>();
		for (const resource of resources)
			for (const name of dynamicNames.get(resource) ?? []) {
				if (reached.has(name) || !dynamicRefs.has(name)) continue;
				const owners = dynamicOwners.get(name) as Set<string>;
				if (owners.size > 1 && !owners.has(this.documentBase))
					reached.set(name, `${resource}#${name}`);
			}
		const targets = [known, ...[...reached.values()].sort()].join(" ");
		this.#dynamicTargets.set(key, targets);
		return targets;
	}

	readonly #dynamicTargets = new Map<string, string>();

	/** Whether the documents have `$dynamicAnchor`s. */
	get hasDynamicAnchors(): boolean {
		return this.#ids().dynamic.size > 0;
	}

	/** Whether a URI names a `$dynamicAnchor`. */
	isDynamicAnchor(uri: string): boolean {
		return this.#ids().dynamic.has(uri);
	}

	/**
	 * What a `$dynamicRef` reaches from its target where that is a `$dynamicAnchor`: the
	 * one of that name in the outermost resource of `scope`. undefined where it reaches
	 * its target, as a `$ref` does.
	 */
	dynamicAnchorOf(
		target: Located,
		scope: readonly string[],
	): Located | undefined {
		if (!this.isDynamicAnchor(target.uri)) return undefined;
		const name = new URL(target.uri).hash.slice(1);
		const uri = this.dynamicTarget(name, scope);
		if (uri === undefined) return undefined;
		// Taken from what declares it: from here, its URI may name another file, or none.
		const own = this.#ids().dynamic.get(uri) as Declared;
		const value = own.anchors.get(uri) as Value;
		const base = uri.slice(0, -name.length - 1);
		const where = this.where(base === own.base ? own.url : base, name);
		return { value, base, uri, where };
	}

	/**
	 * The schemas a schema's `$ref` and `$dynamicRef` reach from `base` in the dynamic
	 * scope `scope`, where they are found: the conversion reports one that is not. Read for
	 * nearly every schema, most of which have no reference, so that case allocates nothing.
	 */
	reached(
		s: Value,
		base: string,
		scope: readonly string[],
	): readonly Located[] {
		if (!(s instanceof JsonObject)) return NONE;
		const r = s.str("$ref");
		// Without a $dynamicRef in the documents, only the $ref counts.
		if (this.#ids().dynamicRefs.size === 0) {
			const target = r === undefined ? undefined : this.tryLocate(r, base);
			return target === undefined ? NONE : [target];
		}
		const targets: Located[] = [];
		const target = r === undefined ? undefined : this.tryLocate(r, base);
		if (target !== undefined) targets.push(target);
		const dr = s.str("$dynamicRef");
		const found = dr === undefined ? undefined : this.tryLocate(dr, base);
		if (found !== undefined)
			targets.push(this.dynamicAnchorOf(found, scope) ?? found);
		return targets;
	}

	/**
	 * The resource a schema is read in, its own (`$id`, 3.1 and 3.2), where it is one: its
	 * `$id` resolved against the schemas around it, wherever the schema is reached from.
	 * undefined otherwise.
	 */
	ownResource(v: Value): string | undefined {
		return this.#ids().resources.get(v);
	}

	/**
	 * Resolves a `$ref` against `base`: a JSON Pointer (`#/components/…`), an `$anchor`
	 * (`#node`), an `$id` the document declares, or another document, optionally followed
	 * by a pointer into it (`defs/a.yaml#/b`). Returns the value, the base URI it lives
	 * under, and where it is, for messages.
	 */
	locate(r: string, base: string, at: string): Located {
		const found = this.#found(r, base, at);
		if (found instanceof GenerateError) throw found;
		return found;
	}

	/** `locate`, or undefined where the document keeps it from finding the target (the conversion reports why, where it is). */
	tryLocate(r: string, base: string): Located | undefined {
		const found = this.#found(r, base, "");
		return found instanceof GenerateError ? undefined : found;
	}

	/**
	 * What a `$ref` reaches, or the document's error that keeps it from being found, located
	 * at `at`; any other error is kanagata's, and is thrown.
	 */
	#found(r: string, base: string, at: string): Located | GenerateError {
		// What a $ref reaches from a base never changes: it is found once.
		const key = `${base} ${r}`;
		const known = this.#located.get(key);
		if (known !== undefined) return known;
		let found = this.#find(r, base, at);
		if (found instanceof GenerateError && this.#indexThrough())
			found = this.#find(r, base, at);
		if (!(found instanceof GenerateError)) this.#located.set(key, found);
		return found;
	}

	readonly #located = new Map<string, Located>();

	#find(r: string, base: string, at: string): Located | GenerateError {
		const why = notUriReference(r, base);
		if (why !== undefined) return new DiagError(at, `$ref ${why}: ${r}`);
		const url = new URL(r, base);
		const fragment = url.hash.slice(1);
		const named = this.#named(withoutFragment(url), base, r, at);
		if (named instanceof GenerateError) return named;
		// A plain name is an $anchor in the resource the root is, of its file.
		const anchored = fragment !== "" && !fragment.startsWith("/");
		const { anchors } = named.file ?? this.#ids();
		const value = anchored
			? anchors.get(`${named.base}#${fragment}`)
			: pointer(named.value, `#${fragment}`);
		if (value === undefined)
			return new DiagError(at, `$ref target not found: ${r}`);
		const where = this.where(named.uri, fragment);
		let read: Value;
		try {
			// A schema as its version defines it; no other object has the keywords it leaves out.
			read = this.#schemaObjects.read(value, where);
		} catch (e) {
			return e as DiagError;
		}
		return {
			value: read,
			base: anchored ? named.base : this.#within(named, fragment),
			uri: `${anchored ? named.base : named.uri}#${fragment}`,
			where,
		};
	}

	/**
	 * What a URI names where the `$ref`s resolve against `base`: the document, by the URL it
	 * was read from too; the file `base` is in, by its base URI; the schema resource (`$id`)
	 * that file declares, or the document does; or the file at that URL.
	 */
	#named(
		uri: string,
		base: string,
		r: string,
		at: string,
	): Named | GenerateError {
		if (uri === this.documentUrl || uri === this.documentBase)
			return this.#whole();
		const from = this.#fileOf.get(base);
		if (uri === from?.base) return this.#whole(from);
		const own = from?.ids.get(uri);
		if (own !== undefined) return { value: own, uri, base: uri, file: from };
		const declared = this.#ids().ids.get(uri);
		if (declared !== undefined)
			return { value: declared, uri, base: uri, file: undefined };
		const file = this.#files.get(uri) ?? this.#read(uri, r, at);
		return file instanceof GenerateError ? file : this.#whole(file);
	}

	/** The document, or another file, as a whole. Its root may have an `$id` (3.1, 3.2). */
	#whole(file?: File): Named {
		const value = file?.root ?? this.root;
		const uri = file?.url ?? this.documentBase;
		const base = this.ownResource(value) ?? file?.base ?? this.documentBase;
		return { value, uri, base, file };
	}

	/**
	 * The base URI at a JSON Pointer into what a URI names: the nearest `$id` on the way
	 * (3.1, 3.2), whose relative `$ref`s resolve against it, or that of its root, the root's
	 * own `$id` included. The value of a key on the way that is a name (`isName`) may not be
	 * indexed yet as what it is, and may have the `$id`.
	 */
	#within({ value, base, file }: Named, fragment: string): string {
		if (!this.#version.refSiblings) return base;
		let here = base;
		let cur: Value | undefined = value;
		const tokens = fragment.slice(1).split("/");
		// The pointer resolved, so every token names a member or an index.
		for (const [i, raw] of tokens.entries()) {
			const id = cur === value ? undefined : str(cur, "$id");
			if (id !== undefined && notUriReference(id, here) === undefined)
				here = resolveId(id, here);
			const token = unescapeToken(raw);
			cur = Array.isArray(cur) ? cur[Number(token)] : get(cur, token);
			if (isName(token, i === tokens.length - 1))
				this.#indexIn(file, cur as Value, here);
		}
		return here;
	}

	/**
	 * Loads another document, once, and indexes its `$id`s and `$anchor`s. It is known by
	 * the URL it is read from: kanagata reads files, so another document is not found by
	 * its `$self`, which is its base URI (3.2) inside it, and its `$id`s and `$anchor`s are
	 * known inside it alone, whatever files were read before.
	 * The error where it cannot be read or parsed.
	 */
	#read(resource: string, r: string, at: string): File | GenerateError {
		if (this.#load === undefined)
			return new DiagError(
				at,
				`external $ref, but the document's location is unknown: ${r}`,
			);
		let doc: Value;
		try {
			doc = this.#load(resource);
		} catch (e) {
			// An error of the file itself is kept: it is not parsed again for each reference to it.
			if (e instanceof GenerateError) {
				this.#files.set(resource, e);
				return e;
			}
			return new DiagError(
				at,
				`cannot read ${this.where(resource)}: ${(e as Error).message}`,
			);
		}
		// A 3.2 document's $self is its base URI, as OpenAPI 3.2 says.
		const base = isV32(doc) ? selfBase(doc, resource) : resource;
		if (base === undefined) {
			const error = new DiagError(
				`${this.where(resource)}#/$self`,
				"$self must be a URI reference",
			);
			this.#files.set(resource, error);
			return error;
		}
		const file = {
			url: resource,
			root: doc,
			base,
			ids: new Map(),
			anchors: new Map(),
		};
		this.#inFile(base, file);
		this.#files.set(resource, file);
		if (this.#version.refSiblings) this.#indexIn(file, doc, base);
		return file;
	}

	/**
	 * Indexes a value read from `base` in a file, or in the document: its `$id`s and
	 * `$anchor`s. A value that many references lead through is indexed once for each base
	 * (a YAML alias can have several).
	 */
	#indexIn(file: File | undefined, value: Value, base: string): void {
		const known = this.#indexedFrom.get(value) ?? new Set();
		if (known.has(base)) return;
		this.#indexedFrom.set(value, known.add(base));
		const index = this.#ids();
		indexIds(index, file ?? index, value, base);
		if (file !== undefined)
			for (const uri of file.ids.keys()) this.#inFile(uri, file);
	}

	/** The base URIs each value was indexed from by `#indexIn`. */
	readonly #indexedFrom = new Map<Value, Set<string>>();

	/**
	 * Indexes what the references to other files and through data reach (`Index.through`), as
	 * locating them does, and says whether any was found: a reference whose target is not
	 * found may be to an `$anchor` or `$id` there, which one read later leads to. So whether
	 * it is found does not depend on what was read before. Those met meanwhile, a target's
	 * reference to itself among them, wait for their turn, and one whose target is not found
	 * is tried again after others were.
	 */
	#indexThrough(): boolean {
		const { through } = this.#ids();
		// Those left were tried after all others: only new ones lead further.
		if (this.#indexing || through.length === this.#left) return false;
		this.#indexing = true;
		let any = false;
		let found = true;
		while (found) {
			const refs = through.splice(0);
			const missing = refs.filter(
				(r) => this.tryLocate(r.ref, r.base) === undefined,
			);
			any ||= missing.length < refs.length;
			// A file read for a target that is not found may have references too.
			found = missing.length < refs.length || through.length > 0;
			through.push(...missing);
		}
		this.#indexing = false;
		this.#left = through.length;
		return any;
	}

	/** How many references `#indexThrough` left, whose targets were not found. */
	#left = 0;

	/** Whether `#indexThrough` is at it. */
	#indexing = false;

	/** Notes the file a base URI is in, where none is known. */
	#inFile(uri: string, file: File): void {
		if (!this.#fileOf.has(uri)) this.#fileOf.set(uri, file);
	}

	/** Other files, by the URL each is read from, or the error in one that keeps it from being read. */
	readonly #files = new Map<string, File | GenerateError>();

	/** The file each base URI in another file is in: the file's own, or that of a schema resource it declares. */
	readonly #fileOf = new Map<string, File>();

	/** Whether a base URI is in another file (see `#fileOf`). */
	isFile(base: string): boolean {
		return this.#fileOf.has(base);
	}

	#index?: Index;

	/**
	 * Every schema resource (`$id`) and `$anchor` in the document, by absolute URI, found on
	 * first use; other files keep theirs apart (`File`), as they load.
	 */
	#ids(): Index {
		if (this.#index !== undefined) return this.#index;
		const index: Index = {
			url: this.documentBase,
			base: this.documentBase,
			ids: new Map(),
			anchors: new Map(),
			dynamic: new Map(),
			dynamicNames: new Map(),
			dynamicOwners: new Map(),
			resources: new Map(),
			dynamicRefs: new Set(),
			through: [],
		};
		// A 3.0 Schema Object has none of them (`NOT_IN_30`).
		if (this.#version.refSiblings)
			indexIds(index, index, this.root, this.documentBase);
		this.#index = index;
		return index;
	}
}
