// The strings a pattern read (`Re`, from regex.ts) matches, as sequences of segments: exactly,
// where templates say exactly those (`lang`), or with more (`wideLang`).

import { ANY, MAX_VALUES, type Segment } from "../ty/ty.ts";
import { NoType, type Re } from "./regex.ts";

/** A template: its segments, one after the other. */
export type Seq = Segment[];

/** Strings: the union of some templates. */
export type Lang = Seq[];

/** How many strings of fixed length a template's sets make, any text aside. */
export function seqCount(seq: Seq): number {
	let n = 1;
	for (const s of seq) if ("set" in s) n *= s.set.length;
	return n;
}

/** How many strings of fixed length some templates' sets make. */
export function size(lang: Lang): number {
	let n = 0;
	for (const seq of lang) n += seqCount(seq);
	return n;
}

/** Strings no more than kanagata writes a union of. */
function bounded(lang: Lang): Lang {
	if (size(lang) > MAX_VALUES) throw new NoType(true);
	return lang;
}

/** Every string of `a` followed by every string of `b`, counted before they are written out. */
function concat(a: Lang, b: Lang): Lang {
	if (size(a) * size(b) > MAX_VALUES) throw new NoType(true);
	return a.flatMap((x) => b.map((y) => [...x, ...y]));
}

const EMPTY: Lang = [[]];

/**
 * The strings an expression matches, as templates: what `Parser` read, where templates
 * say exactly those strings; `NoType` where they do not.
 */
export function lang(re: Re): Lang {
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
 * word boundaries) is still `NoType`. With them, whether a part is any text for its
 * strings, past those kanagata writes.
 */
export function wideLang(re: Re): [Lang, boolean] {
	const cut = { past: false };
	return [wide(re, cut), cut.past];
}

function wide(re: Re, cut: { past: boolean }): Lang {
	if ("chars" in re) {
		if (Array.isArray(re.text)) return [[{ set: re.text }]];
		// Characters past those kanagata writes are any text for their size.
		if (re.many) cut.past = true;
		return [[ANY]];
	}
	const many = (f: () => Lang, past = (): Lang => [[ANY]]): Lang => {
		try {
			return f();
		} catch {
			// Only `bounded` and `concat` throw here: past the strings kanagata writes.
			cut.past = true;
			return past();
		}
	};
	// In a sequence, a part past them is any text after the parts before it.
	if ("seq" in re)
		return re.seq.reduce((l, r) => {
			const next = wide(r, cut);
			return many(
				() => concat(l, next),
				() => concat(l, [[ANY]]),
			);
		}, EMPTY);
	if ("alt" in re)
		return many(() => bounded(re.alt.flatMap((r) => wide(r, cut))));
	const atom = wide(re.rep, cut);
	// Any text a number of times is any text, so `.{1,2048}` is one template, not 2048.
	const any = (seq: Lang[number]) =>
		seq.length > 0 && seq.every((s) => s === ANY);
	if (re.max > 0 && atom.every(any)) return [[ANY]];
	if (re.max === Infinity)
		return many(() => concat(repeated(atom, re.min, re.min), [[ANY]]));
	return many(() => repeated(atom, re.min, re.max));
}
