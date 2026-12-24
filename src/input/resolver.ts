// Where a schema is read (its base URI and dynamic scope), and the schemas its references reach from there.

import type { Documents, Located } from "./documents.ts";
import { type JsonObject, str, type Value } from "./json.ts";
import type { Version } from "./version.ts";
import { refsAndAnnotations } from "./vocab.ts";

/** Where a schema is read: the base URI its `$ref`s resolve against, and the dynamic scope. */
export interface Place {
	base: string;
	scope: readonly string[];
}

/** What a reader reads through a schema without a reference (see `Resolver.eachTarget`). */
const NO_RESULTS: readonly never[] = Object.freeze([]);

/**
 * Where the schema being converted is read, and what its references reach from there.
 * Every reader of a schema looks through it with this to the schemas it applies to the
 * same value, so that they all reach the same schemas.
 */
export class Resolver {
	readonly #docs: Documents;
	readonly #version: Version;

	/**
	 * The base URI `$ref`s resolve against: the document, another document a `$ref`
	 * led to, or the `$id` of the schema resource being converted (JSON Schema 2020-12).
	 */
	base: string;

	/**
	 * The schema resources a value was reached through, outermost first, after the
	 * document's own (JSON Schema 2020-12's dynamic scope): `$dynamicRef` reads it.
	 */
	scope: readonly string[] = [];

	constructor(docs: Documents, version: Version) {
		this.#docs = docs;
		this.#version = version;
		this.base = docs.documentBase;
	}

	/** Whether `$ref`s resolve against the document itself (not another file, nor inside a schema with `$id`). */
	get inDocument(): boolean {
		return this.base === this.#docs.documentBase;
	}

	/** Converts with `base` as the base URI, then restores the previous one. */
	withBase<T>(base: string, f: () => T): T {
		const saved = this.base;
		this.base = base;
		try {
			return f();
		} finally {
			this.base = saved;
		}
	}

