# kanagata

![kanagata: types, not generated clients](docs/header.svg)

TypeScript types from an OpenAPI 3.0 / 3.1 / 3.2 document (JSON or YAML), and a typed `fetch` client for them.

- `kanagata generate` writes one `.d.ts` file.
- `createClient` from `kanagata/client` is one function over `fetch`, with no imports: the path, query, header and cookie parameters and the body are checked against the operation, and the result is a union per status code.

## Quick start

```sh
pnpm add -D kanagata
pnpm kanagata generate openapi.yaml -o src/api/schema.d.ts
```

```ts
import { createClient } from "kanagata/client";
import type { paths, User } from "./api/schema";

const api = createClient<paths>({ baseUrl: "https://api.example.com" });

const res = await api.get("/users/{id}", { path: { id: 1 } });
if (res.status === 200) {
	const user: User = res.data;
} else if (res.status === 404) {
	res.data.message; // typed as the 404 body
} else {
	res.data; // unknown: a status the document does not list (a gateway's 502)
}
```

Run `generate` again after upgrading kanagata: the types and the client come from the same version.

## Types, not generated clients

kanagata generates no code per operation. It translates the OpenAPI schema into accurate TypeScript types, then lets TypeScript do the rest. Rather than generating a collection of abstractions, it provides the foundation for building a type-safe API environment:

