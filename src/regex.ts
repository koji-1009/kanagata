// An ECMA-262 `pattern` read: its characters, sequences, alternatives and repetitions,
// which templates (`template.ts`) and machines (`machine.ts`) are built from.

import { MAX_VALUES } from "./ty.ts";

/**
 * No type says the strings: a reason not to read further. `many` where templates would,
 * of more strings than kanagata writes (`MAX_VALUES`).
 */
export class NoType extends Error {
	readonly many: boolean;
	constructor(many = false) {
		super();
		this.many = many;
	}
}

/** Characters that stand for themselves when escaped. */
const SYNTAX = new Set("^$\\.*+?()[]{}|/");

const range = (from: number, to: number): string[] =>
	Array.from({ length: to - from + 1 }, (_, i) =>
		String.fromCodePoint(from + i),
	);

const chars = (codes: number[]): string[] =>
	codes.map((c) => String.fromCodePoint(c));

/** The characters `\s` matches: WhiteSpace and LineTerminator (ECMA-262). */
const SPACE = [
	...range(0x09, 0x0d),
	...chars([0x20, 0xa0, 0x1680]),
	...range(0x2000, 0x200a),
	...chars([0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff]),
];

const DIGIT = range(0x30, 0x39);
const WORD = [...range(0x41, 0x5a), ...range(0x61, 0x7a), ...DIGIT, "_"];

/** What a class escape matches; for `\D`, `\S`, `\W`, the escape it negates. */
const CLASS_ESCAPES: Record<string, string[]> = { d: DIGIT, s: SPACE, w: WORD };

/** Characters: code point ranges, from and to, in order and apart. */
export type Chars = [number, number][];

const LAST = 0x10ffff;
const ALL: Chars = [[0, LAST]];

export function charsOf(cs: string[]): Chars {
	return either(
		cs.map((c) => [c.codePointAt(0) as number, c.codePointAt(0) as number]),
	);
}

function either(ranges: Chars): Chars {
	const out: Chars = [];
	for (const [from, to] of [...ranges].sort((x, y) => x[0] - y[0])) {
		const last = out[out.length - 1];
		if (last !== undefined && from <= last[1] + 1)
			last[1] = Math.max(last[1], to);
		else out.push([from, to]);
	}
	return out;
}

function other(set: Chars): Chars {
	const out: Chars = [];
	let next = 0;
	for (const [from, to] of set) {
		if (from > next) out.push([next, from - 1]);
		next = to + 1;
	}
	if (next <= LAST) out.push([next, LAST]);
	return out;
}

export const has = (set: Chars, c: number) =>
	set.some(([f, t]) => f <= c && c <= t);

/** What `.` matches: every character but a line terminator (LF, CR, LS, PS). */
const DOT = other(charsOf(chars([0x0a, 0x0d, 0x2028, 0x2029])));

/** What a class escape matches: `\d`, `\s`, `\w`, or everything but one (`\D`). */
function escaped(cls: string): Chars {
	const set = charsOf(CLASS_ESCAPES[cls.toLowerCase()] as string[]);
	return cls === cls.toLowerCase() ? set : other(set);
}

/**
 * Characters a pattern matches at one place, and how a template reads them: the
 * characters in the order the pattern lists them, any character (`[\s\S]`, `[^]`), or
 * none it can write (`.`, `\D`, `[^a]`, more than `MAX_VALUES`: `many`).
 */
interface Letters {
	chars: Chars;
	text: string[] | "any" | undefined;
	many?: true;
}

/** A pattern read: characters, a sequence, alternatives, a repetition. */
export type Re =
	| Letters
	| { seq: Re[] }
	| { alt: Re[] }
	| { rep: Re; min: number; max: number; star?: true };

export const ANY_TEXT: Re = {
	rep: { chars: ALL, text: "any" },
	min: 0,
	max: Infinity,
	star: true,
};

/**
 * Reads the repetitions from `items[i]` inward (`step` 0 from the start, -1 from the end),
 * next to any text: one of none or more is no more than that text, and is left out; one of
 * `min` or more is `min` of it, and ends the reading.
 */
