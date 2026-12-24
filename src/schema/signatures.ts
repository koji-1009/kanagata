// Index signatures: `patternProperties` patterns sorted by what says their keys, and the
// signatures by templates, each of a type that admits the properties it applies to.

import { child } from "../input/json.ts";
import { seqCount } from "../pattern/lang.ts";
import { matchesAll } from "../pattern/machine.ts";
import {
	admits,
	includes,
	patternType,
	strings,
	type Template,
	templates,
	tooManyStrings,
} from "../pattern/template.ts";
import { admitting, inter } from "../ty/algebra.ts";
import {
	type Keyed,
	MAX_KEYS,
	MAX_VALUES,
	manyNote,
	type Segment,
	type Ty,
} from "../ty/ty.ts";
import { type Draft, nameAll } from "./object-draft.ts";

/** The note for keys of more strings than kanagata writes a union of. */
const MANY_KEYS = manyNote(MAX_VALUES, "keys", "typed by any string");

/** The note for index signatures by more keys than kanagata keys an object type by. */
export const MANY_KEYED = manyNote(
	MAX_KEYS,
	"keys of index signatures",
	"typed by any string",
);

/**
 * Sorts the patterns by what says their keys. Keys a pattern matches have its type whatever
 * additionalProperties says. A pattern whose keys template literal types say keys index
 * signatures by them (`keyed`), and a key a template without any text names is a property;
 * a pattern every key matches leaves additionalProperties no key: its type is every other
 * key's; another pattern's type joins the index signature by any string (`unwritten`). A
 * key has the type of every signature that applies to it, as TypeScript reads them, and a
 * narrower one's type is within a wider one's, as TypeScript requires (`exact`).
 */
export function sortPatterns(d: Draft): void {
	const keying = d.patterns.map(([pattern]) => {
		const keys = patternType(pattern);
		return keys === undefined || keys.kind === "string"
			? []
			: templates(pattern).filter((t) => strings(t) === undefined);
	});
	// Past the keys kanagata keys an object type by, no template says them.
	const over = keyTotal(keying.flat().map((t) => t.key)) > MAX_KEYS;
	if (over) d.cx.diags.info(child(d.at, "patternProperties"), MANY_KEYED);
	for (const [i, [pattern, ty]] of d.patterns.entries()) {
		const keys = patternType(pattern);
		if (tooManyStrings(pattern))
			d.cx.diags.info(
				child(child(d.at, "patternProperties"), pattern),
				MANY_KEYS,
			);
		if (keys === undefined || (over && (keying[i] as Template[]).length > 0))
			d.unwritten.push({ pattern, ty });
		else if (keys.kind === "string") d.everyKey.push(ty);
		else {
			const all = templates(pattern);
			for (const t of all)
				if (strings(t) !== undefined) nameAll(d, t, () => true);
				else d.keyed.push({ pattern, all, t, ty });
		}
	}
	if (d.everyKey.length > 0) d.additional = inter(d.everyKey);
	d.exact = d.keyed.map((k) => inter(types(d, k.t)));
}

/**
 * The types of every pattern that matches all keys of a template: those of a template that
 * includes it, those of a pattern no template says where its machine says so (see
 * `matchesAll`), and those of a pattern of every key.
 */
export function types(d: Draft, t: Template): Ty[] {
	return [
		...d.keyed
			.filter((k) => k.all.some((o) => includes(o, t)))
			.map((k) => k.ty),
		...d.unwritten.filter((u) => matchesAll(u.pattern, t)).map((u) => u.ty),
		...d.everyKey,
	];
}

const textOf = (key: Ty) => (key as { text: string }).text;

/** The keys template literal types make, each type once (see `MAX_KEYS`). */
export function keyTotal(keys: readonly Ty[]): number {
	const each = new Map(keys.map((k) => [textOf(k), k]));
	let n = 0;
	for (const k of each.values()) n += seqCount((k as { seq: Segment[] }).seq);
	return n;
}

/**
 * Adds an index signature where none is by its key: patterns of the same template are one
 * index signature of both types, which `types` gives each of them.
 */
export function signature(out: Keyed[], key: Ty, ty: Ty): void {
	if (!out.some((s) => textOf(s.key) === textOf(key))) out.push({ key, ty });
}

/**
 * What an index signature's type admits besides what the schema says of its keys: these other
 * keys it applies to, as TypeScript requires. None yet in a multipart form, whose keys may be
 * files: `withFiles` reads what the schema says of each key, and then adds them.
 */
export const besides = <T>(d: Draft, keys: readonly T[]): readonly T[] =>
	d.cx.here === "parts" ? [] : keys;

/** An index signature's type, which admits each property it applies to (`admitting`, `besides`). */
export const signatureType = (
	d: Draft,
	ty: Ty,
	applies: (key: string) => boolean,
): Ty =>
	admitting(
		ty,
		besides(
			d,
			d.props.filter((p) => applies(p.key)),
		),
	);

/**
 * The properties a template's index signature applies to: those whose key it admits.
 * Outside `object`, which would make the closure on every call.
 */
export const within = (t: Template) => (key: string) => admits(t, key);
