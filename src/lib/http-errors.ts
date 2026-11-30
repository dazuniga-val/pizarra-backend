/** Error HTTP controlado: su mensaje sí se muestra al cliente. */
export class HttpError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly errors?: Record<string, string[]>,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export const unauthorized = () => new HttpError(401, "unauthorized", "Inicia sesión para continuar.");
export const forbidden = (message = "No tienes permiso para consultar este recurso.") =>
  new HttpError(403, "forbidden", message);
export const validationError = (errors: Record<string, string[]>) =>
  new HttpError(422, "validation", "Los datos enviados no son válidos.", errors);
