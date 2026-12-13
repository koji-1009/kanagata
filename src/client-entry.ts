// kanagata/client: the client's public API. src/client.ts also exports what the generator
// shares with it (marked @internal), which this entry leaves out, so that it is not there
// at run time either.

export type {
	ArgsOf,
	ArrayFormat,
	Client,
	ClientConfig,
	DataCall,
	FetchOptions,
	Method,
	NotStatusResult,
	ObjectFormat,
	ParseAs,
	PathsOf,
	RequestOptions,
	Result,
	ResultOf,
	StatusResult,
} from "./client.ts";
export {
	createClient,
	PathParameterError,
	ResponseBodyError,
} from "./client.ts";
