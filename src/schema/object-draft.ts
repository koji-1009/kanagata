// An object type being built: its properties so far, which the steps of `object` add to
// and narrow, and what the keys without a property schema are.

import type { JsonObject } from "../input/json.ts";
import { strings, type Template } from "../pattern/template.ts";
import { inter } from "../ty/algebra.ts";
import { type Prop, type Ty, UNKNOWN } from "../ty/ty.ts";
import type { Ctx } from "./ctx.ts";
import { matches } from "./number.ts";

/** A property being built, which `object` narrows before the type is made. */
export type PropDraft = { -readonly [K in keyof Prop]: Prop[K] };

/** A pattern whose keys template literal types say, by one of its templates (`all`). */
export interface KeyedPattern {
	readonly pattern: string;
	readonly all: readonly Template[];
	readonly t: Template;
	readonly ty: Ty;
}

/**
 * An object type being built (see `object`): its properties so far, which its steps add to
 * and narrow, and what the keys without a property schema are.
 */
export interface Draft {
	readonly cx: Ctx;
	readonly v: JsonObject;
	/** The keys left out of this view (`leftOutGroup`). */
	readonly left: ReadonlySet<string>;
	readonly props: PropDraft[];
	/** The type of the other keys: `additionalProperties`, or the patterns' every key matches. */
	additional: Ty | undefined;
	/** Each `patternProperties` pattern, with its type. */
	readonly patterns: readonly (readonly [string, Ty])[];
	/**
	 * Keys no value is admitted for: absent, which an open object says; a closed one has no
	 * such key anyway (see `kept`).
	 */
	readonly absent: Set<string>;
	/** The patterns whose keys template literal types say, by template (see `sortPatterns`). */
	readonly keyed: KeyedPattern[];
	/** The patterns no template says. */
	readonly unwritten: { readonly pattern: string; readonly ty: Ty }[];
	/** The types of the patterns every key matches. */
	readonly everyKey: Ty[];
	/** The type of each of `keyed`'s index signatures (see `sortPatterns`). */
	exact: Ty[];
	/** Where the schema is, for notes. */
	readonly at: string;
}

/** Whether the object has a property at this key already, or leaves the key out of this view. */
export function taken(d: Draft, key: string): boolean {
	return d.left.has(key) || d.props.some((p) => p.key === key);
}

/**
 * The value of a key without a property schema: what the patterns it matches admit, or
 * else additionalProperties; any value without either.
 */
export function keyValue(d: Draft, name: string): Ty {
	const matched = d.patterns
		.filter(([p]) => matches(p, name))
		.map(([, t]) => t);
	return matched.length > 0 ? inter(matched) : (d.additional ?? UNKNOWN);
}

/**
 * Adds an optional property a pattern or `propertyNames` names, where the object has none
 * at its key; a key no value is admitted for is absent (see `Draft.absent`).
 */
export function named(d: Draft, name: string, ty: Ty): void {
	if (taken(d, name)) return;
	if (ty.kind === "never") d.absent.add(name);
	d.props.push({ key: name, ty, optional: true });
}

/**
 * Names the keys of a template without any text that `admits` admits (the lengths beside
 * a pattern, which the template does not carry, for `propertyNames`), each with the type
 * of every pattern that matches it: TypeScript keys no index signature by them.
 */
export function nameAll(
	d: Draft,
	t: Template,
	admits: (key: string) => boolean,
): void {
	for (const key of strings(t) as string[])
		if (admits(key)) named(d, key, keyValue(d, key));
}

/** The properties but the keys no value is admitted for (see `Draft.absent`). */
export function kept(d: Draft): PropDraft[] {
	return d.props.filter((p) => !d.absent.has(p.key));
}
