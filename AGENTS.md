# AGENTS.md

How to change kanagata without breaking README.md and `docs/`, which are the user-facing contract.

## Scope

kanagata makes two things from an OpenAPI 3.0 / 3.1 / 3.2 document, and only these:

- `kanagata generate`: one `.d.ts` of TypeScript types.
- `kanagata/client` (`src/client.ts`, through `src/client-entry.ts`): one function over `fetch`, typed by those types; `kanagata init` copies it into a project.

Do not add what README lists under "Not supported"; point to it when asked.
The only runtime dependency is `yaml`, used only by the CLI. `src/client.ts` imports nothing, so an app bundles only the client (Biome rejects an import there: `biome.json`).
The exports of `src/index.ts` and `src/client-entry.ts` (`kanagata/client`) are public API under semver; `src/client.ts` also exports, marked `@internal`, what the generator shares with it.

## Layout

- `src/` is the whole library, compiled one to one into `dist/` by `tsconfig.build.json`; every `bin` and `exports` entry is a file there. The package ships `dist/` and `src/client.ts` (for `init`).
- `src/` is in layers, a directory each, and a module imports only from its own layer and those it lists (Biome rejects any other import: `biome.json`):

| Directory      | What it holds                                                                                       | Imports from                            |
| -------------- | --------------------------------------------------------------------------------------------------- | --------------------------------------- |
| `src/input/`   | the documents read: JSON, YAML, URIs, `$id`s and `$ref` targets, components, the keywords, errors   | nothing else                            |
| `src/ty/`      | the type IR, `union` and `inter`, the components once converted                                     | input                                   |
| `src/pattern/` | `pattern` read, and the template literal types it says                                              | input, ty                               |
| `src/emit/`    | printing TypeScript                                                                                 | input, ty, pattern                      |
| `src/schema/`  | JSON Schema → `Ty`, through `Ctx`                                                                   | input, ty, pattern, `client.ts`         |
| `src/openapi/` | paths, operations and media types → `Ty`                                                            | input, ty, pattern, schema, `client.ts` |
| `src/`         | the entry points (`index.ts`, `cli.ts`, `bin.ts`, `client-entry.ts`), `node-io.ts`, and `client.ts` | any (`client.ts`: nothing)              |
- `tests/`, `scripts/` and `docs/` are never published; README links to `docs/`, which npm resolves to the repository.
- `dist/` and `.real-specs/` are generated and ignored by git.

| Config                             | Checks                                                                                                           |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `tsconfig.json`                    | `src/` and tests as Node runs them; needs no build, so `pnpm test` works on a clean clone                        |
| `tsconfig.build.json`              | compiles `src/` into `dist/`                                                                                     |
| `tests/ts/tsconfig.json`           | the client and expected declarations, as a strict browser library, with and without `exactOptionalPropertyTypes` |
| `scripts/real-specs.tsconfig.json` | the `test:real` output, and a call through the built `kanagata/client`                                           |
| `vitest.config.ts`                 | the tests, at 100% coverage of `src/` (lines, functions, and both sides of every branch)                         |

## Commands

```sh
pnpm install    # Node from .node-version (26; engines and CI also cover 24); pnpm from packageManager
pnpm test       # typecheck, Biome, tests at 100% coverage, client type tests
pnpm format     # Biome format and safe fixes
pnpm test:real  # GitHub, Stripe, OpenAI, Discord, Petstore at pinned commits: generate (JSON = YAML), tsc, built client
pnpm build      # dist/
```

`pnpm test` must pass before a change is done. When the generator changes, also run `pnpm test:real` and `diff -r` `.real-specs/out` against a copy from before: GitHub, Stripe, OpenAI and Discord output stays byte-identical unless the change means to alter it.

## Map