function absorb(items: Re[], i: number, step: 0 | -1): void {
	for (let at = i; at >= 0 && at < items.length; at += step) {
		const r = items[at] as Re;
		if (!("rep" in r)) return;
		if (r.min > 0) {
			items[at] = { rep: r.rep, min: r.min, max: r.min };
			return;
		}
		items.splice(at, 1);
	}
}

/**
 * A parser over a pattern's code points (the `u` flag: JSON Schema patterns are Unicode),
 * the one place that reads a pattern; templates (`template.ts`) and machines
 * (`machine.ts`) are built from what it reads. Lookarounds, word boundaries, back references and property
 * escapes, which neither says, throw `NoType`.
 */
export class Parser {
	readonly cs: string[];
	i = 0;

	constructor(pattern: string) {
		this.cs = [...pattern];
	}

	get done(): boolean {
		return this.i >= this.cs.length;
	}

	peek(): string | undefined {
		return this.cs[this.i];
	}

	/** The next code point; the pattern is one RegExp reads, so it does not end where one is due. */
	next(): string {
		return this.cs[this.i++] as string;
	}

	/** alternation := sequence ('|' sequence)* */
	alternatives(top: boolean): Re {
		const alts = [this.items(top)];
		while (this.peek() === "|") {
			this.i++;
			alts.push(this.items(top));
		}
		return { alt: alts };
	}

	/** A sequence of terms; at the top, `^` and `$` anchor it, and any text is around it without them. */
	items(top: boolean): Re {
		const items: Re[] = [];
		const start = top && this.peek() === "^";
		if (start) this.i++;
		else if (top) items.push(ANY_TEXT);
		let end = false;
		while (!this.done && this.peek() !== "|" && this.peek() !== ")") {
			if (top && this.peek() === "$") {
				this.i++;
				end = true;
				break;
			}
			items.push(this.term());
		}
		// A `$` before the sequence ends anchors what neither a template nor a machine says.
		if (end && !this.done && this.peek() !== "|") throw new NoType();
		if (top && !end) items.push(ANY_TEXT);
		// Next to the any text of an end without `^` / `$`, a repetition matches no more than
		// its fewest: `^x-.*` is `^x-`, and `^v\d+` is `^v\d`.
		if (top && !start) absorb(items, 1, 0);
		if (top && !end) absorb(items, items.length - 2, -1);
		return { seq: items };
	}

	/** term := atom quantifier? */
	term(): Re {
		const atom = this.atom();
		const c = this.peek();
		let min = 0;
		let max = Infinity;
		if (c === "?") max = 1;
		else if (c === "+") min = 1;
		else if (c === "{") {
			// With the `u` flag a `{` here begins a quantifier.
			const m = /^\{(\d+)(,(\d*))?\}/.exec(
				this.cs.slice(this.i).join(""),
			) as RegExpExecArray;
			this.i += m[0].length - 1;
			min = Number(m[1]);
			max = m[2] === undefined ? min : m[3] === "" ? Infinity : Number(m[3]);
		} else if (c !== "*") return atom;
		this.i++;
		this.lazy();
		// A template reads `*` of any character only, not `{0,}`.
		return c === "*"
			? { rep: atom, min, max, star: true }
			: { rep: atom, min, max };
	}

	/** A `?` after a quantifier makes it lazy, which changes nothing a type says. */
	lazy(): void {
		if (this.peek() === "?") this.i++;
	}

	atom(): Re {
		const c = this.next();
		if (c === "(") {
			if (this.peek() === "?") {
				this.i++;
				const kind = this.next();
				// (?:…) and (?<name>…) group; lookarounds say what neither does.
				if (kind === "<" && this.peek() !== "=" && this.peek() !== "!") {
					while (this.next() !== ">");
				} else if (kind !== ":") throw new NoType();
			}
			const re = this.alternatives(false);
			this.next(); // ")"
			return re;
		}
		if (c === "[") return this.cls();
		if (c === "\\") {
			const e = this.escape(false);
			if (typeof e === "string") return { chars: charsOf([e]), text: [e] };
			// \d, \s and \w are sets; \D, \S and \W, everything but one.
			return { chars: escaped(e.cls), text: CLASS_ESCAPES[e.cls] };
		}
		// `^` and `$` here anchor what neither says; `.` leaves out line breaks.
		if (c === "^" || c === "$") throw new NoType();
		if (c === ".") return { chars: DOT, text: undefined };
		return { chars: charsOf([c]), text: [c] };
	}

