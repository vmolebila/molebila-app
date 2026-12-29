export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS';
export const METHODS: Method[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

export const METHOD_COLORS: Record<Method, string> = {
  GET: 'rgb(var(--c-success))',
  POST: 'rgb(var(--c-warning))',
  PUT: 'rgb(var(--c-accent))',
  PATCH: 'rgb(var(--c-primary-container))',
  DELETE: 'rgb(var(--c-error))',
  HEAD: 'rgb(var(--c-success))',
  OPTIONS: 'rgb(var(--c-on-surface-variant))',
};

/** Form-data value kind (Postman style). Missing = text. */
export type FieldType = 'text' | 'json' | 'file';
export interface KV {
  id: string;
  key: string;
  value: string;
  enabled: boolean;
  /** form-data only. For 'file' rows `value` holds the file name. */
  type?: FieldType;
  fileMime?: string;
  /** base64 content of the chosen file. Kept in memory only, never persisted. */
  fileData?: string;
}

export type AuthType = 'none' | 'bearer' | 'basic' | 'apikey';
export interface AuthState {
  type: AuthType;
  token: string;
  username: string;
  password: string;
  key: string;
  value: string;
  in: 'header' | 'query';
}

export type BodyMode = 'none' | 'raw' | 'urlencoded' | 'formdata';
export type RawType = 'json' | 'text' | 'xml';
export interface BodyState {
  mode: BodyMode;
  rawType: RawType;
  raw: string;
  urlencoded: KV[];
  formdata: KV[];
}

export interface ProxyOk {
  ok: true;
  status: number;
  statusText: string;
  headers: { key: string; value: string }[];
  body: string;
  isBinary: boolean;
  /** Raw bytes (base64) when the body is not valid UTF-8 text. */
  bodyBase64?: string;
  size: number;
  timeMs: number;
  requestUrl: string;
  resolution?: Resolution;
}
export interface ApiError {
  ok: false;
  error: { code: string; message: string };
  resolution?: Resolution;
}
export type ProxyResult = ProxyOk | ApiError;

export interface CorsCheckItem {
  id: string;
  title: string;
  status: 'PASS' | 'WARN' | 'FAIL';
  detail: string;
}
export interface CorsSide {
  status: number;
  statusText: string;
  timeMs: number;
  headers: { key: string; value: string }[];
  cors: Record<string, string | null>;
}
export interface CorsOk {
  ok: true;
  origin: string;
  method: string;
  url: string;
  needsPreflight: boolean;
  requestedHeaders: string[];
  preflight: CorsSide;
  actual: CorsSide | null;
  actualSkipped: string | null;
  actualError: string | null;
  checks: CorsCheckItem[];
  overall: 'enabled' | 'partial' | 'disabled';
  summary: string;
  explanation: string;
  note: string;
}
export type CorsResult = CorsOk | ApiError;

export interface ItemRef {
  collectionId: string;
  itemId: string;
}

/** HMAC-SHA256 request signing (x-client-id, x-timestamp, x-signature). Computed by the server when sending. */
export interface HmacState {
  enabled: boolean;
  clientId: string;
  secret: string;
  /** true: the timestamp is the current UTC time at every send. false: `timestamp` is used as typed. */
  autoTimestamp: boolean;
  timestamp: string;
  /** Minify a JSON raw body before signing and sending (what the hmac-tool does). */
  minifyJson: boolean;
}
export interface Draft {
  uid: string;
  name: string;
  method: Method;
  url: string;
  params: KV[];
  headers: KV[];
  auth: AuthState;
  body: BodyState;
  hmac: HmacState;
  timeoutMs: number;
  ref?: ItemRef;
  dirty: boolean;
  /** Parts of the saved item we cannot edit (kept verbatim when saving). */
  keepBody?: unknown;
  keepAuth?: unknown;
  sending: boolean;
  response?: ProxyResult;
  corsOrigin: string;
  corsSending: boolean;
  cors?: CorsResult;
  /** Metadata of the last response from a restored session (bodies are not persisted). */
  restoredMeta?: ResponseMeta;
  /** Variables that were unresolved when this request was last sent. */
  sendWarning?: string[];
  /** The linked collection item was replaced or removed by a data import; the draft is kept. */
  detached?: boolean;
}

export interface ResponseMeta {
  ok: boolean;
  status?: number;
  statusText?: string;
  timeMs?: number;
  size?: number;
  errorCode?: string;
  errorMessage?: string;
}

export interface Resolution {
  unresolved: string[];
  cycles: string[];
  tooDeep: string[];
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Doc = Record<string, any>;
