// A rejection by the adult-content scan is a normal outcome, not a thrown error.
export class UploadRejected extends Error {}
// Everything else. `retryable` is true for no-connection / timeout / server hiccups (worth
// trying again later, e.g. from the outbox) and false when the server refused the file
// itself (too large, unsupported) — retrying that would fail the same way forever.
export class UploadFailed extends Error {
  retryable: boolean;
  /** Over the hourly limit: worth trying again, but not straight away. */
  limited: boolean;
  constructor(message: string, retryable = true, limited = false) {
    super(message);
    this.retryable = retryable;
    this.limited = limited;
  }
}