	/**
	 * The character an escape stands for, or the class escape it is (`d`, `D`, …). In a class
	 * `\b` is a backspace and `\-` a hyphen; outside it `\b` and `\B` are word boundaries.
	 */
	escape(inClass: boolean): string | { cls: string } {
		const c = this.next();
		if (SYNTAX.has(c) || (inClass && c === "-")) return c;
		const controls: Record<string, string> = {
			t: "\t",
			n: "\n",
			v: "\v",
			f: "\f",
			r: "\r",
		};
		if (c in controls) return controls[c] as string;
		if (inClass && c === "b") return "\b";
		// With the `u` flag `\0` is not followed by a digit.
		if (c === "0") return "\0";
		if (c === "c")
			return String.fromCodePoint((this.next().codePointAt(0) as number) % 32);
		if (c === "x") return this.hex(2);
		if (c === "u") {
			if (this.peek() !== "{") return this.hex(4);
			this.i++;
			let digits = "";
			for (let d = this.next(); d !== "}"; d = this.next()) digits += d;
			return String.fromCodePoint(Number.parseInt(digits, 16));
		}
		if (c.toLowerCase() in CLASS_ESCAPES) return { cls: c };
		// Word boundaries, back references, \k<name>, \p{…}.
		throw new NoType();
	}

	hex(n: number): string {
		let digits = "";
		for (let k = 0; k < n; k++) digits += this.next();
		return String.fromCodePoint(Number.parseInt(digits, 16));
	}

	/** `[…]`: for a template, a finite set of characters or any character (`[\s\S]`, `[^]`). */
	cls(): Letters {
		const negated = this.peek() === "^";
		if (negated) this.i++;
		const set = new Set<string>();
		const escapes = new Set<string>();
		const ranges: Chars = [];
		// A range of more characters than kanagata writes is not written out: it is no
		// finite set, unless the class is any character anyway.
		let wide = false;
		const one = (): string | { cls: string } => {
			const c = this.next();
			return c === "\\" ? this.escape(true) : c;
		};
		while (this.peek() !== "]") {
			const a = one();
			if (typeof a !== "string") {
				escapes.add(a.cls);
				ranges.push(...escaped(a.cls));
				continue;
			}
			const from = a.codePointAt(0) as number;
			if (this.peek() === "-" && this.cs[this.i + 1] !== "]") {
				this.i++;
				// With the `u` flag a range ends at a character, not a class escape.
				const to = (one() as string).codePointAt(0) as number;
				ranges.push([from, to]);
				if (to - from >= MAX_VALUES) wide = true;
				else for (const x of range(from, to)) set.add(x);
			} else {
				ranges.push([from, from]);
				set.add(a);
			}
		}
		this.i++;
		let any = false;
		let none = false;
		for (const e of escapes) {
			const lower = e.toLowerCase();
			if (e === lower)
				for (const x of CLASS_ESCAPES[lower] as string[]) set.add(x);
			else if (escapes.has(lower)) any = true;
			else none = true;
		}
		const chars = either(ranges);
		// [^] is any character; any other negated class is no finite set.
		if (negated)
			return {
				chars: other(chars),
				text: wide || set.size > 0 || escapes.size > 0 ? undefined : "any",
			};
		if (none) return { chars, text: undefined };
		if (any) return { chars, text: "any" };
		return wide || set.size > MAX_VALUES
			? { chars, text: undefined, many: true }
			: { chars, text: [...set] };
	}
}

/** Patterns compiled once each; null for one JavaScript cannot read. */
const compiled = new Map<string, RegExp | null>();

/** A pattern as a regular expression (JSON Schema patterns are Unicode); null where JavaScript cannot read it. */
export function regex(pattern: string): RegExp | null {
	let re = compiled.get(pattern);
	if (re === undefined) {
		try {
			re = new RegExp(pattern, "u");
		} catch {
			re = null;
		}
		compiled.set(pattern, re);
	}
	return re;
}
