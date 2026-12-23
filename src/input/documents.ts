// The documents read, their schema resources and anchors, and what a `$ref` reaches from a base URI.

import { DiagError } from "./diag.ts";
import { GenerateError } from "./error.ts";
import { type Index, indexIds, isName } from "./ids.ts";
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
	): string | undefined {
		return this.isDynamicAnchor(target.uri)
			? this.dynamicTarget(new URL(target.uri).hash.slice(1), scope)
			: undefined;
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
		if (found !== undefined) {
			const outer = this.dynamicAnchorOf(found, scope);
			targets.push(outer === undefined ? found : this.locate(outer, base, ""));
		}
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
		if (found instanceof GenerateError) this.#missed++;
		else this.#located.set(key, found);
		return found;
	}

	readonly #located = new Map<string, Located>();

	/**
	 * How many times a target was not found. It may be later, once another reference leads to
	 * it, so what was read while this grew may be read otherwise then.
	 */
	get missed(): number {
		return this.#missed;
	}

	#missed = 0;

	#find(r: string, base: string, at: string): Located | GenerateError {
		const why = notUriReference(r, base);
		if (why !== undefined) return new DiagError(at, `$ref ${why}: ${r}`);
		const url = new URL(r, base);
		const fragment = url.hash.slice(1);
		// A reference by the URL the document was read from still means the document, and
		// one inside another file by that file's $self (3.2) the file.
		const named = withoutFragment(url);
		const file = this.#fileOf.get(base);
		const resource =
			named === this.documentUrl
				? this.documentBase
				: file !== undefined && named === this.#fileBases.get(file)
					? file
					: named;
		const index = this.#ids();
		// The file the $ref is in declares the resource, or the document does, or it is a file.
		const declared =
			this.#idsIn.get(base)?.get(resource) ?? index.ids.get(resource);
		const doc =
			resource === this.documentBase
				? this.root
				: (declared ??
					this.#files.get(resource) ??
					this.#read(resource, r, at));
		if (doc instanceof GenerateError) return doc;
		// What $refs at its root resolve against: the $id it is declared by, or that a file has
		// there (3.1, 3.2), or else the file's base: its $self (3.2), or its URL.
		const root =
			doc === declared
				? resource
				: (this.ownResource(doc) ?? this.#fileBases.get(resource) ?? resource);
		// A plain name is an $anchor in the resource the root is.
		const anchored = fragment !== "" && !fragment.startsWith("/");
		const value = anchored
			? index.anchors.get(`${root}#${fragment}`)
			: pointer(doc, `#${fragment}`);
		if (value === undefined)
			return new DiagError(at, `$ref target not found: ${r}`);
		const where = this.where(resource, fragment);
		let read: Value;
		try {
			// A schema as its version defines it; no other object has the keywords it leaves out.
			read = this.#schemaObjects.read(value, where);
		} catch (e) {
			return e as DiagError;
		}
		return {
			value: read,
			base: anchored ? root : this.#within(doc, fragment, resource, root),
			uri: `${anchored ? root : resource}#${fragment}`,
			where,
		};
	}

	/**
	 * The base URI at a JSON Pointer into the document or resource `resource`: the nearest
	 * `$id` on the way (3.1, 3.2), whose relative `$ref`s resolve against it, or `base`, that
	 * of its root, the root's own `$id` included. The value of a key on the way that is a
	 * name (`isName`) may not be indexed yet as what it is, and may have the `$id`.
	 */
	#within(
		doc: Value,
		fragment: string,
		resource: string,
		base: string,
	): string {
		if (!this.#version.refSiblings) return base;
		let here = base;
		let cur: Value | undefined = doc;
		const tokens = fragment.slice(1).split("/");
		// The pointer resolved, so every token names a member or an index.
		for (const [i, raw] of tokens.entries()) {
			const id = cur === doc ? undefined : str(cur, "$id");
			if (id !== undefined && notUriReference(id, here) === undefined)
				here = resolveId(id, here);
			const token = unescapeToken(raw);
			cur = Array.isArray(cur) ? cur[Number(token)] : get(cur, token);
			if (isName(token, i === tokens.length - 1))
				this.#indexIn(resource, cur as Value, here);
		}
		return here;
	}

	/**
	 * Loads another document, once, and indexes its `$id`s and `$anchor`s. It is known by
	 * the URL it is read from: kanagata reads files, so another document is not found by
	 * its `$self`, which is its base URI (3.2) inside it, and its `$id`s are known inside it
	 * alone, whatever files were read before.
	 * The error where it cannot be read or parsed.
	 */
	#read(resource: string, r: string, at: string): Value | GenerateError {
		if (this.#load === undefined)
			return new DiagError(
				at,
				`external $ref, but the document's location is unknown: ${r}`,
			);
		let doc: Value;
		try {
			doc = this.#load(resource);
		} catch (e) {
			if (e instanceof GenerateError) return e;
			return new DiagError(
				at,
				`cannot read ${this.where(resource)}: ${(e as Error).message}`,
			);
		}
		// A 3.2 document's $self is its base URI, as OpenAPI 3.2 says.
		const base = isV32(doc) ? selfBase(doc, resource) : resource;
		if (base === undefined)
			return new DiagError(
				`${this.where(resource)}#/$self`,
				"$self must be a URI reference",
			);
		const ids = new Map<string, Value>();
		for (const uri of [resource, base]) this.#inFile(uri, ids, resource);
		this.#files.set(resource, doc);
		this.#fileBases.set(resource, base);
		if (this.#version.refSiblings) this.#indexIn(resource, doc, base);
		return doc;
	}

	/**
	 * Indexes a value read from `base` in the document or the file `resource` is in: its
	 * `$id`s and `$anchor`s. A value that many references lead through is indexed once for
	 * each file (two can declare `resource`) and base (a YAML alias can have several).
	 */
	#indexIn(resource: string, value: Value, base: string): void {
		const file = this.#fileOf.get(resource);
		const from = `${file} ${base}`;
		const known = this.#indexedFrom.get(value) ?? new Set();
		if (known.has(from)) return;
		this.#indexedFrom.set(value, known.add(from));
		const index = this.#ids();
		const ids = this.#idsIn.get(resource);
		indexIds(index, ids ?? index.ids, value, base);
		if (ids !== undefined)
			for (const uri of ids.keys()) this.#inFile(uri, ids, file as string);
	}

	/** The files and base URIs each value was indexed for by `#indexIn`. */
	readonly #indexedFrom = new Map<Value, Set<string>>();

	/**
	 * Indexes what the references through data reach (`Index.through`), as locating them
	 * does, and says whether any was found: a reference whose target is not found may be to
	 * an `$anchor` or `$id` there, which one read later leads to. Those found meanwhile, a
	 * target's reference to itself among them, wait for their turn, and one whose target is
	 * not found is tried again after others were.
	 */
	#indexThrough(): boolean {
		if (this.#indexing) return false;
		this.#indexing = true;
		const { through } = this.#ids();
		let any = false;
		let found = true;
		while (found) {
			const refs = through.splice(0);
			const missing = refs.filter(
				(r) => this.tryLocate(r.ref, r.base) === undefined,
			);
			found = missing.length < refs.length;
			any ||= found;
			through.push(...missing);
		}
		this.#indexing = false;
		return any;
	}

	/** Whether `#indexThrough` is at it. */
	#indexing = false;

	/** Notes the file a base URI is in, where none is known. */
	#inFile(uri: string, ids: Map<string, Value>, file: string): void {
		if (!this.#idsIn.has(uri)) this.#idsIn.set(uri, ids);
		if (!this.#fileOf.has(uri)) this.#fileOf.set(uri, file);
	}

	/** The file each base URI in another file is in, by the URL it is read from. */
	readonly #fileOf = new Map<string, string>();

	/** Other files, by the URL each is read from. */
	readonly #files = new Map<string, Value>();

	/** The base URI of each other file, by the URL it is read from: its `$self` (3.2), or the URL. */
	readonly #fileBases = new Map<string, string>();

	/** The schema resources (`$id`) of the file each base URI in another file is in: its URL, or a resource it declares. */
	readonly #idsIn = new Map<string, Map<string, Value>>();

	/** Whether a base URI is in another file: its URL, or a schema resource (`$id`) it declares. */
	isFile(base: string): boolean {
		return this.#idsIn.has(base);
	}

	#index?: Index;

	/**
	 * Every schema resource (`$id`) and `$anchor` in the document, by absolute URI, found on
	 * first use; other files add their `$anchor`s as they load, and keep their `$id`s apart.
	 */
	#ids(): Index {
		if (this.#index !== undefined) return this.#index;
		const index: Index = {
			ids: new Map(),
			anchors: new Map(),
			dynamic: new Set(),
			dynamicNames: new Map(),
			dynamicOwners: new Map(),
			resources: new Map(),
			dynamicRefs: new Set(),
			through: [],
		};
		// A 3.0 Schema Object has none of them (`NOT_IN_30`).
		if (this.#version.refSiblings)
			indexIds(index, index.ids, this.root, this.documentBase);
		this.#index = index;
		return index;
	}
}
