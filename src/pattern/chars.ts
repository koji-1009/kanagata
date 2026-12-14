// Sets of characters as a pattern reads them: code point ranges, the class escapes
// (`\d`, `\s`, `\w` and their negations), and `.`.

/** Characters: code point ranges, from and to, in order and apart. */
export type Chars = [number, number][];

/** The characters from one code point to another, both included. */
export const range = (from: number, to: number): string[] =>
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
export const CLASS_ESCAPES: Record<string, string[]> = {
	d: DIGIT,
	s: SPACE,
	w: WORD,
};

const LAST = 0x10ffff;

/** Every character. */
export const ALL: Chars = [[0, LAST]];

/** The set of these characters. */
export function charsOf(cs: string[]): Chars {
	return either(
		cs.map((c) => [c.codePointAt(0) as number, c.codePointAt(0) as number]),
	);
}

/** The characters any of these ranges has, in order and apart. */
export function either(ranges: Chars): Chars {
	const out: Chars = [];
	for (const [from, to] of [...ranges].sort((x, y) => x[0] - y[0])) {
		const last = out[out.length - 1];
		if (last !== undefined && from <= last[1] + 1)
			last[1] = Math.max(last[1], to);
		else out.push([from, to]);
	}
	return out;
}

/** Every character but those of a set. */
export function other(set: Chars): Chars {
	const out: Chars = [];
	let next = 0;
	for (const [from, to] of set) {
		if (from > next) out.push([next, from - 1]);
		next = to + 1;
	}
	if (next <= LAST) out.push([next, LAST]);
	return out;
}

/** Whether a set has a character. */
export const has = (set: Chars, c: number) =>
	set.some(([f, t]) => f <= c && c <= t);

/** What `.` matches: every character but a line terminator (LF, CR, LS, PS). */
export const DOT = other(charsOf(chars([0x0a, 0x0d, 0x2028, 0x2029])));

/** What a class escape matches: `\d`, `\s`, `\w`, or everything but one (`\D`). */
export function escaped(cls: string): Chars {
	const set = charsOf(CLASS_ESCAPES[cls.toLowerCase()] as string[]);
	return cls === cls.toLowerCase() ? set : other(set);
}
