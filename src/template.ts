// An ECMA-262 `pattern` → the strings it matches, as template literal types.
//
// A pattern says which strings match; a template literal type (`` `https://${string}` ``)
// says which strings it admits. Where a pattern's strings are exactly a template's (fixed
// text, finite sets of characters, any text), the pattern is that type; anything else
// (`.`, `+`, a negated class, lookarounds, …) is no type. The strings are read in lang.ts.

import { union } from "./algebra.ts";
import { ANY, count, lang, type Seq, size, wideLang } from "./lang.ts";
import { NoType, Parser, regex } from "./regex.ts";
import {
	inTemplate,
	lit,
	MAX_VALUES,
	type Segment,
	STRING,
	type Ty,
} from "./ty.ts";

/** Characters a template literal would read as more than themselves. */
const SPECIAL = /[`\\$\p{Cc}\p{Zl}\p{Zp}]+/gu;

/**
 * A template written out: fixed text as it is (or as a string where it would be read),
 * sets as unions of strings; any text alone is `string`.
 */
export function render(seq: Seq): Ty {
	// Adjacent single characters are one piece of text, and adjacent any text is one.
	const parts: (string | Segment)[] = [];
	for (const s of seq) {
		const last = parts[parts.length - 1];
		if ("set" in s && s.set.length === 1) {
			const c = s.set[0] as string;
			if (typeof last === "string") parts[parts.length - 1] = last + c;
			else parts.push(c);
		} else if (!("any" in s && typeof last === "object" && "any" in last))
			parts.push(s);
	}
	if (parts.every((p) => typeof p === "string"))
		return lit(JSON.stringify(parts.join("")));
	if (parts.length === 1 && parts[0] === ANY) return STRING;
	const strings = (values: string[]) =>
		`\${${values.map((c) => JSON.stringify(c)).join(" | ")}}`;
	const text = parts
		.map((p) =>
			typeof p === "string"
				? p.replace(SPECIAL, (run) => strings([run]))
				: "set" in p
					? strings(p.set)
					: `\${${"string"}}`,
		)
		.join("");
	return { kind: "template", text: `\`${text}\``, seq };
}

/**
 * Whether the template `b` admits every string the template `a` does, from segment `j` of
 * `b` and `i` of `a`: any text in `b` takes any number of `a`'s segments, and a set in `b`
 * one set of `a` within it.
 */
function contains(b: Seq, a: Seq, i: number, j: number): boolean {
	const y = b[j];
	if (y === undefined) return i === a.length;
	if ("any" in y)
		return (
			contains(b, a, i, j + 1) || (i < a.length && contains(b, a, i + 1, j))
		);
	const x = a[i];
	if (x === undefined || !("set" in x)) return false;
	const set = new Set(y.set);
	return x.set.every((c) => set.has(c)) && contains(b, a, i + 1, j + 1);
}

/** One template of the strings a pattern matches: its segments, and its type. */
export interface Template {
	readonly seq: Seq;
	readonly key: Ty;
}

const written = (seq: Seq): Template => ({ seq, key: render(seq) });

/** The templates of a pattern `patternType` reads, one for each of its alternatives. */
export function templates(pattern: string): Template[] {
	return templatesOf(pattern) as Template[];
}

/**
 * The templates of a pattern, one for each of its alternatives; undefined where no
 * template says its strings, or JavaScript cannot read it. Each pattern is read once: a
 * document repeats its patterns.
 */
function templatesOf(pattern: string): Template[] | undefined {
	if (!templated.has(pattern)) templated.set(pattern, readTemplates(pattern));
	return templated.get(pattern);
}

/** What `templatesOf` read of each pattern. */
const templated = new Map<string, Template[] | undefined>();

function readTemplates(pattern: string): Template[] | undefined {
	if (regex(pattern) === null) return undefined;
	try {
		return lang(new Parser(pattern).alternatives(true)).map(written);
	} catch (e) {
		// NoType: the parser throws nothing else on a pattern RegExp reads.
		if ((e as NoType).many) tooMany.add(pattern);
		return undefined;
	}
}

/** The patterns whose templates make more strings than kanagata writes (`MAX_VALUES`). */
const tooMany = new Set<string>();

/** Whether a pattern is no type because its templates would make more than `MAX_VALUES` strings. */
export function tooManyStrings(pattern: string): boolean {
	templatesOf(pattern);
	return tooMany.has(pattern);
}

/** Whether template `outer` admits every string template `inner` does. */
export function includes(outer: Template, inner: Template): boolean {
	return contains(outer.seq, inner.seq, 0, 0);
}

/** Whether a template admits a string. */
export function admits(t: Template, key: string): boolean {
	return inTemplate(t.seq, key);
}

/** How many strings a template's sets make, any text aside: the index signatures it keys. */
export const keyCount = (t: { readonly seq: Seq }): number => count(t.seq);