- Each call is checked against its operation, and the editor autocompletes its path, parameters and request body.
- Responses form a discriminated union, so checking `status` narrows `data` to the corresponding response type.
- When the document changes, regenerate types: TypeScript flags affected calls that no longer match the updated contract, and `--check` fails CI if generated files are stale.
- Your own wrappers, query functions, hooks and validators are typed by the same `paths` and `operations` ([Wrapping a call](docs/client.md#wrapping-a-call)), without generating parallel runtime implementations.

## Install

- The CLI needs Node 24 or later (`engines`). Its one dependency is [`yaml`](https://github.com/eemeli/yaml), which has none.
- The client needs only the Fetch API (with `URL`, `FormData`, `Blob`, `File`, `ReadableStream`) and ES2022.
- The package is ES modules only.
- A dev dependency is enough when the app is bundled. Put kanagata in `dependencies` when `kanagata/client` is loaded from `node_modules` at run time: a Node server installed without dev dependencies, or a library you publish. A library that publishes the generated types pins the version that generated them (`"kanagata": "1.2.3"`, not `^1.2.3`), so that its users' kanagata, which may be another version, does not read them.

## CLI

```sh
kanagata generate openapi.yaml -o src/api/schema.d.ts          # write a file
kanagata generate openapi.json -o src/api/schema.d.ts --check  # CI: exit 1 if the file is stale
kanagata generate - < openapi.yaml > src/api/schema.d.ts       # stdin to stdout
kanagata init -o src/api/client.ts                             # copy the client into your project
```

`--loose-nullable` reads 3.0 `nullable: true` as "this schema or null", and `--binary-format` reads 3.1 and 3.2 `format: binary` as bytes (see [Generated types](#generated-types)). The file's first line names the kanagata version that wrote it (`--omit-version` leaves it out): after upgrading, a regenerated file that differs only in that line has the same types. Every option, the exit codes and messages, and `generate` as a library: [docs/cli.md](docs/cli.md).

## Client

```ts
const api = createClient<paths>({
	baseUrl: "https://api.example.com",
	fetch: (request) => {
		request.headers.set("authorization", `Bearer ${token}`); // keeps the other headers
		return fetch(request);
	},
});

await api.put("/files/{name}", {
	path: { name: "a.png" },
	body: file,
	contentType: "image/png",
});

const events = await api.get("/events", { parseAs: "stream" }); // events.data: ReadableStream | null
```

- `api.get`, `api.post`, … take the path template and the operation's parameters and body; a method of `additionalOperations` (3.2) goes through `api.request("COPY", …)`.
- Parameters and form fields are serialized by OpenAPI's defaults. Where an operation declares another `style`, `explode` or `allowReserved`, or a form field another content type, the call names it, as the types require (`style: { query: "deepObject" }`, `style: { body: { sdp: "application/sdp" } }`), and the client serializes each one so.
- The result is `{ status, data, response }`, a union over the statuses fetch returns: each one the operation documents, the others of a range (`4XX`) or `default`, and without `default`, the undocumented ones, whose `data` is `unknown`. Comparing `status` narrows `data` to that status's body; `StatusResult` and `NotStatusResult` name what each side of the comparison leaves. HTTP error statuses never throw.
- `kanagata init` copies the client's source into your project to edit as you like.

Config, call options, results, typing a wrapper, how requests are built, and errors: [docs/client.md](docs/client.md).

## Generated types

- Every schema in `components.schemas` is a named type; operations are `paths[path][method]`, `webhooks[name][method]`, an operation's `callbacks[name][expression][method]` and `operations[operationId]`.
- Types follow what the schema accepts, not another generator's output. Equal tuple items and integers in a row are written with the helper types `repeated` and `integers` where that is shorter, the same types; the file declares the ones it uses.
- Past the parts TypeScript checks quickly (a tuple of 9999 items, a union of 10,000 values, 1000 combinations in an intersection; `maxItems: 100000`, a pattern of 100,000 strings), a type is written wider, admitting every value the schema does, with an `info` note on stderr ([docs/types.md](docs/types.md#size)).
- A schema with a `readOnly` / `writeOnly` property gets a second type for what is sent to the API (a path's request, a webhook's responses), `UserInput`.
- In 3.0, `nullable: true` adds `null` to the `type` next to it, as OpenAPI 3.0.3 and 3.0.4 say, so it takes no effect without `type`, next to `$ref`, or past an `enum` without `null`. Many documents mean "this schema or null" instead; `--loose-nullable` reads them that way.
- In 3.1 and 3.2, bytes are `contentMediaType` / `contentEncoding`, and `format: binary` is a `string`, as OpenAPI 3.1 says; many 3.1 documents still mean bytes by it, and `--binary-format` reads them that way.
- A sequential media type (`application/jsonl`, `text/event-stream`, `multipart/mixed`) is the array of its values, which the client reads and sends.
- An operation's `style` holds the serialization its parameters and form fields declare where it differs from OpenAPI's defaults (a style, a form field's content type): the client has no document at run time, so a call names it.

Every rule, with `$ref` resolution and media types: [docs/types.md](docs/types.md).

## Not supported

- Runtime validation (use `onData`), middleware (wrap `config.fetch`), per-operation functions, framework bindings, mocks.
- Serializing a parameter by its `content` media type: such a parameter (other than `application/x-www-form-urlencoded`) is typed `string`, and the call passes the serialized text.
- An Encoding Object's `headers`, and its own `encoding`, `prefixEncoding` and `itemEncoding` (3.2) for the parts inside a part: a part is sent with its `Content-Type` only.
- A form field's default content type that its value does not show: `application/octet-stream` for a field without `type` (3.1, 3.2) or a string with `contentEncoding` (3.0: `format: byte`), with `Content-Transfer-Encoding` in multipart; such a field is sent by its value ([docs/client.md](docs/client.md#details)).
- An operation's `security` (and the document's `securitySchemes`) and a response's `links`, which are not read: set credentials in `headers` or `config.fetch`.
- Fetching `$ref`s over the network; finding another file by its `$self` (3.2), since files are read by where they are; Swagger 2.0.
- Pathological inputs: looping `$ref`s outside schemas (a parameter that is a `$ref` to itself), nesting thousands of levels deep, or exponential expansion may crash (exit code 3) or not finish. A schema that reaches itself without an object, array or tuple in between (`A: { $ref: A }`) is an error ([docs/types.md](docs/types.md#ref)).

## Development

```sh
pnpm install
pnpm test
```

[AGENTS.md](AGENTS.md) covers the layout, commands and how to make changes.

## License

[MIT](LICENSE)
