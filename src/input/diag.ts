// Problems at locations in the input: the fatal one, and the warnings and notes a conversion raises.

import { GenerateError } from "./error.ts";

/**
 * A problem at a location in the input: a JSON Pointer (`#/paths/~1users/get`), or
 * `line:col` for a YAML tag or directive, after the file's path relative to the document
 * for another file (`schemas/User.yaml#/id`, `schemas/User.yaml:3:5`).
 */
export interface Diag {
	at: string;
	msg: string;
}

/** A fatal problem at a location in the document. */
export class DiagError extends GenerateError {
	readonly diag: Diag;

	constructor(at: string, msg: string) {
		super("input", `${at}: ${msg}`);
		this.diag = { at, msg };
	}
}

/** The warnings on an `if` TypeScript cannot say the values it does not admit of (see `Diagnostics.ifIgnored`). */
const IF_IGNORED =
	"if / then / else cannot be expressed in TypeScript; ignored";
const THEN_READ =
	"if / then cannot be expressed in TypeScript; then is read only for the properties and items if and then evaluate";
const ELSE_READ =
	"if / then / else: which values if does not admit cannot be expressed in TypeScript; else is read for every value";

/**
 * The warnings and notes a conversion raises, each once, in the order first raised. One
 * raised only in `oneOf` members that match nowhere (`matchesNowhere`) says nothing of the
 * types, and is left out.
 */
export class Diagnostics {
	/** Warnings in the order first raised; the same schema converted for both views warns once. */
	readonly #warnings = new Map<string, Diag>();
	/** Notes of types written wider than the schema for their size (see `MAX_ITEMS` and the limits after it), each once. */
	readonly #infos = new Map<string, Diag>();
	/** The `if`s (`…/if`) whose `then` an `unevaluated*` reads for what it evaluates (`thenRead`). */
	readonly #thenRead = new Set<string>();
	/** How many `muted` conversions are under way. */
	#muting = 0;
	/** The members being converted (see `inMember`), innermost last. */
	readonly #members: string[] = [];
	/** For each warning and note, the members being converted wherever it was raised. */
	readonly #raisedIn = new Map<string, (readonly string[])[]>();
	/** The members that match nowhere (see `matchesNowhere`). */
	readonly #nowhere = new Set<string>();

	/** Runs `f`, raising nothing it raises: a conversion read only for what its type admits. */
	muted<T>(f: () => T): T {
		this.#muting++;
		try {
			return f();
		} finally {
			this.#muting--;
		}
	}

	warn(at: string, msg: string): void {
		if (this.#muting > 0) return;
		const key = `${at}\n${msg}`;
		if (!this.#warnings.has(key)) this.#warnings.set(key, { at, msg });
		this.#raised(key);
	}

	/** Takes back a warning `warn` gave: a schema around the one it was given for says it again, as its own type does. */
	unwarn(at: string, msg: string): void {
		this.#warnings.delete(`${at}\n${msg}`);
	}

	/** Notes that the part of a schema at `at` is typed wider than it says, for its size. */
	info(at: string, msg: string): void {
		if (this.#muting > 0) return;
		const key = `${at}\n${msg}`;
		if (!this.#infos.has(key)) this.#infos.set(key, { at, msg });
		this.#raised(`info\n${key}`);
	}

	#raised(key: string): void {
		const within = this.#raisedIn.get(key);
		const members = [...this.#members];
		if (within === undefined) this.#raisedIn.set(key, [members]);
		else within.push(members);
	}

	/** Converts the member `key` says (see `Ctx.memberKey`), recording what it raises there. */
	inMember<T>(key: string, f: () => T): T {
		this.#members.push(key);
		try {
			return f();
		} finally {
			this.#members.pop();
		}
	}

	/**
	 * Records that a `oneOf` member (see `Ctx.memberKey`) admits no value the others do not,
	 * so its type is in no value's: what is raised converting it says nothing of the type.
	 */
	matchesNowhere(key: string): void {
		this.#nowhere.add(key);
	}

	/** Whether something raised (each is recorded) was raised somewhere but in a member that matches nowhere. */
	#stands(key: string): boolean {
		return (this.#raisedIn.get(key) as (readonly string[])[]).some(
			(members) => !members.some((m) => this.#nowhere.has(m)),
		);
	}

	/**
	 * Warns that the `if` / `then` / `else` whose `if` is at `at` is ignored: TypeScript has
	 * no type for the values `if` does not admit. Where an `unevaluated*` reads its `then`
	 * for what it evaluates (`thenRead`), the warning says that `then` is read for that only.
	 */
	ifIgnored(at: string): void {
		this.warn(at, IF_IGNORED);
	}

	/**
	 * Warns that the `else` of the `if` at `at` is read for every value: TypeScript has no
	 * type for the values `if` does not admit, and its type admits every value `else` does.
	 */
	elseRead(at: string): void {
		this.warn(at, ELSE_READ);
	}

	/** Records that an `unevaluated*` reads the `then` of the `if` at `at` for what it evaluates (see `ifIgnored`). */
	thenRead(at: string): void {
		this.#thenRead.add(at);
	}

	get warnings(): Diag[] {
		const standing = [...this.#warnings].filter(([key]) => this.#stands(key));
		return standing.map(([, w]) =>
			w.msg === IF_IGNORED && this.#thenRead.has(w.at)
				? { at: w.at, msg: THEN_READ }
				: w,
		);
	}

	get infos(): Diag[] {
		return [...this.#infos]
			.filter(([key]) => this.#stands(`info\n${key}`))
			.map(([, d]) => d);
	}
}