| Path                                         | Role                                                                                                                                                                                            |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/index.ts`                               | `generate`: parse, convert both views, name, render                                                                                                                                             |
| `src/cli.ts`, `src/node-io.ts`, `src/bin.ts` | CLI over an injected `Io`; the real `Io`; exit codes                                                                                                                                            |
| `src/client.ts`                              | the runtime client; the generator imports its media type rules and `METHODS` so types and runtime agree                                                                                         |
| `src/client-entry.ts`                        | `kanagata/client`: the client's exports but the internal ones                                                                                                                                   |
| `src/input/json.ts`                          | JSON parser keeping key order and number notation, rejecting repeated keys; JSON Pointer helpers                                                                                                |
| `src/input/yaml.ts`                          | YAML 1.2 → the same values (via `yaml`)                                                                                                                                                         |
| `src/input/error.ts`                         | `GenerateError`, the one error generation throws: its `kind` (`json`, `yaml`, `input`) and located message                                                                                      |
| `src/input/diag.ts`                          | `DiagError`; `Diagnostics`: the warnings and notes a conversion raises                                                                                                                          |
| `src/input/version.ts`                       | `Version`: what the OpenAPI version says a schema is                                                                                                                                            |
| `src/input/vocab.ts`                         | the schema keywords kanagata reads, each classified once; the lists readers ask for derive from it                                                                                              |
| `src/input/schema-object.ts`                 | `SchemaObjects`: Schema Objects as the version defines them (3.0 without the keywords it does not define)                                                                                       |
| `src/input/uri.ts`                           | URI references: whether a string is one, percent-encoding, a document's base URI (`$self`)                                                                                                      |
| `src/input/ids.ts`                           | the schema resources (`$id`) and anchors of a document, by absolute URI                                                                                                                         |
| `src/input/documents.ts`                     | `Documents`: the documents read, their `$id`s and anchors; what a `$ref` reaches from a base URI                                                                                                |
| `src/input/resolver.ts`                      | `Resolver`: base URI and dynamic scope; `$ref` / `$dynamicRef` look-through from there                                                                                                          |
| `src/input/components.ts`                    | `Components`: component keys, aliases (a component that is only a `$ref`), schemas hoisted from other files; the schema a key names                                                             |
| `src/ty/ty.ts`                               | the type IR: its forms, the kinds of value (`ValueKind`), the types every stage builds, size limits, what a type's structure says                                                               |
| `src/ty/algebra.ts`                          | `union` and `inter`, normalized: an intersection's sets of values narrowed by kinds, its unions by the other members' kinds                                                                     |
| `src/ty/distinct.ts`                         | the distinct members of a union or intersection: types TypeScript reads as one are one                                                                                                          |
| `src/ty/value-kinds.ts`                      | the kinds of JSON value a type admits                                                                                                                                                           |
| `src/ty/literal.ts`                          | JSON values as types: a value's exact type, keys equal for equal values                                                                                                                         |
| `src/ty/ref-kinds.ts`                        | references with the kinds of their components, and the intersections around them built again                                                                                                    |
| `src/ty/converted.ts`                        | the components once converted: cycles TypeScript rejects, references' kinds, keys a JSON object must have (`presentKeys`), views that differ                                                    |
| `src/pattern/regex.ts`                       | `pattern` read: its characters, sequences, alternatives and repetitions; patterns compiled once                                                                                                 |
| `src/pattern/chars.ts`                       | sets of characters as a pattern reads them: ranges, class escapes, `.`                                                                                                                          |
| `src/pattern/lang.ts`                        | the strings a pattern read matches, as sequences of segments: exactly, or with more                                                                                                             |
| `src/pattern/template.ts`                    | `pattern` → template literal types, where they say its strings exactly; template intersections                                                                                                  |
| `src/pattern/machine.ts`                     | machines over characters: whether a pattern matches every string of a template                                                                                                                  |
| `src/emit/emit.ts`, `src/emit/ident.ts`      | printing TypeScript; names and quoting                                                                                                                                                          |
| `src/emit/spell.ts`                          | short spellings the printer writes: integer ranges, rows of equal items, lengths; the helper types                                                                                              |
| `src/emit/eager.ts`                          | what TypeScript resolves as it resolves a declared type: references outside object types, the types they reach                                                                                  |
| `src/emit/files.ts`                          | text that meets a file where TypeScript reads `string & Blob`, a type no value is of: there the text admits the file; then a form's index signatures the keys they apply to                     |
| `src/schema/ctx.ts`                          | `Ctx`: the parts below, options, conversion state (view, position), the schemas in a schema converted (`schema`, `membersIn`, given schema.ts's `schema`); `Reader`: Ctx less state and `diags` |
| `src/schema/schema.ts`                       | JSON Schema → `Ty`: the entry point; the modules below convert the schemas in a schema through `Ctx`, and none imports it                                                                       |
| `src/schema/parts.ts`                        | the parts of a schema, one for each group of keywords, intersected                                                                                                                              |
| `src/schema/own.ts`                          | the type a schema's own type keywords give: `type`, or the kinds its other keywords are of                                                                                                      |
| `src/schema/reference.ts`                    | `$ref` / `$dynamicRef` → `Ty`: a named type, or the target written out                                                                                                                          |
| `src/schema/unconverted.ts`                  | the `$ref`s of schemas read but not converted, resolved                                                                                                                                         |
| `src/schema/lazy.ts`                         | values read when first asked for (`once`), and where they are read now (`later`)                                                                                                                |
| `src/schema/array.ts`                        | array types: items, counts, `contains`; the arrays of components where arrays meet                                                                                                              |
| `src/schema/rejected.ts`                     | the literals a schema's keywords reject and its `not: { enum }` leaves out, taken out of its type                                                                                               |
| `src/schema/binary.ts`                       | where a schema says bytes: a binary string as a body or a part                                                                                                                                  |
| `src/schema/jsdoc.ts`                        | JSDoc text from `description` and `deprecated`; properties with their JSDoc                                                                                                                     |
| `src/schema/kinds.ts`                        | which kinds of value a schema is, the values of a kind its keywords say                                                                                                                         |
| `src/schema/said.ts`                         | whether a schema says something of each value it admits, by its keywords or those of the schemas that apply with it                                                                             |
| `src/schema/passing.ts`                      | how values of other kinds pass a member that constrains some kinds only                                                                                                                         |
| `src/schema/object.ts`                       | object types: properties, index signatures, the object keyed by `propertyNames`                                                                                                                 |
| `src/schema/object-draft.ts`                 | `Draft`: an object type being built, its properties so far, the value of a key without a property schema                                                                                        |
| `src/schema/signatures.ts`                   | index signatures: `patternProperties` patterns sorted by what says their keys, the type of each signature                                                                                       |
| `src/schema/keyed-object.ts`                 | the object type `propertyNames` keys by the strings it admits                                                                                                                                   |
| `src/schema/counted.ts`                      | `minProperties` / `maxProperties`: the properties of a closed object counted                                                                                                                    |
| `src/schema/property-names.ts`               | `propertyNames`: the keys it admits, as a type of keys; what else it says that TypeScript can                                                                                                   |
| `src/schema/key-types.ts`                    | types of keys: their members, the keys they name, whether a key is admitted; the keys a `propertyNames` leaves out                                                                              |
| `src/schema/keys.ts`                         | the keys schemas name, require or close; the keys a view leaves out (readOnly / writeOnly)                                                                                                      |
| `src/schema/not.ts`                          | `not` and `if`: the values a schema leaves out, where TypeScript can say them                                                                                                                   |
| `src/schema/accepts.ts`                      | whether a schema admits a JSON value, where its keywords decide; the values a schema lists                                                                                                      |
| `src/schema/oneof.ts`                        | `oneOf`: what each member leaves out of what another admits                                                                                                                                     |
| `src/schema/evaluated.ts`                    | what the schemas beside `unevaluated*` evaluate, and the cases of what evaluates the items; what a schema's conversion reads (`Reading`)                                                        |
| `src/schema/unevaluated.ts`                  | `unevaluatedProperties` / `unevaluatedItems`: their types, from what evaluated.ts reads                                                                                                         |
| `src/schema/contained.ts`                    | the items a `contains` matches beside `unevaluatedItems: false`, and how many                                                                                                                   |
| `src/schema/number.ts`                       | numbers read exactly: bounds, `multipleOf`, count keywords; literals against a schema's own keywords                                                                                            |
| `src/openapi/operation.ts`                   | paths, webhooks and operations → `Ty`, built once the components are converted (`Late`), whose types tell the styles of forms                                                                   |
| `src/openapi/media.ts`                       | `content` of bodies and responses, parameter and header types, response headers → `Ty`                                                                                                          |
| `src/openapi/style.ts`                       | the styles parameters and form fields are serialized in; multipart fields' and parts' content types                                                                                             |
| `src/openapi/form-kinds.ts`                  | the kinds of value a form's type says its fields and parts may be                                                                                                                               |
| `src/openapi/fields.ts`                      | OpenAPI fields read as their kind or a located error                                                                                                                                            |
| `tests/spec/<name>/`                         | the specification: hand-written `input.json` / `input.yaml` → `expected.d.ts`, `expected.warn`                                                                                                  |
| `tests/errors/<name>/`                       | inputs the CLI rejects: `expected.err`, `expected.code`                                                                                                                                         |
| `tests/unit/`                                | what spec cases cannot show: `generate`, `ty`, patterns, JSON syntax errors, large YAML documents                                                                                               |
| `tests/ts/`                                  | client: `runtime.test.ts`, `types.test.ts` (checked by `tsc -p tests/ts`)                                                                                                                       |
| `tests/package.test.ts`                      | what is published: entry points built from `src/`, files, the client's public and internal exports                                                                                              |
| `scripts/`                                   | real-spec checks                                                                                                                                                                                |

## Rules

1. **Test first.** Reproduce with a failing spec case, error case or unit test before touching `src/`.
2. **Expectations are written by hand.** Check every line of `expected.d.ts` against JSON Schema semantics; when output and expectation differ, either may be wrong.
3. **Types follow what the schema accepts**, as closely as TypeScript allows, never what another generator prints.
4. **100% coverage with behaviour tests.** Remove a branch no input reaches instead of testing it artificially.
5. **Real documents only.** Write code for documents as APIs publish them, not for pathological inputs. Show a pattern in a real document before calling it a defect. Unsupported or malformed input that real documents have is a located error (exit code 2) or a warning.
6. **README and `docs/` are the contract.** A user-observable change (output, warnings, CLI, client) updates them in the same change: the full rules in `docs/cli.md`, `docs/client.md` or `docs/types.md`, and README where its summary changes.
7. **Biome** formats and lints (`pnpm format`); a `biome-ignore` needs a reason that holds. Modules import one another one way: Biome rejects an import cycle, type imports included (`noImportCycles`), and an import across layers against the Layout table (`noRestrictedImports`). A new module goes in the layer of what it imports and what imports it.
8. **Plain, not clever.** No guessing, no rescuing malformed schemas, no warnings for authors' mistakes. The specification's letter is the default; where documents broadly mean something else (`nullable` in 3.0), an option reads them that way and `docs/` states the convention.

## Commits

[Conventional Commits 1.0.0](https://www.conventionalcommits.org/en/v1.0.0/): `type(scope): description`, imperative, lower case, no period. Types: `feat`, `fix`, `perf`, `refactor`, `test`, `docs`, `build`, `ci`, `chore`; scopes: `client`, `cli`, `yaml`, `ref`. A behaviour change goes in one commit with its tests and docs; a breaking change uses `!` and a `BREAKING CHANGE:` footer.

The pull request of a user-observable change (rule 6) adds a short line for it under `## Unreleased` at the top of CHANGELOG.md (adding that heading when there is none), below the [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) heading for its kind (`Added`, `Changed`, `Deprecated`, `Removed`, `Fixed`, `Security`), with the pull request's link. The release pull request (`chore: release x.y.z`) picks the version from what `Unreleased` holds, by semver, sets it in package.json, and renames `Unreleased` to it (`## x.y.z`); the tag (`vx.y.z`) then stages the release on npm (`.github/workflows/release.yml`).
