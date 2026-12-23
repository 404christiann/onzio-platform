/** Signals retryable database or RPC failures at server boundaries. */
export class InfrastructureError extends Error {
  constructor(code: string, cause?: { message?: string } | null) {
    super(cause?.message ?? code);
    this.name = "InfrastructureError";
    this.code = code;
  }

  readonly code: string;
}
