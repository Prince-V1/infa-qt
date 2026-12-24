export class InfaError extends Error {
  public readonly code: string;
  public readonly statusCode: number;
  public readonly details?: Record<string, unknown>;

  constructor(
    message: string,
    code = 'INTERNAL_ERROR',
    statusCode = 500,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = this.constructor.name;
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

export class ValidationError extends InfaError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, 'VALIDATION_ERROR', 400, details);
  }
}

export class PermissionDeniedError extends InfaError {
  constructor(message = 'You do not have permission to perform this action.') {
    super(message, 'PERMISSION_DENIED', 403);
  }
}

export class ConflictError extends InfaError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, 'CONFLICT', 409, details);
  }
}

export class NotFoundError extends InfaError {
  constructor(message: string) {
    super(message, 'NOT_FOUND', 404);
  }
}

export class RateLimitError extends InfaError {
  constructor(retryAfterSeconds: number) {
    super(
      `Rate limit exceeded. Please wait ${retryAfterSeconds}s before retrying.`,
      'RATE_LIMITED',
      429,
      { retryAfterSeconds }
    );
  }
}
