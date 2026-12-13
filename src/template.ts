// An ECMA-262 `pattern` → the strings it matches, as template literal types.
//
// A pattern says which strings match; a template literal type (`` `https://${string}` ``)
// says which strings it admits. Where a pattern's strings are exactly a template's (fixed
// text, finite sets of characters, any text), the pattern is that type; anything else
// (`.`, `+`, a negated class, lookarounds, …) is no type.

import { union } from "./algebra.ts";
import { NoType, Parser, type Re, regex } from "./regex.ts";
import {
	inTemplate,
	lit,
	MAX_VALUES,
	type Segment,
	STRING,
	type Ty,
} from "./ty.ts";

const ANY: Segment = { any: true };

/** A template: its segments, one after the other. */
type Seq = Segment[];

/** Strings: the union of some templates. */
type Lang = Seq[];

/** How many strings of fixed length a template's sets make. */
function count(seq: Seq): number {
	let n = 1;
	for (const s of seq) if ("set" in s) n *= s.set.length;
	return n;
}

function size(lang: Lang): number {
	let n = 0;
	for (const seq of lang) n += count(seq);
	return n;
}

/** Strings no more than kanagata writes a union of. */
function bounded(lang: Lang): Lang {
	if (size(lang) > MAX_VALUES) throw new NoType(true);
	return lang;
}

/** Every string of `a` followed by every string of `b`. */
function concat(a: Lang, b: Lang): Lang {
	const out: Lang = [];
	for (const x of a) for (const y of b) out.push([...x, ...y]);
	return bounded(out);
}

const EMPTY: Lang = [[]];

/**
 * The strings an expression matches, as templates: what `Parser` read, where templates
 * say exactly those strings; `NoType` where they do not.
 */
function lang(re: Re): Lang {
	if ("chars" in re) {
		// Any one character, which only `*` makes a template of, and characters none writes.
		if (!Array.isArray(re.text)) throw new NoType(re.many);
		return [[{ set: re.text }]];
	}
	if ("seq" in re) return re.seq.reduce((l, r) => concat(l, lang(r)), EMPTY);
	if ("alt" in re) return bounded(re.alt.flatMap(lang));
	// Any number of any character is any text; anything else repeated without end is no template.
	if ("chars" in re.rep && re.rep.text === "any") {
		if (re.star) return [[ANY]];
		throw new NoType();
	}
	if (re.max === Infinity) throw new NoType();
	return repeated(lang(re.rep), re.min, re.max);
}

/** From `min` to `max` strings of `atom` one after the other. */
function repeated(atom: Lang, min: number, max: number): Lang {
	let out: Lang = [];
	let power = EMPTY;
	for (let k = 0; k <= max; k++) {
		if (k >= min) out = bounded([...out, ...power]);
		if (k < max) power = concat(power, atom);
	}
	return out;
}

/**
 * Templates of the strings an expression matches and more, where templates do not say
 * exactly those: characters none writes (`.`, `[^/]`, `\D`), a repetition without end
 * (`X+` is `X` and any text) and more strings than kanagata writes are any text. Every
 * string it matches is one of them. What the parser reads no template of (lookarounds,
 * word boundaries) is still `NoType`.
 */
function wideLang(re: Re): Lang {
	if ("chars" in re) {
		if (Array.isArray(re.text)) return [[{ set: re.text }]];
		// Characters past those kanagata writes are any text for their size.
		if (re.many) cutForSize = true;
		return [[ANY]];
	}
	const many = (f: () => Lang, past = (): Lang => [[ANY]]): Lang => {
		try {
			return f();
		} catch {
			// Only `bounded` throws here: past the strings kanagata writes.
			cutForSize = true;
			return past();
		}
	};
	// In a sequence, a part past them is any text after the parts before it.
	if ("seq" in re)
		return re.seq.reduce((l, r) => {
			const next = wideLang(r);
			return many(
				() => concat(l, next),
				() => concat(l, [[ANY]]),
			);
		}, EMPTY);
	if ("alt" in re) return many(() => bounded(re.alt.flatMap(wideLang)));
	if (re.max === Infinity || ("chars" in re.rep && re.rep.text === "any"))
		return many(() =>
			concat(repeated(wideLang(re.rep), re.min, re.min), [[ANY]]),
		);
	return many(() => repeated(wideLang(re.rep), re.min, re.max));
}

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
		cutForSize = false;
		try {
			const seqs = wideLang(new Parser(pattern).alternatives(true));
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

/** Whether `wideLang` has read a part as any text for its strings, past those kanagata writes. */
let cutForSize = false;

/** The patterns whose templates `valueType` has any text in for their size (`cutForSize`). */
const cut = new Set<string>();

/**
 * Whether a value's pattern is typed wider for its size: its templates would make more
 * than `MAX_VALUES` strings (`tooManyStrings`), or its wider ones have any text for them.
 */
export function wideForSize(pattern: string): boolean {
	valueType(pattern);
	return tooManyStrings(pattern) || cut.has(pattern);
}
