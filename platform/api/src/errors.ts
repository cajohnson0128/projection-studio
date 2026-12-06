/** An error the API reports to the caller with this status and message (anything else is a plain 500). */
export class HttpError extends Error {
  status: number; detail?: unknown;
  constructor(status: number, msg: string, detail?: unknown) { super(msg); this.status = status; this.detail = detail; }
}
