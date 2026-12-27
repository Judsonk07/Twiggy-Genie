export const ERROR_CODES = [
  'ALLERGEN_BLOCKED', 'DIET_BLOCKED', 'RESTAURANT_CLOSED', 'NOT_DELIVERABLE', 'DIFFERENT_RESTAURANT', 'EMPTY_CART',
  'EXCEEDS_MAX_TOTAL', 'CONFIRMATION_INVALID', 'CONFIRMATION_USED', 'CONFIRMATION_EXPIRED', 'CART_CHANGED',
  'HIGH_VALUE_CONFIRMATION_REQUIRED', 'CANNOT_CANCEL', 'UNSUPPORTED_ALLERGEN', 'INVALID_INPUT', 'NOT_FOUND',
  'UNAUTHORIZED', 'RATE_LIMITED', 'EMAIL_TAKEN', 'BUSY', 'AGENT_UNAVAILABLE', 'INTERNAL',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export type ErrorBody = { error: { code: ErrorCode; message: string; details?: Record<string, unknown>; next_step?: string } };

/** An expected failure with a plain-language message and, for agents, what to do next. */
export class DomainError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly options: { details?: Record<string, unknown>; nextStep?: string } = {},
  ) {
    super(message);
    this.name = 'DomainError';
  }

  toBody(): ErrorBody {
    return {
      error: {
        code: this.code,
        message: this.message,
        ...(this.options.details && { details: this.options.details }),
        ...(this.options.nextStep && { next_step: this.options.nextStep }),
      },
    };
  }
}

export const notFound = (what: string, nextStep?: string) => new DomainError('NOT_FOUND', `${what} was not found.`, { nextStep });
export const invalidInput = (message: string, nextStep?: string) => new DomainError('INVALID_INPUT', message, { nextStep });

/** Turns anything thrown into the public error shape. Unknown errors never leak their text. */
export function toErrorBody(error: unknown): ErrorBody {
  if (error instanceof DomainError) return error.toBody();
  return { error: { code: 'INTERNAL', message: 'Something went wrong on our side. Nothing was ordered by this request unless an order id was returned.', next_step: 'Try once more. If it fails again, tell the user.' } };
}
