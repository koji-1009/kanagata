// Machines over characters, built from what `Parser` reads: whether a pattern matches
// every string of a template.

import { type Chars, charsOf, has } from "./chars.ts";
import { ANY_TEXT, NoType, Parser, type Re, regex } from "./regex.ts";
import type { Template } from "./template.ts";

/** The most states a machine has before a reading gives up. */
const MAX_STATES = 5_000;

/** A nondeterministic machine over characters: each state's moves, and its free moves. */
class Machine {
	readonly moves: { chars: Chars; to: number }[][] = [];
	readonly free: number[][] = [];

	state(): number {
		if (this.moves.length >= MAX_STATES) throw new NoType();
		this.moves.push([]);
		this.free.push([]);
		return this.moves.length - 1;
	}

	/** The states of an expression's strings, from `from` to the returned one. */
	build(re: Re, from: number): number {
		if ("chars" in re) {
			const to = this.state();
			(this.moves[from] as { chars: Chars; to: number }[]).push({
				chars: re.chars,
				to,
			});
			return to;
		}
		if ("seq" in re) return re.seq.reduce((at, r) => this.build(r, at), from);
		if ("alt" in re) {
			const to = this.state();
			for (const r of re.alt) {
				const start = this.state();
				(this.free[from] as number[]).push(start);
				(this.free[this.build(r, start)] as number[]).push(to);
			}
			return to;
		}
		let at = from;
		for (let k = 0; k < re.min; k++) at = this.build(re.rep, at);
		if (re.max === Infinity) {
			const start = this.state();
			(this.free[at] as number[]).push(start);
			(this.free[this.build(re.rep, start)] as number[]).push(start);
			return start;
		}
		const to = this.state();
		for (let k = re.min; k < re.max; k++) {
			(this.free[at] as number[]).push(to);
			at = this.build(re.rep, at);
		}
		(this.free[at] as number[]).push(to);
		return to;
	}

	/** The states reachable from `states` by free moves. */
	closure(states: number[]): number[] {
		const seen = new Set(states);
		const todo = [...states];
		for (let s = todo.pop(); s !== undefined; s = todo.pop())
			for (const t of this.free[s] as number[])
				if (!seen.has(t)) {
					seen.add(t);
					todo.push(t);
				}
		return [...seen].sort((x, y) => x - y);
	}

	step(states: number[], c: number): number[] {
		const to = states.flatMap((s) =>
			(this.moves[s] as { chars: Chars; to: number }[]).flatMap((m) =>
				has(m.chars, c) ? [m.to] : [],
			),
		);
		return this.closure(to);
	}
}

/** A pattern's machine, from its start to its accepting state. */
interface Read {
	m: Machine;
	start: number;
	accept: number;
}

/** Machines built once each; null for a pattern no machine says, or JavaScript cannot read. */
const machines = new Map<string, Read | null>();

function machine(pattern: string): Read | null {
	let read = machines.get(pattern);
	if (read === undefined) {
		read = null;
		if (regex(pattern) !== null)
			try {
				const m = new Machine();
				const start = m.state();
				const accept = m.build(new Parser(pattern).alternatives(true), start);
				read = { m, start, accept };
			} catch {
				// `NoType`, or more states than read.
			}
		machines.set(pattern, read);
	}
	return read;
}

/** The most pairs of states `matchesAll` visits before it gives up. */
const MAX_PAIRS = 10_000;

/**
 * Whether a pattern that is a regular expression (anywhere in the string, as JSON Schema
 * reads it) matches all strings of a template, read by running both machines side by side
 * until a string of the template it does not match; false for any other pattern, or one
 * too large to read.
 */
export function matchesAll(pattern: string, t: Template): boolean {
	const read = machine(pattern);
	if (read === null) return false;
	const { m, start, accept } = read;
	const tm = new Machine();
	const tStart = tm.state();
	const tAccept = tm.build(
		{
			seq: t.seq.map((s) =>
				"any" in s ? ANY_TEXT : { chars: charsOf(s.set), text: s.set },
			),
		},
		tStart,
	);
	// The characters no move tells apart are one: each range between the bounds of any move.
	const bounds = new Set([0]);
	for (const moves of [...m.moves, ...tm.moves])
		for (const { chars } of moves)
			for (const [from, to] of chars) {
				bounds.add(from);
				bounds.add(to + 1);
			}
	const letters = [...bounds];
	const seen = new Set<string>();
	const todo: [number[], number[]][] = [
		[tm.closure([tStart]), m.closure([start])],
	];
	for (let pair = todo.pop(); pair !== undefined; pair = todo.pop()) {
		const [ts, ps] = pair;
		const id = `${ts}|${ps}`;
		if (seen.has(id)) continue;
		if (seen.size >= MAX_PAIRS) return false;
		seen.add(id);
		// A string of the template the pattern does not match.
		if (ts.includes(tAccept) && !ps.includes(accept)) return false;
		for (const c of letters) {
			const next = tm.step(ts, c);
			if (next.length > 0) todo.push([next, m.step(ps, c)]);
		}
	}
	return true;
}
