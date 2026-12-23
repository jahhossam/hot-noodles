import { HttpError } from "./policy.js";

export function parseSingleRange(header, size) {
  if (!header) return null;
  if (typeof header !== "string" || !header.startsWith("bytes=") || header.includes(",")) {
    throw new HttpError(400, "Only one valid byte range is supported.");
  }

  const match = /^bytes=(\\d*)-(\\d*)$/.exec(header);
  if (!match || (!match[1] && !match[2])) {
    throw new HttpError(400, "Malformed byte range.");
  }

  let start;
  let end;
  if (!match[1]) {
    const suffixLength = Number(match[2]);
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) {
      throw new HttpError(416, "Requested range is not satisfiable.");
    }
    start = Math.max(size - suffixLength, 0);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] ? Number(match[2]) : size - 1;
  }

  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= size || end < start) {
    throw new HttpError(416, "Requested range is not satisfiable.");
  }

  return { start, end: Math.min(end, size - 1) };
}
