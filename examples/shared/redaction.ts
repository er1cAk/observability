/**
 * An example redaction policy: drop content by key, scrub secrets by value.
 * Adapt the patterns; keep the shape.
 */
import type { Redaction } from '@er1c/observability';

/** Attributes that carry content, whatever their value: prompts, answers, bodies. */
const CONTENT = [
  /^gen_ai\.(input|output)\./,
  /^gen_ai\.(system_instructions|prompt|completion)/,
  /^gen_ai\.tool\.call\.(arguments|result)/,
  /^http\.(request|response)\.(body|header)\b/,
  /^url\.query$/,
  /^db\.query\.parameter\./,
];

const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/g;
/** A URL's query string: presigned URLs carry their signature there. */
const QUERY = /(\bhttps?:\/\/[^\s?#"'<>]+)\?[^\s#"'<>]*/g;
/**
 * Long base64url runs with mixed case: tokens, keys, inline images. Mixed case
 * is the point — lowercase hex ids (trace ids, a `traceparent`, UUIDs) are not
 * secrets and must survive, or traces stop being joinable.
 */
const TOKEN = /\b(?=[\w-]*[A-Z])(?=[\w-]*[a-z])[\w-]{32,}\b/g;

export const scrub = (value: string): string =>
  value.replace(QUERY, '$1?<redacted>').replace(EMAIL, '<email>').replace(TOKEN, '<redacted>');

export const redact: Redaction = {
  attribute: (key, value) => {
    if (CONTENT.some((pattern) => pattern.test(key))) return undefined;
    if (typeof value === 'string') return scrub(value);
    if (Array.isArray(value)) return value.map((v) => (typeof v === 'string' ? scrub(v) : v));
    return value;
  },
  text: scrub,
};