	/** Converts in a schema resource: with its base URI, and in the dynamic scope. */
	inResource<T>(base: string, f: () => T): T {
		const saved = this.scope;
		if (base !== (this.scope[this.scope.length - 1] ?? this.#docs.documentBase))
			this.scope = [...this.scope, base];
		// Read where it is already (nearly every schema of a document without `$id`), nothing changes.
		else if (base === this.base) return f();
		try {
			return this.withBase(base, f);
		} finally {
			this.scope = saved;
		}
	}

	/** Where a schema is read now: the base URI and the dynamic scope, to read another there later. */
	get place(): Place {
		return { base: this.base, scope: this.scope };
	}

	/** Reads where `place` says (see `place`), then restores where it was. */
	inPlace<T>(place: Place, f: () => T): T {
		const saved = this.scope;
		this.scope = place.scope;
		try {
			return this.withBase(place.base, f);
		} finally {
			this.scope = saved;
		}
	}

	/** Whether the document has `$dynamicAnchor`s and a value is reached through a resource of its own. */
	get dynamicScope(): boolean {
		return this.#docs.hasDynamicAnchors && this.scope.length > 0;
	}

	// How a schema is looked through to the schemas it applies to the same value, from where
	// it is read. They are read for nearly every schema, most of which have no `$id` and no
	// reference, so that case allocates nothing.

	/**
	 * Reads a schema in its own resource: one with `$id` (3.1, 3.2) is one, and `$ref`s
	 * inside it resolve against its URI. Reading it inside it already changes nothing.
	 */
	inOwnResource<T>(v: Value, f: () => T): T {
		const uri = this.#docs.ownResource(v);
		return uri === undefined ? f() : this.inResource(uri, f);
	}

	/** What a schema's references reach from here (see `Documents.reached`). */
	reached(s: Value): readonly Located[] {
		return this.#docs.reached(s, this.base, this.scope);
	}

	/** What a `$ref` reaches from here (see `Documents.locate`), where it is not known already. */
	locate(r: string | Located, at: string): Located {
		return typeof r === "string" ? this.#docs.locate(r, this.base, at) : r;
	}

	/** What a `$ref` reaches from here, or undefined where it is not found (see `Documents.tryLocate`). */
	tryLocate(r: string): Located | undefined {
		return this.#docs.tryLocate(r, this.base);
	}

	/**
	 * What a schema that is only a reference reaches: one `$ref` or `$dynamicRef`, with
	 * annotations at most (anything next to a 3.0 `$ref`, which is ignored). undefined for
	 * any other schema.
	 */
	onlyTarget(s: Value): Located | undefined {
		const targets = this.reached(s);
		// Only an object reaches a target.
		return targets.length === 1 &&
			(!this.#version.readsSiblings(s) || refsAndAnnotations(s as JsonObject))
			? targets[0]
			: undefined;
	}

	// Looking through a schema's references to the schemas they reach, each read where it is
	// (`inTarget`), as a reader that reads them as the same value does. A reader stops at a
	// schema it reached already in one of three ways: `eachTarget` reads each schema once in a
	// reading, wherever it is reached again; `knownTargets` does too, and gives what it read
	// again; `pathTargets` stops only at one reached again inside itself (on the way to it),
	// which reads as nothing or as `again`.

	/**
	 * `f` of each schema `s`'s references reach, read where it is, but one already in
	 * `seen`, which this adds each to.
	 */
	eachTarget<T>(
		s: Value,
		seen: Set<string>,
		f: (target: Located) => T,
	): readonly T[] {
		const targets = this.reached(s);
		if (targets.length === 0) return NO_RESULTS;
		const out: T[] = [];
		for (const target of targets) {
			if (seen.has(target.uri)) continue;
			seen.add(target.uri);
			out.push(this.inTarget(target, () => f(target)));
		}
		return out;
	}

	/**
	 * `f` of each schema `s`'s references reach, read where it is, once in a reading however
	 * many ways reach it: `known` has what `f` gave of those read (`readingOf`), which this
	 * adds to. One reached again inside itself gives `again`.
	 */
	knownTargets<T>(
		s: Value,
		known: Map<string, T>,
		again: T,
		f: (target: Located) => T,
	): readonly T[] {
		return this.eachTarget(s, new Set(), (target) => {
			const reading = this.readingOf(target);
			if (known.has(reading)) return known.get(reading) as T;
			known.set(reading, again);
			const is = f(target);
			known.set(reading, is);
			return is;
		});
	}

	/**
	 * `f` of each schema `s`'s references reach, read where it is, with the schemas on the
	 * way to it (`seen`, and it) for `f` to pass on; for one on the way already, `again`,
	 * or nothing without it.
	 */
	pathTargets<T>(
		s: Value,
		seen: ReadonlySet<string>,
		f: (target: Located, seen: ReadonlySet<string>) => T,
	): readonly T[];
	pathTargets<T, A>(
		s: Value,
		seen: ReadonlySet<string>,
		f: (target: Located, seen: ReadonlySet<string>) => T,
		again: A,
	): readonly (T | A)[];
	pathTargets<T, A>(
		s: Value,
		seen: ReadonlySet<string>,
		f: (target: Located, seen: ReadonlySet<string>) => T,
		...again: [A] | []
	): readonly (T | A)[] {
		const targets = this.reached(s);
		if (targets.length === 0) return NO_RESULTS;
		const out: (T | A)[] = [];
		for (const target of targets)
			if (!seen.has(target.uri))
				out.push(
					this.inTarget(target, () =>
						f(target, new Set([...seen, target.uri])),
					),
				);
			else if (again.length > 0) out.push(again[0] as A);
		return out;
	}

	/**
	 * What a schema is, read here, for a reader to read it once however many ways reach it:
	 * the schema itself, as each file may have another of the same `$id`, the base URI its
	 * `$ref`s resolve against, and what `$dynamicRef`s reach in the dynamic scope.
	 */
	readingOf({ value, base }: Pick<Located, "value" | "base">): string {
		const reached = this.#docs.dynamicTargets(this.scope);
		return `${this.numberOf(value)} ${base} ${this.numberOf(reached)}`;
	}

	/** The number of each value asked for. */
	readonly #numbers = new Map<Value, number>();

	/** A value's number: what tells it from any other in a key. */
	numberOf(v: Value): number {
		const n = this.#numbers.get(v) ?? this.#numbers.size;
		this.#numbers.set(v, n);
		return n;
	}

	/** Reads a schema a reference reaches where it is: in the resource it is in, and its own. */
	inTarget<T>(target: Located, f: () => T): T {
		const own = this.#docs.ownResource(target.value);
		return own === undefined
			? this.inResource(target.base, f)
			: this.inResource(target.base, () => this.inResource(own, f));
	}

	/**
	 * Follows `$ref`s (parameters, request bodies, responses, path items) to the value,
	 * then runs `f` on it with the base URI of the document it is in.
	 */
	derefIn<T>(v: Value, at: string, f: (value: Value) => T): T {
		let cur = v;
		let base = this.base;
		for (let r = str(cur, "$ref"); r !== undefined; r = str(cur, "$ref")) {
			const target = this.#docs.locate(r, base, at);
			cur = target.value;
			base = target.base;
		}
		const value = cur;
		return this.withBase(base, () => f(value));
	}
}
