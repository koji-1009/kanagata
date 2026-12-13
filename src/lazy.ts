// Values read when first asked for, and remembered.

import type { Reader } from "./ctx.ts";

/** `f`, run when first asked, and remembered. */
export function once<T>(f: () => T): () => T {
	let done = false;
	let value: T;
	return () => {
		if (!done) {
			value = f();
			done = true;
		}
		return value;
	};
}

/** `f`, run where it is read now (see `Resolver.place`) when first asked, and remembered. */
export function later<T>(cx: Reader, f: () => T): () => T {
	const place = cx.refs.place;
	return once(() => cx.refs.inPlace(place, f));
}
