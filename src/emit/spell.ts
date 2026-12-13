// Short spellings the printer (emit.ts) writes: integer ranges as template literal types,
// equal items in a row as `repeated`, ranges of lengths; and the helper types they use.

import type { Ty } from "../ty/ty.ts";

/**
 * The helper types the output declares where it uses them, not exported. Their names are
 * lower case, which no schema's name is (see `typeNames`).
 */
export const HELPERS = {
	repeated: `/** \`N\` times the items of \`T\`, by the digits \`D\` of \`N\`: \`repeated<[string?], 3>\` is \`[string?, string?, string?]\`. */
type repeated<T extends unknown[], N extends number, D extends string = \`\${N}\`, R extends unknown[] = []> = D extends \`\${infer F extends number}\${infer E}\`
  ? repeated<T, N, E, [...R, ...R, ...R, ...R, ...R, ...R, ...R, ...R, ...R, ...R, ...[[], T, [...T, ...T], [...T, ...T, ...T], [...T, ...T, ...T, ...T], [...T, ...T, ...T, ...T, ...T], [...T, ...T, ...T, ...T, ...T, ...T], [...T, ...T, ...T, ...T, ...T, ...T, ...T], [...T, ...T, ...T, ...T, ...T, ...T, ...T, ...T], [...T, ...T, ...T, ...T, ...T, ...T, ...T, ...T, ...T]][F]]>
  : R;
`,
	lazy: `/** \`T\`, which TypeScript resolves only where it is used: a tuple's rest of it may reach the type being declared. */
type lazy<T> = T extends unknown ? T : never;
`,
	integers: `/** The integers the decimal texts \`S\` spell: \`\`integers<\`1\${0 | 1}\`>\`\` is \`10 | 11\`. */
type integers<S extends string> = S extends \`\${infer N extends number}\` ? N : never;
`,
};

export type Helper = keyof typeof HELPERS;

/** An integer literal TypeScript reads back from its text (`${infer N extends number}`), as a number. */
export function integerOf(t: Ty): number | undefined {
	if (
		t.kind !== "lit" ||
		!/^-?(0|[1-9][0-9]*)$/.test(t.text) ||
		t.text === "-0"
	)
		return undefined;
	const n = Number(t.text);
	return Number.isSafeInteger(n) ? n : undefined;
}

/** Template literal types of the decimal texts of the integers from `lo` to `hi`. */
export function spell(lo: number, hi: number): string[] {
	const out: string[] = [];
	if (lo < 0)
		for (const s of unsigned(Math.max(1, -hi), -lo)) out.push(`-${s}`);
	if (hi >= 0) out.push(...unsigned(Math.max(0, lo), hi));
	return out.map((s) => `\`${s}\``);
}

/** The texts of the non-negative integers from `lo` to `hi`, by their number of digits. */
function unsigned(lo: number, hi: number): string[] {
	const [a, b] = [String(lo), String(hi)];
	const out: string[] = [];
	for (let n = a.length; n <= b.length; n++)
		out.push(
			...sameLength(
				n === a.length ? a : `1${"0".repeat(n - 1)}`,
				n === b.length ? b : "9".repeat(n),
			),
		);
	return out;
}

/** The texts from `lo` to `hi`, of one length, as digits and sets of digits. */
function sameLength(lo: string, hi: string): string[] {
	if (lo === "") return [""];
	const [a, b] = [Number(lo[0]), Number(hi[0])];
	const [restLo, restHi] = [lo.slice(1), hi.slice(1)];
	if (a === b) return sameLength(restLo, restHi).map((r) => `${a}${r}`);
	const zeros = "0".repeat(restLo.length);
	const nines = "9".repeat(restLo.length);
	// The first and last digits take every rest only from or up to the bound.
	const from = restLo === zeros ? a : a + 1;
	const to = restHi === nines ? b : b - 1;
	const out: string[] = [];
	if (from !== a) out.push(...sameLength(restLo, nines).map((r) => `${a}${r}`));
	if (from <= to) {
		const set = Array.from({ length: to - from + 1 }, (_, i) => from + i);
		const d = set.length === 1 ? `${from}` : `\${${set.join(" | ")}}`;
		out.push(...sameLength(zeros, nines).map((r) => `${d}${r}`));
	}
	if (to !== b) out.push(...sameLength(zeros, restHi).map((r) => `${b}${r}`));
	return out;
}

/**
 * Items in a row. TypeScript bounds a length only item by item, so equal items in a row
 * are `...repeated<[T], n>` where that is shorter than writing each, and the item does not
 * reach the type being declared (`back`): TypeScript resolves an argument of `repeated` as
 * it resolves the type, so one that reaches it is a circular type (TS2456).
 */
export function runs(
	items: string[],
	back: readonly boolean[] = [],
): { parts: string[]; repeated: boolean } {
	const parts: string[] = [];
	let repeated = false;
	for (let i = 0; i < items.length; ) {
		const item = items[i] as string;
		let j = i + 1;
		while (j < items.length && items[j] === item) j++;
		const n = j - i;
		const run = `...repeated<[${item}], ${n}>`;
		if (!back[i] && run.length < n * item.length + (n - 1) * 2) {
			repeated = true;
			parts.push(run);
		} else for (let k = 0; k < n; k++) parts.push(item);
		i = j;
	}
	return { parts, repeated };
}

/**
 * The lengths from `lo` to `hi`: listed, or the length of a tuple of `lo` items and
 * `hi - lo` optional ones where that is shorter.
 */
export function lengths(
	lo: number,
	hi: number,
): { text: string; repeated: boolean } {
	const row = runs([
		...Array<string>(lo).fill("unknown"),
		...Array<string>(hi - lo).fill("unknown?"),
	]);
	const tuple = `[${row.parts.join(", ")}]["length"]`;
	let listed = String(lo);
	let n = lo + 1;
	// The list stops once it is the longer: then it is not written.
	for (; n <= hi && listed.length <= tuple.length; n++) listed += ` | ${n}`;
	return listed.length <= tuple.length
		? { text: listed, repeated: false }
		: { text: tuple, repeated: row.repeated };
}