/** The strings of a template without any text; undefined for one with it. */
export function strings(t: Template): string[] | undefined {
	if (t.seq.some((s) => "any" in s)) return undefined;
	return t.seq.reduce(
		(out, s) =>
			out.flatMap((p) => (s as { set: string[] }).set.map((c) => p + c)),
		[""],
	);
}

/** The most steps `common` takes before it gives up: alignments grow with any text. */
const MAX_STEPS = 10_000;

/**
 * The strings both templates admit, as templates: one for each way their segments line
 * up, any text in either taking any number of the other's segments, and a set meeting a
 * set in the characters both have.
 */
function common(
	a: Seq,
	b: Seq,
	i: number,
	j: number,
	steps: { n: number },
): Seq[] {
	if (++steps.n > MAX_STEPS) throw new NoType();
	const x = a[i];
	const y = b[j];
	if (x === undefined && y === undefined) return [[]];
	const out: Seq[] = [];
	const after = (s: Segment, rest: Seq[]) => {
		for (const r of rest) out.push([s, ...r]);
	};
	const anyX = x !== undefined && "any" in x;
	// Any text in both takes text together, until one of them ends.
	if (anyX && y !== undefined && "any" in y)
		after(ANY, [
			...common(a, b, i + 1, j, steps),
			...common(a, b, i, j + 1, steps),
		]);
	else if (anyX) {
		out.push(...common(a, b, i + 1, j, steps));
		if (y !== undefined) after(y, common(a, b, i, j + 1, steps));
	} else if (y !== undefined && "any" in y) {
		out.push(...common(a, b, i, j + 1, steps));
		if (x !== undefined) after(x, common(a, b, i + 1, j, steps));
	} else if (x !== undefined && y !== undefined) {
		const set = new Set(y.set);
		const both = x.set.filter((c) => set.has(c));
		if (both.length > 0)
			after({ set: both }, common(a, b, i + 1, j + 1, steps));
	}
	return out;
}

/**
 * The strings both templates admit, as the fewest of these templates that say them
 * (`` `x-${string}` `` and `` `${string}-y` ``: `` `x-${string}-y` `` and `"x-y"`);
 * undefined where the ways they line up are too many to read, `"many"` where the strings
 * of fixed length are more than kanagata writes (`MAX_VALUES`).
 */
export function meet(
	a: Template,
	b: Template,
): Template[] | "many" | undefined {
	let seqs: Seq[];
	try {
		seqs = common(a.seq, b.seq, 0, 0, { n: 0 });
	} catch {
		return undefined;
	}
	if (size(seqs) > MAX_VALUES) return "many";
	// A template another one includes says no more.
	let kept: Template[] = [];
	for (const t of seqs.map(written)) {
		if (kept.some((o) => includes(o, t))) continue;
		kept = [...kept.filter((o) => !includes(t, o)), t];
	}
	return kept;
}

/**
 * The strings an ECMA-262 pattern matches (anywhere in the string, as JSON Schema reads
 * it), as template literal types; undefined where no type says exactly those, where
 * TypeScript would not build their union, or where JavaScript cannot read the pattern.
 * Each pattern is read once: a document repeats its patterns.
 */
export function patternType(pattern: string): Ty | undefined {
	if (!typed.has(pattern)) {
		const all = templatesOf(pattern);
		typed.set(
			pattern,
			all === undefined ? undefined : union(all.map((t) => t.key)),
		);
	}
	return typed.get(pattern);
}

/** What `patternType` read of each pattern. */
const typed = new Map<string, Ty | undefined>();

/**
 * The type of the strings a value's pattern admits: its templates where they say exactly
 * those (`patternType`), else templates of those and more (`wideLang`): `^refs/(heads|tags)/.+$`
 * is `` `refs/${"heads" | "tags"}/${string}` ``. undefined where no template says them
 * and more either (a lookaround), or JavaScript cannot read the pattern. Only where more
 * strings may pass: a value's pattern, the keys `propertyNames` admits; not the keys a
 * `patternProperties` pattern gives its type to.
 */
export function valueType(pattern: string): Ty | undefined {
	const exact = patternType(pattern);
	if (exact !== undefined || regex(pattern) === null) return exact;
	if (!wide.has(pattern)) {
		let t: Ty | undefined;
		try {
			const [seqs, cutForSize] = wideLang(
				new Parser(pattern).alternatives(true),
			);
			t = union(seqs.map((s) => written(s).key));
			if (cutForSize) cut.add(pattern);
		} catch {
			// NoType from the parser: what no template says, so `t` stays undefined.
		}
		wide.set(pattern, t);
	}
	return wide.get(pattern);
}

/** What `valueType` read of each pattern no template says exactly. */
const wide = new Map<string, Ty | undefined>();

/** The patterns whose templates `valueType` has any text in for their size (see `wideLang`). */
const cut = new Set<string>();

/**
 * Whether a value's pattern is typed wider for its size: its templates would make more
 * than `MAX_VALUES` strings (`tooManyStrings`), or its wider ones have any text for them.
 */
export function wideForSize(pattern: string): boolean {
	valueType(pattern);
	return tooManyStrings(pattern) || cut.has(pattern);
}
